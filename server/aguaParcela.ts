/**
 * El agua de las parcelas, LEÍDA de lo guardado.
 *
 * Regla de este archivo, la misma de parcelTelemetry.ts: nunca llama al
 * satélite ni a Open-Meteo. Junta lo que ya está en la base —las pasadas de
 * Landsat, el clima con su ET0, las capturas de Sentinel-2 y la libreta— y se
 * lo pasa al cálculo (aguaCalculo.ts). Lo que sale es UN objeto por parcela,
 * el mismo para el tablero, para el análisis con IA y para el resumen semanal.
 *
 * SOLO CAMPO ABIERTO. Los invernaderos se quitan aquí, en la raíz, y de forma
 * estricta: si no se puede leer cuáles son, no se calcula el agua de nadie.
 * Es al revés que en el resto del sistema (donde una falla deja todo como
 * campo abierto) porque aquí equivocarse es calcular evapotranspiración bajo
 * un techo, con cifras que no significan nada.
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { leerPoligono } from "../shared/poligonos";
import { aguaDeParcela, DIAS_HISTORIA, type AguaDeParcela, type LecturaNdvi } from "./aguaCalculo";
import {
  CONFIANZA_EN_PALABRAS, ETIQUETA_DE_LECTURA, MOTIVO_SIN_ET_REAL, SIN_JUICIO_EN_PALABRAS,
  describirAguaParaIA, renglonDeAguaParaIA,
} from "./aguaTexto";
import { hoyMx, leerClima } from "./climaEt0";
import type { DiaDeClima } from "./et0Referencia";
import { createHash } from "node:crypto";
import { ZONA_GRADOS, centroDe, claveDePoligono, puntosDeAnillo, recuadro, zonaDe, type PasadaMedida, type Punto } from "./termico";

const TAG = "[Agua]";
const DIA = 86400000;

const filas = (res: any): any[] => (res?.[0] ?? res?.rows ?? []) as any[];
const num = (v: unknown): number | null => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const isoMenos = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T00:00:00Z") - dias * DIA).toISOString().slice(0, 10);

/** Una fecha de la base (DATE, DATETIME o texto) como 'AAAA-MM-DD' */
function aFecha(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    // Las columnas DATE llegan como medianoche local del servidor
    const p = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  const s = String(v).slice(0, 10);
  return s.length === 10 && s[4] === "-" && s[7] === "-" ? s : null;
}

/** Una parcela a campo abierto, activa y con polígono: a la que sí se le mide el agua */
export interface ParcelaDeCampo {
  id: number;
  nombre: string;
  poligono: Punto[];
  /**
   * La clave del contorno con que se mide; cambia si la parcela se redibuja, y
   * también si se dibuja o se quita un invernadero encima de ella
   */
  clave: string;
  zona: { clave: string; lat: number; lng: number };
  /** Los invernaderos dibujados dentro o pegados a esta parcela: sus pixeles no se miden */
  techos: Punto[][];
}

/** Los invernaderos con su polígono (vacío si no tiene), o null si no se pudo saber cuáles son */
async function leerInvernaderos(): Promise<Map<number, Punto[]> | null> {
  const drizzle = await getDb();
  if (!drizzle) return null;
  try {
    const res: any = await drizzle.execute(
      sql`SELECT g.parcelId AS parcelId, p.polygon AS polygon FROM greenhouses g LEFT JOIN parcels p ON p.id = g.parcelId`,
    );
    const out = new Map<number, Punto[]>();
    for (const f of filas(res)) {
      const geo = leerPoligono(f.polygon);
      out.set(Number(f.parcelId), geo ? puntosDeAnillo(geo.coordinates[0]) : []);
    }
    return out;
  } catch (e: any) {
    console.error(`${TAG} No se pudo leer cuáles son invernaderos; no se calcula el agua:`, e?.message);
    return null;
  }
}

/** Los `parcelId` que son invernadero, o null si no se pudo saber */
export async function invernaderosEstricto(): Promise<Set<number> | null> {
  const inv = await leerInvernaderos();
  return inv ? new Set(Array.from(inv.keys())) : null;
}

