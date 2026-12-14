/**
 * Pruebas del clima del agua (climaEt0.ts): la serie diaria de Open-Meteo con
 * la ET0 llevada a referencia, guardada en climaDiario.
 *
 * Lo que se cuida:
 *  1. Se pide al ARCHIVO, una vez cada 6 horas como mucho, y se guarda: leer
 *     el clima nunca le pega a Open-Meteo.
 *  2. La ET0 que se guarda ya va ajustada a referencia, con la de Open-Meteo y
 *     su factor al lado, y el ajuste usa la celda que contestó, no el punto
 *     pedido.
 *  3. El pronóstico solo entra de respaldo, marcado, sin días futuros y sin
 *     pisar un día que ya vino del archivo.
 *  4. Un hueco de lluvia se queda como hueco: nunca se convierte en "no llovió".
 *
 * Open-Meteo es falso (fetch simulado, sin red) y la base contesta por
 * subcadena del SQL, como en parcelTelemetry.test. El módulo guarda estado en
 * variables suyas (cuándo revisó por última vez), así que cada prueba lo carga
 * de nuevo.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { aReferencia, type DiaDeClima } from "./et0Referencia";

/* ─────────────────────────── la base falsa ─────────────────────────── */

interface Sentencia {
  sql: string;
  params: any[];
}

const dialecto = new MySqlDialect();

/**
 * Responde con la PRIMERA entrada cuyo texto aparezca en el SQL. Las tres
 * lecturas de climaDiario se distinguen por cómo empiezan.
 */
let respuestas: { match: string; rows: any[] | ((s: Sentencia) => any[]) }[] = [];
/** TODO lo que se ejecutó, con su texto y sus parámetros */
let ejecutadas: Sentencia[] = [];
/** Subcadenas de las sentencias que deben fallar */
let fallan: string[] = [];
let sinBase = false;

const ULTIMA_DEL_ARCHIVO = "SELECT MAX(fecha) AS ultima FROM climaDiario";
const DIAS_DEL_ARCHIVO = "SELECT fecha FROM climaDiario";
const GUARDAR = "INSERT INTO climaDiario";
const LEER = "SELECT fecha, tempMax";
/** La consulta de respaldo de leerClima cuando no hay ubicación en Ajustes */
const PUNTO_GUARDADO = "SELECT punto FROM climaDiario";

const baseFalsa = {
  execute: async (q: any) => {
    const { sql, params } = dialecto.sqlToQuery(q);
    const s: Sentencia = { sql: sql.replace(/\s+/g, " ").trim(), params };
    ejecutadas.push(s);
    const falla = fallan.find((m) => s.sql.includes(m));
    if (falla) throw new Error(`falla simulada (${falla})`);
    const r = respuestas.find((x) => s.sql.includes(x.match));
    const rows = !r ? [] : typeof r.rows === "function" ? r.rows(s) : r.rows;
    return [rows, []];
  },
};

vi.mock("./db", () => ({ getDb: async () => (sinBase ? null : baseFalsa) }));

/** Lo que hay en Ajustes → Ubicación (locationConfig): latitud y longitud son TEXTO */
let ubicacion: { locationName?: string; latitude: unknown; longitude: unknown; timezone?: string | null } | null = null;
let fallaLaUbicacion = false;

vi.mock("./db_extended", () => ({
  getLocationConfig: async () => {
    if (fallaLaUbicacion) throw new Error("Table 'cosecha.locationConfig' doesn't exist");
    return ubicacion;
  },
}));

/* ─────────────────────────── Open-Meteo falso ─────────────────────────── */

const HOST_ARCHIVO = "archive-api.open-meteo.com";
const HOST_PRONOSTICO = "api.open-meteo.com";

/** Las nueve variables diarias: las del clima de siempre más las del ajuste de la ET0 */
const NUEVE_VARIABLES = [
  "temperature_2m_max",
  "temperature_2m_min",
  "precipitation_sum",
  "et0_fao_evapotranspiration",
  "relative_humidity_2m_mean",
  "wind_speed_10m_max",
  "shortwave_radiation_sum",
  "dew_point_2m_mean",
  "wind_speed_10m_mean",
];

type Contestacion = { status: number; cuerpo?: unknown } | Error;
/** Lo que contesta cada servicio, en orden; la última contestación se repite */
let archivo: Contestacion[] = [];
let pronostico: Contestacion[] = [];
let peticiones: URL[] = [];

const alArchivo = () => peticiones.filter((u) => u.hostname === HOST_ARCHIVO);
const alPronostico = () => peticiones.filter((u) => u.hostname === HOST_PRONOSTICO);
const parametros = (u: URL) => Object.fromEntries(u.searchParams);

function montarFetch() {
  vi.stubGlobal("fetch", async (url: any) => {
    const u = new URL(String(url));
    peticiones.push(u);
    const cola = u.hostname === HOST_ARCHIVO ? archivo : u.hostname === HOST_PRONOSTICO ? pronostico : null;
    if (!cola) throw new Error(`petición a un servidor que no es Open-Meteo: ${u.hostname}`);
    const c = cola.length > 1 ? cola.shift() : cola[0];
    if (!c) throw new Error(`no se esperaba ninguna petición a ${u.hostname}`);
    if (c instanceof Error) throw c;
    const texto = typeof c.cuerpo === "string" ? c.cuerpo : JSON.stringify(c.cuerpo ?? {});
    return new Response(texto, { status: c.status, headers: { "Content-Type": "application/json" } });
  });
}

