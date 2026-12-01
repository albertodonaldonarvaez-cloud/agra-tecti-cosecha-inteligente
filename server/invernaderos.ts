// ============================================================
// Invernaderos
//
// Un invernadero es una parcela con su fila en `greenhouses`. Así todo lo que
// ya sabe de parcelas —las cajas, la libreta, las notas, la app de campo, la
// báscula, los reportes— lo reconoce sin cambiar nada, y lo propio del
// invernadero vive aparte:
//
//   · Sus ciclos (`greenhouseCycles`). Van a su ritmo: se siembra o se poda en
//     otra fecha que el campo, y su cosecha no se cuenta en el ciclo del campo
//     abierto (ver AlcanceDeCosecha en db.ts).
//   · No tiene telemetría satelital: el techo no deja ver el cultivo, y bajar
//     imágenes de Sentinel solo gastaría cuota para medir plástico.
//
// Las reglas de fechas son las mismas del campo (shared/ciclos.ts): cada ciclo
// se queda con su pedazo de calendario, el fin de cosecha se deduce de la
// última caja y abrir uno nuevo cierra el anterior el día previo. La única
// diferencia es que cada invernadero tiene su propia fila de ciclos y sus
// cajas son solo las de su código.
// ============================================================

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "./db";
import * as db from "./db";
import {
  crops, cropVarieties, fieldActivities, fieldActivityParcels, fieldActivityProducts, fieldNotes,
  greenhouseCycles, greenhouses, parcels,
} from "../drizzle/schema";
import {
  cicloQueQuedaAtras,
  diaAnterior,
  rangosDeCiclo,
  revisarFechasDeCiclo,
  ventanaDeFinDeCosecha,
} from "../shared/ciclos";
import { areaEnMetros, leerPoligono } from "../shared/poligonos";
import { ESTRUCTURAS, METODOS_DE_ESTIMACION, RIEGOS, TIPOS_DE_PLANTACION, nombreDeOpcion } from "../shared/invernadero";
import { faseDelCiclo, proyectarCosecha, type SemanaDeCosecha } from "./analisisInvernadero";

function hoyMx(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
}

/**
 * Los `parcelId` que son invernadero.
 *
 * Si la tabla todavía no existe (la migración no corrió), contesta vacío en
 * vez de tronar: así una falla de migración deja todo como campo abierto, que
 * es exactamente como funcionaba antes, en lugar de tumbar la lista de
 * parcelas.
 */
export async function idsDeInvernaderos(): Promise<Set<number>> {
  const drizzle = await getDb();
  if (!drizzle) return new Set();
  try {
    const filas = await drizzle.select({ parcelId: greenhouses.parcelId }).from(greenhouses);
    return new Set(filas.map((f) => f.parcelId));
  } catch (e: any) {
    console.error("[Invernaderos] No se pudo leer la tabla:", e?.message);
    return new Set();
  }
}

/** Los códigos de parcela de los invernaderos, para filtrar cajas o satélite */
export async function codigosDeInvernaderos(): Promise<Set<string>> {
  const ids = await idsDeInvernaderos();
  if (ids.size === 0) return new Set();
  const drizzle = await getDb();
  if (!drizzle) return new Set();
  const filas = await drizzle
    .select({ code: parcels.code })
    .from(parcels)
    .where(inArray(parcels.id, Array.from(ids)));
  return new Set(filas.map((f) => f.code));
}

/**
 * Marca o desmarca una parcela como invernadero.
 *
 * Desmarcarla NO borra sus ciclos: solo dejan de mostrarse. Si se vuelve a
 * marcar, regresan tal como estaban.
 */
export async function marcarInvernadero(parcelId: number, esInvernadero: boolean, userId?: number) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  if (esInvernadero) {
    await drizzle
      .insert(greenhouses)
      .values({ parcelId, createdByUserId: userId ?? null })
      .onDuplicateKeyUpdate({ set: { parcelId } });
  } else {
    await drizzle.delete(greenhouses).where(eq(greenhouses.parcelId, parcelId));
  }
}

/** Al borrar la parcela se va todo lo del invernadero: sin parcela no significa nada */
export async function olvidarInvernadero(parcelId: number) {
  const drizzle = await getDb();
  if (!drizzle) return;
  try {
    await drizzle.delete(greenhouseCycles).where(eq(greenhouseCycles.parcelId, parcelId));
    await drizzle.delete(greenhouses).where(eq(greenhouses.parcelId, parcelId));
  } catch (e: any) {
    console.error("[Invernaderos] No se pudo limpiar al borrar la parcela:", e?.message);
  }
}

/** El invernadero (la parcela) o un error que se puede mostrar */
async function invernaderoOError(parcelId: number) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  const ids = await idsDeInvernaderos();
  if (!ids.has(parcelId)) throw new Error("Esa parcela no está registrada como invernadero");
  const [parcela] = await drizzle
    .select({ id: parcels.id, code: parcels.code, name: parcels.name })
    .from(parcels)
    .where(eq(parcels.id, parcelId))
    .limit(1);
  if (!parcela) throw new Error("Invernadero no encontrado");
  return { drizzle, parcela };
}