/** Un recuadro abierto unos metros por lado, para saber si un techo toca a la parcela */
function seTocan(a: Punto[], b: Punto[], holguraGrados = 0.001): boolean {
  const [ax0, ay0, ax1, ay1] = recuadro(a);
  const [bx0, by0, bx1, by1] = recuadro(b);
  return ax0 - holguraGrados <= bx1 && bx0 - holguraGrados <= ax1 && ay0 - holguraGrados <= by1 && by0 - holguraGrados <= ay1;
}

/** Las parcelas con un polígono absurdo ya avisadas, para no llenar el log cada hora */
const yaAvisadas = new Set<string>();

/**
 * Las parcelas a las que aplica la evapotranspiración: activas, con polígono
 * y que NO son invernadero. Null si no se pudo determinar (sin base, o sin
 * poder leer los invernaderos): quien llama no debe calcular nada.
 */
export async function parcelasDeCampoAbierto(): Promise<ParcelaDeCampo[] | null> {
  const drizzle = await getDb();
  if (!drizzle) return null;
  const invernaderos = await leerInvernaderos();
  if (!invernaderos) return null;
  const techosConPoligono = Array.from(invernaderos.values()).filter((t) => t.length >= 3);
  let todas: any[];
  try {
    const res: any = await drizzle.execute(sql`SELECT id, name, code, polygon FROM parcels WHERE isActive = 1 ORDER BY name ASC`);
    todas = filas(res);
  } catch (e: any) {
    console.error(`${TAG} No se pudieron leer las parcelas:`, e?.message);
    return null;
  }
  const out: ParcelaDeCampo[] = [];
  for (const p of todas) {
    const id = Number(p.id);
    if (invernaderos.has(id)) continue;
    const geo = leerPoligono(p.polygon);
    const poligono = geo ? puntosDeAnillo(geo.coordinates[0]) : [];
    if (poligono.length < 3) continue;
    // Un polígono de más de ~5 km por lado no es una parcela: es un vértice mal
    // capturado (por ejemplo un (0, 0) de un KML). Medirlo bloquearía el servidor
    // y dejaría sin agua a toda su zona, así que se deja fuera y se avisa una vez.
    const [x0, y0, x1, y1] = recuadro(poligono);
    if (x1 - x0 > ZONA_GRADOS || y1 - y0 > ZONA_GRADOS) {
      const aviso = `${id}|${claveDePoligono(poligono)}`;
      if (!yaAvisadas.has(aviso)) {
        yaAvisadas.add(aviso);
        console.warn(`${TAG} "${p.name || p.code || id}": el polígono mide más de ${ZONA_GRADOS}° por lado; revisa sus vértices. No se le mide el agua.`);
      }
      continue;
    }
    const techos = techosConPoligono.filter((t) => seTocan(poligono, t));
    const claveContorno = claveDePoligono(poligono);
    out.push({
      id,
      nombre: String(p.name || p.code || `Parcela ${id}`),
      poligono,
      clave: techos.length
        ? createHash("sha1").update([claveContorno, ...techos.map(claveDePoligono).sort()].join("|")).digest("hex").slice(0, 16)
        : claveContorno,
      zona: zonaDe(centroDe(poligono)),
      techos,
    });
  }
  return out;
}

