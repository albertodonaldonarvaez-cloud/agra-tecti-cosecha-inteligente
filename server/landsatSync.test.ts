/**
 * Pruebas de la sincronización del térmico de Landsat (landsatSync.ts).
 *
 * Lo que se cuida es lo que cuesta y lo que no puede salir mal:
 *  1. Cada pasada se mide UNA vez: un catálogo por zona cada 12 horas y dos
 *     imágenes chicas por pasada nueva. Volver a correr no pide nada.
 *  2. UN INVERNADERO NUNCA SE MIDE: no entra al recuadro, no se le pide imagen
 *     y no se le guarda ni una fila. Y si no se puede saber cuáles son
 *     invernaderos, no se mide a nadie.
 *  3. Un tropiezo de Copernicus no tumba la vuelta ni pierde lo ya medido.
 *
 * Copernicus es falso (cuenta las llamadas y fabrica las imágenes) y la base
 * es de memoria: contesta por subcadena del SQL, como en parcelTelemetry.test,
 * pero además guarda lo que se le escribe, para que la segunda vuelta lea lo
 * que dejó la primera. El cálculo (termico.ts, aguaCalculo.ts) y el filtro de
 * invernaderos (aguaParcela.ts) son los de verdad.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { ImagenTermica, Rejilla } from "./termico";

/* ─────────────────────────── la base de memoria ─────────────────────────── */

interface Sentencia {
  sql: string;
  params: any[];
}

const dialecto = new MySqlDialect();

/** TODO lo que se ejecutó, con su texto y sus parámetros */
let ejecutadas: Sentencia[] = [];
/** Lo que se ejecutó y la base falsa no supo contestar: debe quedar vacío */
let desconocidas: string[] = [];
/** Consultas que deben fallar: la subcadena del SQL y el mensaje del error */
let fallan: { match: string; mensaje: string }[] = [];
let sinBase = false;

let tablas: { greenhouses: any[]; parcels: any[]; zonas: any[]; escenas: any[]; pasadas: any[] };

/** { columna: valor } de un INSERT INTO t (a, b) VALUES (?, ?) */
function filaDeInsert(s: Sentencia): Record<string, any> {
  const columnas = /\(([^)]+)\)\s*VALUES/i.exec(s.sql)![1].split(",").map((c) => c.trim());
  if (columnas.length !== s.params.length) {
    throw new Error(`INSERT con ${columnas.length} columnas y ${s.params.length} valores: ${s.sql}`);
  }
  return Object.fromEntries(columnas.map((c, i) => [c, s.params[i]]));
}

/** Lo que asigna y lo que filtra un UPDATE t SET a = ?, b = 1 WHERE k = ? */
function partesDeUpdate(s: Sentencia): { set: Record<string, any>; where: Record<string, any> } {
  let n = 0;
  const numerado = s.sql.replace(/\?/g, () => `§${n++}`);
  const m = /SET (.+) WHERE (.+)$/i.exec(numerado)!;
  const valor = (v: string) => (v.startsWith("§") ? s.params[Number(v.slice(1))] : v.toUpperCase() === "NULL" ? null : Number(v));
  const pares = (trozo: string, separador: RegExp) =>
    Object.fromEntries(
      trozo.split(separador).map((par) => {
        const [columna, v] = par.split("=").map((x) => x.trim());
        return [columna, valor(v)];
      }),
    );
  return { set: pares(m[1], /,/), where: pares(m[2], /\sAND\s/i) };
}

function actualizar(tabla: any[], s: Sentencia): any[] {
  const { set, where } = partesDeUpdate(s);
  for (const f of tabla) {
    if (Object.entries(where).every(([k, v]) => f[k] === v)) Object.assign(f, set);
  }
  return [];
}

/** Un DECIMAL(6,2) como lo entrega mysql2: texto */
const decimal = (v: unknown) => (v == null ? null : Number(v).toFixed(2));

/**
 * Qué contesta la base a cada sentencia. Como en la base falsa de la casa,
 * gana la PRIMERA entrada cuyo texto aparezca en el SQL: por eso las
 * subcadenas son únicas y las más específicas van antes.
 */
const respuestas: { match: string; hacer: (s: Sentencia) => any[] }[] = [
  { match: "FROM greenhouses", hacer: () => tablas.greenhouses },
  { match: "FROM parcels", hacer: () => tablas.parcels },
  {
    match: "INSERT IGNORE INTO landsatZonas",
    hacer: (s) => {
      const f = filaDeInsert(s);
      if (!tablas.zonas.some((z) => z.zona === f.zona)) {
        tablas.zonas.push({ ...f, revisadoMs: 0, reintentarMs: 0, sinServicio: 0, ultimoError: null });
      }
      return [];
    },
  },
  { match: "SELECT revisadoMs, reintentarMs, ultimoError FROM landsatZonas", hacer: (s) => tablas.zonas.filter((z) => z.zona === s.params[0]) },
  {
    match: "INSERT INTO landsatEscenas",
    hacer: (s) => {
      const f = filaDeInsert(s);
      const ya = tablas.escenas.find((e) => e.zona === f.zona && e.fecha === f.fecha);
      // ON DUPLICATE KEY UPDATE nubes = VALUES(nubes): lo ya medido de la escena no se toca
      if (ya) ya.nubes = f.nubes;
      else tablas.escenas.push({ ...f, medida: 0, ok: 0, tc: null, th: null, despejado: null, motivo: null });
      return [];
    },
  },
  { match: "UPDATE landsatEscenas", hacer: (s) => actualizar(tablas.escenas, s) },
  { match: "UPDATE landsatZonas", hacer: (s) => actualizar(tablas.zonas, s) },
  {
    match: "INSERT INTO landsatPasadas",
    hacer: (s) => {
      const f = filaDeInsert(s);
      const i = tablas.pasadas.findIndex((p) => p.parcelId === f.parcelId && p.poligono === f.poligono && p.fecha === f.fecha);
      if (i >= 0) tablas.pasadas[i] = f;
      else tablas.pasadas.push(f);
      return [];
    },
  },
  {
    match: "SELECT MAX(fecha) AS ultima FROM landsatPasadas",
    hacer: () => [{ ultima: tablas.pasadas.filter((p) => p.ok === 1).map((p) => p.fecha).sort().pop() ?? null }],
  },
  {
    match: "FROM landsatPasadas",
    hacer: (s) => {
      // WHERE parcelId IN (?, ?, …) AND (fecha >= ? OR motivo = 'parcela_chica')
      const ids = s.params.slice(0, -1);
      const desde = s.params[s.params.length - 1];
      const conChicas = s.sql.includes("OR motivo = 'parcela_chica'");
      return tablas.pasadas.filter((p) => ids.includes(p.parcelId) && (p.fecha >= desde || (conChicas && p.motivo === "parcela_chica")));
    },
  },
  {
    match: "FROM landsatEscenas",
    hacer: (s) => {
      // WHERE zona = ? AND fecha >= ? AND fecha <= ? ORDER BY fecha DESC
      const [zona, desde, hasta] = s.params;
      return tablas.escenas
        .filter((e) => e.zona === zona && e.fecha >= desde && e.fecha <= hasta)
        .sort((a, b) => (a.fecha < b.fecha ? 1 : -1))
        .map((e) => ({ ...e, tc: decimal(e.tc), th: decimal(e.th) }));
    },
  },
  { match: "FROM landsatZonas", hacer: () => tablas.zonas },
];