/** Un día como lo trae Open-Meteo */
interface DiaCrudo {
  fecha: string;
  max: number | null;
  min: number | null;
  lluvia: number | null;
  et0: number | null;
  humedad: number | null;
  vientoMax: number | null;
  radiacion: number | null;
  rocio: number | null;
  vientoMedio: number | null;
}

/** Un día de secas: la mínima queda 12 °C arriba del rocío, así que la ET0 se ajusta */
const seco = (fecha: string): DiaCrudo => ({ fecha, max: 34, min: 16, lluvia: 0, et0: 6.5, humedad: 35, vientoMax: 22, radiacion: 24, rocio: 4, vientoMedio: 8 });
/** Un día de lluvias: el aire ya es de referencia y la ET0 no cambia */
const humedo = (fecha: string): DiaCrudo => ({ fecha, max: 29, min: 18, lluvia: 12.4, et0: 4.2, humedad: 82, vientoMax: 15, radiacion: 18, rocio: 17.5, vientoMedio: 6 });
/** Un día que el archivo todavía no publica: viene la fecha y todo en null */
const sinPublicar = (fecha: string): DiaCrudo => ({
  fecha, max: null, min: null, lluvia: null, et0: null, humedad: null, vientoMax: null, radiacion: null, rocio: null, vientoMedio: null,
});

/** La celda del reanálisis que contesta: NO es el punto pedido */
const CELDA = { latitude: 18.75, longitude: -99.25, elevation: 1300 };

function deOpenMeteo(dias: DiaCrudo[], celda: { latitude?: number; longitude?: number; elevation?: number } = CELDA) {
  return {
    ...celda,
    timezone: "America/Mexico_City",
    daily: {
      time: dias.map((d) => d.fecha),
      temperature_2m_max: dias.map((d) => d.max),
      temperature_2m_min: dias.map((d) => d.min),
      precipitation_sum: dias.map((d) => d.lluvia),
      et0_fao_evapotranspiration: dias.map((d) => d.et0),
      relative_humidity_2m_mean: dias.map((d) => d.humedad),
      wind_speed_10m_max: dias.map((d) => d.vientoMax),
      shortwave_radiation_sum: dias.map((d) => d.radiacion),
      dew_point_2m_mean: dias.map((d) => d.rocio),
      wind_speed_10m_mean: dias.map((d) => d.vientoMedio),
    },
  };
}

/** El día tal como debe salir de aSerie, antes del ajuste */
const sinAjustar = (d: DiaCrudo): DiaDeClima => ({
  date: d.fecha, tempMax: d.max, tempMin: d.min, precip: d.lluvia, et0: d.et0, humedad: d.humedad, vientoMax: d.vientoMax,
  radiacion: d.radiacion, rocio: d.rocio, vientoMedio: d.vientoMedio,
});

/** El día ya ajustado a referencia en `lugar`: la ET0 de Open-Meteo por su factor */
function ajustado(d: DiaCrudo, lugar: { lat: number; elev: number }): DiaDeClima {
  const crudo = sinAjustar(d);
  const a = aReferencia(crudo, lugar)!;
  return { ...crudo, et0Om: d.et0, et0Factor: a.factor, et0: Number((d.et0! * a.factor).toFixed(2)) };
}

/** Los días de `desde` a `hasta`, los dos incluidos */
function fechas(desde: string, hasta: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(desde + "T00:00:00Z"); t <= Date.parse(hasta + "T00:00:00Z"); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/* ─────────────────────────── ayudas ─────────────────────────── */

/** Mediodía en la huerta del 20 de agosto: hoy es 2026-08-20 y el archivo llega hasta antier */
const AHORA = Date.parse("2026-08-20T18:00:00Z");
const HOY = "2026-08-20";
const ANTIER = "2026-08-18";
const HACE_120_DIAS = "2026-04-22";
const HORA = 3600 * 1000;
const MINUTO = 60 * 1000;

const HUERTA = { locationName: "Santa Rosa Treinta", latitude: "18.7031", longitude: "-99.2034", timezone: "America/Mexico_City" };
const PUNTO = "18.70,-99.20";

/** El módulo recién cargado: sin memoria de la última revisión */
const cargar = () => import("./climaEt0");

/** { columna: valor } de un INSERT INTO t (a, b) VALUES (?, ?) */
function filaDeInsert(s: Sentencia): Record<string, any> {
  const columnas = /\(([^)]+)\)\s*VALUES/i.exec(s.sql)![1].split(",").map((c) => c.trim());
  if (columnas.length !== s.params.length) {
    throw new Error(`INSERT con ${columnas.length} columnas y ${s.params.length} valores: ${s.sql}`);
  }
  return Object.fromEntries(columnas.map((c, i) => [c, s.params[i]]));
}

const guardados = () => ejecutadas.filter((s) => s.sql.startsWith(GUARDAR)).map(filaDeInsert);

/** Lo que tiene guardado climaDiario, para lo que pregunta sincronizarClima */
function prepararBase(o: { ultimaDelArchivo?: string | null; delArchivo?: string[] } = {}) {
  respuestas = [
    { match: ULTIMA_DEL_ARCHIVO, rows: [{ ultima: o.ultimaDelArchivo ?? null }] },
    { match: DIAS_DEL_ARCHIVO, rows: (o.delArchivo ?? []).map((fecha) => ({ fecha })) },
  ];
}

