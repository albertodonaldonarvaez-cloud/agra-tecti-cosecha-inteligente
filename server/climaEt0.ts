/**
 * EL CLIMA DEL AGUA: la serie diaria de la huerta con la ET0 de referencia,
 * guardada en la base.
 *
 * La pantalla de Clima pide a Open-Meteo solo temperaturas y pronóstico. Para
 * el agua hace falta más: la ET0 de cada día, la lluvia, y lo que permite
 * llevar esa ET0 a condiciones de referencia (punto de rocío, radiación y
 * viento medio; ver et0Referencia.ts). Esa serie se pide UNA vez y se guarda
 * en `climaDiario`: el tablero y la IA leen de la base y abrir una pantalla
 * nunca le pega a Open-Meteo.
 *
 * Fuente única: el ARCHIVO de Open-Meteo (ERA5), de [desde, hoy − 2]. El
 * pronóstico con días hacia atrás solo entra de respaldo cuando el archivo no
 * contesta, marcado como tal, y nunca pisa un día que ya vino del archivo.
 * Ningún día futuro entra a la serie.
 *
 * Un solo punto para toda la huerta (el de Ajustes → Ubicación; si no hay, el
 * centro de las parcelas): la celda del reanálisis mide varios kilómetros y es
 * la misma para todas.
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { ajustarSerie, type DiaDeClima, type LugarDeClima } from "./et0Referencia";

const TAG = "[Clima ET0]";
const DIA = 86400000;

const URL_ARCHIVO = "https://archive-api.open-meteo.com/v1/archive";
const URL_PRONOSTICO = "https://api.open-meteo.com/v1/forecast";
/** Las variables diarias: las del clima de siempre más las que pide el ajuste de la ET0 */
const CAMPOS = [
  "temperature_2m_max",
  "temperature_2m_min",
  "precipitation_sum",
  "et0_fao_evapotranspiration",
  "relative_humidity_2m_mean",
  "wind_speed_10m_max",
  "shortwave_radiation_sum",
  "dew_point_2m_mean",
  "wind_speed_10m_mean",
].join(",");

/** El archivo llega con uno o dos días de retraso: la serie termina antier */
export const DIAS_DE_RETRASO = 2;
/** La primera vez se traen cuatro meses: alcanza para la gráfica y para la semana de cualquier pasada */
export const DIAS_INICIALES = 120;
/** En cada vuelta se vuelven a pedir los últimos días: el reanálisis reciente todavía se corrige */
const DIAS_A_REFRESCAR = 8;
/** No se le pregunta a Open-Meteo más seguido que esto */
const REVISAR_CADA_MS = 6 * 3600 * 1000;
const REINTENTAR_TRAS_FALLA_MS = 30 * 60 * 1000;
const ESPERA_MS = 25000;

export function hoyMx(ahora: number = Date.now()): string {
  return new Date(ahora).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
}

const isoMenos = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T00:00:00Z") - dias * DIA).toISOString().slice(0, 10);
const num = (v: unknown): number | null => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const filas = (res: any): any[] => (res?.[0] ?? res?.rows ?? []) as any[];

/* ─────────────────────────── Open-Meteo ─────────────────────────── */

type Respuesta = { ok: true; datos: any } | { ok: false; motivo: string };

/**
 * Una petición con paciencia: hasta `intentos`, 25 s cada uno, y sin insistir
 * cuando el servicio dice que la petición está mal (un 400 no se arregla solo).
 */
async function pedir(url: string, intentos: number): Promise<Respuesta> {
  let motivo = "sin respuesta";
  for (let i = 0; i < intentos; i++) {
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), ESPERA_MS);
    try {
      const res = await fetch(url, { signal: control.signal });
      if (res.ok) return { ok: true, datos: await res.json() };
      motivo = `HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 180)}`;
      if (res.status < 500 && res.status !== 429) break;
    } catch (e: any) {
      motivo = e?.name === "AbortError" ? `no respondió en ${ESPERA_MS / 1000} s` : String(e?.message || e);
    } finally {
      clearTimeout(reloj);
    }
    if (i < intentos - 1) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  return { ok: false, motivo };
}

