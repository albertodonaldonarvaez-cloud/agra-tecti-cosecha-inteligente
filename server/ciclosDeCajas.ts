/**
 * El ciclo de cada caja, siempre por su fecha.
 *
 * El folio de las etiquetas vuelve a empezar en cada ciclo, así que el mismo
 * `01-000001` existe en la cosecha pasada y en la nueva. Lo único que las
 * separa es la fecha: el día de la caja cae dentro de un ciclo o de otro.
 *
 * `boxes.cycleId` es la copia guardada de esa respuesta, y es lo que usa todo
 * lo que compara códigos (duplicados, auto-resolución, báscula). Antes solo se
 * llenaba al desplegar, y solo en las cajas que no tenían nada. Con eso:
 *
 *   · las cajas de Kobo entraban sin ciclo y se quedaban así hasta el siguiente
 *     despliegue, revueltas con las cajas viejas que no caen en ningún ciclo;
 *   · al abrir un ciclo nuevo, las cajas de sus primeros días seguían
 *     apuntando al ciclo anterior, que hasta ese momento estaba abierto.
 *
 * En los dos casos el `01-000001` del ciclo nuevo chocaba con el de otra
 * cosecha: salía como duplicado, y la auto-resolución que corre después de
 * cada sincronización le pegaba un "1" al final.
 *
 * Aquí se pone al día con la misma regla que usan la pantalla de cajas y sus
 * filtros (rangosDeCiclo / cicloDeFecha), cada vez que algo puede moverla:
 * al entrar cajas, al crear, editar o borrar un ciclo, y al arrancar.
 */
import { sql, type SQL } from "drizzle-orm";
import { getCiclosDeCajas, getDb } from "./db";
import type { RangoCiclo } from "../shared/ciclos";

/**
 * El ciclo de una caja como expresión de MySQL.
 *
 * Los rangos ya vienen resueltos y en el orden de `getCiclosDeCajas`, así que
 * el primer WHEN que coincide es el mismo ciclo que devolvería `cicloDeFecha`.
 * El día sale de DATE(submissionTime), igual que en el listado de cajas.
 */
export function expresionDeCiclo(rangos: RangoCiclo[]): SQL {
  const validos = rangos.filter((r) => r.hasta >= r.desde); // un rango vacío no se queda con nada
  if (validos.length === 0) return sql`NULL`;
  const casos = validos.map(
    (r) => sql`WHEN DATE(submissionTime) BETWEEN ${r.desde} AND ${r.hasta} THEN ${r.id}`,
  );
  return sql`(CASE ${sql.join(casos, sql` `)} ELSE NULL END)`;
}

function filasAfectadas(resultado: unknown): number {
  const cabecera = Array.isArray(resultado) ? resultado[0] : resultado;
  return Number((cabecera as any)?.affectedRows ?? 0);
}

function filas<T>(resultado: unknown): T[] {
  const r = resultado as any;
  return (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r) as T[];
}

/**
 * Pone `boxes.cycleId` de acuerdo con la fecha de cada caja. Devuelve cuántas
 * cambiaron.
 *
 * Las cajas de la báscula se quedan como están: ahí el ciclo se puede escoger
 * a propósito (en el cambio de ciclo hay quien termina la cosecha vieja con
 * etiquetas del ciclo anterior) y su etiqueta ya lo amarra.
 *
 * `updatedAt = updatedAt` evita que MySQL marque como "editadas" miles de cajas
 * por una cuenta interna.
 */
export async function sincronizarCiclosDeCajas(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  const caso = expresionDeCiclo(await getCiclosDeCajas());
  const resultado = await db.execute(sql`
    UPDATE boxes
    SET cycleId = ${caso}, updatedAt = updatedAt
    WHERE (origin IS NULL OR origin <> 'bascula')
      AND NOT (cycleId <=> ${caso})
  `);
  return filasAfectadas(resultado);
}

// ─────────────────── códigos que se renombraron de más ───────────────────

/**
 * El código que tenía la caja antes de que la auto-resolución le pegara un
 * número al final, o null si el cambio no tiene esa forma.
 *
 * La auto-resolución renombra `07-000123` a `07-0001231` (o `…2`, `…3`) y no
 * marca la caja como editada a mano; las ediciones a mano sí la marcan. Solo
 * se reconoce exactamente esa forma para no tocar nunca un código que alguien
 * escribió.
 */
export function codigoAntesDelRenombre(actual: string, original: string | null): string | null {
  if (!original || actual === original) return null;
  if (!actual.startsWith(original)) return null;
  return /^\d{1,2}$/.test(actual.slice(original.length)) ? original : null;
}

export interface CajaRenombrada {
  id: number;
  boxCode: string;
  originalBoxCode: string | null;
  cycleId: number | null;
}