beforeEach(() => {
  vi.resetModules();
  respuestas = [];
  ejecutadas = [];
  fallan = [];
  sinBase = false;
  ubicacion = null;
  fallaLaUbicacion = false;
  archivo = [];
  pronostico = [];
  peticiones = [];
  montarFetch();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ─────────────────────────── las pruebas ─────────────────────────── */

describe("hoyMx", () => {
  it("es el día de la huerta, no el de UTC: por la tarde en México UTC ya va en mañana", async () => {
    const { hoyMx } = await cargar();
    expect(hoyMx(AHORA)).toBe(HOY);
    // Las 21:00 del 20 en México son las 03:00 del 21 en UTC
    expect(hoyMx(Date.parse("2026-08-21T03:00:00Z"))).toBe("2026-08-20");
    expect(hoyMx(Date.parse("2026-08-21T06:00:00Z"))).toBe("2026-08-21");
  });
});

describe("aSerie", () => {
  it("mapea las nueve variables, recorta a [desde, hasta] y descarta los días sin máxima", async () => {
    const { aSerie } = await cargar();
    const datos = deOpenMeteo([
      seco("2026-08-09"), // antes de 'desde'
      { fecha: "2026-08-10", max: 31.2, min: 17.8, lluvia: 3.4, et0: 5.51, humedad: 55, vientoMax: 18.3, radiacion: 22.4, rocio: 12.1, vientoMedio: 7.9 },
      humedo("2026-08-11"),
      sinPublicar("2026-08-12"), // el archivo aún no lo publica: no existe
      seco("2026-08-13"), // después de 'hasta'
    ]);

    const serie = aSerie(datos, "2026-08-10", "2026-08-12");

    expect(serie).toEqual([
      // Cada variable de Open-Meteo en su campo, sin cruzarse
      { date: "2026-08-10", tempMax: 31.2, tempMin: 17.8, precip: 3.4, et0: 5.51, humedad: 55, vientoMax: 18.3, radiacion: 22.4, rocio: 12.1, vientoMedio: 7.9 },
      { date: "2026-08-11", tempMax: 29, tempMin: 18, precip: 12.4, et0: 4.2, humedad: 82, vientoMax: 15, radiacion: 18, rocio: 17.5, vientoMedio: 6 },
    ]);
  });

  it("un hueco de lluvia queda en null, no en 0; y un 0 de verdad sigue siendo 0", async () => {
    const { aSerie } = await cargar();
    const datos = deOpenMeteo([
      { ...seco("2026-08-10"), lluvia: null, et0: null, rocio: null },
      { ...seco("2026-08-11"), lluvia: 0 },
    ]);
    // Open-Meteo a veces manda cadenas vacías donde no hay dato
    (datos.daily.wind_speed_10m_mean as any[])[0] = "";

    const serie = aSerie(datos, "2026-08-10", "2026-08-11");

    expect(serie).toHaveLength(2);
    expect(serie[0].precip).toBeNull();
    expect(serie[0].et0).toBeNull();
    expect(serie[0].rocio).toBeNull();
    expect(serie[0].vientoMedio).toBeNull();
    // El día existe aunque le falten datos: tiene máxima
    expect(serie[0].tempMax).toBe(34);
    expect(serie[1].precip).toBe(0);
  });

  it("una respuesta sin serie diaria da una lista vacía, sin reventar", async () => {
    const { aSerie } = await cargar();
    expect(aSerie(null, "2026-08-10", "2026-08-12")).toEqual([]);
    expect(aSerie({}, "2026-08-10", "2026-08-12")).toEqual([]);
    expect(aSerie({ daily: { time: "no es una lista" } }, "2026-08-10", "2026-08-12")).toEqual([]);
    // Con las fechas pero sin las columnas: ningún día tiene máxima
    expect(aSerie({ daily: { time: ["2026-08-10"] } }, "2026-08-10", "2026-08-12")).toEqual([]);
  });
});

describe("pedirSerieDeClima", () => {
  it("pide al ARCHIVO las nueve variables diarias con la zona horaria, en el rango pedido", async () => {
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco("2026-04-08"), seco("2026-04-09"), seco("2026-04-10")]) }];

    const r = await pedirSerieDeClima(18.70312, -99.20338, "2026-04-08", "2026-04-10", "America/Monterrey");

    expect(r.ok).toBe(true);
    expect(peticiones).toHaveLength(1);
    const u = peticiones[0];
    expect(u.origin + u.pathname).toBe("https://archive-api.open-meteo.com/v1/archive");
    const p = parametros(u);
    expect(Object.keys(p).sort()).toEqual(["daily", "end_date", "latitude", "longitude", "start_date", "timezone"]);
    expect(p.daily.split(",").sort()).toEqual(NUEVE_VARIABLES.slice().sort());
    expect(p).toMatchObject({ latitude: "18.7031", longitude: "-99.2034", timezone: "America/Monterrey", start_date: "2026-04-08", end_date: "2026-04-10" });
  });

  it("sin zona horaria usa la de la Ciudad de México", async () => {
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco("2026-04-08")]) }];

    await pedirSerieDeClima(18.7, -99.2, "2026-04-08", "2026-04-08");

    expect(parametros(peticiones[0]).timezone).toBe("America/Mexico_City");
  });

  it("devuelve la ET0 ya ajustada, con et0Om y et0Factor, usando la latitud y la elevación de la CELDA que contestó", async () => {
    const { pedirSerieDeClima } = await cargar();
    // La celda queda lejos y alta respecto al punto pedido, para que se note cuál se usó
    const celda = { latitude: 24.5, longitude: -99.25, elevation: 2400 };
    const lugar = { lat: 24.5, elev: 2400 };
    const dias = [seco("2026-04-08"), humedo("2026-04-09"), seco("2026-04-10")];
    archivo = [{ status: 200, cuerpo: deOpenMeteo(dias, celda) }];

    const r = await pedirSerieDeClima(18.7031, -99.2034, "2026-04-08", "2026-04-10");

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fuente).toBe("archivo");
    expect(r.lugar).toEqual(lugar);
    expect(r.dias).toEqual(dias.map((d) => ajustado(d, lugar)));

    // Día de secas: la ET0 baja, y la de Open-Meteo se conserva
    const [primero, segundo, tercero] = r.dias;
    expect(primero.et0Om).toBe(6.5);
    expect(primero.et0Factor).toBeGreaterThanOrEqual(0.75);
    expect(primero.et0Factor).toBeLessThan(1);
    expect(primero.et0).toBeLessThan(6.5);
    expect(primero.et0).toBe(Number((6.5 * primero.et0Factor!).toFixed(2)));
    // Día de lluvias: no cambia nada, pero queda evaluado (factor 1)
    expect(segundo).toMatchObject({ et0: 4.2, et0Om: 4.2, et0Factor: 1 });
    expect(r.ajustados).toBe(2);
    // El factor medio es el de los tres días evaluados (el de secas cambia un poco con el día del año)
    expect(tercero.et0Factor).toBeLessThan(1);
    expect(r.factorMedio).toBe(Number(((primero.et0Factor! + 1 + tercero.et0Factor!) / 3).toFixed(3)));

    // Con el punto PEDIDO (18.70° y sin elevación) el factor habría sido otro
    expect(aReferencia(sinAjustar(dias[0]), { lat: 18.7031, elev: 0 })!.factor).not.toBe(primero.et0Factor);
  });

  it("si la respuesta no trae la celda, el ajuste usa la latitud pedida y elevación 0", async () => {
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco("2026-04-08")], {}) }];

    const r = await pedirSerieDeClima(18.7031, -99.2034, "2026-04-08", "2026-04-08");

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lugar).toEqual({ lat: 18.7031, elev: 0 });
    expect(r.dias).toEqual([ajustado(seco("2026-04-08"), { lat: 18.7031, elev: 0 })]);
  });

  it("un día sin los datos del ajuste se queda con su ET0 y sin factor", async () => {
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([{ ...seco("2026-04-08"), radiacion: null }]) }];

    const r = await pedirSerieDeClima(18.7, -99.2, "2026-04-08", "2026-04-08");

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dias[0].et0).toBe(6.5);
    expect(r.dias[0].et0Om).toBeUndefined();
    expect(r.dias[0].et0Factor).toBeUndefined();
    expect(r.ajustados).toBe(0);
    expect(r.factorMedio).toBeNull();
  });

  it("si el archivo falla cae al pronóstico con past_days, marcado como tal y sin días después de 'hasta'", async () => {
    const { pedirSerieDeClima } = await cargar();
    // Un 400: el servicio dice que la petición está mal
    archivo = [{ status: 400, cuerpo: { error: true, reason: "Parameter 'end_date' is out of allowed range" } }];
    // El pronóstico trae hasta hoy (20) y mañana
    pronostico = [{ status: 200, cuerpo: deOpenMeteo(fechas("2026-08-09", "2026-08-21").map(seco)) }];

    const r = await pedirSerieDeClima(18.7031, -99.2034, "2026-08-10", ANTIER);

    // Un 400 no se arregla solo: no se reintenta
    expect(alArchivo()).toHaveLength(1);
    expect(alPronostico()).toHaveLength(1);
    const u = alPronostico()[0];
    expect(u.origin + u.pathname).toBe("https://api.open-meteo.com/v1/forecast");
    const p = parametros(u);
    // 9 días pedidos + los 2 de retraso del archivo
    expect(p).toMatchObject({ latitude: "18.7031", longitude: "-99.2034", timezone: "America/Mexico_City", past_days: "11", forecast_days: "1" });
    expect(p.daily.split(",").sort()).toEqual(NUEVE_VARIABLES.slice().sort());
    expect(p.start_date).toBeUndefined();
    expect(p.end_date).toBeUndefined();

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fuente).toBe("pronostico");
    // Ni hoy, ni mañana, ni ayer: nada después de 'hasta' ni antes de 'desde'
    expect(r.dias.map((d) => d.date)).toEqual(fechas("2026-08-10", ANTIER));
    // El respaldo también sale ajustado a referencia
    expect(r.dias[0]).toEqual(ajustado(seco("2026-08-10"), { lat: CELDA.latitude, elev: CELDA.elevation }));
  });

  it("el respaldo nunca pide más de 92 días hacia atrás", async () => {
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 400, cuerpo: { error: true } }];
    pronostico = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];

    await pedirSerieDeClima(18.7, -99.2, HACE_120_DIAS, ANTIER);

    expect(parametros(alPronostico()[0]).past_days).toBe("92");
  });

  it("un 500 del archivo SÍ se reintenta (tres veces) antes de caer al pronóstico", async () => {
    vi.useFakeTimers();
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 500, cuerpo: "Internal Server Error" }];
    pronostico = [{ status: 200, cuerpo: deOpenMeteo([seco("2026-08-17"), seco(ANTIER)]) }];

    const pendiente = pedirSerieDeClima(18.7, -99.2, "2026-08-17", ANTIER);
    await vi.advanceTimersByTimeAsync(20000);
    const r = await pendiente;

    expect(alArchivo()).toHaveLength(3);
    expect(alPronostico()).toHaveLength(1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fuente).toBe("pronostico");
  });

  it("si el archivo se recupera al reintentar, se queda con el archivo y no toca el pronóstico", async () => {
    vi.useFakeTimers();
    const { pedirSerieDeClima } = await cargar();
    archivo = [
      { status: 500, cuerpo: "Internal Server Error" },
      { status: 429, cuerpo: "Too Many Requests" }, // el límite de peticiones también se reintenta
      { status: 200, cuerpo: deOpenMeteo([seco("2026-08-17"), seco(ANTIER)]) },
    ];

    const pendiente = pedirSerieDeClima(18.7, -99.2, "2026-08-17", ANTIER);
    await vi.advanceTimersByTimeAsync(20000);
    const r = await pendiente;

    expect(alArchivo()).toHaveLength(3);
    expect(alPronostico()).toHaveLength(0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fuente).toBe("archivo");
    expect(r.dias).toHaveLength(2);
  });

  it("una caída de la red también se reintenta", async () => {
    vi.useFakeTimers();
    const { pedirSerieDeClima } = await cargar();
    archivo = [new Error("fetch failed"), { status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];

    const pendiente = pedirSerieDeClima(18.7, -99.2, ANTIER, ANTIER);
    await vi.advanceTimersByTimeAsync(20000);
    const r = await pendiente;

    expect(alArchivo()).toHaveLength(2);
    expect(alPronostico()).toHaveLength(0);
    expect(r.ok && r.fuente).toBe("archivo");
  });

  it("si tampoco contesta el pronóstico devuelve ok:false con el motivo, sin lanzar", async () => {
    vi.useFakeTimers();
    const { pedirSerieDeClima } = await cargar();
    archivo = [{ status: 400, cuerpo: { error: true, reason: "rango inválido" } }];
    pronostico = [{ status: 503, cuerpo: "Service Unavailable" }];

    const pendiente = pedirSerieDeClima(18.7, -99.2, "2026-08-17", ANTIER);
    await vi.advanceTimersByTimeAsync(20000);
    const r = await pendiente;

    expect(alArchivo()).toHaveLength(1);
    // El respaldo se intenta dos veces
    expect(alPronostico()).toHaveLength(2);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.motivo).toContain("HTTP 503");
  });

  it("coordenadas inválidas → ok:false sin pedir nada", async () => {
    const { pedirSerieDeClima } = await cargar();

    for (const [lat, lng] of [[NaN, -99.2], [18.7, NaN], [Infinity, -99.2], [Number("no es número"), -99.2]]) {
      const r = await pedirSerieDeClima(lat, lng, "2026-08-10", ANTIER);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.motivo).toMatch(/ubicación/);
    }
    expect(peticiones).toEqual([]);
  });

  it("un rango de fechas vacío tampoco pide nada", async () => {
    const { pedirSerieDeClima } = await cargar();

    const r = await pedirSerieDeClima(18.7, -99.2, "2026-08-19", ANTIER);

    expect(r).toEqual({ ok: false, motivo: "rango de fechas vacío" });
    expect(peticiones).toEqual([]);
  });
});