const baseFalsa = {
  execute: async (q: any) => {
    const { sql, params } = dialecto.sqlToQuery(q);
    const s: Sentencia = { sql: sql.replace(/\s+/g, " ").trim(), params };
    ejecutadas.push(s);
    const falla = fallan.find((f) => s.sql.includes(f.match));
    if (falla) throw new Error(falla.mensaje);
    const r = respuestas.find((x) => s.sql.includes(x.match));
    if (!r) desconocidas.push(s.sql);
    return [r ? r.hacer(s) : [], []];
  },
};

vi.mock("./db", () => ({ getDb: async () => (sinBase ? null : baseFalsa) }));

/* ─────────────────────────── el clima falso ─────────────────────────── */

const HOY = "2026-08-20";
/** Mediodía en la huerta del 20 de agosto */
const AHORA = Date.parse("2026-08-20T18:00:00Z");
const HORA = 3600 * 1000;
const MINUTO = 60 * 1000;

let hoy = HOY;
const clima = { llamadas: 0, opciones: [] as any[], pausa: null as Promise<void> | null };

vi.mock("./climaEt0", () => ({
  hoyMx: () => hoy,
  leerClima: async () => [],
  sincronizarClima: async (opciones: any) => {
    clima.llamadas++;
    clima.opciones.push(opciones);
    if (clima.pausa) await clima.pausa;
    return { estado: "al-dia", dias: 0 };
  },
  estadoDelClima: () => null,
}));

/* ─────────────────────────── Copernicus falso ─────────────────────────── */

/** Una escena fabricada: las dos anclas de la ventana ancha y lo que mide cada mitad de la zona */
interface EscenaFalsa {
  /** K de la vegetación densa y del suelo seco de la ventana de las anclas */
  frio: number;
  caliente: number;
  /** K de las parcelas al norte y al sur del paralelo de corte */
  norte: number;
  sur: number;
  /** Toda la ventana de las anclas tapada */
  nublada?: boolean;
  /** Una nube solo sobre las parcelas del sur */
  surTapado?: boolean;
}

/** La escena de un día sin nada especial: una parcela a 309 K entre 300 y 318 da ETf 0.5 */
const ESCENA_TIPICA: EscenaFalsa = { frio: 300, caliente: 318, norte: 309, sur: 309 };
/** El paralelo que separa a las parcelas del norte de las del sur */
const LAT_CORTE = 18.7;

const llamadas = { catalogo: 0, anclas: 0, finas: 0 };
let pedidos: {
  catalogo: { caja: number[]; hoy: string; dias: number }[];
  imagenes: { ancha: boolean; fecha: string; g: Rejilla }[];
};
let cop: {
  catalogo: { fecha: string; nubes: number }[];
  fallaDelCatalogo: string | null;
  escenas: Record<string, EscenaFalsa>;
  fallaDeImagen: ((ancha: boolean, fecha: string) => string | null) | null;
};

/** La ventana ancha: la mitad huerta regada (fría y verde) y la mitad barbecho (caliente y seco) */
function ventanaDeAnclas(g: Rejilla, e: EscenaFalsa): ImagenTermica {
  const N = g.ancho * g.alto;
  const ts = new Float64Array(N);
  const ndvi = new Float64Array(N);
  const claro = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (e.nublada) {
      ts[i] = NaN;
      ndvi[i] = NaN;
      continue;
    }
    const verde = i % 2 === 0;
    ts[i] = verde ? e.frio : e.caliente;
    ndvi[i] = verde ? 0.75 : 0.12;
    claro[i] = 1;
  }
  return { ancho: g.ancho, alto: g.alto, ts, ndvi, claro };
}

/** La imagen fina: cada pixel con la temperatura de su mitad, según la latitud de su centro */
function imagenDeParcelas(g: Rejilla, e: EscenaFalsa): ImagenTermica {
  const N = g.ancho * g.alto;
  const ts = new Float64Array(N);
  const ndvi = new Float64Array(N);
  const claro = new Uint8Array(N);
  for (let r = 0; r < g.alto; r++) {
    const alNorte = g.bbox[3] - (r + 0.5) * g.dLat >= LAT_CORTE;
    for (let c = 0; c < g.ancho; c++) {
      const i = r * g.ancho + c;
      if (!alNorte && e.surTapado) {
        ts[i] = NaN;
        ndvi[i] = NaN;
        continue;
      }
      ts[i] = alNorte ? e.norte : e.sur;
      ndvi[i] = 0.7;
      claro[i] = 1;
    }
  }
  return { ancho: g.ancho, alto: g.alto, ts, ndvi, claro };
}

vi.mock("./landsatService", () => ({
  pasadasDeLandsat: async (caja: number[], hoyPedido: string, dias: number) => {
    llamadas.catalogo++;
    pedidos.catalogo.push({ caja, hoy: hoyPedido, dias });
    if (cop.fallaDelCatalogo) throw new Error(cop.fallaDelCatalogo);
    return cop.catalogo.slice();
  },
  imagenTermica: async (g: Rejilla, fecha: string) => {
    // La de las anclas es la ventana ancha a 100 m (~211 × 155); la fina, la de las parcelas a 30 m
    const ancha = g.metros === 100;
    if (ancha) llamadas.anclas++;
    else llamadas.finas++;
    pedidos.imagenes.push({ ancha, fecha, g });
    const falla = cop.fallaDeImagen?.(ancha, fecha);
    if (falla) throw new Error(falla);
    const e = cop.escenas[fecha] ?? ESCENA_TIPICA;
    return ancha ? ventanaDeAnclas(g, e) : imagenDeParcelas(g, e);
  },
}));

// Los módulos bajo prueba se cargan DESPUÉS de los mocks
const { sincronizarLandsat, correrAguaSync, estadoDeAguaSync, PASADAS_POR_VUELTA, ESPERA_TRAS_FALLA_MS } = await import("./landsatSync");

