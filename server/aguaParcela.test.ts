/**
 * Pruebas del agua de las parcelas leída de lo guardado (aguaParcela.ts).
 *
 * Lo que se cuida:
 *  1. Leer NUNCA sale a la red: ni Copernicus ni Open-Meteo. Abrir el tablero
 *     son consultas a la base, las mismas pocas para todas las parcelas.
 *  2. SOLO CAMPO ABIERTO: un invernadero no aparece en el tablero, no tiene
 *     bloque para la IA ni renglón en el resumen semanal. Y si no se puede
 *     saber cuáles son invernaderos, no se calcula el agua de nadie.
 *  3. Lo que sale de la base llega bien al cálculo: las pasadas del contorno
 *     vigente, la orilla de la última medición, las podas y riegos de la
 *     libreta (con las fechas como las entrega MySQL).
 *
 * La base es falsa y contesta por subcadena del SQL, como en
 * parcelTelemetry.test. El cálculo (aguaCalculo.ts) y los textos
 * (aguaTexto.ts) son los de verdad.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { leerPoligono } from "../shared/poligonos";
import { claveDePoligono, puntosDeAnillo } from "./termico";
import { ETIQUETA_DE_LECTURA } from "./aguaTexto";
import type { DiaDeClima } from "./et0Referencia";

/* ─────────────────────────── la base falsa ─────────────────────────── */

interface Sentencia {
  sql: string;
  params: any[];
}

const dialecto = new MySqlDialect();

/**
 * Responde con la PRIMERA entrada cuyo texto aparezca en el SQL: las
 * subcadenas tienen que ser únicas y las más específicas van antes.
 */
let respuestas: { match: string; rows: any[] | ((s: Sentencia) => any[]) }[] = [];
/** TODO lo que se ejecutó, con su texto y sus parámetros */
let ejecutadas: Sentencia[] = [];
/** Subcadenas de las consultas que deben fallar */
let fallan: string[] = [];
let sinBase = false;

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

/* ─────────────────────────── el clima guardado ─────────────────────────── */

const HOY = "2026-08-20";
let clima: { serie: DiaDeClima[]; pedidos: any[][] };

vi.mock("./climaEt0", () => ({
  hoyMx: () => HOY,
  leerClima: async (...args: any[]) => {
    clima.pedidos.push(args);
    return clima.serie;
  },
}));

/* ─────────────────────────── el satélite, que NO se debe tocar ─────────────────────────── */

const satelite = { importados: [] as string[], llamadas: [] as string[] };
const red: string[] = [];

/** Un módulo en el que cualquier función que se llame queda anotada y lanza */
function prohibido(modulo: string, funciones: string[]) {
  satelite.importados.push(modulo);
  return Object.fromEntries(
    funciones.map((f) => [
      f,
      (..._args: any[]) => {
        satelite.llamadas.push(`${modulo}.${f}`);
        throw new Error(`aguaParcela no debe llamar a ${modulo}.${f}`);
      },
    ]),
  );
}

vi.mock("./landsatService", () => prohibido("landsatService", ["pasadasDeLandsat", "imagenTermica"]));
vi.mock("./copernicusService", () =>
  prohibido("copernicusService", ["getAccessToken", "listClearPasses", "getIndexHistory", "getIndexMapImage", "getParcelVigor"]),
);

// El módulo bajo prueba se carga DESPUÉS de los mocks
const {
  parcelasDeCampoAbierto, invernaderosEstricto, leerAgua, aguaDelTablero, aguaDeUnaParcela, aguaParaIA, aguaParaElSemanal,
  ultimaPasadaDeLandsat, textosDeAgua,
} = await import("./aguaParcela");

/* ─────────────────────────── los datos de prueba ─────────────────────────── */

/** Todas las parcelas de prueba caen en la misma zona de ~5 km */
const ZONA = "18.70_-99.20";

/** El anillo del cuadro número n (~440 × 420 m), uno junto al otro de oeste a este */
function anillo(n: number): number[][] {
  const latN = 18.706;
  const lngO = -99.22 + n * 0.006;
  return [[lngO, latN], [lngO + 0.004, latN], [lngO + 0.004, latN - 0.004], [lngO, latN - 0.004], [lngO, latN]];
}
/** Como lo deja la carga de KML: GeoJSON */
const cuadro = (n: number) => JSON.stringify({ type: "Polygon", coordinates: [anillo(n)] });
/** El formato viejo: lista de { lat, lng }, sin cerrar */
const cuadroViejo = (n: number) => JSON.stringify(anillo(n).slice(0, 4).map(([lng, lat]) => ({ lat, lng })));

/** La clave del contorno, como la calcula el sistema al medir */
const claveDe = (polygon: string) => claveDePoligono(puntosDeAnillo(leerPoligono(polygon)!.coordinates[0]));

interface FilaDeParcela {
  id: number;
  name: string | null;
  code: string | null;
  polygon: string | null;
  isActive?: number;
}
const parcela = (id: number, name: string, n = id): FilaDeParcela => ({ id, name, code: `P${String(id).padStart(2, "0")}`, polygon: cuadro(n), isActive: 1 });

/** Una fila de landsatPasadas como la entrega mysql2: los DECIMAL en texto */
function pasada(p: FilaDeParcela, fecha: string, etf: number | null, extra: Record<string, any> = {}) {
  return {
    parcelId: p.id,
    poligono: claveDe(p.polygon!),
    fecha,
    ok: etf != null ? 1 : 0,
    etf: etf != null ? etf.toFixed(3) : null,
    motivo: etf != null ? null : "nublada",
    margenM: 60,
    ...extra,
  };
}
/** Una captura de Sentinel-2 en parcelSatelliteHistory */
const captura = (p: FilaDeParcela, fecha: string, ndvi: number, clearPct: number | null = 98) => ({
  parcelId: p.id, captureDate: fecha, ndviMean: ndvi.toFixed(3), clearPct,
});
/** Una labor de la libreta, ya con los alias de la consulta */
const labor = (p: FilaDeParcela, tipo: "poda" | "riego", fecha: unknown) => ({ parcelId: p.id, tipo, fecha });