describe("puntoDeClima", () => {
  it("usa la ubicación de Ajustes, cuya latitud y longitud vienen como TEXTO", async () => {
    const { puntoDeClima } = await cargar();
    ubicacion = { ...HUERTA, timezone: "America/Monterrey" };

    const p = await puntoDeClima({ lat: 20, lng: -100 });

    // Números de verdad, y el respaldo no se usa habiendo ubicación
    expect(p).toEqual({ clave: PUNTO, lat: 18.7031, lng: -99.2034, zona: "America/Monterrey" });
  });

  it("sin zona horaria guardada usa la de la Ciudad de México", async () => {
    const { puntoDeClima } = await cargar();
    ubicacion = { latitude: "18.693", longitude: "-99.182", timezone: null };

    expect(await puntoDeClima()).toEqual({ clave: "18.69,-99.18", lat: 18.693, lng: -99.182, zona: "America/Mexico_City" });
  });

  it("cae al respaldo si no hay ubicación, si está vacía o si no se puede leer", async () => {
    const { puntoDeClima } = await cargar();
    const respaldo = { lat: 18.704, lng: -99.203 };
    const esperado = { clave: "18.70,-99.20", lat: 18.704, lng: -99.203, zona: "America/Mexico_City" };

    ubicacion = null;
    expect(await puntoDeClima(respaldo)).toEqual(esperado);

    ubicacion = { latitude: "", longitude: "", timezone: "America/Mexico_City" };
    expect(await puntoDeClima(respaldo)).toEqual(esperado);

    ubicacion = { latitude: "dieciocho", longitude: "-99.2" };
    expect(await puntoDeClima(respaldo)).toEqual(esperado);

    ubicacion = HUERTA;
    fallaLaUbicacion = true;
    expect(await puntoDeClima(respaldo)).toEqual(esperado);
  });

  it("null si nada sirve: ni ubicación ni respaldo, o coordenadas fuera del planeta", async () => {
    const { puntoDeClima } = await cargar();

    ubicacion = null;
    expect(await puntoDeClima()).toBeNull();
    expect(await puntoDeClima(null)).toBeNull();

    fallaLaUbicacion = true;
    expect(await puntoDeClima()).toBeNull();
    fallaLaUbicacion = false;

    ubicacion = { latitude: "95", longitude: "-99.2" };
    expect(await puntoDeClima()).toBeNull();
    ubicacion = { latitude: "18.7", longitude: "-199.2" };
    expect(await puntoDeClima()).toBeNull();
    ubicacion = null;
    expect(await puntoDeClima({ lat: 18.7, lng: 181 })).toBeNull();
  });
});