async function ciclosDe(parcelId: number) {
  const drizzle = await getDb();
  if (!drizzle) return [];
  return drizzle
    .select()
    .from(greenhouseCycles)
    .where(eq(greenhouseCycles.parcelId, parcelId))
    .orderBy(desc(greenhouseCycles.startDate), desc(greenhouseCycles.id));
}

/**
 * Todos los invernaderos con sus ciclos y la cosecha de cada ciclo.
 *
 * Cada ciclo sale con la misma forma que los del campo abierto (stats,
 * inicio y fin de cosecha detectados, si sigue en curso) para que la pantalla
 * de ciclos los pinte con la misma tarjeta.
 */
export async function resumenDeInvernaderos() {
  const drizzle = await getDb();
  if (!drizzle) return [];
  const ids = await idsDeInvernaderos();
  if (ids.size === 0) return [];

  const hoy = hoyMx();
  const lista = await drizzle
    .select({ id: parcels.id, code: parcels.code, name: parcels.name, isActive: parcels.isActive, polygon: parcels.polygon })
    .from(parcels)
    .where(inArray(parcels.id, Array.from(ids)));

  return Promise.all(
    lista
      .sort((a, b) => (a.name || a.code).localeCompare(b.name || b.code))
      .map(async (inv) => {
        const filas = await ciclosDe(inv.id);
        const rangos = rangosDeCiclo(filas, hoy);
        const alcance = { parcela: inv.code };

        const ciclos = await Promise.all(
          filas.map(async (c) => {
            const stats = await db.getDashboardStats(c.startDate, c.harvestEndDate ?? c.endDate ?? undefined, alcance);
            let harvestEndDetected: string | null = c.harvestEndDate ?? null;
            if (!harvestEndDetected) {
              const ventana = ventanaDeFinDeCosecha(c.id, rangos, hoy);
              if (ventana) harvestEndDetected = await db.ultimoDiaConCosecha(ventana, alcance);
            }
            return {
              ...c,
              stats,
              harvestStartDetected: c.harvestStartDate ?? stats?.firstDate ?? null,
              harvestEndDetected,
              isActive: !c.endDate || c.endDate >= hoy,
            };
          }),
        );

        return {
          parcelId: inv.id,
          code: inv.code,
          name: inv.name,
          isActive: inv.isActive,
          tienePoligono: !!inv.polygon,
          ciclos,
          activeCycleId: ciclos.find((c) => c.isActive)?.id ?? null,
        };
      }),
  );
}

/**
 * La última cosecha del invernadero antes de que arranque un ciclo en `fecha`:
 * lo que el formulario de ciclo nuevo enseña antes de guardar.
 */
export async function ultimaCosechaAntesDe(parcelId: number, fecha: string) {
  const { parcela } = await invernaderoOError(parcelId);
  const filas = await ciclosDe(parcelId);
  const { ciclo, ventana } = cicloQueQuedaAtras(fecha, filas);
  const dia = await db.ultimoDiaConCosecha(ventana, { parcela: parcela.code });
  return {
    dia,
    diasSinCosecha: dia
      ? Math.round((new Date(fecha + "T12:00:00").getTime() - new Date(dia + "T12:00:00").getTime()) / 86400000)
      : null,
    ciclo: ciclo ? { id: ciclo.id, name: ciclo.name, startDate: ciclo.startDate } : null,
    cierre: ciclo && !ciclo.endDate ? diaAnterior(fecha) : null,
  };
}

/** Abre un ciclo en el invernadero; el que siga abierto se cierra el día anterior */
export async function crearCiclo(
  input: { parcelId: number; name: string; startDate: string; notes?: string },
  userId: number,
) {
  const { drizzle, parcela } = await invernaderoOError(input.parcelId);
  const filas = await ciclosDe(input.parcelId);

  const abiertos = filas.filter((c) => !c.endDate);
  const conflicto = abiertos.find((c) => c.startDate >= input.startDate);
  if (conflicto) {
    throw new Error(
      `El ciclo abierto "${conflicto.name}" inicia el ${conflicto.startDate}. El nuevo ciclo debe iniciar después; edita o elimina el anterior primero.`,
    );
  }

  const atras = cicloQueQuedaAtras(input.startDate, filas);
  const ultimaCosecha = await db.ultimoDiaConCosecha(atras.ventana, { parcela: parcela.code });

  const diaPrevio = diaAnterior(input.startDate);
  for (const c of abiertos) {
    await drizzle
      .update(greenhouseCycles)
      .set({ endDate: diaPrevio })
      .where(and(eq(greenhouseCycles.id, c.id), isNull(greenhouseCycles.endDate)));
  }

  const resultado = await drizzle.insert(greenhouseCycles).values({
    parcelId: input.parcelId,
    name: input.name,
    startDate: input.startDate,
    notes: input.notes || null,
    createdByUserId: userId,
  });

  return {
    success: true,
    id: Number((resultado as any)[0].insertId),
    closedPrevious: abiertos.length,
    ultimaCosecha: ultimaCosecha ? { dia: ultimaCosecha, ciclo: atras.ciclo?.name ?? null } : null,
  };
}