/* ─────────────────────────── las parcelas ─────────────────────────── */

/** Todas caen en la misma zona de ~5 km, la de centro 18.70, −99.20 */
const ZONA = "18.70_-99.20";

/** Un cuadro con la esquina noroeste en (latN, lngO), como GeoJSON. A 18.7°, 0.004° son ~440 × 420 m */
function cuadro(latN: number, lngO: number, dLat: number, dLng = dLat): string {
  return JSON.stringify({
    type: "Polygon",
    coordinates: [[[lngO, latN], [lngO + dLng, latN], [lngO + dLng, latN - dLat], [lngO, latN - dLat], [lngO, latN]]],
  });
}

// Dos parcelas grandes (~18 ha): quitándoles 60 m de orilla quedan decenas de pixeles de 30 m
const NORTE = { id: 1, name: "La Norte", code: "P01", polygon: cuadro(18.706, -99.205, 0.004) };
const SUR = { id: 2, name: "La Sur", code: "P02", polygon: cuadro(18.698, -99.199, 0.004) };
// 40 × 40 m: más chica que el pixel térmico
const CHICA = { id: 3, name: "El Patio", code: "P03", polygon: cuadro(18.7003, -99.2003, 0.00036, 0.00038) };
// Un invernadero de la misma zona, fuera del recuadro de las otras
const INVERNADERO = { id: 99, name: "Invernadero 1", code: "INV1", polygon: cuadro(18.716, -99.186, 0.004) };
// Una parcela de OTRA zona, diez kilómetros al norte
const LEJOS = { id: 5, name: "La Lejana", code: "P05", polygon: cuadro(18.806, -99.205, 0.004) };

const F1 = "2026-08-15";
const F2 = "2026-08-07";

/* ─────────────────────────── ayudas ─────────────────────────── */

const vuelta = (extra: { ahora?: number; force?: boolean } = {}) => sincronizarLandsat({ ahora: AHORA, ...extra });

/** Las lecturas de parcela que se mandaron guardar, en orden */
const lecturasGuardadas = () => ejecutadas.filter((s) => s.sql.startsWith("INSERT INTO landsatPasadas")).map(filaDeInsert);
const lectura = (parcelId: number, fecha: string) => tablas.pasadas.find((p) => p.parcelId === parcelId && p.fecha === fecha);
const zona = (clave = ZONA) => tablas.zonas.find((z) => z.zona === clave);
const escena = (fecha: string) => tablas.escenas.find((e) => e.fecha === fecha);
const deAnclas = () => pedidos.imagenes.filter((p) => p.ancha);
const finas = () => pedidos.imagenes.filter((p) => !p.ancha);

/** Olvida lo que se contó y lo que se ejecutó, sin tocar lo guardado en la base */
function olvidarLlamadas() {
  llamadas.catalogo = 0;
  llamadas.anclas = 0;
  llamadas.finas = 0;
  pedidos = { catalogo: [], imagenes: [] };
  ejecutadas = [];
}

beforeEach(() => {
  tablas = { greenhouses: [], parcels: [], zonas: [], escenas: [], pasadas: [] };
  desconocidas = [];
  fallan = [];
  sinBase = false;
  hoy = HOY;
  clima.llamadas = 0;
  clima.opciones = [];
  clima.pausa = null;
  cop = { catalogo: [], fallaDelCatalogo: null, escenas: {}, fallaDeImagen: null };
  olvidarLlamadas();
  // El módulo cuenta lo que hace por consola; aquí no hace falta leerlo
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  // Si el módulo ejecuta algo que la base falsa no conoce, la prueba no vale
  expect(desconocidas).toEqual([]);
});

/* ─────────────────────────── las pruebas ─────────────────────────── */