describe("sincronizarClima", () => {
  it("la primera vez pide 120 días al archivo y guarda cada día con INSERT … ON DUPLICATE KEY", async () => {
    const { sincronizarClima, estadoDelClima } = await cargar();
    ubicacion = HUERTA;
    prepararBase();
    const dias = [seco("2026-08-16"), { ...humedo("2026-08-17"), lluvia: null }, seco(ANTIER), sinPublicar("2026-08-19")];
    archivo = [{ status: 200, cuerpo: deOpenMeteo(dias) }];

    const r = await sincronizarClima({ ahora: AHORA });

    expect(r).toEqual({ estado: "actualizado", dias: 3, fuente: "archivo" });
    expect(estadoDelClima()).toEqual({ estado: "actualizado", dias: 3, fuente: "archivo", cuando: AHORA });

    // Una sola petición, al archivo: de hace 120 días a antier, en el punto de Ajustes
    expect(peticiones).toHaveLength(1);
    expect(alArchivo()).toHaveLength(1);
    expect(parametros(peticiones[0])).toMatchObject({
      latitude: "18.7031", longitude: "-99.2034", timezone: "America/Mexico_City", start_date: HACE_120_DIAS, end_date: ANTIER,
    });

    // Antes de pedir se pregunta hasta dónde llega lo guardado del archivo en ese punto
    const pregunta = ejecutadas.find((s) => s.sql.includes(ULTIMA_DEL_ARCHIVO))!;
    expect(pregunta.sql).toContain("fuente = 'archivo'");
    expect(pregunta.params).toEqual([PUNTO]);

    // Un INSERT por día, que se pueda repetir sin duplicar
    const sentencias = ejecutadas.filter((s) => s.sql.startsWith(GUARDAR));
    expect(sentencias).toHaveLength(3);
    for (const s of sentencias) expect(s.sql).toContain("ON DUPLICATE KEY UPDATE");

    const lugar = { lat: CELDA.latitude, elev: CELDA.elevation };
    const filas = guardados();
    expect(filas.map((f) => f.fecha)).toEqual(["2026-08-16", "2026-08-17", ANTIER]);
    // Se guardan la ET0 de referencia, la de Open-Meteo y el factor, con la celda que contestó
    const esperado = ajustado(seco("2026-08-16"), lugar);
    expect(filas[0]).toEqual({
      punto: PUNTO, fecha: "2026-08-16", tempMax: 34, tempMin: 16, precip: 0, et0: esperado.et0, et0Om: 6.5, et0Factor: esperado.et0Factor,
      humedad: 35, rocio: 4, vientoMedio: 8, vientoMax: 22, radiacion: 24, fuente: "archivo", celdaLat: 18.75, elevacion: 1300,
    });
    expect(filas[0].et0).toBeLessThan(6.5);
    // El hueco de lluvia se guarda como hueco (NULL), no como cero
    expect(filas[1]).toMatchObject({ fecha: "2026-08-17", precip: null, et0: 4.2, et0Om: 4.2, et0Factor: 1 });
  });

  it("con clima ya guardado solo vuelve a pedir los últimos días", async () => {
    const { sincronizarClima } = await cargar();
    ubicacion = HUERTA;
    prepararBase({ ultimaDelArchivo: "2026-08-15" });
    archivo = [{ status: 200, cuerpo: deOpenMeteo(fechas("2026-08-07", ANTIER).map(seco)) }];

    const r = await sincronizarClima({ ahora: AHORA });

    // Ocho días antes de lo último guardado: el reanálisis reciente todavía se corrige
    expect(parametros(peticiones[0])).toMatchObject({ start_date: "2026-08-07", end_date: ANTIER });
    expect(r).toEqual({ estado: "actualizado", dias: 12, fuente: "archivo" });
  });

  it("no vuelve a pedir dentro de las 6 horas; con force sí, y pasadas las 6 horas también", async () => {
    const { sincronizarClima } = await cargar();
    ubicacion = HUERTA;
    prepararBase();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];

    expect((await sincronizarClima({ ahora: AHORA })).estado).toBe("actualizado");
    expect(peticiones).toHaveLength(1);
    expect(guardados()).toHaveLength(1);

    // Una hora después, sin forzar: no se le pregunta nada a Open-Meteo
    const enEspera = await sincronizarClima({ ahora: AHORA + HORA });
    expect(enEspera).toEqual({ estado: "al-dia", dias: 0 });
    expect(peticiones).toHaveLength(1);
    expect(guardados()).toHaveLength(1);

    // A mano (force) sí se pide
    const forzada = await sincronizarClima({ ahora: AHORA + HORA, force: true });
    expect(forzada.estado).toBe("actualizado");
    expect(peticiones).toHaveLength(2);

    // Las 6 horas cuentan desde la última vez que se pidió
    expect((await sincronizarClima({ ahora: AHORA + 6 * HORA })).estado).toBe("al-dia");
    expect(peticiones).toHaveLength(2);
    expect((await sincronizarClima({ ahora: AHORA + 7 * HORA + MINUTO })).estado).toBe("actualizado");
    expect(peticiones).toHaveLength(3);
  });

  it("con el respaldo del pronóstico NO pisa los días que ya vinieron del archivo", async () => {
    const { sincronizarClima } = await cargar();
    ubicacion = HUERTA;
    // El archivo ya dejó guardados el 15 y el 16
    prepararBase({ ultimaDelArchivo: "2026-08-16", delArchivo: ["2026-08-15", "2026-08-16"] });
    archivo = [{ status: 400, cuerpo: { error: true, reason: "fuera de rango" } }];
    pronostico = [{ status: 200, cuerpo: deOpenMeteo(fechas("2026-08-14", "2026-08-21").map(seco)) }];

    const r = await sincronizarClima({ ahora: AHORA });

    expect(alArchivo()).toHaveLength(1);
    expect(alPronostico()).toHaveLength(1);
    expect(r).toEqual({ estado: "actualizado", dias: 3, fuente: "pronostico" });

    // Se preguntó qué días del rango ya son del archivo
    const pregunta = ejecutadas.find((s) => s.sql.includes(DIAS_DEL_ARCHIVO))!;
    expect(pregunta.sql).toContain("fuente = 'archivo'");
    expect(pregunta.params).toEqual([PUNTO, "2026-08-08"]);

    // Solo entran los días que faltaban, marcados como pronóstico; ni el 15 ni
    // el 16 (del archivo), ni ayer, hoy o mañana (fuera de la serie)
    const filas = guardados();
    expect(filas.map((f) => f.fecha)).toEqual(["2026-08-14", "2026-08-17", ANTIER]);
    expect(filas.every((f) => f.fuente === "pronostico")).toBe(true);
  });

  it("del archivo sí se vuelven a guardar los días ya guardados (se corrigen), sin preguntar cuáles hay", async () => {
    const { sincronizarClima } = await cargar();
    ubicacion = HUERTA;
    prepararBase({ ultimaDelArchivo: "2026-08-16", delArchivo: ["2026-08-15", "2026-08-16"] });
    archivo = [{ status: 200, cuerpo: deOpenMeteo(fechas("2026-08-14", ANTIER).map(seco)) }];

    const r = await sincronizarClima({ ahora: AHORA });

    expect(r).toEqual({ estado: "actualizado", dias: 5, fuente: "archivo" });
    expect(guardados().map((f) => f.fecha)).toEqual(fechas("2026-08-14", ANTIER));
    expect(ejecutadas.some((s) => s.sql.includes(DIAS_DEL_ARCHIVO))).toBe(false);
  });

  it("sin ubicación → 'sin-ubicacion', sin pedir ni guardar nada", async () => {
    const { sincronizarClima, estadoDelClima } = await cargar();
    ubicacion = null;
    prepararBase();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];

    const r = await sincronizarClima({ ahora: AHORA, force: true });

    expect(r.estado).toBe("sin-ubicacion");
    expect(r.dias).toBe(0);
    expect(peticiones).toEqual([]);
    expect(ejecutadas).toEqual([]);
    expect(estadoDelClima()).toMatchObject({ estado: "sin-ubicacion", cuando: AHORA });
  });

  it("sin ubicación en Ajustes usa el respaldo (el centro de las parcelas) para pedir y para guardar", async () => {
    const { sincronizarClima } = await cargar();
    ubicacion = null;
    prepararBase();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];

    const r = await sincronizarClima({ ahora: AHORA, respaldo: { lat: 18.704, lng: -99.203 } });

    expect(r.estado).toBe("actualizado");
    expect(parametros(peticiones[0])).toMatchObject({ latitude: "18.7040", longitude: "-99.2030" });
    expect(guardados()[0].punto).toBe("18.70,-99.20");
  });

  it("si Open-Meteo no contesta queda en error, y se reintenta a la media hora, no a las seis", async () => {
    const { sincronizarClima, estadoDelClima } = await cargar();
    ubicacion = HUERTA;
    prepararBase();
    archivo = [{ status: 400, cuerpo: { error: true, reason: "rango inválido" } }];
    pronostico = [{ status: 400, cuerpo: { error: true, reason: "rango inválido" } }];

    const r = await sincronizarClima({ ahora: AHORA });

    expect(r.estado).toBe("error");
    expect(r.dias).toBe(0);
    expect(r.detalle).toContain("HTTP 400");
    expect(guardados()).toEqual([]);
    expect(peticiones).toHaveLength(2);
    expect(estadoDelClima()).toMatchObject({ estado: "error", cuando: AHORA });

    // A los diez minutos todavía no
    expect((await sincronizarClima({ ahora: AHORA + 10 * MINUTO })).estado).toBe("al-dia");
    expect(peticiones).toHaveLength(2);

    // A la media hora sí, y ya contesta
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];
    const reintento = await sincronizarClima({ ahora: AHORA + 31 * MINUTO });
    expect(reintento).toEqual({ estado: "actualizado", dias: 1, fuente: "archivo" });
    expect(peticiones).toHaveLength(3);
  });

  it("si la base falla lo dice como error, sin lanzar", async () => {
    const { sincronizarClima } = await cargar();
    ubicacion = HUERTA;
    prepararBase();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];

    // No se puede leer climaDiario: ni se pide
    fallan = [ULTIMA_DEL_ARCHIVO];
    const sinLeer = await sincronizarClima({ ahora: AHORA });
    expect(sinLeer.estado).toBe("error");
    expect(sinLeer.detalle).toContain("no se pudo leer climaDiario");
    expect(peticiones).toEqual([]);

    // No se puede guardar
    fallan = [GUARDAR];
    const sinGuardar = await sincronizarClima({ ahora: AHORA });
    expect(sinGuardar.estado).toBe("error");
    expect(sinGuardar.detalle).toContain("no se pudo guardar el clima");

    // Sin base de datos
    fallan = [];
    sinBase = true;
    expect(await sincronizarClima({ ahora: AHORA, force: true })).toMatchObject({ estado: "error", dias: 0 });
  });
});