export interface CajaConCodigo {
  id: number;
  boxCode: string;
  cycleId: number | null;
}

export interface Devolucion {
  id: number;
  de: string;
  a: string;
}

const clave = (cycleId: number | null, codigo: string) => `${cycleId ?? "sin"}|${codigo}`;

/**
 * Qué cajas pueden recuperar su código: las que la auto-resolución renombró y
 * cuyo código original está libre DENTRO DE SU CICLO.
 *
 * `candidatas` va de la más vieja a la más nueva: si dos se renombraron desde
 * el mismo código en el mismo ciclo, la primera lo recupera y la segunda se
 * queda renombrada, porque ahí sí es un duplicado de verdad.
 */
export function planearDevoluciones(
  candidatas: CajaRenombrada[],
  ocupadas: CajaConCodigo[],
): Devolucion[] {
  const tomadas = new Set(ocupadas.map((o) => clave(o.cycleId, o.boxCode)));
  const plan: Devolucion[] = [];
  for (const c of candidatas) {
    const original = codigoAntesDelRenombre(c.boxCode, c.originalBoxCode);
    if (!original) continue;
    const suya = clave(c.cycleId, original);
    if (tomadas.has(suya)) continue;
    tomadas.add(suya);
    plan.push({ id: c.id, de: c.boxCode, a: original });
  }
  return plan;
}

/**
 * Le regresa su código a las cajas que se renombraron solo porque otro ciclo
 * tenía el mismo número. Es la etiqueta que trae pegada la caja física, y con
 * el folio reiniciándose por ciclo ya no estorba a nadie.
 */
export async function devolverCodigosRenombradosDeMas(): Promise<Devolucion[]> {
  const db = await getDb();
  if (!db) return [];

  const candidatas = filas<CajaRenombrada>(
    await db.execute(sql`
      SELECT id, boxCode, originalBoxCode, cycleId
      FROM boxes
      WHERE archived = 0
        AND manuallyEdited = 0
        AND originalBoxCode IS NOT NULL
        AND boxCode <> originalBoxCode
      ORDER BY submissionTime ASC, id ASC
    `),
  ).map((c) => ({ ...c, id: Number(c.id), cycleId: c.cycleId === null ? null : Number(c.cycleId) }));

  const originales = Array.from(
    new Set(
      candidatas
        .map((c) => codigoAntesDelRenombre(c.boxCode, c.originalBoxCode))
        .filter((c): c is string => !!c),
    ),
  );
  if (originales.length === 0) return [];

  const ocupadas: CajaConCodigo[] = [];
  const TANDA = 500;
  for (let i = 0; i < originales.length; i += TANDA) {
    const tanda = originales.slice(i, i + TANDA);
    for (const f of filas<CajaConCodigo>(
      await db.execute(sql`
        SELECT id, boxCode, cycleId FROM boxes
        WHERE archived = 0 AND boxCode IN (${sql.join(tanda.map((c) => sql`${c}`), sql`, `)})
      `),
    )) {
      ocupadas.push({ id: Number(f.id), boxCode: f.boxCode, cycleId: f.cycleId === null ? null : Number(f.cycleId) });
    }
  }

  const hechas: Devolucion[] = [];
  for (const d of planearDevoluciones(candidatas, ocupadas)) {
    // Se vuelve a pedir que siga igual: si alguien la editó en este momento,
    // manda lo que hizo esa persona.
    const resultado = await db.execute(sql`
      UPDATE boxes SET boxCode = ${d.a}, updatedAt = NOW()
      WHERE id = ${d.id} AND boxCode = ${d.de} AND manuallyEdited = 0
    `);
    if (filasAfectadas(resultado) > 0) hechas.push(d);
  }
  return hechas;
}

/**
 * Las dos cosas juntas, para el arranque y para antes de buscar duplicados.
 * Nunca truena: si algo falla, lo dice en el log y lo demás sigue.
 */
export async function ponerAlDiaCiclosDeCajas(motivo: string): Promise<{ cambiadas: number; devueltas: Devolucion[] }> {
  let cambiadas = 0;
  let devueltas: Devolucion[] = [];
  try {
    cambiadas = await sincronizarCiclosDeCajas();
    devueltas = await devolverCodigosRenombradosDeMas();
    if (cambiadas > 0 || devueltas.length > 0) {
      console.log(
        `[CiclosDeCajas] (${motivo}) ${cambiadas} caja(s) cambiaron de ciclo por su fecha; ` +
          `${devueltas.length} recuperaron su código`,
      );
      for (const d of devueltas.slice(0, 50)) console.log(`  - ${d.de} -> ${d.a}`);
    }
  } catch (err: any) {
    console.error(`[CiclosDeCajas] (${motivo}) No se pudo poner al día:`, err?.message ?? err);
  }
  return { cambiadas, devueltas };
}