describe("sincronizarLandsat: lo que se le pide a Copernicus", () => {
  it("primera vuelta: un catálogo, dos imágenes por pasada y una fila por parcela y pasada", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    cop.escenas = {
      // ETf = (Th − Ts) / (Th − Tc)
      [F1]: { frio: 300, caliente: 318, norte: 304.5, sur: 313.5 }, // 0.75 y 0.25
      [F2]: { frio: 298, caliente: 320, norte: 309, sur: 303.5 }, // 0.50 y 0.75
    };

    const r = await vuelta();

    // Lo que costó: 1 catálogo, 2 imágenes de anclas y 2 de las parcelas
    expect(llamadas).toEqual({ catalogo: 1, anclas: 2, finas: 2 });
    expect(r).toMatchObject({ zonas: 1, parcelas: 2, pasadasNuevas: 2, imagenes: 4, lecturas: 4, errores: [] });
    expect(r.omitido).toBeUndefined();

    // El catálogo se pregunta por el recuadro de las dos parcelas, 60 días hacia atrás
    expect(pedidos.catalogo[0].hoy).toBe(HOY);
    expect(pedidos.catalogo[0].dias).toBe(60);
    const [lngMin, latMin, lngMax, latMax] = pedidos.catalogo[0].caja;
    expect(lngMin).toBeCloseTo(-99.205, 6);
    expect(latMin).toBeCloseTo(18.694, 6);
    expect(lngMax).toBeCloseTo(-99.195, 6);
    expect(latMax).toBeCloseTo(18.706, 6);

    // De la más reciente a la más vieja, y por cada pasada primero las anclas
    expect(pedidos.imagenes.map((p) => `${p.fecha} ${p.ancha ? "anclas" : "fina"}`)).toEqual([
      `${F1} anclas`, `${F1} fina`, `${F2} anclas`, `${F2} fina`,
    ]);
    // Las anclas, en la ventana ancha de la zona a 100 m (~21 × 15 km)
    const gAnclas = deAnclas()[0].g;
    expect([gAnclas.ancho, gAnclas.alto]).toEqual([211, 155]);
    expect(gAnclas.bbox[0]).toBeCloseTo(-99.3, 6);
    expect(gAnclas.bbox[3]).toBeCloseTo(18.77, 6);
    // La fina es chica, a 30 m, cubre a las dos parcelas y es la MISMA en las dos pasadas
    const gFina = finas()[0].g;
    expect(gFina.metros).toBe(30);
    expect(gFina.ancho).toBeLessThan(80);
    expect(gFina.alto).toBeLessThan(80);
    expect(gFina.bbox[0]).toBeLessThanOrEqual(lngMin);
    expect(gFina.bbox[1]).toBeLessThanOrEqual(latMin);
    expect(gFina.bbox[2]).toBeGreaterThanOrEqual(lngMax);
    expect(gFina.bbox[3]).toBeGreaterThanOrEqual(latMax);
    expect(finas()[1].g).toEqual(gFina);

    // Una fila por parcela y pasada, ni una más
    const guardadas = lecturasGuardadas();
    expect(guardadas).toHaveLength(4);
    expect(new Set(guardadas.map((f) => `${f.parcelId}|${f.fecha}`))).toEqual(new Set([`1|${F1}`, `2|${F1}`, `1|${F2}`, `2|${F2}`]));

    // La fracción sale de las temperaturas fabricadas y de las anclas de ESA pasada
    expect(lectura(1, F1)).toMatchObject({ ok: 1, etf: 0.75, tsK: 304.5, tcK: 300, thK: 318, margenM: 60, motivo: null });
    expect(lectura(2, F1)).toMatchObject({ ok: 1, etf: 0.25, tsK: 313.5, tcK: 300, thK: 318, margenM: 60, motivo: null });
    expect(lectura(1, F2)).toMatchObject({ ok: 1, etf: 0.5, tsK: 309, tcK: 298, thK: 320, margenM: 60, motivo: null });
    expect(lectura(2, F2)).toMatchObject({ ok: 1, etf: 0.75, tsK: 303.5, tcK: 298, thK: 320, margenM: 60, motivo: null });
    for (const f of tablas.pasadas) {
      // Con 60 m de orilla quitados sobran pixeles de 30 m
      expect(f.pixeles).toBeGreaterThan(50);
      expect(f.poligono).toMatch(/^[0-9a-f]{16}$/);
    }
    // Cada parcela con la clave de SU contorno
    expect(lectura(1, F1).poligono).toBe(lectura(1, F2).poligono);
    expect(lectura(1, F1).poligono).not.toBe(lectura(2, F1).poligono);

    // Las anclas quedan guardadas por zona y pasada, y la zona como revisada
    expect(escena(F1)).toMatchObject({ zona: ZONA, nubes: 10, medida: 1, ok: 1, tc: 300, th: 318, despejado: 1, motivo: null });
    expect(escena(F2)).toMatchObject({ zona: ZONA, nubes: 5, medida: 1, ok: 1, tc: 298, th: 320, motivo: null });
    expect(zona()).toMatchObject({ lat: 18.7, lng: -99.2, revisadoMs: AHORA, reintentarMs: 0, sinServicio: 0, ultimoError: null });
  });

  it("segunda vuelta inmediata: con lo guardado alcanza y a Copernicus no se le pide NADA", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    await vuelta();
    expect(tablas.pasadas).toHaveLength(4);
    olvidarLlamadas();

    // Cinco minutos después: el catálogo se revisó hace menos de 12 horas
    const r = await vuelta({ ahora: AHORA + 5 * MINUTO });

    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
    expect(r).toMatchObject({ zonas: 1, parcelas: 2, pasadasNuevas: 0, imagenes: 0, lecturas: 0, errores: [] });
    // Y tampoco se reescribe nada
    expect(ejecutadas.filter((s) => /^(INSERT INTO|UPDATE) landsat(Pasadas|Escenas)/.test(s.sql))).toEqual([]);
    expect(tablas.pasadas).toHaveLength(4);
  });

  it("pasadas 12 horas se vuelve a mirar el catálogo; sin pasada nueva no se pide ninguna imagen", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    await vuelta();
    olvidarLlamadas();

    const r = await vuelta({ ahora: AHORA + 13 * HORA });

    expect(llamadas).toEqual({ catalogo: 1, anclas: 0, finas: 0 });
    expect(r).toMatchObject({ pasadasNuevas: 0, imagenes: 0, lecturas: 0 });
    // Volver a anotar la escena en el catálogo no borra que ya estaba medida
    expect(escena(F1)).toMatchObject({ medida: 1, ok: 1, tc: 300, th: 318 });
    expect(zona().revisadoMs).toBe(AHORA + 13 * HORA);
  });

  it("una pasada nueva cuesta sus dos imágenes y nada más (forzar no vuelve a medir lo medido)", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    await vuelta();
    olvidarLlamadas();

    const nueva = "2026-08-19";
    cop.catalogo = [{ fecha: nueva, nubes: 20 }, { fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    // A mano (force), una hora después: se salta la espera de 12 h del catálogo
    const r = await vuelta({ ahora: AHORA + HORA, force: true });

    expect(llamadas).toEqual({ catalogo: 1, anclas: 1, finas: 1 });
    expect(pedidos.imagenes.map((p) => p.fecha)).toEqual([nueva, nueva]);
    expect(r).toMatchObject({ pasadasNuevas: 1, imagenes: 2, lecturas: 2 });
    expect(lecturasGuardadas().map((f) => `${f.parcelId}|${f.fecha}`)).toEqual([`1|${nueva}`, `2|${nueva}`]);
    expect(tablas.pasadas).toHaveLength(6);
  });

  it("dos zonas: cada una con su catálogo, sus anclas y su imagen", async () => {
    tablas.parcels = [NORTE, LEJOS];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];

    const r = await vuelta();

    expect(llamadas).toEqual({ catalogo: 2, anclas: 2, finas: 2 });
    expect(r).toMatchObject({ zonas: 2, parcelas: 2, pasadasNuevas: 2, imagenes: 4, lecturas: 2 });
    expect(tablas.zonas.map((z) => z.zona).sort()).toEqual([ZONA, "18.80_-99.20"]);
    // El recuadro de cada zona es solo el de SUS parcelas
    const techos = pedidos.catalogo.map((p) => p.caja[3]).sort();
    expect(techos[0]).toBeCloseTo(18.706, 6);
    expect(techos[1]).toBeCloseTo(18.806, 6);
  });

  it(`tope de ${PASADAS_POR_VUELTA} pasadas por vuelta: lo que falte entra en la siguiente`, async () => {
    tablas.parcels = [NORTE];
    // Diez pasadas en los últimos 60 días, una cada 6 días desde ayer
    const fechas = Array.from({ length: 10 }, (_, k) => new Date(Date.parse("2026-08-19T00:00:00Z") - k * 6 * 86400000).toISOString().slice(0, 10));
    cop.catalogo = fechas.map((fecha) => ({ fecha, nubes: 10 }));
    expect(fechas[9]).toBe("2026-06-26");

    const primera = await vuelta();

    expect(PASADAS_POR_VUELTA).toBe(8);
    expect(llamadas).toEqual({ catalogo: 1, anclas: 8, finas: 8 });
    expect(primera).toMatchObject({ pasadasNuevas: 8, imagenes: 16, lecturas: 8 });
    // Las ocho MÁS RECIENTES, de la más nueva a la más vieja
    expect(deAnclas().map((p) => p.fecha)).toEqual(fechas.slice(0, 8));
    expect(tablas.pasadas.map((p) => p.fecha).sort()).toEqual(fechas.slice(0, 8).sort());

    olvidarLlamadas();
    const segunda = await vuelta({ ahora: AHORA + HORA });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 2, finas: 2 });
    expect(segunda).toMatchObject({ pasadasNuevas: 2, imagenes: 4, lecturas: 2 });
    expect(deAnclas().map((p) => p.fecha)).toEqual(fechas.slice(8));
    expect(tablas.pasadas).toHaveLength(10);

    olvidarLlamadas();
    await vuelta({ ahora: AHORA + 2 * HORA });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
  });

  it("una escena con más de 90 % de nubes en el catálogo ni se guarda ni se pide", async () => {
    tablas.parcels = [NORTE];
    const justa = "2026-07-30";
    cop.catalogo = [{ fecha: F1, nubes: 10.4 }, { fecha: F2, nubes: 95 }, { fecha: justa, nubes: 90 }];

    const r = await vuelta();

    const anotadas = ejecutadas.filter((s) => s.sql.startsWith("INSERT INTO landsatEscenas")).map(filaDeInsert);
    // La de 95 % no entra; la de 90 % justos sí; la nubosidad se guarda en enteros
    expect(anotadas).toEqual([
      { zona: ZONA, fecha: F1, nubes: 10 },
      { zona: ZONA, fecha: justa, nubes: 90 },
    ]);
    expect(escena(F2)).toBeUndefined();
    expect(llamadas).toEqual({ catalogo: 1, anclas: 2, finas: 2 });
    expect(pedidos.imagenes.some((p) => p.fecha === F2)).toBe(false);
    expect(tablas.pasadas.some((p) => p.fecha === F2)).toBe(false);
    expect(r).toMatchObject({ pasadasNuevas: 2, lecturas: 2 });
  });
});

