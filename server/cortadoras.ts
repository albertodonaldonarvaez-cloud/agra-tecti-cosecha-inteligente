// ============================================================
// Nombres de cortadoras por ciclo
//
// La regla (nombre del ciclo, o el general si el ciclo no tiene) vive en
// shared/cortadoras.ts. Aquí se cargan los datos, se guardan los nombres y
// se averigua a qué ciclos pertenecen las cajas de cada cortadora en un
// periodo, para los reportes que agrupan por número.
// ============================================================

import { and, eq, sql } from "drizzle-orm";
import { getAllHarvesters, getCiclosDeCajas, getDb } from "./db";
import { harvesterCycleNames } from "../drizzle/schema";
import { crearNombrador, type DatosDeNombres, type Nombrador } from "../shared/cortadoras";
import { cicloDeFecha } from "../shared/ciclos";

/**
 * Los nombres capturados por ciclo.
 *
 * Si la tabla todavía no existe (la migración no corrió) contesta vacío: todo
 * cae al nombre general, que es exactamente como funcionaba antes.
 */
export async function nombresPorCiclo(): Promise<DatosDeNombres["porCiclo"]> {
  const drizzle = await getDb();
  if (!drizzle) return [];
  try {
    return await drizzle
      .select({ cycleId: harvesterCycleNames.cycleId, harvesterNumber: harvesterCycleNames.harvesterNumber, name: harvesterCycleNames.name })
      .from(harvesterCycleNames);
  } catch (e: any) {
    console.error("[Cortadoras] No se pudo leer harvesterCycleNames:", e?.message);
    return [];
  }
}

/** El nombrador con todo cargado, y cómo saber el ciclo de un día */
export async function cargarNombrador(): Promise<{ nombrador: Nombrador; cicloDeDia: (dia: string) => number | null }> {
  const [globales, porCiclo, rangos] = await Promise.all([getAllHarvesters(), nombresPorCiclo(), getCiclosDeCajas()]);
  return {
    nombrador: crearNombrador({ globales, porCiclo }),
    cicloDeDia: (dia: string) => cicloDeFecha(dia, rangos),
  };
}

/** "YYYY-MM-DD" con las partes locales, el mismo criterio que DATE() en SQL */
export function diaLocal(valor: Date | string): string {
  const d = new Date(valor);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * En qué ciclos tuvo cajas cada cortadora dentro de un periodo.
 *
 * Los reportes agrupan por número; si el periodo cruza dos ciclos, el mismo
 * número pudo ser dos personas, y el nombre tiene que decirlo.
 */
export async function ciclosPorCortadora(desde?: string, hasta?: string): Promise<Map<number, Set<number | null>>> {
  const resultado = new Map<number, Set<number | null>>();
  const drizzle = await getDb();
  if (!drizzle) return resultado;
  const { cicloDeDia } = await cargarNombrador();

  const filtro = sql`${desde ? sql` AND DATE(submissionTime) >= ${desde}` : sql``}${hasta ? sql` AND DATE(submissionTime) <= ${hasta}` : sql``}`;
  const filas: any = await drizzle.execute(sql`
    SELECT harvesterId, DATE_FORMAT(submissionTime, '%Y-%m-%d') AS dia
      FROM boxes
     WHERE archived = 0 ${filtro}
     GROUP BY harvesterId, dia
  `);
  for (const f of ((filas?.[0] ?? []) as any[])) {
    const numero = Number(f.harvesterId);
    const ciclos = resultado.get(numero) ?? new Set<number | null>();
    ciclos.add(cicloDeDia(String(f.dia)));
    resultado.set(numero, ciclos);
  }
  return resultado;
}

/** Guarda el nombre de una cortadora en un ciclo; en blanco lo quita */
export async function guardarNombreEnCiclo(cycleId: number, numero: number, nombre: string) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  const limpio = nombre.trim();
  if (!limpio) {
    await drizzle
      .delete(harvesterCycleNames)
      .where(and(eq(harvesterCycleNames.cycleId, cycleId), eq(harvesterCycleNames.harvesterNumber, numero)));
    return { success: true, quitado: true };
  }
  await drizzle
    .insert(harvesterCycleNames)
    .values({ cycleId, harvesterNumber: numero, name: limpio })
    .onDuplicateKeyUpdate({ set: { name: limpio } });
  return { success: true, quitado: false };
}

/**
 * Copia los nombres de un ciclo a otro, para arrancar la temporada nueva
 * sin capturarlos todos: casi siempre solo cambian unos cuantos números.
 * No pisa los que el ciclo destino ya tenga.
 */
export async function copiarNombres(desdeCicloId: number, haciaCicloId: number) {
  const drizzle = await getDb();
  if (!drizzle) throw new Error("Base de datos no disponible");
  if (desdeCicloId === haciaCicloId) return { copiados: 0 };

  const todos = await nombresPorCiclo();
  const yaTiene = new Set(todos.filter((n) => n.cycleId === haciaCicloId).map((n) => n.harvesterNumber));
  const aCopiar = todos.filter((n) => n.cycleId === desdeCicloId && !yaTiene.has(n.harvesterNumber));

  // El ciclo origen pudo no tener nombres propios y vivir del general: en ese
  // caso lo que se copia es el general, que es lo que se veía en ese ciclo
  if (aCopiar.length === 0 && !todos.some((n) => n.cycleId === desdeCicloId)) {
    for (const h of await getAllHarvesters()) {
      if (h.customName?.trim() && !yaTiene.has(h.number)) {
        aCopiar.push({ cycleId: desdeCicloId, harvesterNumber: h.number, name: h.customName.trim() });
      }
    }
  }

  for (const n of aCopiar) {
    await drizzle
      .insert(harvesterCycleNames)
      .values({ cycleId: haciaCicloId, harvesterNumber: n.harvesterNumber, name: n.name })
      .onDuplicateKeyUpdate({ set: { name: sql`name` } });
  }
  return { copiados: aCopiar.length };
}

/** Cuántas cajas tiene cada número en un ciclo: ayuda a ver qué números se usaron */
export async function usoEnCiclo(cycleId: number): Promise<Record<number, number>> {
  const drizzle = await getDb();
  if (!drizzle) return {};
  const rango = (await getCiclosDeCajas()).find((r) => r.id === cycleId);
  if (!rango || rango.hasta < rango.desde) return {};
  const filas: any = await drizzle.execute(sql`
    SELECT harvesterId, COUNT(*) AS cajas
      FROM boxes
     WHERE archived = 0
       AND DATE(submissionTime) >= ${rango.desde}
       AND DATE(submissionTime) <= ${rango.hasta}
     GROUP BY harvesterId
  `);
  const uso: Record<number, number> = {};
  for (const f of ((filas?.[0] ?? []) as any[])) uso[Number(f.harvesterId)] = Number(f.cajas);
  return uso;
}