export async function editarCiclo(input: {
  id: number;
  name?: string;
  startDate?: string;
  harvestStartDate?: string | null;
  harvestEndDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
}) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  const { id, ...datos } = input;

  const cambios: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(datos)) {
    if (valor !== undefined) cambios[clave] = valor;
  }
  if (Object.keys(cambios).length === 0) return { success: true };

  const [actual] = await drizzle.select().from(greenhouseCycles).where(eq(greenhouseCycles.id, id)).limit(1);
  if (!actual) throw new Error("Ciclo no encontrado");

  const problema = revisarFechasDeCiclo({ ...actual, ...cambios } as any);
  if (problema) throw new Error(problema);

  await drizzle.update(greenhouseCycles).set(cambios).where(eq(greenhouseCycles.id, id));
  return { success: true };
}

export async function borrarCiclo(id: number) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  await drizzle.delete(greenhouseCycles).where(eq(greenhouseCycles.id, id));
  return { success: true };
}

// ============================================================
// Libreta y notas: campo abierto o invernadero
//
// Una labor o una nota es "del invernadero" porque se registró en la parcela
// del invernadero; no hay que capturarlo aparte. Así lo que llega de la app de
// campo o de Telegram cae solo en su libreta.
// ============================================================

export type Ambito = "campo" | "invernadero";

export interface ActividadesPorAmbito {
  /** Actividades con al menos una parcela que es invernadero */
  conInvernadero: Set<number>;
  /** Actividades con al menos una parcela de campo abierto */
  conCampo: Set<number>;
}

/**
 * A qué ámbito pertenece una actividad.
 *
 * Una labor sin parcela ("general") es del campo abierto, como siempre lo fue.
 * Una que se hizo en una parcela y en un invernadero a la vez sale en las dos
 * libretas: es raro, y esconderla de una de las dos sería peor.
 */
export function actividadEnAmbito(id: number, ambito: Ambito, a: ActividadesPorAmbito): boolean {
  if (ambito === "invernadero") return a.conInvernadero.has(id);
  return !a.conInvernadero.has(id) || a.conCampo.has(id);
}

/** Qué actividades tocan invernaderos y cuáles campo, en una sola consulta */
export async function actividadesPorAmbito(): Promise<ActividadesPorAmbito> {
  const vacio: ActividadesPorAmbito = { conInvernadero: new Set(), conCampo: new Set() };
  const ids = await idsDeInvernaderos();
  // Sin invernaderos todo es campo: ni siquiera hace falta consultar
  if (ids.size === 0) return vacio;
  const drizzle = await getDb();
  if (!drizzle) return vacio;

  const filas = await drizzle
    .select({ activityId: fieldActivityParcels.activityId, parcelId: fieldActivityParcels.parcelId })
    .from(fieldActivityParcels);
  for (const f of filas) {
    (ids.has(f.parcelId) ? vacio.conInvernadero : vacio.conCampo).add(f.activityId);
  }
  return vacio;
}

// ============================================================
// Ficha y análisis de un invernadero
// ============================================================

export interface FichaDeInvernadero {
  plantingType?: string | null;
  potLiters?: number | null;
  substrate?: string | null;
  structureType?: string | null;
  irrigationType?: string | null;
  targetKgPerPlant?: string | null;
  expectedHarvestWeeks?: number | null;
  // Estas viven en parcelDetails, que comparte con Análisis de Parcela
  totalTrees?: number | null;
  productiveTrees?: number | null;
  newTrees?: number | null;
  cropId?: number | null;
  varietyId?: number | null;
  establishedAt?: string | null;
}

/** Guarda la ficha: lo propio del invernadero y lo que comparte con la parcela */
export async function guardarFicha(parcelId: number, ficha: FichaDeInvernadero) {
  const { drizzle } = await invernaderoOError(parcelId);
  const {
    totalTrees, productiveTrees, newTrees, cropId, varietyId, establishedAt,
    ...propio
  } = ficha;

  const cambiosPropios = Object.fromEntries(Object.entries(propio).filter(([, v]) => v !== undefined));
  if (Object.keys(cambiosPropios).length > 0) {
    await drizzle.update(greenhouses).set(cambiosPropios).where(eq(greenhouses.parcelId, parcelId));
  }

  const compartido = Object.fromEntries(
    Object.entries({ totalTrees, productiveTrees, newTrees, cropId, varietyId, establishedAt })
      .filter(([, v]) => v !== undefined),
  );
  if (Object.keys(compartido).length > 0) {
    const { saveParcelDetails } = await import("./webodmService");
    await saveParcelDetails(parcelId, compartido);
  }
  return { success: true };
}