/** La respuesta de Open-Meteo → días de clima. Un día sin máxima no existe (el archivo aún no lo publica). */
export function aSerie(datos: any, desde: string, hasta: string): DiaDeClima[] {
  const d = datos?.daily;
  if (!d || !Array.isArray(d.time)) return [];
  const out: DiaDeClima[] = [];
  for (let i = 0; i < d.time.length; i++) {
    const date = String(d.time[i]).slice(0, 10);
    if (date < desde || date > hasta) continue;
    const tempMax = num(d.temperature_2m_max?.[i]);
    if (tempMax == null) continue;
    out.push({
      date,
      tempMax,
      tempMin: num(d.temperature_2m_min?.[i]),
      // Un hueco de lluvia se queda como hueco: nunca se convierte en "no llovió"
      precip: num(d.precipitation_sum?.[i]),
      et0: num(d.et0_fao_evapotranspiration?.[i]),
      humedad: num(d.relative_humidity_2m_mean?.[i]),
      vientoMax: num(d.wind_speed_10m_max?.[i]),
      radiacion: num(d.shortwave_radiation_sum?.[i]),
      rocio: num(d.dew_point_2m_mean?.[i]),
      vientoMedio: num(d.wind_speed_10m_mean?.[i]),
    });
  }
  return out;
}

export type SerieDeClima =
  | { ok: true; dias: DiaDeClima[]; lugar: LugarDeClima; fuente: "archivo" | "pronostico"; ajustados: number; factorMedio: number | null }
  | { ok: false; motivo: string };

/**
 * La serie diaria de [desde, hasta] con la ET0 ya llevada a referencia.
 * La latitud y la elevación del ajuste son las de la CELDA que contestó
 * Open-Meteo (vienen en la raíz de la respuesta), no las del punto pedido.
 */
export async function pedirSerieDeClima(lat: number, lng: number, desde: string, hasta: string, zona = "America/Mexico_City"): Promise<SerieDeClima> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { ok: false, motivo: "la ubicación de la huerta no es válida" };
  if (desde > hasta) return { ok: false, motivo: "rango de fechas vacío" };
  const base = { latitude: lat.toFixed(4), longitude: lng.toFixed(4), daily: CAMPOS, timezone: zona };

  let fuente: "archivo" | "pronostico" = "archivo";
  let r = await pedir(`${URL_ARCHIVO}?${new URLSearchParams({ ...base, start_date: desde, end_date: hasta })}`, 3);
  if (!r.ok) {
    console.warn(`${TAG} El archivo no contestó (${r.motivo}); se usa el pronóstico de respaldo`);
    const pedidos = Math.ceil((Date.parse(hasta) - Date.parse(desde)) / DIA) + 1 + DIAS_DE_RETRASO;
    const pasado = String(Math.min(92, Math.max(1, pedidos)));
    r = await pedir(`${URL_PRONOSTICO}?${new URLSearchParams({ ...base, past_days: pasado, forecast_days: "1" })}`, 2);
    fuente = "pronostico";
  }
  if (!r.ok) return { ok: false, motivo: r.motivo };

  const dias = aSerie(r.datos, desde, hasta);
  const lugar: LugarDeClima = { lat: num(r.datos?.latitude) ?? lat, elev: num(r.datos?.elevation) ?? 0 };
  const ajuste = ajustarSerie(dias, lugar);
  return { ok: true, dias, lugar, fuente, ajustados: ajuste.ajustados, factorMedio: ajuste.factorMedio };
}

/* ─────────────────────────── el punto de la huerta ─────────────────────────── */

export interface PuntoDeClima {
  clave: string;
  lat: number;
  lng: number;
  zona: string;
}

/**
 * El punto del clima: el de Ajustes → Ubicación. Si no está configurado, el
 * centro de las parcelas a campo abierto que se le pase.
 */