describe("leerClima", () => {
  const PUNTO_HUERTA = { clave: PUNTO, lat: 18.7031, lng: -99.2034, zona: "America/Mexico_City" };

  it("devuelve números (los DECIMAL llegan como texto) y null donde no hay dato, sin tocar Open-Meteo", async () => {
    const { leerClima } = await cargar();
    respuestas = [{
      match: LEER,
      rows: [
        { fecha: "2026-08-16", tempMax: "31.20", tempMin: "17.80", precip: "0.00", et0: "4.85", et0Om: "5.51", et0Factor: "0.880", humedad: "55.00", rocio: "12.10", vientoMedio: "7.90", vientoMax: "18.30", radiacion: "22.40" },
        { fecha: "2026-08-17", tempMax: "29.00", tempMin: null, precip: null, et0: null, et0Om: null, et0Factor: null, humedad: null, rocio: null, vientoMedio: null, vientoMax: null, radiacion: null },
      ],
    }];

    const serie = await leerClima("2026-06-07", HOY, PUNTO_HUERTA);

    expect(serie).toEqual([
      { date: "2026-08-16", tempMax: 31.2, tempMin: 17.8, precip: 0, et0: 4.85, et0Om: 5.51, et0Factor: 0.88, humedad: 55, rocio: 12.1, vientoMedio: 7.9, vientoMax: 18.3, radiacion: 22.4 },
      { date: "2026-08-17", tempMax: 29, tempMin: null, precip: null, et0: null, et0Om: null, et0Factor: null, humedad: null, rocio: null, vientoMedio: null, vientoMax: null, radiacion: null },
    ]);
    for (const v of Object.values(serie[0]).slice(1)) expect(typeof v).toBe("number");

    // Una sola consulta, del punto y el rango pedidos, de la más vieja a la más nueva
    expect(ejecutadas).toHaveLength(1);
    expect(ejecutadas[0].sql).toContain("FROM climaDiario WHERE punto = ? AND fecha >= ? AND fecha <= ? ORDER BY fecha ASC");
    expect(ejecutadas[0].params).toEqual([PUNTO, "2026-06-07", HOY]);
    expect(peticiones).toEqual([]);
  });

  it("sin punto usa el de Ajustes; sin ubicación y sin nada guardado, o si la base falla, devuelve una lista vacía", async () => {
    const { leerClima } = await cargar();
    respuestas = [{ match: LEER, rows: [{ fecha: "2026-08-16", tempMax: "31.20", et0: "4.85" }] }];

    ubicacion = HUERTA;
    expect(await leerClima("2026-08-01", HOY)).toHaveLength(1);
    expect(ejecutadas[0].params).toEqual([PUNTO, "2026-08-01", HOY]);

    // Un punto null explícito: no hay de dónde leer
    ejecutadas = [];
    expect(await leerClima("2026-08-01", HOY, null)).toEqual([]);
    expect(ejecutadas).toEqual([]);

    // Sin ubicación en Ajustes busca el punto con que se guardó; si no hay nada guardado, lista vacía
    ubicacion = null;
    respuestas = [{ match: PUNTO_GUARDADO, rows: [] }, { match: LEER, rows: [{ fecha: "2026-08-16", tempMax: "31.20", et0: "4.85" }] }];
    ejecutadas = [];
    expect(await leerClima("2026-08-01", HOY)).toEqual([]);
    expect(ejecutadas.map((e) => e.sql).some((q) => q.includes(LEER))).toBe(false);

    ubicacion = HUERTA;
    fallan = [LEER];
    expect(await leerClima("2026-08-01", HOY)).toEqual([]);

    fallan = [];
    sinBase = true;
    expect(await leerClima("2026-08-01", HOY)).toEqual([]);
    expect(peticiones).toEqual([]);
  });

  // DEFECTO (integración climaEt0 ↔ aguaParcela ↔ landsatSync), no se arregla aquí:
  // cuando NO hay ubicación en Ajustes, correrAguaSync le pasa a sincronizarClima
  // el centro de las parcelas como respaldo y el clima se guarda con ese punto.
  // Pero quien lo lee (aguaParcela.leerAgua) llama a leerClima(desde, hasta) sin
  // punto, leerClima resuelve con puntoDeClima() SIN respaldo, sale null y
  // devuelve [] sin consultar la base. Resultado: el clima queda guardado y el
  // tablero dice "falta el clima de la semana" para siempre. Lo esperado es que
  // lo guardado con el respaldo se pueda volver a leer (misma clave de punto).
  it("sin ubicación en Ajustes, el clima guardado con el respaldo se puede volver a leer", async () => {
    const { sincronizarClima, leerClima } = await cargar();
    ubicacion = null;
    prepararBase();
    archivo = [{ status: 200, cuerpo: deOpenMeteo([seco(ANTIER)]) }];
    respuestas.push({ match: PUNTO_GUARDADO, rows: () => (guardados().length ? [{ punto: guardados()[0].punto }] : []) });
    respuestas.push({ match: LEER, rows: (s) => (s.params[0] === "18.70,-99.20" ? [{ fecha: ANTIER, tempMax: "34.00", et0: "5.70" }] : []) });

    // Así lo guarda correrAguaSync: con el centro de las parcelas a campo abierto
    const r = await sincronizarClima({ ahora: AHORA, respaldo: { lat: 18.704, lng: -99.203 } });
    expect(r.estado).toBe("actualizado");
    expect(guardados()[0].punto).toBe("18.70,-99.20");

    // Y así lo lee aguaParcela.leerAgua: sin punto
    const serie = await leerClima("2026-06-07", HOY);
    expect(serie).toHaveLength(1);
  });
});