describe("sincronizarLandsat: solo campo abierto", () => {
  it("UN INVERNADERO NUNCA SE MIDE: no entra al recuadro, no se le pide imagen ni se le guarda fila", async () => {
    tablas.parcels = [INVERNADERO, NORTE, SUR];
    tablas.greenhouses = [{ parcelId: INVERNADERO.id }];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];

    const r = await vuelta();

    // Cuenta y cuesta lo mismo que si el invernadero no existiera
    expect(r).toMatchObject({ zonas: 1, parcelas: 2, pasadasNuevas: 2, imagenes: 4, lecturas: 4, errores: [] });
    expect(llamadas).toEqual({ catalogo: 1, anclas: 2, finas: 2 });

    // Ni una fila suya, en ningún INSERT
    const guardadas = lecturasGuardadas();
    expect(guardadas).toHaveLength(4);
    expect(guardadas.map((f) => f.parcelId).sort()).toEqual([1, 1, 2, 2]);
    expect(tablas.pasadas.some((p) => p.parcelId === INVERNADERO.id)).toBe(false);
    // Ni siquiera se pregunta por lo medido de él
    const consultas = ejecutadas.filter((s) => s.sql.includes("FROM landsatPasadas"));
    expect(consultas.length).toBeGreaterThan(0);
    for (const s of consultas) expect(s.params.slice(0, -1)).toEqual([1, 2]);

    // El recuadro del catálogo es el de las dos parcelas a campo abierto: el
    // invernadero (18.712 a 18.716 N, −99.186 a −99.182) queda fuera
    const caja = pedidos.catalogo[0].caja;
    expect(caja[3]).toBeCloseTo(18.706, 6);
    expect(caja[2]).toBeCloseTo(-99.195, 6);
    // Y la rejilla de la imagen fina tampoco lo alcanza
    for (const p of finas()) {
      expect(p.g.bbox[3]).toBeLessThan(18.712);
      expect(p.g.bbox[2]).toBeLessThan(-99.186);
    }
  });

  it("si lo único que hay son invernaderos no se pide nada y lo dice", async () => {
    tablas.parcels = [INVERNADERO];
    tablas.greenhouses = [{ parcelId: INVERNADERO.id }];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];

    const r = await vuelta({ force: true });

    expect(r.omitido).toMatch(/no hay parcelas a campo abierto/);
    expect(r).toMatchObject({ zonas: 0, parcelas: 0, pasadasNuevas: 0, imagenes: 0, lecturas: 0 });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
    expect(ejecutadas.some((s) => /landsat/i.test(s.sql))).toBe(false);
  });

  it("si la consulta de invernaderos falla no se pide NADA y la vuelta queda como omitida", async () => {
    tablas.parcels = [NORTE, SUR, INVERNADERO];
    tablas.greenhouses = [{ parcelId: INVERNADERO.id }];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    fallan = [{ match: "FROM greenhouses", mensaje: "Table 'cosecha.greenhouses' doesn't exist" }];

    const r = await vuelta({ force: true });

    expect(r.omitido).toMatch(/campo abierto/);
    expect(r).toMatchObject({ zonas: 0, parcelas: 0, pasadasNuevas: 0, imagenes: 0, lecturas: 0, errores: [] });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
    // Ni se leyeron las parcelas ni se tocó una sola tabla de Landsat
    expect(ejecutadas).toHaveLength(1);
    expect(ejecutadas[0].sql).toContain("FROM greenhouses");
    expect(tablas.pasadas).toEqual([]);
  });

  it("sin base de datos tampoco se pide nada", async () => {
    sinBase = true;
    cop.catalogo = [{ fecha: F1, nubes: 10 }];

    const r = await vuelta({ force: true });

    expect(r.omitido).toBeTruthy();
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
  });
});