/** El conteo de muestra del ciclo; null en los números lo quita */
export async function guardarAforo(input: {
  cycleId: number;
  fecha: string | null;
  frutosPorPlanta: number | null;
  pesoFrutoG: number | null;
}) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  const [ciclo] = await drizzle.select().from(greenhouseCycles).where(eq(greenhouseCycles.id, input.cycleId)).limit(1);
  if (!ciclo) throw new Error("Ciclo no encontrado");
  if (input.fecha && input.fecha < ciclo.startDate) throw new Error("El conteo no puede ser anterior al inicio del ciclo");

  await drizzle
    .update(greenhouseCycles)
    .set({
      aforoDate: input.fecha,
      aforoFruitsPerPlant: input.frutosPorPlanta == null ? null : String(input.frutosPorPlanta),
      aforoFruitWeightG: input.pesoFrutoG == null ? null : String(input.pesoFrutoG),
    })
    .where(eq(greenhouseCycles.id, input.cycleId));
  return { success: true };
}

const numero = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : null;
};

function filasDe(resultado: any): any[] {
  return (resultado?.[0] ?? resultado?.rows ?? []) as any[];
}

/** Kilos y cajas por semana desde la primera caja, solo de este invernadero */
async function curvaSemanal(code: string, inicioCosecha: string, hasta: string): Promise<SemanaDeCosecha[]> {
  const drizzle = await getDb();
  if (!drizzle) return [];
  const filas = filasDe(await drizzle.execute(sql`
    SELECT FLOOR(DATEDIFF(DATE(submissionTime), ${inicioCosecha}) / 7) AS semana,
           COUNT(*) AS cajas,
           SUM(weight) AS gramos
      FROM boxes
     WHERE archived = 0
       AND parcelCode = ${code}
       AND DATE(submissionTime) >= ${inicioCosecha}
       AND DATE(submissionTime) <= ${hasta}
     GROUP BY semana
     ORDER BY semana
  `));
  return filas
    .map((f) => ({ semana: Number(f.semana), cajas: Number(f.cajas), kg: Math.round(Number(f.gramos || 0) / 100) / 10 }))
    .filter((s) => s.semana >= 0);
}