export async function puntoDeClima(respaldo?: { lat: number; lng: number } | null): Promise<PuntoDeClima | null> {
  let lat: number | null = null;
  let lng: number | null = null;
  let zona = "America/Mexico_City";
  try {
    const { getLocationConfig } = await import("./db_extended");
    const cfg = await getLocationConfig();
    if (cfg) {
      lat = num(cfg.latitude);
      lng = num(cfg.longitude);
      if (cfg.timezone) zona = cfg.timezone;
    }
  } catch {
    /* sin ubicación configurada */
  }
  if ((lat == null || lng == null) && respaldo) {
    lat = respaldo.lat;
    lng = respaldo.lng;
  }
  if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { clave: `${lat.toFixed(2)},${lng.toFixed(2)}`, lat, lng, zona };
}

/* ─────────────────────────── guardar y leer ─────────────────────────── */

export interface ResultadoDeClima {
  estado: "actualizado" | "al-dia" | "sin-ubicacion" | "error";
  dias: number;
  fuente?: "archivo" | "pronostico";
  detalle?: string;
}

/** Cuándo se revisó cada punto: si se cambia la ubicación en Ajustes, el punto nuevo se pide de inmediato */
const ultimaRevisionMs = new Map<string, number>();
let ultimoResultado: (ResultadoDeClima & { cuando: number }) | null = null;

export function estadoDelClima() {
  return ultimoResultado;
}

/**
 * Trae lo que falte de la serie y lo guarda. Barato: una sola petición, y solo
 * si pasaron 6 horas desde la última (o si se fuerza).
 */
export async function sincronizarClima(opts: { force?: boolean; ahora?: number; respaldo?: { lat: number; lng: number } | null } = {}): Promise<ResultadoDeClima> {
  const ahora = opts.ahora ?? Date.now();
  const terminar = (r: ResultadoDeClima) => {
    ultimoResultado = { ...r, cuando: ahora };
    return r;
  };
  const drizzle = await getDb();
  if (!drizzle) return terminar({ estado: "error", dias: 0, detalle: "base de datos no disponible" });
  const punto = await puntoDeClima(opts.respaldo);
  if (!punto) return terminar({ estado: "sin-ubicacion", dias: 0, detalle: "configura la ubicación de la huerta en Ajustes" });

  const hoy = hoyMx(ahora);
  const hasta = isoMenos(hoy, DIAS_DE_RETRASO);
  let ultimaDelArchivo: string | null = null;
  try {
    const res: any = await drizzle.execute(
      sql`SELECT MAX(fecha) AS ultima FROM climaDiario WHERE punto = ${punto.clave} AND fuente = 'archivo'`,
    );
    ultimaDelArchivo = filas(res)[0]?.ultima ?? null;
  } catch (e: any) {
    return terminar({ estado: "error", dias: 0, detalle: `no se pudo leer climaDiario: ${e?.message}` });
  }

  if (!opts.force && ahora - (ultimaRevisionMs.get(punto.clave) ?? 0) < REVISAR_CADA_MS) {
    return { estado: "al-dia", dias: 0 };
  }
  ultimaRevisionMs.set(punto.clave, ahora);

  const inicio = isoMenos(hoy, DIAS_INICIALES);
  const desde = ultimaDelArchivo ? (isoMenos(ultimaDelArchivo, DIAS_A_REFRESCAR) > inicio ? isoMenos(ultimaDelArchivo, DIAS_A_REFRESCAR) : inicio) : inicio;
  const serie = await pedirSerieDeClima(punto.lat, punto.lng, desde, hasta, punto.zona);
  if (!serie.ok) {
    console.warn(`${TAG} Sin clima nuevo: ${serie.motivo}`);
    // Tras una falla se vuelve a intentar en media hora, no en seis
    ultimaRevisionMs.set(punto.clave, ahora - REVISAR_CADA_MS + REINTENTAR_TRAS_FALLA_MS);
    return terminar({ estado: "error", dias: 0, detalle: serie.motivo });
  }

  let dias = serie.dias;
  try {
    if (serie.fuente === "pronostico" && dias.length) {
      // El respaldo nunca pisa un día que ya vino del archivo
      const res: any = await drizzle.execute(
        sql`SELECT fecha FROM climaDiario WHERE punto = ${punto.clave} AND fuente = 'archivo' AND fecha >= ${desde}`,
      );
      const delArchivo = new Set(filas(res).map((f) => String(f.fecha)));
      dias = dias.filter((d) => !delArchivo.has(d.date));
    }
    for (const d of dias) {
      await drizzle.execute(sql`
        INSERT INTO climaDiario
          (punto, fecha, tempMax, tempMin, precip, et0, et0Om, et0Factor, humedad, rocio, vientoMedio, vientoMax, radiacion, fuente, celdaLat, elevacion)
        VALUES
          (${punto.clave}, ${d.date}, ${d.tempMax}, ${d.tempMin}, ${d.precip}, ${d.et0}, ${d.et0Om ?? null}, ${d.et0Factor ?? null},
           ${d.humedad ?? null}, ${d.rocio ?? null}, ${d.vientoMedio ?? null}, ${d.vientoMax ?? null}, ${d.radiacion ?? null},
           ${serie.fuente}, ${serie.lugar.lat}, ${serie.lugar.elev ?? null})
        ON DUPLICATE KEY UPDATE
          tempMax = VALUES(tempMax), tempMin = VALUES(tempMin), precip = VALUES(precip), et0 = VALUES(et0), et0Om = VALUES(et0Om),
          et0Factor = VALUES(et0Factor), humedad = VALUES(humedad), rocio = VALUES(rocio), vientoMedio = VALUES(vientoMedio),
          vientoMax = VALUES(vientoMax), radiacion = VALUES(radiacion), fuente = VALUES(fuente), celdaLat = VALUES(celdaLat),
          elevacion = VALUES(elevacion)
      `);
    }
  } catch (e: any) {
    return terminar({ estado: "error", dias: 0, detalle: `no se pudo guardar el clima: ${e?.message}` });
  }

  console.log(
    `${TAG} ${dias.length} día(s) guardados del ${desde} al ${hasta} (${serie.fuente}); ` +
      `ET0 ajustada en ${serie.ajustados}, factor medio ${serie.factorMedio ?? "n/d"}`,
  );
  return terminar({ estado: "actualizado", dias: dias.length, fuente: serie.fuente });
}