/** Diez días de clima medido que terminan antier, todos con la misma ET0 de referencia */
function climaParejo(et0 = 5): DiaDeClima[] {
  return Array.from({ length: 10 }, (_, k) => {
    const date = new Date(Date.parse("2026-08-18T00:00:00Z") - (9 - k) * 86400000).toISOString().slice(0, 10);
    return { date, tempMax: 31, tempMin: 18, precip: 0, et0 };
  });
}

/** Dos capturas parejas y recientes: con NDVI 0.70 el Kc del satélite es el pleno (0.90) */
const follaje = (p: FilaDeParcela, ndvi = 0.7) => [captura(p, "2026-08-04", ndvi), captura(p, "2026-08-14", ndvi)];

/** Arma lo que contesta la base. Lo que no se pasa, viene vacío. */
function preparar(o: {
  parcelas: FilaDeParcela[];
  invernaderos?: number[];
  pasadas?: any[];
  capturas?: any[];
  labores?: any[];
  zonas?: any[];
}) {
  respuestas = [
    { match: "FROM greenhouses", rows: (o.invernaderos ?? []).map((parcelId) => ({ parcelId })) },
    {
      match: "FROM parcels",
      // La base solo entrega las activas si la consulta lo pide, y en el orden que se pide
      rows: (s) =>
        o.parcelas
          .filter((p) => !s.sql.includes("isActive = 1") || p.isActive === 1)
          .sort((a, b) => (s.sql.includes("ORDER BY name ASC") ? String(a.name ?? "").localeCompare(String(b.name ?? ""), "es") : 0)),
    },
    {
      match: "SELECT MAX(fecha) AS ultima FROM landsatPasadas",
      rows: (s) => [{
        ultima: (o.pasadas ?? []).filter((f) => f.parcelId === s.params[0] && f.ok === 1).map((f) => f.fecha).sort().pop() ?? null,
      }],
    },
    {
      match: "FROM landsatPasadas",
      // WHERE parcelId IN (…) AND (fecha >= ? OR motivo = 'parcela_chica') ORDER BY fecha ASC
      rows: (s) => {
        const ids = s.params.slice(0, -1);
        const desde = s.params[s.params.length - 1];
        const conChicas = s.sql.includes("OR motivo = 'parcela_chica'");
        const filas = (o.pasadas ?? []).filter(
          (f) => ids.includes(f.parcelId) && (f.fecha >= desde || (conChicas && f.motivo === "parcela_chica")),
        );
        return s.sql.includes("ORDER BY fecha ASC") ? filas.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0)) : filas;
      },
    },
    { match: "FROM parcelSatelliteHistory", rows: o.capturas ?? [] },
    { match: "FROM fieldActivities", rows: o.labores ?? [] },
    { match: "FROM landsatZonas", rows: o.zonas ?? [] },
  ];
}

const consultasA = (tabla: string) => ejecutadas.filter((s) => s.sql.includes(tabla));