function hoyMenos(dias: number): string {
  const d = new Date(hoyMx() + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}

const aFecha = (v: unknown) => (typeof v === "string" ? v.slice(0, 10) : new Date(v as any).toISOString().slice(0, 10));

const diasEntre = (desde: string, hasta: string | null) =>
  hasta ? Math.round((new Date(hasta + "T12:00:00").getTime() - new Date(desde + "T12:00:00").getTime()) / 86400000) : null;

/**
 * Todo lo que hace falta para el análisis de un invernadero: su ficha, cómo va
 * el ciclo, la perspectiva de cosecha, lo que se le ha hecho y lo pendiente.
 */
export async function analisisDeInvernadero(parcelId: number) {
  const { drizzle, parcela } = await invernaderoOError(parcelId);
  const hoy = hoyMx();
  const alcance = { parcela: parcela.code };

  // ── Ficha ──
  const [propio] = await drizzle.select().from(greenhouses).where(eq(greenhouses.parcelId, parcelId)).limit(1);
  const { getParcelDetails } = await import("./webodmService");
  const detalles: any = await getParcelDetails(parcelId);
  const [cultivo] = detalles?.cropId
    ? await drizzle.select({ name: crops.name }).from(crops).where(eq(crops.id, detalles.cropId)).limit(1)
    : [];
  const [variedad] = detalles?.varietyId
    ? await drizzle.select({ name: cropVarieties.name }).from(cropVarieties).where(eq(cropVarieties.id, detalles.varietyId)).limit(1)
    : [];
  const [conPoligono] = await drizzle.select({ polygon: parcels.polygon }).from(parcels).where(eq(parcels.id, parcelId)).limit(1);
  const poligono = leerPoligono(conPoligono?.polygon);
  const areaM2 = poligono ? Math.round(areaEnMetros(poligono)) : null;

  // Para rendimiento por planta cuentan las que producen; si no se separaron,
  // todas las registradas
  const plantasTotales = numero(detalles?.totalTrees);
  const plantasProductivas = numero(detalles?.productiveTrees) ?? plantasTotales;
  const ficha = {
    plantingType: propio?.plantingType ?? null,
    potLiters: propio?.potLiters ?? null,
    substrate: propio?.substrate ?? null,
    structureType: propio?.structureType ?? null,
    irrigationType: propio?.irrigationType ?? null,
    targetKgPerPlant: propio?.targetKgPerPlant ?? null,
    expectedHarvestWeeks: propio?.expectedHarvestWeeks ?? null,
    totalTrees: detalles?.totalTrees ?? null,
    productiveTrees: detalles?.productiveTrees ?? null,
    newTrees: detalles?.newTrees ?? null,
    cropId: detalles?.cropId ?? null,
    varietyId: detalles?.varietyId ?? null,
    cropName: cultivo?.name ?? null,
    varietyName: variedad?.name ?? null,
    establishedAt: detalles?.establishedAt ?? null,
    areaM2,
    plantasPorM2: areaM2 && plantasTotales ? Math.round((plantasTotales / areaM2) * 100) / 100 : null,
  };

  // ── Ciclo actual (el abierto, o el último si ninguno lo está) y el anterior ──
  const ciclos = await ciclosDe(parcelId);
  const ciclo = ciclos.find((c) => !c.endDate || c.endDate >= hoy) ?? ciclos[0] ?? null;
  const anterior = ciclo ? ciclos.find((c) => c.startDate < ciclo.startDate) ?? null : null;

  const cosechaDe = async (c: (typeof ciclos)[number] | null) => {
    if (!c) return null;
    const fin = c.harvestEndDate ?? c.endDate ?? hoy;
    const stats = await db.getDashboardStats(c.startDate, c.harvestEndDate ?? c.endDate ?? undefined, alcance);
    const inicioCosecha = c.harvestStartDate ?? stats?.firstDate ?? null;
    const curva = inicioCosecha ? await curvaSemanal(parcela.code, inicioCosecha, fin) : [];
    return { stats, inicioCosecha, curva, fin };
  };

  const actual = await cosechaDe(ciclo);
  const previo = await cosechaDe(anterior);

  const kg = actual?.stats?.totalWeight ?? 0;
  const semanasAnterior = previo && previo.curva.length > 0 ? Math.max(...previo.curva.map((s) => s.semana)) + 1 : null;

  let aforo = null;
  const frutos = numero(ciclo?.aforoFruitsPerPlant);
  const peso = numero(ciclo?.aforoFruitWeightG);
  if (ciclo?.aforoDate && frutos !== null && peso !== null) {
    const hastaAforo = await db.getDashboardStats(ciclo.startDate, ciclo.aforoDate, alcance);
    aforo = { fecha: ciclo.aforoDate, frutosPorPlanta: frutos, pesoFrutoG: peso, kgHastaAforo: hastaAforo?.totalWeight ?? 0 };
  }

  const proyeccion = ciclo
    ? proyectarCosecha({
        hoy,
        inicioCosecha: actual?.inicioCosecha ?? null,
        cosechaTerminada: !!(ciclo.harvestEndDate || (ciclo.endDate && ciclo.endDate < hoy)),
        kgCosechados: kg,
        semanas: actual?.curva ?? [],
        semanasAnterior: previo?.curva ?? null,
        kgTotalAnterior: previo?.stats?.totalWeight ?? null,
        plantasProductivas,
        metaKgPorPlanta: numero(propio?.targetKgPerPlant),
        semanasEsperadas: propio?.expectedHarvestWeeks ?? semanasAnterior,
        aforo,
      })
    : null;

  // ── Labores del ciclo (o de los últimos 90 días si no hay ciclo) ──
  const desde = ciclo?.startDate ?? hoyMenos(90);
  const hasta = actual?.fin ?? hoy;
  const labores = await drizzle
    .select({
      id: fieldActivities.id,
      tipo: fieldActivities.activityType,
      fecha: fieldActivities.activityDate,
      estado: fieldActivities.status,
    })
    .from(fieldActivities)
    .innerJoin(fieldActivityParcels, eq(fieldActivityParcels.activityId, fieldActivities.id))
    .where(and(
      eq(fieldActivityParcels.parcelId, parcelId),
      sql`${fieldActivities.activityDate} >= ${desde}`,
      sql`${fieldActivities.activityDate} <= ${hasta}`,
    ))
    .orderBy(desc(fieldActivities.activityDate));

  const hechas = labores.filter((l) => l.estado === "completada" || l.estado === "en_progreso");
  const porTipo: Record<string, number> = {};
  for (const l of hechas) porTipo[l.tipo] = (porTipo[l.tipo] ?? 0) + 1;
  const ultimaDe = (...tipos: string[]) => {
    const l = hechas.find((x) => tipos.includes(x.tipo));
    return l ? aFecha(l.fecha) : null;
  };
  const pendientes = labores.filter((l) => l.estado === "planificada").length;

  const insumos: Record<string, { nombre: string; unidad: string; total: number; veces: number }> = {};
  if (hechas.length > 0) {
    const productos = await drizzle
      .select({ nombre: fieldActivityProducts.productName, cantidad: fieldActivityProducts.quantity, unidad: fieldActivityProducts.unit })
      .from(fieldActivityProducts)
      .where(inArray(fieldActivityProducts.activityId, hechas.map((l) => l.id)));
    for (const p of productos) {
      const clave = `${p.nombre}|${p.unidad ?? ""}`;
      const fila = (insumos[clave] ??= { nombre: p.nombre, unidad: p.unidad ?? "", total: 0, veces: 0 });
      fila.total += numero(p.cantidad) ?? 0;
      fila.veces += 1;
    }
  }

  // ── Notas abiertas del invernadero ──
  const notas = await drizzle
    .select({
      id: fieldNotes.id,
      folio: fieldNotes.folio,
      descripcion: fieldNotes.description,
      severidad: fieldNotes.severity,
      estado: fieldNotes.status,
      creada: fieldNotes.createdAt,
    })
    .from(fieldNotes)
    .where(and(eq(fieldNotes.parcelId, parcelId), sql`${fieldNotes.status} NOT IN ('resuelta', 'descartada')`))
    .orderBy(desc(fieldNotes.createdAt));

  // ── Cortadoras del ciclo (sin 97-99: recolecta, segunda y desperdicio) ──
  let cortadoras: { numero: number; nombre: string | null; cajas: number; kg: number }[] = [];
  if (ciclo && actual) {
    const filas = filasDe(await drizzle.execute(sql`
      SELECT harvesterId, COUNT(*) AS cajas, SUM(weight) AS gramos
        FROM boxes
       WHERE archived = 0 AND parcelCode = ${parcela.code}
         AND harvesterId NOT IN (97, 98, 99)
         AND DATE(submissionTime) >= ${ciclo.startDate}
         AND DATE(submissionTime) <= ${actual.fin}
       GROUP BY harvesterId
       ORDER BY gramos DESC
       LIMIT 5
    `));
    // El nombre según el ciclo del campo de sus cajas: el número de cortadora
    // cambia de persona entre temporadas (ver shared/cortadoras.ts)
    const { cargarNombrador, ciclosPorCortadora } = await import("./cortadoras");
    const { nombrador } = await cargarNombrador();
    const ciclosDeCadaUna = filas.length ? await ciclosPorCortadora(ciclo.startDate, actual.fin) : new Map();
    cortadoras = filas.map((f) => ({
      numero: Number(f.harvesterId),
      nombre: nombrador.enCiclos(Number(f.harvesterId), ciclosDeCadaUna.get(Number(f.harvesterId)) ?? [null]),
      cajas: Number(f.cajas),
      kg: Math.round(Number(f.gramos || 0) / 100) / 10,
    }));
  }

  const stats = actual?.stats ?? null;
  return {
    invernadero: { parcelId, code: parcela.code, name: parcela.name, tienePoligono: !!poligono },
    ficha,
    ciclo: ciclo
      ? {
          id: ciclo.id,
          name: ciclo.name,
          startDate: ciclo.startDate,
          endDate: ciclo.endDate,
          harvestEndDate: ciclo.harvestEndDate,
          inicioCosecha: actual?.inicioCosecha ?? null,
          ultimaCosecha: stats?.lastDate ?? null,
          fase: faseDelCiclo({ endDate: ciclo.endDate, harvestEndDate: ciclo.harvestEndDate, kgCosechados: kg }, hoy),
          diasDesdeInicio: diasEntre(ciclo.startDate, hoy),
          diasAPrimeraCosecha: diasEntre(ciclo.startDate, actual?.inicioCosecha ?? null),
          aforo: ciclo.aforoDate ? { fecha: ciclo.aforoDate, frutosPorPlanta: frutos, pesoFrutoG: peso } : null,
        }
      : null,
    cicloAnterior: anterior
      ? {
          id: anterior.id,
          name: anterior.name,
          kg: previo?.stats?.totalWeight ?? 0,
          cajas: previo?.stats?.total ?? 0,
          semanasDeCosecha: semanasAnterior,
          diasAPrimeraCosecha: diasEntre(anterior.startDate, previo?.inicioCosecha ?? null),
          kgPorPlanta: plantasProductivas && previo?.stats
            ? Math.round((previo.stats.totalWeight / plantasProductivas) * 100) / 100
            : null,
        }
      : null,
    cosecha: {
      cajas: stats?.total ?? 0,
      kg,
      primeraPct: stats?.firstQualityPercent ?? 0,
      segundaPct: stats?.secondQualityPercent ?? 0,
      desperdicioPct: stats?.wastePercent ?? 0,
      kgPorCaja: stats && stats.total > 0 ? Math.round((stats.totalWeight / stats.total) * 100) / 100 : null,
      kgPorPlanta: plantasProductivas ? Math.round((kg / plantasProductivas) * 100) / 100 : null,
      kgPorM2: areaM2 ? Math.round((kg / areaM2) * 100) / 100 : null,
    },
    curva: actual?.curva ?? [],
    curvaAnterior: previo?.curva ?? [],
    proyeccion,
    labores: {
      hechas: hechas.length,
      pendientes,
      porTipo,
      ultimoRiego: ultimaDe("riego"),
      ultimaFertilizacion: ultimaDe("fertilizacion", "nutricion"),
      ultimaFitosanitaria: ultimaDe("aplicacion_fitosanitaria", "control_plagas"),
      ultimaPoda: ultimaDe("poda"),
      insumos: Object.values(insumos).sort((a, b) => b.veces - a.veces).slice(0, 8),
    },
    notas: {
      abiertas: notas.length,
      urgentes: notas.filter((n) => n.severidad === "critica" || n.severidad === "alta").length,
      recientes: notas.slice(0, 4).map((n) => ({ ...n, creada: aFecha(n.creada) })),
    },
    cortadoras,
  };
}

export type AnalisisDeInvernadero = Awaited<ReturnType<typeof analisisDeInvernadero>>;

// La perspectiva no cambia mientras no cambien los datos: se guarda un rato
// para que abrir y cerrar la pantalla no pague otra consulta a la IA
const perspectivas = new Map<string, { at: number; texto: string; modelo: string }>();
const PERSPECTIVA_TTL_MS = 60 * 60 * 1000;

const ETIQUETAS_DE_LABOR: Record<string, string> = {
  riego: "Riego", fertilizacion: "Fertilización", nutricion: "Nutrición", poda: "Poda",
  control_maleza: "Control de maleza", control_plagas: "Control de plagas",
  aplicacion_fitosanitaria: "Aplicación fitosanitaria", otro: "Otra labor",
};

/** El análisis en texto, tal como se le manda a la IA */
export function describirParaIA(a: AnalisisDeInvernadero, hoy: string): string {
  const f = a.ficha;
  const linea = (etiqueta: string, valor: unknown) =>
    valor === null || valor === undefined || valor === "" ? null : `- ${etiqueta}: ${valor}`;

  const ficha = [
    linea("Tipo de plantación", nombreDeOpcion(TIPOS_DE_PLANTACION, f.plantingType)),
    linea("Plantas o macetas totales", f.totalTrees),
    linea("En producción", f.productiveTrees),
    linea("Jóvenes", f.newTrees),
    linea("Maceta", f.potLiters ? `${f.potLiters} L` : null),
    linea("Sustrato", f.substrate),
    linea("Estructura", nombreDeOpcion(ESTRUCTURAS, f.structureType)),
    linea("Riego", nombreDeOpcion(RIEGOS, f.irrigationType)),
    linea("Cultivo y variedad", [f.cropName, f.varietyName].filter(Boolean).join(" ") || null),
    linea("Plantado el", f.establishedAt),
    linea("Superficie", f.areaM2 ? `${f.areaM2} m²` : null),
    linea("Densidad", f.plantasPorM2 ? `${f.plantasPorM2} plantas/m²` : null),
    linea("Meta", f.targetKgPerPlant ? `${f.targetKgPerPlant} kg por planta por ciclo` : null),
  ].filter(Boolean).join("\n") || "- Sin ficha capturada";

  const c = a.ciclo;
  const ciclo = c
    ? [
        `- "${c.name}", inició el ${c.startDate} (hace ${c.diasDesdeInicio} días); fase: ${c.fase.replace("_", " ")}`,
        c.inicioCosecha ? `- Primera caja: ${c.inicioCosecha} (${c.diasAPrimeraCosecha} días después del inicio)` : "- Todavía sin cosecha",
        c.ultimaCosecha ? `- Última caja: ${c.ultimaCosecha}` : null,
      ].filter(Boolean).join("\n")
    : "- Sin ciclo registrado";

  const k = a.cosecha;
  const cosecha = k.cajas > 0
    ? `- ${k.cajas} cajas, ${k.kg.toFixed(1)} kg; ${k.primeraPct}% primera, ${k.segundaPct}% segunda, ${k.desperdicioPct}% desperdicio` +
      `${k.kgPorPlanta !== null ? `; ${k.kgPorPlanta} kg por planta` : ""}${k.kgPorM2 !== null ? `; ${k.kgPorM2} kg/m²` : ""}`
    : "- Sin cosecha en el ciclo";

  const anterior = a.cicloAnterior
    ? `- "${a.cicloAnterior.name}": ${a.cicloAnterior.kg.toFixed(1)} kg en ${a.cicloAnterior.semanasDeCosecha ?? "?"} semanas de cosecha` +
      `${a.cicloAnterior.diasAPrimeraCosecha !== null ? `; tardó ${a.cicloAnterior.diasAPrimeraCosecha} días en dar su primera caja` : ""}`
    : "- No hay ciclo anterior para comparar";

  const semanasAnt = new Map(a.curvaAnterior.map((s) => [s.semana, s.kg]));
  const curva = a.curva.length
    ? a.curva.slice(-10).map((s) => `- Semana ${s.semana + 1}: ${s.kg} kg${semanasAnt.has(s.semana) ? ` (ciclo anterior: ${semanasAnt.get(s.semana)} kg)` : ""}`).join("\n")
    : "- Sin semanas de cosecha todavía";

  const p = a.proyeccion;
  const proyeccion = p
    ? [
        p.ritmoReciente !== null ? `- Ritmo de las últimas semanas completas: ${p.ritmoReciente} kg/semana${p.tendencia ? `, tendencia ${p.tendencia}` : ""}` : null,
        p.porAforo ? `- Por aforo (hace ${p.porAforo.diasDesdeAforo} días): quedan ≈${p.porAforo.kgPendientes} kg, total ≈${p.porAforo.totalEstimado} kg` : null,
        p.porCicloAnterior ? `- Contra el ciclo anterior a la semana ${p.porCicloAnterior.semana}: ${p.porCicloAnterior.diferenciaPct >= 0 ? "+" : ""}${p.porCicloAnterior.diferenciaPct}%, total ≈${p.porCicloAnterior.totalEstimado} kg` : null,
        p.porMeta ? `- Por meta: ${p.porMeta.esperadoKg} kg esperados, avance ${p.porMeta.avancePct}%` : null,
        p.porRitmo ? `- Si se mantiene el ritmo ${p.porRitmo.semanasRestantes} semanas más: total ≈${p.porRitmo.totalEstimado} kg` : null,
        p.estimacion ? `- Estimación elegida: ≈${p.estimacion.totalKg} kg en el ciclo (faltan ≈${p.estimacion.faltanteKg} kg), por ${METODOS_DE_ESTIMACION[p.estimacion.metodo]}` : "- No hay datos suficientes para estimar",
      ].filter(Boolean).join("\n")
    : "- Sin ciclo, no hay proyección";

  const l = a.labores;
  const labores = [
    `- ${l.hechas} labores hechas en el ciclo, ${l.pendientes} planificadas`,
    Object.keys(l.porTipo).length ? `- Por tipo: ${Object.entries(l.porTipo).map(([t, n]) => `${ETIQUETAS_DE_LABOR[t] ?? t} ${n}`).join(", ")}` : null,
    `- Último riego: ${l.ultimoRiego ?? "sin registro"}; última fertilización: ${l.ultimaFertilizacion ?? "sin registro"}; última aplicación fitosanitaria: ${l.ultimaFitosanitaria ?? "sin registro"}; última poda: ${l.ultimaPoda ?? "sin registro"}`,
    l.insumos.length ? `- Insumos: ${l.insumos.map((i) => `${i.nombre}${i.total ? ` ${Math.round(i.total * 10) / 10} ${i.unidad}` : ""} (${i.veces} vez/ces)`).join("; ")}` : null,
  ].filter(Boolean).join("\n");

  const notas = a.notas.abiertas
    ? a.notas.recientes.map((n) => `- ${n.creada} [${n.severidad}] ${String(n.descripcion).slice(0, 160)}`).join("\n")
    : "- Ninguna abierta";

  return `INVERNADERO "${a.invernadero.name}" (código ${a.invernadero.code}). Hoy es ${hoy}.
Cultivo protegido: no tiene datos satelitales y el clima de afuera influye menos que en campo abierto.

FICHA
${ficha}

CICLO ACTUAL
${ciclo}

COSECHA DEL CICLO
${cosecha}

CICLO ANTERIOR
${anterior}

KILOS POR SEMANA DE COSECHA (la semana 1 es la de la primera caja)
${curva}

PROYECCIÓN CALCULADA
${proyeccion}

LABORES DEL CICLO
${labores}

NOTAS ABIERTAS (${a.notas.abiertas})
${notas}`;
}

/**
 * La perspectiva de cosecha redactada por la IA, a partir del mismo análisis
 * que ve la pantalla. Es a pedido: cuesta una consulta y no hace falta en
 * cada visita.
 */
export async function perspectivaConIA(parcelId: number, opciones?: { forzar?: boolean }) {
  const analisis = await analisisDeInvernadero(parcelId);
  const hoy = hoyMx();
  const clave = [
    parcelId, hoy, analisis.cosecha.kg, analisis.labores.hechas, analisis.notas.abiertas,
    analisis.ciclo?.id, analisis.ciclo?.aforo?.fecha, analisis.ficha.productiveTrees, analisis.ficha.targetKgPerPlant,
  ].join("|");

  const guardada = perspectivas.get(clave);
  if (guardada && !opciones?.forzar && Date.now() - guardada.at < PERSPECTIVA_TTL_MS) {
    return { texto: guardada.texto, modelo: guardada.modelo, enCache: true };
  }

  const { pedirADeepSeek, FORMATO_TEXTO } = await import("./deepseek");
  const prompt = `${describirParaIA(analisis, hoy)}

Escribe el análisis de este invernadero para el productor. Lo que tiene que cubrir:
1) Cómo va el ciclo: etapa, si la cosecha va adelantada o atrasada contra el ciclo anterior, la calidad y el rendimiento por planta.
2) Perspectiva de cosecha: cuánto se espera que falte y cuándo, diciendo de qué método sale y qué tan confiable es. Si los métodos no coinciden, explica por qué puede ser.
3) Qué atender en los próximos días: labores que tocan según lo último que se hizo, notas abiertas, y qué dato falta capturar para estimar mejor (por ejemplo, un conteo de frutos o el número de plantas en producción).

ESTRUCTURA (usa exactamente estos títulos, en este orden):
### Cómo va el ciclo
### Perspectiva de cosecha
### Qué atender

Extensión total: entre 10 y 16 renglones.

${FORMATO_TEXTO}`;

  const respuesta = await pedirADeepSeek({ etiqueta: "[IA Invernadero]", prompt });
  if (!respuesta.ok) throw new Error(respuesta.detalle);

  perspectivas.set(clave, { at: Date.now(), texto: respuesta.texto, modelo: respuesta.modelo });
  return { texto: respuesta.texto, modelo: respuesta.modelo, enCache: false };
}
