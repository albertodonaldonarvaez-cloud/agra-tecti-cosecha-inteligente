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

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "./db";
import * as db from "./db";
import { greenhouseCycles, greenhouses, parcels } from "../drizzle/schema";
import {
  cicloQueQuedaAtras,
  diaAnterior,
  rangosDeCiclo,
  revisarFechasDeCiclo,
  ventanaDeFinDeCosecha,
} from "../shared/ciclos";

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