beforeEach(() => {
  respuestas = [];
  ejecutadas = [];
  fallan = [];
  sinBase = false;
  clima = { serie: climaParejo(), pedidos: [] };
  satelite.llamadas = [];
  red.length = 0;
  vi.stubGlobal("fetch", async (url: any) => {
    red.push(String(url));
    throw new Error("aguaParcela no debe salir a la red");
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // En NINGUNA prueba de este archivo se toca el satélite ni la red
  expect(satelite.llamadas).toEqual([]);
  expect(red).toEqual([]);
});

/* ─────────────────────────── las pruebas ─────────────────────────── */

describe("leer el agua no sale a la red", () => {
  const A = parcela(1, "Alfa");
  const B = parcela(2, "Beta");
  const INV = parcela(9, "Invernadero 1");

  it("el tablero, una parcela, la IA y el semanal salen de la base: ni Copernicus ni Open-Meteo", async () => {
    preparar({
      parcelas: [A, B, INV],
      invernaderos: [INV.id],
      pasadas: [pasada(A, "2026-08-15", 0.5), pasada(B, "2026-08-15", 0.9)],
      capturas: [...follaje(A), ...follaje(B)],
    });

    const tablero = await aguaDelTablero();
    const una = await aguaDeUnaParcela(A.id);
    const ia = await aguaParaIA(A.id);
    const semanal = await aguaParaElSemanal();
    const ultima = await ultimaPasadaDeLandsat(A.id);

    // Sí hubo resultado en todos…
    expect(tablero.parcelas).toHaveLength(2);
    expect(una.aplica).toBe(true);
    expect(ia).not.toBeNull();
    expect(semanal.lineas).toHaveLength(2);
    expect(ultima).toBe("2026-08-15");
    // …y ni una llamada al satélite ni a la red
    expect(satelite.llamadas).toEqual([]);
    expect(red).toEqual([]);
    // Es más: ni landsatService ni copernicusService llegaron a cargarse
    expect(satelite.importados).toEqual([]);
  });

  it("aguaParcela.ts no importa landsatService ni copernicusService, ni usa fetch", () => {
    const fuente = readFileSync(fileURLToPath(new URL("./aguaParcela.ts", import.meta.url)), "utf8");
    const importados = Array.from(fuente.matchAll(/from\s+"([^"]+)"/g)).map((m) => m[1]);
    expect(importados).not.toContain("./landsatService");
    expect(importados).not.toContain("./copernicusService");
    expect(importados).not.toContain("./landsatSync");
    expect(fuente).not.toMatch(/\bfetch\s*\(/);
    expect(fuente).not.toMatch(/import\(\s*"\.\/(landsatService|copernicusService|landsatSync)"\s*\)/);
  });

  it("el tablero son seis consultas para todas las parcelas, no cuatro por parcela", async () => {
    const parcelas = [1, 2, 3, 4, 5].map((id) => parcela(id, `Parcela ${id}`));
    preparar({ parcelas, pasadas: parcelas.map((p) => pasada(p, "2026-08-15", 0.5)), capturas: parcelas.flatMap((p) => follaje(p)) });

    const t = await aguaDelTablero();

    expect(t.parcelas).toHaveLength(5);
    // greenhouses + parcels + pasadas + capturas + libreta + zonas
    expect(ejecutadas).toHaveLength(6);
    // Las cuatro del agua piden a todas las parcelas de una vez
    for (const tabla of ["FROM landsatPasadas", "FROM parcelSatelliteHistory", "FROM fieldActivities"]) {
      expect(consultasA(tabla)).toHaveLength(1);
      expect(consultasA(tabla)[0].params.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
    }
    // El clima se lee guardado, una vez: 60 días de historia más dos semanas, hasta hoy
    expect(clima.pedidos).toHaveLength(1);
    expect(clima.pedidos[0].slice(0, 2)).toEqual(["2026-06-07", HOY]);
  });
});

describe("parcelasDeCampoAbierto", () => {
  it("deja fuera invernaderos, inactivas y parcelas sin polígono válido; acepta los dos formatos", async () => {
    preparar({
      invernaderos: [3],
      parcelas: [
        { id: 1, name: "Con GeoJSON", code: "P01", polygon: cuadro(0), isActive: 1 },
        { id: 2, name: "Con lista vieja", code: "P02", polygon: cuadroViejo(0), isActive: 1 },
        { id: 3, name: "Invernadero 1", code: "INV1", polygon: cuadro(1), isActive: 1 },
        { id: 4, name: "Inactiva", code: "P04", polygon: cuadro(2), isActive: 0 },
        { id: 5, name: "Sin nada", code: "P05", polygon: "", isActive: 1 },
        { id: 6, name: "Lista vacía", code: "P06", polygon: "[]", isActive: 1 },
        { id: 7, name: "JSON roto", code: "P07", polygon: '{"type":"Polygon","coordinates":[[[-99.2,18.7],', isActive: 1 },
        { id: 8, name: "Nula", code: "P08", polygon: null, isActive: 1 },
        { id: 9, name: "Dos esquinas", code: "P09", polygon: JSON.stringify({ type: "Polygon", coordinates: [[[-99.2, 18.7], [-99.19, 18.7], [-99.2, 18.7]]] }), isActive: 1 },
        { id: 10, name: "", code: "P10", polygon: cuadro(3), isActive: 1 },
        { id: 11, name: null, code: null, polygon: cuadro(4), isActive: 1 },
      ],
    });

    const r = await parcelasDeCampoAbierto();

    expect(r).not.toBeNull();
    expect(r!.map((p) => p.id).sort((a, b) => a - b)).toEqual([1, 2, 10, 11]);
    // Las inactivas las quita la propia consulta
    expect(consultasA("FROM parcels")[0].sql).toContain("WHERE isActive = 1");

    const porId = new Map(r!.map((p) => [p.id, p]));
    // Los dos formatos del MISMO contorno dan los mismos puntos, la misma clave y la misma zona
    expect(porId.get(1)!.poligono).toHaveLength(4);
    expect(porId.get(2)!.poligono).toEqual(porId.get(1)!.poligono);
    expect(porId.get(2)!.clave).toBe(porId.get(1)!.clave);
    expect(porId.get(1)!.clave).toBe(claveDe(cuadro(0)));
    expect(porId.get(1)!.zona).toEqual({ clave: ZONA, lat: 18.7, lng: -99.2 });
    expect(porId.get(10)!.clave).not.toBe(porId.get(1)!.clave);
    // El nombre: el de la parcela, si no su código, si no su número
    expect(porId.get(1)!.nombre).toBe("Con GeoJSON");
    expect(porId.get(10)!.nombre).toBe("P10");
    expect(porId.get(11)!.nombre).toBe("Parcela 11");
  });

  it("si no se puede leer cuáles son invernaderos devuelve null, y nadie calcula nada", async () => {
    const A = parcela(1, "Alfa");
    preparar({ parcelas: [A], pasadas: [pasada(A, "2026-08-15", 0.5)], capturas: follaje(A) });
    fallan = ["FROM greenhouses"];

    expect(await invernaderosEstricto()).toBeNull();
    expect(await parcelasDeCampoAbierto()).toBeNull();
    expect(await aguaDelTablero()).toEqual({ disponible: false, hoy: HOY, parcelas: [], clima: null });
    expect(await aguaDeUnaParcela(A.id)).toEqual({ aplica: false, motivo: "no_disponible" });
    expect(await aguaParaIA(A.id)).toBeNull();
    expect(await aguaParaElSemanal([A.id])).toEqual({ lineas: [], aguas: [], sinMedicion: 0 });

    // Lo único que se intentó fue leer los invernaderos: ni parcelas ni pasadas ni clima
    expect(ejecutadas.length).toBeGreaterThan(0);
    expect(ejecutadas.every((s) => s.sql.includes("FROM greenhouses"))).toBe(true);
    expect(clima.pedidos).toEqual([]);
  });

  it("sin base, o si no se pueden leer las parcelas, tampoco hay tablero", async () => {
    const A = parcela(1, "Alfa");
    preparar({ parcelas: [A] });

    fallan = ["FROM parcels"];
    expect(await parcelasDeCampoAbierto()).toBeNull();
    expect((await aguaDelTablero()).disponible).toBe(false);

    fallan = [];
    sinBase = true;
    expect(await invernaderosEstricto()).toBeNull();
    expect(await parcelasDeCampoAbierto()).toBeNull();
    expect((await aguaDelTablero()).disponible).toBe(false);
    expect(await ultimaPasadaDeLandsat(A.id)).toBeNull();
  });
});

describe("aguaDeUnaParcela", () => {
  const A = parcela(1, "Alfa");
  const INV = parcela(9, "Invernadero 1");
  const SIN = { id: 7, name: "Sin dibujo", code: "P07", polygon: "", isActive: 1 };

  it("un invernadero no aplica, y ni se leen sus pasadas", async () => {
    // Aunque tuviera pasadas guardadas de cuando no era invernadero
    preparar({ parcelas: [A, INV, SIN], invernaderos: [INV.id], pasadas: [pasada(INV, "2026-08-15", 0.5)], capturas: follaje(INV) });

    expect(await aguaDeUnaParcela(INV.id)).toEqual({ aplica: false, motivo: "invernadero" });

    expect(consultasA("landsatPasadas")).toEqual([]);
    expect(consultasA("parcelSatelliteHistory")).toEqual([]);
    expect(clima.pedidos).toEqual([]);
  });

  it("una parcela sin polígono (o que no existe) contesta 'sin_poligono'", async () => {
    preparar({ parcelas: [A, INV, SIN], invernaderos: [INV.id] });

    expect(await aguaDeUnaParcela(SIN.id)).toEqual({ aplica: false, motivo: "sin_poligono" });
    expect(await aguaDeUnaParcela(12345)).toEqual({ aplica: false, motivo: "sin_poligono" });
    expect(consultasA("landsatPasadas")).toEqual([]);
  });

  it("a campo abierto: la demanda, la ET real y el veredicto, con sus textos", async () => {
    preparar({ parcelas: [A, INV], invernaderos: [INV.id], pasadas: [pasada(A, "2026-08-15", 0.5)], capturas: follaje(A) });

    const r = await aguaDeUnaParcela(A.id);

    expect(r.aplica).toBe(true);
    if (!r.aplica) return;
    expect(r).toMatchObject({ parcelId: 1, nombre: "Alfa" });
    expect(r.agua.hoy).toBe(HOY);
    // ET0 5.0 × Kc 0.90 (NDVI 0.70) = 4.5 mm/día de demanda, en la semana que termina antier
    expect(r.agua.demanda).toMatchObject({
      ok: true, desde: "2026-08-12", hasta: "2026-08-18", diasConEt0: 7, et0: 5, etc: 4.5, kc: 0.9, kcFuente: "satelite",
      ndvi: 0.7, fechaNdvi: "2026-08-14", diasNdvi: 6,
    });
    // ETf 0.50 × ET0 5.0 = 2.5 mm/día: el 56 % de la demanda → 'bajo'
    expect(r.agua.real).toMatchObject({
      ok: true, etReal: 2.5, etf: 0.5, et0: 5, fechaUltima: "2026-08-15", diasUltima: 5, vieja: false, n: 1,
      confianza: "alta", margenM: 60, etc: 4.5, pctDemanda: 56, lectura: "bajo", sinJuicioPor: null,
    });
    expect(r.agua.serie).toEqual([{ fecha: "2026-08-15", etf: 0.5, etRealMm: 2.5 }]);
    expect(r.textos.etiqueta).toBe(ETIQUETA_DE_LECTURA.bajo);
    expect(r.textos.sinDato).toBeNull();
    expect(r.textos.confianza).toMatch(/^alta/);
    // Solo se pidió lo de ESA parcela
    expect(consultasA("FROM landsatPasadas")[0].params).toEqual([1, "2026-06-21"]);
  });
});

describe("leerAgua: lo que llega de la base al cálculo", () => {
  const A = parcela(1, "Alfa");
  const B = parcela(2, "Beta");

  /** El agua de A con lo que se haya preparado */
  async function aguaDeA() {
    const r = await aguaDeUnaParcela(A.id);
    if (!r.aplica) throw new Error(`se esperaba que aplicara: ${r.motivo}`);
    return r.agua;
  }

  it("las pasadas medidas con OTRO contorno no cuentan", async () => {
    const viejo = "0123456789abcdef";
    expect(viejo).not.toBe(claveDe(A.polygon!));

    // Solo hay pasadas del contorno anterior: es como si no se hubiera medido
    preparar({ parcelas: [A], capturas: follaje(A), pasadas: [pasada(A, "2026-08-15", 0.2, { poligono: viejo })] });
    const sinMedir = await aguaDeA();
    expect(sinMedir.real).toEqual({ ok: false, motivo: "pendiente" });
    expect(sinMedir.serie).toEqual([]);

    // Con las dos, manda la del contorno vigente aunque sea más vieja
    ejecutadas = [];
    preparar({
      parcelas: [A],
      capturas: follaje(A),
      pasadas: [pasada(A, "2026-08-15", 0.2, { poligono: viejo, margenM: 30 }), pasada(A, "2026-08-07", 0.9)],
    });
    const conLaSuya = await aguaDeA();
    expect(conLaSuya.real).toMatchObject({ ok: true, etf: 0.9, n: 1, fechaUltima: "2026-08-07", margenM: 60, confianza: "alta" });
    expect(conLaSuya.serie.map((p) => p.fecha)).toEqual(["2026-08-07"]);
  });

  it("las pasadas de otra parcela tampoco se mezclan", async () => {
    preparar({
      parcelas: [A, B],
      capturas: [...follaje(A), ...follaje(B)],
      pasadas: [pasada(A, "2026-08-15", 0.9), pasada(B, "2026-08-15", 0.5), pasada(B, "2026-08-07", 0.5)],
    });

    const aguas = await leerAgua((await parcelasDeCampoAbierto())!, HOY);

    expect(aguas.get(A.id)!.real).toMatchObject({ ok: true, etf: 0.9, n: 1 });
    expect(aguas.get(B.id)!.real).toMatchObject({ ok: true, etf: 0.5, n: 2 });
  });

  it("el margen (y con él la confianza) sale de la medición más reciente", async () => {
    // La base las entrega ordenadas por fecha porque la consulta lo pide; aquí van revueltas
    preparar({
      parcelas: [A],
      capturas: follaje(A),
      pasadas: [pasada(A, "2026-08-15", 0.9, { margenM: 30 }), pasada(A, "2026-07-30", 0.9, { margenM: 60 }), pasada(A, "2026-08-07", 0.9, { margenM: 45 })],
    });
    const angosta = await aguaDeA();
    expect(consultasA("FROM landsatPasadas")[0].sql).toContain("ORDER BY fecha ASC");
    expect(angosta.real).toMatchObject({ ok: true, margenM: 30, confianza: "baja", lectura: null, sinJuicioPor: "confianza_baja" });

    // Al revés: la última medición fue con la orilla completa
    preparar({
      parcelas: [A],
      capturas: follaje(A),
      pasadas: [pasada(A, "2026-08-15", 0.9, { margenM: 60 }), pasada(A, "2026-08-07", 0.9, { margenM: 30 })],
    });
    const ancha = await aguaDeA();
    expect(ancha.real).toMatchObject({ ok: true, margenM: 60, confianza: "alta", lectura: "acorde" });
  });

  it("una fila 'parcela_chica' deja la ET real sin medición por ese motivo, por vieja que sea", async () => {
    // Se anotó hace más de 60 días: la consulta la trae igual
    preparar({
      parcelas: [A],
      capturas: follaje(A),
      pasadas: [pasada(A, "2026-05-02", null, { motivo: "parcela_chica", margenM: 0 })],
    });

    const agua = await aguaDeA();

    expect(agua.real).toEqual({ ok: false, motivo: "parcela_chica" });
    expect(agua.nubladas).toBe(0);
    expect(textosDeAgua(agua).sinDato).toMatch(/^La parcela es muy chica/);
    // La demanda sí se calcula: es del clima y del follaje, no del térmico
    expect(agua.demanda.ok).toBe(true);
  });

  it("zona sin servicio y sin pasadas → 'sin_servicio'; con pasadas, la medición manda", async () => {
    preparar({ parcelas: [A], capturas: follaje(A), zonas: [{ zona: ZONA, sinServicio: 1 }] });
    expect((await aguaDeA()).real).toEqual({ ok: false, motivo: "sin_servicio" });

    // La marca es de SU zona: la de otra no le toca
    preparar({ parcelas: [A], capturas: follaje(A), zonas: [{ zona: "18.80_-99.20", sinServicio: 1 }, { zona: ZONA, sinServicio: 0 }] });
    expect((await aguaDeA()).real).toEqual({ ok: false, motivo: "pendiente" });

    // Con algo ya medido, que hoy no haya servicio no borra la lectura
    preparar({ parcelas: [A], capturas: follaje(A), zonas: [{ zona: ZONA, sinServicio: 1 }], pasadas: [pasada(A, "2026-08-15", 0.9)] });
    expect((await aguaDeA()).real).toMatchObject({ ok: true, etf: 0.9 });
  });

  it("las nubladas y las que no dieron anclas se cuentan aparte", async () => {
    preparar({
      parcelas: [A],
      capturas: follaje(A),
      pasadas: [
        pasada(A, "2026-08-15", 0.9),
        pasada(A, "2026-08-07", null, { motivo: "nublada" }),
        pasada(A, "2026-07-30", null, { motivo: "parcela_nublada" }),
        pasada(A, "2026-07-22", null, { motivo: "sin_contraste" }),
      ],
    });

    const agua = await aguaDeA();

    expect(agua.real).toMatchObject({ ok: true, n: 1 });
    expect(agua.nubladas).toBe(2);
    expect(agua.sinAnclas).toBe(1);
  });

  it("el último riego de la libreta llega al cálculo, con las fechas como las entrega MySQL (Date)", async () => {
    preparar({
      parcelas: [A, B],
      capturas: follaje(A),
      pasadas: [pasada(A, "2026-08-15", 0.5)],
      labores: [
        // Una columna DATE llega como medianoche local
        labor(A, "riego", new Date(2026, 7, 5)),
        labor(A, "riego", new Date(2026, 7, 12)),
        // Uno en curso con fecha de la semana que viene: todavía no cuenta
        labor(A, "riego", new Date(2026, 7, 25)),
        // El de otra parcela no es suyo
        labor(B, "riego", new Date(2026, 7, 19)),
      ],
    });

    const agua = await aguaDeA();

    expect(agua.ultimoRiego).toEqual({ fecha: "2026-08-12", dias: 8 });
    // La consulta pide solo podas y riegos hechos o en curso, de los últimos 180 días
    const q = consultasA("FROM fieldActivities")[0];
    expect(q.sql).toContain("a.activityType IN ('poda', 'riego')");
    expect(q.sql).toContain("a.status IN ('completada', 'en_progreso')");
    expect(q.params).toEqual([1, "2026-02-21"]);
  });

  it("las fechas de la libreta también se leen si llegan como texto, y sin riegos queda en null", async () => {
    preparar({
      parcelas: [A],
      capturas: follaje(A),
      labores: [labor(A, "riego", "2026-08-09"), labor(A, "riego", "2026-08-11 00:00:00"), labor(A, "riego", null), labor(A, "riego", new Date(NaN))],
    });
    expect((await aguaDeA()).ultimoRiego).toEqual({ fecha: "2026-08-11", dias: 9 });

    preparar({ parcelas: [A], capturas: follaje(A), labores: [labor(A, "poda", "2026-08-11")] });
    expect((await aguaDeA()).ultimoRiego).toBeNull();
  });

  it("una poda de la libreta confirma la caída del NDVI y la demanda baja con ella", async () => {
    // El follaje venía en 0.70 y la última imagen despejada lo da en 0.45
    const capturas = [captura(A, "2026-07-28", 0.7), captura(A, "2026-08-04", 0.7), captura(A, "2026-08-14", 0.45)];

    // Sin poda registrada la caída no se confirma: se sigue con el follaje de antes
    preparar({ parcelas: [A], capturas });
    const sinPoda = await aguaDeA();
    expect(sinPoda.demanda).toMatchObject({ ok: true, kcFuente: "satelite", ndvi: 0.7, kc: 0.9, etc: 4.5 });

    // Con la poda del 10 de agosto (entre las dos imágenes) manda la última imagen
    preparar({ parcelas: [A], capturas, labores: [labor(A, "poda", new Date(2026, 7, 10))] });
    const conPoda = await aguaDeA();
    expect(conPoda.demanda).toMatchObject({ ok: true, kcFuente: "satelite", ndvi: 0.45, fechaNdvi: "2026-08-14" });
    if (!conPoda.demanda.ok) return;
    expect(conPoda.demanda.kc).toBeLessThan(0.9);
    expect(conPoda.demanda.etc).toBeLessThan(4.5);

    // Una poda de OTRA parcela no confirma nada en esta
    preparar({ parcelas: [A, B], capturas, labores: [labor(B, "poda", new Date(2026, 7, 10))] });
    expect((await aguaDeA()).demanda).toMatchObject({ ok: true, ndvi: 0.7 });
  });

  it("los DECIMAL que llegan como texto se leen como números, y una captura sin NDVI no cuenta", async () => {
    preparar({
      parcelas: [A],
      pasadas: [{ parcelId: 1, poligono: claveDe(A.polygon!), fecha: "2026-08-15", ok: 1, etf: "0.500", motivo: null, margenM: 60 }],
      capturas: [
        { parcelId: 1, captureDate: "2026-08-04", ndviMean: "0.700", clearPct: 98 },
        { parcelId: 1, captureDate: "2026-08-14", ndviMean: "0.700", clearPct: null },
        { parcelId: 1, captureDate: "2026-08-16", ndviMean: null, clearPct: 40 },
      ],
    });

    const agua = await aguaDeA();

    expect(agua.real).toMatchObject({ ok: true, etf: 0.5, etReal: 2.5 });
    expect(agua.demanda).toMatchObject({ ok: true, ndvi: 0.7, fechaNdvi: "2026-08-14" });
  });

  it("si falla UNA de las consultas las demás siguen y hay resultado", async () => {
    const datos = {
      parcelas: [A],
      capturas: follaje(A),
      pasadas: [pasada(A, "2026-08-15", 0.5)],
      labores: [labor(A, "riego", new Date(2026, 7, 12))],
      zonas: [{ zona: ZONA, sinServicio: 0 }],
    };

    // Sin la libreta: lo medido y la demanda salen igual; solo falta el riego
    preparar(datos);
    fallan = ["FROM fieldActivities"];
    const sinLibreta = await aguaDeA();
    expect(sinLibreta.real).toMatchObject({ ok: true, etReal: 2.5, lectura: "bajo" });
    expect(sinLibreta.demanda).toMatchObject({ ok: true, etc: 4.5 });
    expect(sinLibreta.ultimoRiego).toBeNull();

    // Sin las pasadas: no hay ET real, pero sí demanda y riego
    fallan = ["FROM landsatPasadas"];
    const sinPasadas = await aguaDeA();
    expect(sinPasadas.real).toEqual({ ok: false, motivo: "pendiente" });
    expect(sinPasadas.demanda).toMatchObject({ ok: true, etc: 4.5 });
    expect(sinPasadas.ultimoRiego).toEqual({ fecha: "2026-08-12", dias: 8 });

    // Sin las capturas: la ET real sale, pero no se compara con una demanda sin imagen
    fallan = ["FROM parcelSatelliteHistory"];
    const sinCapturas = await aguaDeA();
    expect(sinCapturas.real).toMatchObject({ ok: true, etReal: 2.5, lectura: null, sinJuicioPor: "demanda_sin_imagen" });
    expect(sinCapturas.demanda).toMatchObject({ ok: true, kcFuente: "tabla", sateliteMotivo: "sin_imagen" });

    // Sin el estado de las zonas: todo lo demás, completo
    fallan = ["FROM landsatZonas"];
    expect((await aguaDeA()).real).toMatchObject({ ok: true, lectura: "bajo" });
  });

  it("sin clima guardado no hay cifras en mm, y lo dice en vez de inventar", async () => {
    clima.serie = [];
    preparar({ parcelas: [A], capturas: follaje(A), pasadas: [pasada(A, "2026-08-15", 0.5)] });

    const agua = await aguaDeA();

    expect(agua.demanda).toEqual({ ok: false, motivo: "sin_clima" });
    expect(agua.real).toEqual({ ok: false, motivo: "sin_et0" });
    // La fracción medida sí se enseña en la serie, sin milímetros
    expect(agua.serie).toEqual([{ fecha: "2026-08-15", etf: 0.5, etRealMm: null }]);
  });

  it("si el clima ya viene leído no se vuelve a leer", async () => {
    preparar({ parcelas: [A], capturas: follaje(A), pasadas: [pasada(A, "2026-08-15", 0.5)] });
    const parcelas = (await parcelasDeCampoAbierto())!;

    const aguas = await leerAgua(parcelas, HOY, climaParejo(4));

    expect(clima.pedidos).toEqual([]);
    expect(aguas.get(A.id)!.real).toMatchObject({ ok: true, et0: 4, etReal: 2 });
    // Y sin parcelas no se consulta nada
    ejecutadas = [];
    expect((await leerAgua([], HOY)).size).toBe(0);
    expect(ejecutadas).toEqual([]);
  });
});

describe("aguaDelTablero", () => {
  it("ordena primero lo que pide atención: 'bajo', luego 'alto', 'acorde', sin juicio y sin medición", async () => {
    const alfa = parcela(1, "Alfa");
    const beta = parcela(2, "Beta");
    const colina = parcela(3, "Colina");
    const delta = parcela(4, "Delta");
    const gama = parcela(5, "Gama");
    const zeta = parcela(6, "Zeta");
    const inv = parcela(9, "Invernadero 1", 0);
    preparar({
      parcelas: [alfa, beta, colina, delta, gama, zeta, inv],
      invernaderos: [inv.id],
      capturas: [
        ...follaje(alfa), ...follaje(beta), ...follaje(colina), ...follaje(delta), ...follaje(zeta),
        // Menos follaje: pide menos, y con la misma ET real queda por encima de su demanda
        ...follaje(gama, 0.48),
        ...follaje(inv),
      ],
      pasadas: [
        pasada(alfa, "2026-08-15", 0.9), // 100 % de la demanda → acorde
        // Beta no tiene pasadas → sin medición
        pasada(colina, "2026-08-15", 0.5), // 56 % → bajo
        pasada(delta, "2026-08-15", 0.5), // 56 % → bajo
        pasada(gama, "2026-08-15", 0.9), // 143 % → alto
        pasada(zeta, "2026-08-15", 0.5, { margenM: 30 }), // confianza baja → no se compara
        pasada(inv, "2026-08-15", 0.1),
      ],
    });

    const t = await aguaDelTablero();

    expect(t.disponible).toBe(true);
    expect(t.hoy).toBe(HOY);
    expect(t.parcelas.map((p) => p.nombre)).toEqual(["Colina", "Delta", "Gama", "Alfa", "Zeta", "Beta"]);
    expect(t.parcelas.map((p) => (p.agua.real.ok ? p.agua.real.lectura : p.agua.real.motivo))).toEqual([
      "bajo", "bajo", "alto", "acorde", null, "pendiente",
    ]);
    // El invernadero no aparece, ni con sus pasadas guardadas
    expect(t.parcelas.some((p) => p.parcelId === inv.id)).toBe(false);
    for (const tabla of ["FROM landsatPasadas", "FROM parcelSatelliteHistory", "FROM fieldActivities"]) {
      expect(consultasA(tabla)[0].params).not.toContain(inv.id);
    }

    // La semana de clima que sostiene las cifras
    expect(t.clima).toEqual({ desde: "2026-08-12", hasta: "2026-08-18", et0: 5 });

    // Los textos ya vienen resueltos para la pantalla
    const de = (nombre: string) => t.parcelas.find((p) => p.nombre === nombre)!;
    expect(de("Colina").textos).toMatchObject({ etiqueta: ETIQUETA_DE_LECTURA.bajo, sinJuicio: null, sinDato: null });
    expect(de("Gama").textos.etiqueta).toBe(ETIQUETA_DE_LECTURA.alto);
    expect(de("Alfa").textos.etiqueta).toBe(ETIQUETA_DE_LECTURA.acorde);
    expect(de("Zeta").textos.etiqueta).toBeNull();
    expect(de("Zeta").textos.sinJuicio).toMatch(/^No se compara con la demanda: /);
    expect(de("Zeta").textos.confianza).toMatch(/^baja/);
    expect(de("Beta").textos).toMatchObject({ etiqueta: null, sinJuicio: null, confianza: null });
    expect(de("Beta").textos.sinDato).toMatch(/^Todavía no se ha medido .+\.$/);
  });

  it("sin clima guardado el tablero sale, sin la semana de clima", async () => {
    clima.serie = [];
    const alfa = parcela(1, "Alfa");
    preparar({ parcelas: [alfa], pasadas: [pasada(alfa, "2026-08-15", 0.9)] });

    const t = await aguaDelTablero();

    expect(t.disponible).toBe(true);
    expect(t.parcelas).toHaveLength(1);
    expect(t.clima).toBeNull();
  });

  it("sin parcelas a campo abierto el tablero está disponible y vacío", async () => {
    const inv = parcela(9, "Invernadero 1");
    preparar({ parcelas: [inv], invernaderos: [inv.id] });

    expect(await aguaDelTablero()).toEqual({ disponible: true, hoy: HOY, parcelas: [], clima: null });
    expect(consultasA("landsatPasadas")).toEqual([]);
  });
});

describe("el agua para la IA y para el resumen semanal", () => {
  const A = parcela(1, "Alfa");
  const B = parcela(2, "Beta");
  const C = parcela(3, "Colina");
  const INV = parcela(9, "Invernadero 1");
  const datos = () => ({
    parcelas: [A, B, C, INV],
    invernaderos: [INV.id],
    capturas: [...follaje(A), ...follaje(B), ...follaje(C), ...follaje(INV)],
    pasadas: [pasada(A, "2026-08-15", 0.5), pasada(C, "2026-08-15", 0.9), pasada(INV, "2026-08-15", 0.3)],
    labores: [labor(A, "riego", new Date(2026, 7, 12))],
  });

  it("aguaParaIA devuelve null para un invernadero y el bloque redactado para campo abierto", async () => {
    preparar(datos());

    expect(await aguaParaIA(INV.id)).toBeNull();

    const ia = await aguaParaIA(A.id);
    expect(ia).not.toBeNull();
    expect(ia!.texto).toContain(`AGUA Y EVAPOTRANSPIRACIÓN (calculado por el sistema al ${HOY}`);
    expect(ia!.texto).toContain("ET REAL");
    expect(ia!.texto).toContain("≈2.50 mm/día");
    expect(ia!.texto).toContain("Contra la demanda (ETc 4.50 mm/día): 56 %");
    expect(ia!.texto).toContain("Último riego en la libreta: 2026-08-12 (hace 8 días)");
    // El objeto del que salió el texto viaja con él, para revisar la respuesta del modelo
    expect(ia!.agua.real).toMatchObject({ ok: true, etReal: 2.5, lectura: "bajo" });
  });

  it("aguaParaIA de una parcela sin medición lo dice, en vez de callar o mandar un cero", async () => {
    preparar(datos());

    const ia = await aguaParaIA(B.id);

    expect(ia).not.toBeNull();
    expect(ia!.texto).toContain("ET REAL: sin medición");
    expect(ia!.texto).not.toMatch(/0\.00 mm\/día/);
    expect(ia!.agua.real).toEqual({ ok: false, motivo: "pendiente" });
  });

  it("aguaParaElSemanal respeta la lista de ids, deja fuera al invernadero y cuenta las sin medición", async () => {
    preparar(datos());

    // El resumen pidió a Alfa, a Beta y (por error) al invernadero
    const r = await aguaParaElSemanal([A.id, B.id, INV.id]);

    expect(r.lineas).toHaveLength(2);
    expect(r.lineas[0]).toMatch(/^- Alfa \(Landsat del 2026-08-15, hace 5 días\): ET real ≈2\.50 mm\/día/);
    expect(r.lineas[1]).toMatch(/^- Beta: sin medición de ET real/);
    expect(r.lineas.join("\n")).not.toContain("Colina");
    expect(r.lineas.join("\n")).not.toContain("Invernadero");
    expect(r.aguas).toHaveLength(2);
    expect(r.sinMedicion).toBe(1);
    // A la base solo se le pidieron las dos elegidas
    expect(consultasA("FROM landsatPasadas")[0].params).toEqual([A.id, B.id, "2026-06-21"]);
  });

  it("aguaParaElSemanal sin lista trae todas las de campo abierto; con una lista sin ninguna, nada", async () => {
    preparar(datos());

    const todas = await aguaParaElSemanal();
    expect(todas.lineas).toHaveLength(3);
    expect(todas.sinMedicion).toBe(1);
    expect(todas.lineas.join("\n")).not.toContain("Invernadero");

    ejecutadas = [];
    expect(await aguaParaElSemanal([INV.id])).toEqual({ lineas: [], aguas: [], sinMedicion: 0 });
    expect(await aguaParaElSemanal([])).toEqual({ lineas: [], aguas: [], sinMedicion: 0 });
    expect(consultasA("landsatPasadas")).toEqual([]);
  });
});

describe("ultimaPasadaDeLandsat", () => {
  it("da la fecha de la última pasada despejada, y null si no hay o si la base falla", async () => {
    const A = parcela(1, "Alfa");
    preparar({ parcelas: [A], pasadas: [pasada(A, "2026-08-07", 0.9), pasada(A, "2026-08-15", null), pasada(A, "2026-07-30", 0.8)] });

    expect(await ultimaPasadaDeLandsat(A.id)).toBe("2026-08-07");
    const q = consultasA("FROM landsatPasadas")[0];
    expect(q.sql).toContain("ok = 1");
    expect(q.params).toEqual([A.id]);

    expect(await ultimaPasadaDeLandsat(2)).toBeNull();

    fallan = ["FROM landsatPasadas"];
    expect(await ultimaPasadaDeLandsat(A.id)).toBeNull();
  });
});

describe("lo que salió de la revisión", () => {
  it("zona ya revisada y sin una sola escena en dos meses: no hubo pasadas despejadas, no 'pendiente'", async () => {
    const A = parcela(1, "Alfa");
    preparar({ parcelas: [A], capturas: follaje(A), zonas: [{ zona: ZONA, sinServicio: 0, revisadoMs: 1, escenas: 0 }] });
    const r = await aguaDeUnaParcela(A.id);
    expect(r.aplica && r.agua.real).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });

    // Con escenas por medir todavía, sí está pendiente
    preparar({ parcelas: [A], capturas: follaje(A), zonas: [{ zona: ZONA, sinServicio: 0, revisadoMs: 1, escenas: 3 }] });
    const p = await aguaDeUnaParcela(A.id);
    expect(p.aplica && p.agua.real).toEqual({ ok: false, motivo: "pendiente" });
  });

  it("el resumen semanal trae primero lo que pide atención, no el orden alfabético", async () => {
    const [A, B, Z] = [parcela(1, "Alfa"), parcela(2, "Beta"), parcela(3, "Zapote")];
    preparar({
      parcelas: [A, B, Z],
      capturas: [...follaje(A), ...follaje(B), ...follaje(Z)],
      pasadas: [pasada(B, "2026-08-15", 0.85), pasada(Z, "2026-08-15", 0.4)],
    });
    const { lineas, aguas } = await aguaParaElSemanal();
    expect(lineas.map((l) => l.slice(2, 6))).toEqual(["Zapo", "Beta", "Alfa"]);
    expect(aguas.map((a) => (a.real.ok ? a.real.lectura : null))).toEqual(["bajo", "acorde", null]);
  });

  it("si la columna clearSource todavía no existe, las capturas se leen como antes", async () => {
    const A = parcela(1, "Alfa");
    preparar({ parcelas: [A], capturas: follaje(A), pasadas: [pasada(A, "2026-08-15", 0.5)] });
    fallan = ["clearSource"];
    const r = await aguaDeUnaParcela(A.id);
    expect(r.aplica && r.agua.demanda.ok && r.agua.demanda.kcFuente).toBe("satelite");
  });
});