describe("sincronizarLandsat: lo que no se puede medir", () => {
  it("parcela más chica que el pixel térmico: UNA fila 'parcela_chica', ninguna imagen, y no se repite", async () => {
    tablas.parcels = [CHICA];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];

    const r = await vuelta();

    // Se mira el catálogo de la zona, pero por ella no se pide ninguna imagen
    expect(llamadas).toEqual({ catalogo: 1, anclas: 0, finas: 0 });
    expect(r).toMatchObject({ parcelas: 1, pasadasNuevas: 0, imagenes: 0, lecturas: 1, errores: [] });
    const guardadas = lecturasGuardadas();
    expect(guardadas).toHaveLength(1);
    expect(guardadas[0]).toMatchObject({ parcelId: CHICA.id, fecha: HOY, ok: 0, etf: null, tsK: null, margenM: 0, motivo: "parcela_chica" });
    expect(guardadas[0].pixeles).toBeLessThan(6);

    // Otra vuelta, forzada: ya tiene su fila y no se vuelve a guardar
    olvidarLlamadas();
    const otra = await vuelta({ ahora: AHORA + HORA, force: true });
    expect(otra.lecturas).toBe(0);
    expect(lecturasGuardadas()).toEqual([]);
    expect(llamadas.anclas + llamadas.finas).toBe(0);

    // Setenta días después la fila ya quedó fuera de los 60 días, y sigue contando
    olvidarLlamadas();
    hoy = "2026-10-29";
    const despues = await vuelta({ ahora: AHORA + 70 * 24 * HORA });
    expect(despues.lecturas).toBe(0);
    expect(lecturasGuardadas()).toEqual([]);
    expect(tablas.pasadas).toHaveLength(1);
  });

  it("una parcela chica junto a una grande: las imágenes se piden solo por la grande", async () => {
    tablas.parcels = [CHICA, NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];

    const r = await vuelta();

    expect(llamadas).toEqual({ catalogo: 1, anclas: 2, finas: 2 });
    expect(r).toMatchObject({ parcelas: 2, pasadasNuevas: 2, imagenes: 4, lecturas: 3 });
    // La chica, su única fila; la grande, una por pasada
    expect(tablas.pasadas.filter((p) => p.parcelId === CHICA.id).map((p) => p.motivo)).toEqual(["parcela_chica"]);
    expect(tablas.pasadas.filter((p) => p.parcelId === NORTE.id).map((p) => p.fecha).sort()).toEqual([F2, F1]);

    // Y en la vuelta siguiente la chica no hace pedir nada
    olvidarLlamadas();
    await vuelta({ ahora: AHORA + HORA });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
  });

  it("escena nublada: no se pide la imagen fina y las parcelas quedan con el motivo de la escena", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 40 }];
    cop.escenas = { [F1]: { ...ESCENA_TIPICA, nublada: true } };

    const r = await vuelta();

    expect(llamadas).toEqual({ catalogo: 1, anclas: 1, finas: 0 });
    expect(r).toMatchObject({ pasadasNuevas: 1, imagenes: 1, lecturas: 2, errores: [] });
    expect(escena(F1)).toMatchObject({ medida: 1, ok: 0, tc: null, th: null, despejado: 0, motivo: "nublada" });
    for (const id of [1, 2]) {
      expect(lectura(id, F1)).toMatchObject({ ok: 0, etf: null, tsK: null, motivo: "nublada", margenM: 60 });
    }

    // La escena ya quedó medida (aunque no sirvió): no se vuelve a pedir
    olvidarLlamadas();
    await vuelta({ ahora: AHORA + HORA, force: true });
    expect(llamadas).toEqual({ catalogo: 1, anclas: 0, finas: 0 });
  });

  it("escena sin contraste entre las anclas: tampoco se pide la fina, y se guarda por qué", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    // 2 K entre lo verde y lo seco: con menos de 4 la escena no separa nada
    cop.escenas = { [F1]: { ...ESCENA_TIPICA, frio: 300, caliente: 302 } };

    const r = await vuelta();

    expect(llamadas).toEqual({ catalogo: 1, anclas: 1, finas: 0 });
    expect(r).toMatchObject({ pasadasNuevas: 1, imagenes: 1, lecturas: 2 });
    expect(escena(F1)).toMatchObject({ medida: 1, ok: 0, tc: 300, th: 302, motivo: "sin_contraste" });
    expect(tablas.pasadas.map((p) => [p.parcelId, p.ok, p.etf, p.motivo])).toEqual([
      [1, 0, null, "sin_contraste"],
      [2, 0, null, "sin_contraste"],
    ]);
  });

  it("una nube solo sobre una parcela: esa queda 'parcela_nublada' y la otra se mide", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 30 }];
    cop.escenas = { [F1]: { ...ESCENA_TIPICA, surTapado: true } };

    const r = await vuelta();

    expect(llamadas).toEqual({ catalogo: 1, anclas: 1, finas: 1 });
    expect(r.lecturas).toBe(2);
    expect(lectura(1, F1)).toMatchObject({ ok: 1, etf: 0.5, motivo: null });
    expect(lectura(2, F1)).toMatchObject({ ok: 0, etf: null, motivo: "parcela_nublada", margenM: 60 });
  });
});

describe("sincronizarLandsat: las anclas son de la zona", () => {
  it("anclas ya medidas y una parcela nueva sin fila: se pide SOLO la imagen fina", async () => {
    tablas.parcels = [NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    cop.escenas = { [F1]: { frio: 300, caliente: 318, norte: 304.5, sur: 313.5 } };
    await vuelta();
    expect(escena(F1)).toMatchObject({ medida: 1, ok: 1 });
    expect(tablas.pasadas).toHaveLength(1);
    olvidarLlamadas();

    // Se da de alta otra parcela en la misma zona
    tablas.parcels = [NORTE, SUR];
    const r = await vuelta({ ahora: AHORA + HORA });

    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 1 });
    expect(r).toMatchObject({ parcelas: 2, pasadasNuevas: 0, imagenes: 1, lecturas: 1 });
    // Solo se guarda la de la nueva, con las anclas que ya estaban en la base
    expect(lecturasGuardadas().map((f) => f.parcelId)).toEqual([SUR.id]);
    expect(lectura(SUR.id, F1)).toMatchObject({ ok: 1, etf: 0.25, tsK: 313.5, tcK: 300, thK: 318 });
    // Y a la que ya estaba no se le mueve nada
    expect(lectura(NORTE.id, F1)).toMatchObject({ ok: 1, etf: 0.75, margenM: 60 });
  });

  it("si la escena guardada no sirvió, la parcela nueva hereda el motivo sin pedir ninguna imagen", async () => {
    tablas.parcels = [NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    cop.escenas = { [F1]: { ...ESCENA_TIPICA, frio: 300, caliente: 302 } };
    await vuelta();
    olvidarLlamadas();

    tablas.parcels = [NORTE, SUR];
    const r = await vuelta({ ahora: AHORA + HORA });

    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
    expect(r).toMatchObject({ pasadasNuevas: 0, imagenes: 0, lecturas: 1 });
    expect(lectura(SUR.id, F1)).toMatchObject({ ok: 0, etf: null, motivo: "sin_contraste" });
  });
});