/** La lista de ids para un IN (...) */
const lista = (ids: number[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);

/**
 * El agua de un grupo de parcelas a campo abierto, con cuatro consultas para
 * todas (no cuatro por parcela). `clima` se puede pasar ya leído.
 */
export async function leerAgua(parcelas: ParcelaDeCampo[], hoy: string = hoyMx(), clima?: DiaDeClima[]): Promise<Map<number, AguaDeParcela>> {
  const out = new Map<number, AguaDeParcela>();
  if (!parcelas.length) return out;
  const drizzle = await getDb();
  if (!drizzle) return out;
  const ids = parcelas.map((p) => p.id);
  const desde = isoMenos(hoy, DIAS_HISTORIA);

  const serie = clima ?? (await leerClima(isoMenos(hoy, DIAS_HISTORIA + 14), hoy));

  // Cada consulta en su propio intento: que falte una no deja sin agua a las demás
  const intentar = async (que: string, consulta: () => Promise<any>): Promise<any[]> => {
    try {
      return filas(await consulta());
    } catch (e: any) {
      console.warn(`${TAG} No se pudo leer ${que}: ${e?.message}`);
      return [];
    }
  };

  const [pasadas, capturas, labores, zonas] = await Promise.all([
    intentar("las pasadas de Landsat", () =>
      drizzle.execute(sql`
        SELECT parcelId, poligono, fecha, ok, etf, motivo, margenM
          FROM landsatPasadas
         WHERE parcelId IN (${lista(ids)}) AND (fecha >= ${desde} OR motivo = 'parcela_chica')
         ORDER BY fecha ASC
      `),
    ),
    intentar("las capturas de Sentinel-2", async () => {
      const desdeCapturas = isoMenos(hoy, 90);
      try {
        return await drizzle.execute(sql`
          SELECT parcelId, captureDate, ndviMean, clearPct, clearSource
            FROM parcelSatelliteHistory
           WHERE parcelId IN (${lista(ids)}) AND captureDate >= ${desdeCapturas}
           ORDER BY captureDate ASC
        `);
      } catch {
        // Sin la columna clearSource (la migración 0035 no ha corrido): como antes
        return await drizzle.execute(sql`
          SELECT parcelId, captureDate, ndviMean, clearPct
            FROM parcelSatelliteHistory
           WHERE parcelId IN (${lista(ids)}) AND captureDate >= ${desdeCapturas}
           ORDER BY captureDate ASC
        `);
      }
    }),
    intentar("las podas y riegos de la libreta", () =>
      drizzle.execute(sql`
        SELECT ap.parcelId AS parcelId, a.activityType AS tipo, a.activityDate AS fecha
          FROM fieldActivities a
          JOIN fieldActivityParcels ap ON ap.activityId = a.id
         WHERE ap.parcelId IN (${lista(ids)})
           AND a.activityType IN ('poda', 'riego')
           AND a.status IN ('completada', 'en_progreso')
           AND a.activityDate >= ${isoMenos(hoy, 180)}
      `),
    ),
    intentar("el estado de las zonas", () =>
      drizzle.execute(sql`
        SELECT z.zona, z.sinServicio, z.revisadoMs,
               (SELECT COUNT(*) FROM landsatEscenas e WHERE e.zona = z.zona AND e.fecha >= ${desde} AND e.fecha <= ${hoy}) AS escenas
          FROM landsatZonas z
      `),
    ),
  ]);

  const sinServicio = new Set(zonas.filter((z) => Number(z.sinServicio) === 1).map((z) => String(z.zona)));
  // Revisada y sin ninguna escena utilizable en dos meses: no hubo qué medir
  const sinEscenas = new Set(
    zonas.filter((z) => Number(z.revisadoMs) > 0 && z.escenas != null && Number(z.escenas) === 0).map((z) => String(z.zona)),
  );

  for (const p of parcelas) {
    const suyas = pasadas.filter((f) => Number(f.parcelId) === p.id && String(f.poligono) === p.clave);
    const medidas: PasadaMedida[] = suyas
      .filter((f) => f.motivo !== "parcela_chica")
      .map((f) => ({ fecha: String(f.fecha).slice(0, 10), ok: Number(f.ok) === 1, etf: num(f.etf), motivo: f.motivo ?? null }));
    const conMargen = suyas.filter((f) => f.margenM != null);
    const ndvi: LecturaNdvi[] = capturas
      .filter((f) => Number(f.parcelId) === p.id && num(f.ndviMean) != null)
      .map((f) => ({
        fecha: String(f.captureDate).slice(0, 10),
        ndvi: Number(f.ndviMean),
        despejadoPct: num(f.clearPct),
        deEscena: f.clearSource === "escena",
      }));
    const suLibreta = labores.filter((f) => Number(f.parcelId) === p.id);
    const fechasDe = (tipo: string) =>
      suLibreta.filter((f) => f.tipo === tipo).map((f) => aFecha(f.fecha)).filter((f): f is string => !!f && f <= hoy).sort();
    const riegos = fechasDe("riego");

    out.set(
      p.id,
      aguaDeParcela({
        hoy,
        clima: serie,
        termico: {
          pasadas: medidas,
          margenM: conMargen.length ? Number(conMargen[conMargen.length - 1].margenM) : null,
          chica: suyas.some((f) => f.motivo === "parcela_chica"),
          sinServicio: sinServicio.has(p.zona.clave),
          sinEscenas: sinEscenas.has(p.zona.clave),
        },
        ndvi,
        podas: fechasDe("poda"),
        ultimoRiego: riegos.length ? riegos[riegos.length - 1] : null,
      }),
    );
  }
  return out;
}

/* ─────────────────────────── para la pantalla ─────────────────────────── */

/** Los textos de una parcela, ya resueltos: la pantalla solo los pinta */
export interface TextosDeAgua {
  /** El veredicto contra la demanda; null si no se compara o no hay medición */
  etiqueta: string | null;
  /** Por qué hay cifra pero no se compara con la demanda */
  sinJuicio: string | null;
  /** Por qué no hay ET real */
  sinDato: string | null;
  confianza: string | null;
}

export function textosDeAgua(a: AguaDeParcela): TextosDeAgua {
  const mayuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (!a.real.ok) return { etiqueta: null, sinJuicio: null, sinDato: mayuscula(MOTIVO_SIN_ET_REAL[a.real.motivo]) + ".", confianza: null };
  return {
    etiqueta: a.real.lectura ? ETIQUETA_DE_LECTURA[a.real.lectura] : null,
    sinJuicio: !a.real.lectura && a.real.sinJuicioPor ? `No se compara con la demanda: ${SIN_JUICIO_EN_PALABRAS[a.real.sinJuicioPor]}.` : null,
    sinDato: null,
    confianza: a.real.confianza ? CONFIANZA_EN_PALABRAS[a.real.confianza] : null,
  };
}

export interface AguaDeTablero {
  parcelId: number;
  nombre: string;
  agua: AguaDeParcela;
  textos: TextosDeAgua;
}

/** El orden del tablero: primero lo que pide atención */
function prioridad(a: AguaDeParcela): number {
  if (!a.real.ok) return 4;
  if (a.real.lectura === "bajo") return 0;
  if (a.real.lectura === "alto") return 1;
  if (a.real.lectura === "acorde") return 2;
  return 3;
}

/**
 * El agua de todas las parcelas a campo abierto, para el tablero.
 * `disponible: false` cuando no se pudo determinar a quién aplica: la sección
 * no se dibuja, en vez de enseñar algo dudoso.
 */
export async function aguaDelTablero(): Promise<{
  disponible: boolean;
  hoy: string;
  parcelas: AguaDeTablero[];
  /** La semana de clima que sostiene las cifras; null si todavía no hay clima guardado */
  clima: { desde: string; hasta: string; et0: number } | null;
}> {
  const hoy = hoyMx();
  const parcelas = await parcelasDeCampoAbierto();
  if (!parcelas) return { disponible: false, hoy, parcelas: [], clima: null };
  const aguas = await leerAgua(parcelas, hoy);
  const lista: AguaDeTablero[] = parcelas
    .map((p) => ({ p, agua: aguas.get(p.id) }))
    .filter((x): x is { p: ParcelaDeCampo; agua: AguaDeParcela } => !!x.agua)
    .map(({ p, agua }) => ({ parcelId: p.id, nombre: p.nombre, agua, textos: textosDeAgua(agua) }))
    .sort((a, b) => prioridad(a.agua) - prioridad(b.agua) || a.nombre.localeCompare(b.nombre, "es"));
  const conDemanda = lista.find((x) => x.agua.demanda.ok)?.agua.demanda;
  return {
    disponible: true,
    hoy,
    parcelas: lista,
    clima: conDemanda && conDemanda.ok ? { desde: conDemanda.desde, hasta: conDemanda.hasta, et0: conDemanda.et0 } : null,
  };
}

export type AguaDeUnaParcela =
  | { aplica: true; parcelId: number; nombre: string; agua: AguaDeParcela; textos: TextosDeAgua }
  | { aplica: false; motivo: "invernadero" | "sin_poligono" | "no_disponible" };

/** El agua de UNA parcela. Un invernadero o una parcela sin polígono contestan que no aplica. */
export async function aguaDeUnaParcela(parcelId: number): Promise<AguaDeUnaParcela> {
  const invernaderos = await invernaderosEstricto();
  if (!invernaderos) return { aplica: false, motivo: "no_disponible" };
  if (invernaderos.has(parcelId)) return { aplica: false, motivo: "invernadero" };
  const parcelas = await parcelasDeCampoAbierto();
  if (!parcelas) return { aplica: false, motivo: "no_disponible" };
  const p = parcelas.find((x) => x.id === parcelId);
  if (!p) return { aplica: false, motivo: "sin_poligono" };
  const agua = (await leerAgua([p])).get(p.id);
  if (!agua) return { aplica: false, motivo: "no_disponible" };
  return { aplica: true, parcelId: p.id, nombre: p.nombre, agua, textos: textosDeAgua(agua) };
}

/* ─────────────────────────── para la IA ─────────────────────────── */

/**
 * El bloque de agua de una parcela para su análisis con IA, y el objeto del
 * que salió (para revisar después lo que escriba el modelo).
 *
 * Null cuando NO aplica (invernadero, sin polígono, inactiva): entonces el
 * prompt no lleva bloque de agua y la regla le dice al modelo que no hable de
 * evapotranspiración.
 */
export async function aguaParaIA(parcelId: number): Promise<{ texto: string; agua: AguaDeParcela } | null> {
  const r = await aguaDeUnaParcela(parcelId);
  if (!r.aplica) return null;
  return { texto: describirAguaParaIA(r.agua), agua: r.agua };
}

/**
 * Un renglón por parcela a campo abierto para el resumen semanal.
 * `ids` limita a las parcelas que el resumen ya decidió incluir.
 */
export async function aguaParaElSemanal(ids?: number[]): Promise<{ lineas: string[]; aguas: AguaDeParcela[]; sinMedicion: number }> {
  const vacio = { lineas: [], aguas: [], sinMedicion: 0 };
  const parcelas = await parcelasDeCampoAbierto();
  if (!parcelas) return vacio;
  const elegidas = ids ? parcelas.filter((p) => ids.includes(p.id)) : parcelas;
  if (!elegidas.length) return vacio;
  const aguas = await leerAgua(elegidas);
  const lineas: string[] = [];
  const usadas: AguaDeParcela[] = [];
  let sinMedicion = 0;
  // El mismo orden del tablero: si el resumen tiene que cortar, que corte lo que menos importa
  const orden = elegidas
    .filter((p) => aguas.has(p.id))
    .sort((x, y) => prioridad(aguas.get(x.id)!) - prioridad(aguas.get(y.id)!) || x.nombre.localeCompare(y.nombre, "es"));
  for (const p of orden) {
    const a = aguas.get(p.id);
    if (!a) continue;
    if (!a.real.ok) sinMedicion++;
    lineas.push(renglonDeAguaParaIA(p.nombre, a));
    usadas.push(a);
  }
  return { lineas, aguas: usadas, sinMedicion };
}

/**
 * La fecha de la última pasada de Landsat medida (despejada) de una parcela.
 * Es la "huella" que le dice al análisis con IA que hay agua nueva que leer.
 */
export async function ultimaPasadaDeLandsat(parcelId: number): Promise<string | null> {
  const drizzle = await getDb();
  if (!drizzle) return null;
  try {
    const res: any = await drizzle.execute(sql`SELECT MAX(fecha) AS ultima FROM landsatPasadas WHERE parcelId = ${parcelId} AND ok = 1`);
    return filas(res)[0]?.ultima ?? null;
  } catch {
    return null;
  }
}