/**
 * La serie guardada de [desde, hasta], de la más vieja a la más nueva. La
 * `et0` es la de referencia. Nunca llama a Open-Meteo.
 */
export async function leerClima(desde: string, hasta: string, punto?: PuntoDeClima | null): Promise<DiaDeClima[]> {
  const drizzle = await getDb();
  if (!drizzle) return [];
  // Un punto null dado a propósito quiere decir "no hay de dónde leer"
  if (punto === null) return [];
  let clave: string | null = punto ? punto.clave : (await puntoDeClima())?.clave ?? null;
  try {
    if (!clave) {
      // Sin ubicación en Ajustes el clima se guardó con el centro de las parcelas
      // (así lo pide correrAguaSync): se lee ese mismo punto, el del día más reciente
      const guardado: any = await drizzle.execute(sql`SELECT punto FROM climaDiario ORDER BY fecha DESC LIMIT 1`);
      const p = filas(guardado)[0]?.punto;
      clave = p ? String(p) : null;
    }
    if (!clave) return [];
    const res: any = await drizzle.execute(sql`
      SELECT fecha, tempMax, tempMin, precip, et0, et0Om, et0Factor, humedad, rocio, vientoMedio, vientoMax, radiacion
        FROM climaDiario
       WHERE punto = ${clave} AND fecha >= ${desde} AND fecha <= ${hasta}
       ORDER BY fecha ASC
    `);
    return filas(res).map((f) => ({
      date: String(f.fecha).slice(0, 10),
      tempMax: num(f.tempMax),
      tempMin: num(f.tempMin),
      precip: num(f.precip),
      et0: num(f.et0),
      et0Om: num(f.et0Om),
      et0Factor: num(f.et0Factor),
      humedad: num(f.humedad),
      rocio: num(f.rocio),
      vientoMedio: num(f.vientoMedio),
      vientoMax: num(f.vientoMax),
      radiacion: num(f.radiacion),
    }));
  } catch (e: any) {
    console.warn(`${TAG} No se pudo leer el clima guardado: ${e?.message}`);
    return [];
  }
}