describe("sincronizarLandsat: cuando Copernicus o la base tropiezan", () => {
  it("Copernicus falla a media vuelta: no revienta, lo medido se queda y la zona espera para reintentar", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    // La primera pasada sale completa; en la segunda se cae al pedir la imagen de las parcelas
    cop.fallaDeImagen = (ancha, fecha) => (!ancha && fecha === F2 ? "Copernicus 503: Service Unavailable" : null);

    const r = await vuelta();

    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toContain(ZONA);
    expect(r.errores[0]).toContain("Copernicus 503");
    // Lo de la primera pasada quedó guardado
    expect(r).toMatchObject({ zonas: 1, pasadasNuevas: 2, imagenes: 3, lecturas: 2 });
    expect(tablas.pasadas.map((p) => `${p.parcelId}|${p.fecha}|${p.ok}`).sort()).toEqual([`1|${F1}|1`, `2|${F1}|1`]);
    // Las anclas de la segunda también: no habrá que volver a pedirlas
    expect(escena(F2)).toMatchObject({ medida: 1, ok: 1 });
    // La zona queda para reintentar en media hora, con el error anotado y sin darla por "sin servicio"
    expect(zona().reintentarMs).toBe(AHORA + ESPERA_TRAS_FALLA_MS);
    expect(zona().reintentarMs).toBeGreaterThan(AHORA);
    expect(zona().sinServicio).toBe(0);
    expect(zona().ultimoError).toContain("Copernicus 503");

    // Antes de la media hora la zona ni se toca
    cop.fallaDeImagen = null;
    olvidarLlamadas();
    const enEspera = await vuelta({ ahora: AHORA + 10 * MINUTO });
    expect(enEspera).toMatchObject({ zonas: 0, pasadasNuevas: 0, imagenes: 0, lecturas: 0, errores: [] });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });

    // Pasada la espera se mide solo lo que faltó: la imagen fina de la segunda pasada
    olvidarLlamadas();
    const reintento = await vuelta({ ahora: AHORA + 31 * MINUTO });
    expect(llamadas.anclas).toBe(0);
    expect(llamadas.finas).toBe(1);
    expect(finas()[0].fecha).toBe(F2);
    expect(reintento).toMatchObject({ pasadasNuevas: 0, imagenes: 1, lecturas: 2, errores: [] });
    expect(tablas.pasadas).toHaveLength(4);
  });

  it("sin credenciales de Copernicus: la zona queda como sin servicio y no se insiste cada media hora", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    cop.fallaDelCatalogo = "Credenciales de Copernicus no configuradas. Ve a Configuración → API Copernicus.";

    const r = await vuelta();

    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toContain("no configuradas");
    expect(r).toMatchObject({ pasadasNuevas: 0, imagenes: 0, lecturas: 0 });
    expect(llamadas).toEqual({ catalogo: 1, anclas: 0, finas: 0 });
    expect(zona()).toMatchObject({ sinServicio: 1, reintentarMs: 0, revisadoMs: AHORA });
    expect(zona().ultimoError).toContain("no configuradas");

    // Una hora después no se vuelve a tocar a Copernicus: se espera a la revisión normal
    olvidarLlamadas();
    await vuelta({ ahora: AHORA + HORA });
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
    expect(zona().sinServicio).toBe(1);

    // Con las credenciales ya puestas, la revisión de las 12 h mide y quita la marca
    cop.fallaDelCatalogo = null;
    olvidarLlamadas();
    const ya = await vuelta({ ahora: AHORA + 13 * HORA });
    expect(llamadas).toEqual({ catalogo: 1, anclas: 1, finas: 1 });
    expect(ya).toMatchObject({ pasadasNuevas: 1, lecturas: 2, errores: [] });
    expect(zona()).toMatchObject({ sinServicio: 0, ultimoError: null });
  });

  it("un 503 del servicio de identidad NO es falta de credenciales: reintento en media hora", async () => {
    tablas.parcels = [NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    cop.fallaDelCatalogo = "Error de autenticación con Copernicus (503). Verifica tus credenciales.";
    await vuelta();
    expect(zona()).toMatchObject({ sinServicio: 0, reintentarMs: AHORA + ESPERA_TRAS_FALLA_MS });

    // Un 401 sí: ahí no tiene caso insistir
    cop.fallaDelCatalogo = "Error de autenticación con Copernicus (401). Verifica tus credenciales.";
    await vuelta({ ahora: AHORA + HORA });
    expect(zona()).toMatchObject({ sinServicio: 1, reintentarMs: 0 });
  });

  it("una parcela con un vértice en (0, 0) se deja fuera y no le quita la medición a las demás", async () => {
    const rota = { id: 7, name: "KML malo", code: "P07", polygon: JSON.stringify({ type: "Polygon", coordinates: [[[-99.205, 18.706], [-99.201, 18.706], [0, 0], [-99.205, 18.702], [-99.205, 18.706]]] }) };
    tablas.parcels = [NORTE, rota];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    const r = await vuelta();
    expect(r).toMatchObject({ parcelas: 1, lecturas: 1, errores: [] });
    expect(lectura(NORTE.id, F1)).toMatchObject({ ok: 1 });
    expect(lectura(7, F1)).toBeUndefined();
  });

  it("un invernadero dibujado DENTRO de una parcela abierta: sus pixeles no se miden, y la clave del contorno cambia", async () => {
    tablas.parcels = [NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    await vuelta();
    const sinTecho = lectura(NORTE.id, F1)!;

    // ~110 × 110 m en el centro de La Norte
    tablas.greenhouses = [{ parcelId: 99, polygon: cuadro(18.7045, -99.2035, 0.001) }] as any;
    await vuelta({ ahora: AHORA + HORA });
    const lecturas = tablas.pasadas.filter((p) => p.parcelId === NORTE.id && p.fecha === F1);
    expect(lecturas).toHaveLength(2);
    const conTecho = lecturas.find((p) => p.poligono !== sinTecho.poligono)!;
    expect(conTecho.ok).toBe(1);
    expect(conTecho.pixeles).toBeGreaterThanOrEqual(6);
    expect(conTecho.pixeles).toBeLessThan(sinTecho.pixeles);
  });

  it("el catálogo se cae por otra cosa: se reintenta en media hora y no se marca sin servicio", async () => {
    tablas.parcels = [NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    cop.fallaDelCatalogo = "Copernicus no respondió en 30 s";

    const r = await vuelta();

    expect(r.errores).toHaveLength(1);
    expect(zona()).toMatchObject({ sinServicio: 0, reintentarMs: AHORA + ESPERA_TRAS_FALLA_MS });
    expect(llamadas).toEqual({ catalogo: 1, anclas: 0, finas: 0 });

    cop.fallaDelCatalogo = null;
    olvidarLlamadas();
    const reintento = await vuelta({ ahora: AHORA + 31 * MINUTO });
    expect(llamadas).toEqual({ catalogo: 1, anclas: 1, finas: 1 });
    expect(reintento).toMatchObject({ pasadasNuevas: 1, lecturas: 1, errores: [] });
  });

  it("la base no contesta al preparar la zona: se anota el tropiezo y no revienta", async () => {
    tablas.parcels = [NORTE];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];
    fallan = [{ match: "INSERT IGNORE INTO landsatZonas", mensaje: "Connection lost" }];

    const r = await vuelta();

    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toContain("Connection lost");
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
  });

  // DEFECTO (gravedad baja) en landsatSync.ts, en el catch de sincronizarZona:
  // al fallar una IMAGEN se escribe `revisadoMs = <el valor de antes de la vuelta>`,
  // y eso pisa el `revisadoMs = ahora` que acababa de dejar la consulta al
  // catálogo de esa misma vuelta. El reintento de la media hora vuelve entonces
  // a consultar el catálogo, que se había consultado hace 31 minutos. No gasta
  // unidades de procesamiento, pero rompe el "UNA consulta al catálogo cada 12
  // horas como mucho" del encabezado del módulo. (Restaurar el valor anterior sí
  // hace falta cuando lo que falló fue el catálogo mismo.)
  it("tras fallar una imagen, el reintento no vuelve a consultar el catálogo", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    cop.fallaDeImagen = (ancha, fecha) => (!ancha && fecha === F2 ? "Copernicus 503: Service Unavailable" : null);
    await vuelta();
    expect(llamadas.catalogo).toBe(1);
    // El catálogo SÍ se consultó en esta vuelta: debería seguir anotado
    expect(zona().revisadoMs).toBe(AHORA);

    cop.fallaDeImagen = null;
    olvidarLlamadas();
    await vuelta({ ahora: AHORA + 31 * MINUTO });

    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 1 });
  });

  // DEFECTO (gravedad baja) en landsatSync.ts: `ultimoError` solo se limpia
  // cuando se consulta el catálogo. Si el tropiezo fue en una vuelta que no
  // consultó el catálogo (por ejemplo la segunda tanda del tope de 8 pasadas),
  // el reintento sale bien y el error se queda guardado: `agua.estado` sigue
  // enseñando "Copernicus 503" hasta la siguiente revisión del catálogo (hasta
  // 12 horas después), aunque ya esté todo medido.
  it("un reintento que sale bien limpia el último error de la zona", async () => {
    tablas.parcels = [NORTE];
    const fechas = Array.from({ length: 10 }, (_, k) => new Date(Date.parse("2026-08-19T00:00:00Z") - k * 6 * 86400000).toISOString().slice(0, 10));
    cop.catalogo = fechas.map((fecha) => ({ fecha, nubes: 10 }));
    await vuelta(); // las ocho primeras
    cop.fallaDeImagen = () => "Copernicus 503: Service Unavailable";
    const conFalla = await vuelta({ ahora: AHORA + HORA }); // las dos que faltaban: falla
    expect(conFalla.errores).toHaveLength(1);
    expect(zona().ultimoError).toContain("Copernicus 503");

    cop.fallaDeImagen = null;
    const reintento = await vuelta({ ahora: AHORA + HORA + 31 * MINUTO });

    expect(reintento.errores).toEqual([]);
    expect(tablas.pasadas).toHaveLength(10);
    expect(zona().ultimoError).toBeNull();
    expect((await estadoDeAguaSync()).zonas[0].ultimoError).toBeNull();
  });
});

describe("correrAguaSync", () => {
  it("no corre dos veces a la vez: la segunda devuelve null", async () => {
    tablas.parcels = [NORTE];
    let soltar!: () => void;
    clima.pausa = new Promise<void>((listo) => (soltar = listo));

    const primera = correrAguaSync();
    // La primera sigue esperando al clima
    const segunda = await correrAguaSync();
    expect(segunda).toBeNull();
    expect((await estadoDeAguaSync()).corriendo).toBe(true);

    soltar();
    const r = await primera;
    expect(r).not.toBeNull();
    expect(r!.clima).toEqual({ estado: "al-dia", dias: 0 });
    expect(r!.landsat).toMatchObject({ zonas: 1, parcelas: 1, errores: [] });
    // El clima se pidió una sola vez
    expect(clima.llamadas).toBe(1);

    // Terminada la primera, la siguiente sí corre
    clima.pausa = null;
    expect(await correrAguaSync()).not.toBeNull();
    expect(clima.llamadas).toBe(2);
    expect((await estadoDeAguaSync()).corriendo).toBe(false);
  });

  it("el respaldo del clima es el centro de las parcelas a campo abierto, sin el invernadero", async () => {
    tablas.parcels = [NORTE, INVERNADERO];
    tablas.greenhouses = [{ parcelId: INVERNADERO.id }];

    const r = await correrAguaSync({ force: true });

    expect(clima.opciones).toHaveLength(1);
    expect(clima.opciones[0].force).toBe(true);
    // El centro de La Norte (18.702 a 18.706 N, −99.205 a −99.201), no el promedio con el invernadero
    expect(clima.opciones[0].respaldo.lat).toBeCloseTo(18.704, 6);
    expect(clima.opciones[0].respaldo.lng).toBeCloseTo(-99.203, 6);
    expect(r!.landsat.parcelas).toBe(1);
  });

  it("sin parcelas a campo abierto no pide ni el clima ni el satélite", async () => {
    tablas.parcels = [INVERNADERO];
    tablas.greenhouses = [{ parcelId: INVERNADERO.id }];
    cop.catalogo = [{ fecha: F1, nubes: 10 }];

    const r = await correrAguaSync({ force: true });

    expect(clima.llamadas).toBe(0);
    expect(r!.clima).toMatchObject({ estado: "al-dia", dias: 0 });
    expect(r!.landsat.omitido).toBeTruthy();
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
  });
});

describe("estadoDeAguaSync", () => {
  it("cuenta las zonas revisadas y la última pasada despejada, leyendo solo de la base", async () => {
    tablas.parcels = [NORTE, SUR];
    cop.catalogo = [{ fecha: F1, nubes: 10 }, { fecha: F2, nubes: 5 }];
    await vuelta();
    olvidarLlamadas();

    const e = await estadoDeAguaSync();

    expect(e.zonas).toEqual([{ zona: ZONA, revisado: new Date(AHORA).toISOString(), sinServicio: false, ultimoError: null }]);
    expect(e.ultimaPasada).toBe(F1);
    expect(e.activo).toBe(false);
    expect(llamadas).toEqual({ catalogo: 0, anclas: 0, finas: 0 });
  });
});
