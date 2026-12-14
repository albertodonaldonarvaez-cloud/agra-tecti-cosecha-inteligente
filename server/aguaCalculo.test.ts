/**
 * El agua de una parcela a campo abierto: cuánta pide el clima (ET0), cuánta
 * pediría la higuera bien regada (ETc) y cuánta usó de verdad (ET real).
 *
 * Con estas cifras alguien va a decidir si revisa un riego, así que lo que se
 * cuida es:
 *  1. Que la demanda, el balance y la ET real salgan de la MISMA semana de
 *     clima, y que en ella nunca entre un día de pronóstico.
 *  2. Que el follaje de hoy no se deje tumbar por una nube, pero sí baje el
 *     mismo día con una poda de la libreta: en la higuera la poda tira el NDVI
 *     de golpe y el consumo tiene que bajar con ella, no tres semanas después.
 *  3. Los cortes, en su número exacto: lluvia efectiva desde 5 mm, balance al
 *     50 % y al 100 %, ET real al 70 % y al 120 %, pasada vieja a los 16 días.
 *  4. Que lo que no se puede juzgar se quede SIN veredicto y con su porqué.
 *
 * Las reglas son las del motor agronómico de Agra Tec-Ti (agronomia.js). Las
 * cuentas de cada caso van hechas a mano en el comentario de al lado.
 */
import { describe, it, expect } from "vitest";
import {
  DIAS_BALANCE,
  DIAS_BALANCE_MIN,
  DIAS_TERMICO_VIEJO,
  ET_REAL_ALTA,
  ET_REAL_BAJA,
  KC_HIGO,
  KC_MIN_SATELITE,
  aguaDeParcela,
  balanceSemanal,
  coberturaSIMS,
  demandaDelCultivo,
  etReal,
  kcDeSatelite,
  lluviaEfectivaDia,
  ndviDeHoy,
  ventanaSemana,
  type Demanda,
  type EntradaDeAgua,
  type LecturaNdvi,
  type NdviDeHoy,
  type TermicoDeParcela,
} from "./aguaCalculo";
import type { DiaDeClima } from "./et0Referencia";
import type { PasadaMedida } from "./termico";

/** El día local de la huerta. Nada de lo que se prueba mira el reloj. */
const HOY = "2026-05-20";
/** El clima medido llega con uno o dos días de retraso: la semana termina antier */
const ANTIER = "2026-05-18";
const LUNES = "2026-05-12"; // el primer día de esa semana

const mas = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T00:00:00Z") + dias * 86400000).toISOString().slice(0, 10);
const hace = (dias: number) => mas(HOY, -dias);

/** Un día de secas, sin lluvia, con ET0 de 5 mm */
function dia(date: string, p: Partial<DiaDeClima> = {}): DiaDeClima {
  return { date, tempMax: 31, tempMin: 15, precip: 0, et0: 5, ...p };
}

/** Los 7 días que terminan en `hasta`; `p` puede cambiar cada día (0 es el más viejo) */
function semana(p: Partial<DiaDeClima> | ((i: number) => Partial<DiaDeClima>) = {}, hasta = ANTIER): DiaDeClima[] {
  return Array.from({ length: 7 }, (_, i) => dia(mas(hasta, i - 6), typeof p === "function" ? p(i) : p));
}
const conLluvias = (mm: (number | null)[]) => semana((i) => ({ precip: mm[i] }));
const conEt0 = (mm: (number | null)[]) => semana((i) => ({ et0: mm[i] }));

/** Una captura de Sentinel-2 (despejada, salvo que se diga) */
const img = (fecha: string, ndvi: number, despejadoPct: number | null = 100): LecturaNdvi => ({ fecha, ndvi, despejadoPct });

/** El NDVI de hoy ya resuelto, para probar el Kc sin pasar por la serie de imágenes */
function lectura(ndvi: number, dias = 2): NdviDeHoy {
  return { ok: true, ndvi, base: "mediana", fecha: hace(dias), dias, lecturas: 3, transicion: null };
}
const SIN_IMAGEN: NdviDeHoy = { ok: false };

/** Una demanda ya calculada: 5 mm/día de ET0 y una copa a medio cubrir (Kc 0.60) */
function demanda(p: Partial<Extract<Demanda, { ok: true }>> = {}): Demanda {
  return {
    ok: true,
    desde: LUNES, hasta: ANTIER, diasConEt0: 7,
    et0: 5, etc: 3, kc: 0.6, kcFuente: "satelite", kcPleno: 0.9,
    ndvi: 0.46, fechaNdvi: ANTIER, diasNdvi: 2, fc: 0.4, sateliteMotivo: null,
    ...p,
  };
}

const pasada = (fecha: string, etf: number): PasadaMedida => ({ fecha, ok: true, etf });
const fallida = (fecha: string, motivo: string): PasadaMedida => ({ fecha, ok: false, etf: null, motivo });

/** Una parcela grande (orilla de 60 m) con una pasada despejada de hace 4 días */
function termico(p: Partial<TermicoDeParcela> = {}): TermicoDeParcela {
  return { pasadas: [pasada(hace(4), 0.6)], margenM: 60, chica: false, ...p };
}

/** Todo lo de una parcela bien medida: copa cerrada (Kc 0.90), ET0 5, ETf 0.60 */
function entrada(p: Partial<EntradaDeAgua> = {}): EntradaDeAgua {
  return {
    hoy: HOY,
    clima: semana(),
    termico: termico(),
    ndvi: [img(hace(3), 0.8)],
    podas: [],
    ultimoRiego: null,
    ...p,
  };
}

/** El resultado con dato: falla la prueba si no lo trae */
function conDato<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r.ok).toBe(true);
  return r as Extract<T, { ok: true }>;
}
/** El motivo de un resultado sin dato: falla la prueba si sí lo trae */
function motivoDe(r: { ok: boolean; motivo?: string }): string | undefined {
  expect(r.ok).toBe(false);
  return r.motivo;
}

// ============================================================
// LA SEMANA
// ============================================================

describe("ventanaSemana: la única semana del sistema", () => {
  it("termina en el último día con clima, no en hoy", () => {
    const v = ventanaSemana(semana(), HOY)!;
    expect(v.hasta).toBe(ANTIER);
    expect(v.desde).toBe(LUNES);
    expect(v.dias.map((d) => d.date)).toEqual([
      "2026-05-12", "2026-05-13", "2026-05-14", "2026-05-15", "2026-05-16", "2026-05-17", "2026-05-18",
    ]);
  });

  it("nunca toma días de pronóstico, aunque vengan en la misma serie", () => {
    const serie = [...semana(), dia("2026-05-21", { et0: 9 }), dia("2026-05-22", { et0: 9 }), dia("2026-05-23", { et0: 9 })];
    const v = ventanaSemana(serie, HOY)!;
    expect(v.hasta).toBe(ANTIER);
    expect(v.dias.every((d) => d.date <= HOY)).toBe(true);
    expect(v.dias.some((d) => d.et0 === 9)).toBe(false);
  });

  it("si la serie trae el día de hoy, hoy sí entra (es lo último medido)", () => {
    const serie = Array.from({ length: 12 }, (_, i) => dia(mas("2026-05-12", i))); // del 12 al 23
    const v = ventanaSemana(serie, HOY)!;
    expect(v.hasta).toBe(HOY);
    expect(v.desde).toBe("2026-05-14");
    expect(v.dias).toHaveLength(7);
  });

  it("son 7 días de CALENDARIO, no los últimos 7 renglones", () => {
    // Dos semanas de clima a las que les faltan el 15 y el 16: la semana
    // sigue empezando el 12, no se estira hacia atrás para juntar siete
    const serie = Array.from({ length: 14 }, (_, i) => dia(mas(ANTIER, i - 13))).filter((d) => d.date !== "2026-05-15" && d.date !== "2026-05-16");
    const v = ventanaSemana(serie, HOY)!;
    expect(v.desde).toBe(LUNES);
    expect(v.dias.map((d) => d.date)).toEqual(["2026-05-12", "2026-05-13", "2026-05-14", "2026-05-17", "2026-05-18"]);
  });

  it("ordena la serie aunque llegue revuelta", () => {
    const v = ventanaSemana(semana().reverse(), HOY)!;
    expect(v.hasta).toBe(ANTIER);
    expect(v.dias[0].date).toBe(LUNES);
    expect(v.dias[6].date).toBe(ANTIER);
  });

  it("con el clima atrasado, la semana es la última que hay y viaja con sus fechas", () => {
    const v = ventanaSemana(semana({}, "2026-05-01"), HOY)!;
    expect(v.desde).toBe("2026-04-25");
    expect(v.hasta).toBe("2026-05-01");
  });

  it("sin serie no hay semana", () => {
    expect(ventanaSemana([], HOY)).toBeNull();
    expect(ventanaSemana(null, HOY)).toBeNull();
    expect(ventanaSemana(undefined, HOY)).toBeNull();
    // Solo pronóstico: tampoco
    expect(ventanaSemana([dia("2026-05-21"), dia("2026-05-22")], HOY)).toBeNull();
  });
});

// ============================================================
// EL NDVI DE HOY
// ============================================================

describe("ndviDeHoy: el follaje que la parcela tiene hoy", () => {
  /** Tres imágenes parejas alrededor de 0.62 */
  const ANTES_DE_LA_PODA = [img("2026-04-28", 0.62), img("2026-05-03", 0.61), img("2026-05-08", 0.62)];
  /** Y la primera imagen después de podar: el follaje se fue de golpe */
  const PODADA = [...ANTES_DE_LA_PODA, img("2026-05-18", 0.35)];
  const PODA = "2026-05-12";

  it("sin lecturas no hay NDVI de hoy", () => {
    expect(ndviDeHoy([], HOY)).toEqual({ ok: false });
    expect(ndviDeHoy(null, HOY)).toEqual({ ok: false });
    expect(ndviDeHoy(undefined, HOY)).toEqual({ ok: false });
  });

  it("lecturas estables que van subiendo: manda el promedio móvil, que queda arriba de la mediana", () => {
    // mediana de 0.60, 0.61, 0.62, 0.63 = 0.615
    // promedio móvil (55 % a la nueva): 0.60 → 0.611 → 0.61045 → 0.6212
    const r = conDato(ndviDeHoy([img("2026-05-03", 0.6), img("2026-05-08", 0.62), img("2026-05-13", 0.61), img("2026-05-18", 0.63)], HOY));
    expect(r.ndvi).toBe(0.621);
    expect(r.base).toBe("ema");
    expect(r.transicion).toBeNull();
    expect(r.lecturas).toBe(4);
  });

  it("lecturas estables que van bajando: manda la mediana, que queda arriba del promedio móvil", () => {
    // mediana 0.615; promedio móvil: 0.63 → 0.6245 → 0.6165 → 0.6074
    const r = conDato(ndviDeHoy([img("2026-05-03", 0.63), img("2026-05-08", 0.62), img("2026-05-13", 0.61), img("2026-05-18", 0.6)], HOY));
    expect(r.ndvi).toBe(0.615);
    expect(r.base).toBe("mediana");
    expect(r.transicion).toBeNull();
  });

  it("una SUBIDA de 0.08 o más con la parcela despejada es real: manda la última imagen", () => {
    // mediana de 0.40, 0.40, 0.41, 0.55 = 0.405; la última queda 0.145 arriba
    const r = conDato(ndviDeHoy([img("2026-05-03", 0.4), img("2026-05-08", 0.41), img("2026-05-13", 0.4), img("2026-05-18", 0.55, 95)], HOY));
    expect(r.transicion).toEqual({ tipo: "subida", confirmada: true, por: "despejada" });
    expect(r.base).toBe("ultima");
    expect(r.ndvi).toBe(0.55);
  });

  it("el corte de la transición está en 0.08: con 0.07 no la hay, con 0.09 sí", () => {
    const con = (ultima: number) => conDato(ndviDeHoy([img("2026-05-08", 0.4), img("2026-05-13", 0.4), img("2026-05-18", ultima)], HOY));
    expect(con(0.47).transicion).toBeNull();
    expect(con(0.47).base).not.toBe("ultima");
    expect(con(0.49).transicion).toEqual({ tipo: "subida", confirmada: true, por: "despejada" });
    expect(con(0.49).ndvi).toBe(0.49);

    // Hacia abajo, igual (con la poda en la libreta para que pueda confirmarse)
    const baja = (ultima: number) =>
      conDato(ndviDeHoy([img("2026-05-08", 0.6), img("2026-05-13", 0.6), img("2026-05-18", ultima)], HOY, { podas: ["2026-05-15"] }));
    expect(baja(0.53).transicion).toBeNull();
    expect(baja(0.51).transicion).toEqual({ tipo: "caida", confirmada: true, por: "poda" });
  });

  // DEFECTO (aguaCalculo.ts, líneas 201-209; viene igual del origen, agronomia.js 1186-1195).
  // La regla dice "0.08 O MÁS", pero la resta se hace en coma flotante y se
  // compara contra 0.08 sin holgura: 0.48 − 0.40 da 0.07999999999999996 y
  // 0.52 − 0.60 da −0.07999999999999996, así que un cambio de EXACTAMENTE 0.08
  // se queda sin transición con los valores más comunes de dos decimales (con
  // 0.25 → 0.33 sí pasa, porque ahí la resta da 0.08000000000000002). No se
  // ajusta la prueba: lo que está mal es la comparación del módulo.
  it("un cambio de exactamente 0.08 ya es transición (0.40 → 0.48 y 0.60 → 0.52)", () => {
    const sube = conDato(ndviDeHoy([img("2026-05-08", 0.4), img("2026-05-13", 0.4), img("2026-05-18", 0.48)], HOY));
    expect(sube.transicion).toEqual({ tipo: "subida", confirmada: true, por: "despejada" });
    expect(sube.ndvi).toBe(0.48);
    const baja = conDato(ndviDeHoy([img("2026-05-08", 0.6), img("2026-05-13", 0.6), img("2026-05-18", 0.52)], HOY, { podas: ["2026-05-15"] }));
    expect(baja.transicion).toEqual({ tipo: "caida", confirmada: true, por: "poda" });
    expect(baja.ndvi).toBe(0.52);
  });

  it("una CAÍDA confirmada por una PODA de la libreta baja el NDVI ese mismo día", () => {
    // La clave en higuera: lo de antes daba 0.62; la poda es del 12 y la
    // primera imagen de después (el 18) ya manda con su 0.35
    const r = conDato(ndviDeHoy(PODADA, HOY, { podas: [PODA] }));
    expect(r.transicion).toEqual({ tipo: "caida", confirmada: true, por: "poda" });
    expect(r.base).toBe("ultima");
    expect(r.ndvi).toBe(0.35);
    expect(r.fecha).toBe("2026-05-18");
  });

  it("la poda solo confirma si cae entre la imagen anterior y la última", () => {
    const con = (poda: string) => conDato(ndviDeHoy(PODADA, HOY, { podas: [poda] }));
    // Antes de la imagen anterior (8 de mayo): esa imagen ya la habría visto
    expect(con("2026-05-01").transicion).toEqual({ tipo: "caida", confirmada: false, por: null });
    expect(con("2026-05-01").ndvi).toBe(0.62);
    // El mismo día de la imagen anterior y el mismo día de la última: sí
    expect(con("2026-05-08").ndvi).toBe(0.35);
    expect(con("2026-05-18").ndvi).toBe(0.35);
    // Después de la última imagen: no explica lo que esa imagen vio
    expect(con("2026-05-19").transicion?.confirmada).toBe(false);
    expect(con("2026-05-19").ndvi).toBe(0.62);
  });

  it("una caída SIN confirmar se queda fuera: el valor es el de antes de esa imagen", () => {
    const r = conDato(ndviDeHoy(PODADA, HOY));
    expect(r.transicion).toEqual({ tipo: "caida", confirmada: false, por: null });
    // Lo mismo que daba la serie sin la última imagen: mediana de 0.62, 0.61, 0.62
    expect(r.ndvi).toBe(0.62);
    expect(r.base).not.toBe("ultima");
    expect(r.lecturas).toBe(3);
    expect(r.ndvi).toBe(conDato(ndviDeHoy(ANTES_DE_LA_PODA, HOY)).ndvi);
    // La imagen sigue siendo la última que hay: su fecha y sus días no cambian
    expect(r.fecha).toBe("2026-05-18");
    expect(r.dias).toBe(2);
  });

  it("una caída se confirma sola cuando la imagen anterior también venía abajo (persistencia)", () => {
    // Venía en 0.62; el 10 de mayo dio 0.40 y el 18, 0.38: dos imágenes
    // seguidas 0.08 o más bajo lo de antes ya no son una nube
    const r = conDato(
      ndviDeHoy([img("2026-04-20", 0.62), img("2026-04-25", 0.61), img("2026-04-30", 0.62), img("2026-05-10", 0.4), img("2026-05-18", 0.38)], HOY),
    );
    expect(r.transicion).toEqual({ tipo: "caida", confirmada: true, por: "persistencia" });
    expect(r.base).toBe("ultima");
    expect(r.ndvi).toBe(0.38);
  });

  it("una helada entre las dos imágenes también confirma la caída", () => {
    const r = conDato(ndviDeHoy(PODADA, HOY, { heladas: ["2026-05-10"] }));
    expect(r.transicion).toEqual({ tipo: "caida", confirmada: true, por: "helada" });
    expect(r.ndvi).toBe(0.35);
    // La helada del mismo día de la imagen anterior no cuenta: esa imagen ya la traía
    expect(conDato(ndviDeHoy(PODADA, HOY, { heladas: ["2026-05-08"] })).ndvi).toBe(0.62);
  });

  it("una última imagen a medio despejar (50 %) no confirma nada: ni la subida ni la caída", () => {
    // La subida no manda con su 0.55; entra solo en parte, por el promedio móvil (0.484)
    const sube = conDato(ndviDeHoy([img("2026-05-03", 0.4), img("2026-05-08", 0.41), img("2026-05-13", 0.4), img("2026-05-18", 0.55, 50)], HOY));
    expect(sube.transicion).toEqual({ tipo: "subida", confirmada: false, por: null });
    expect(sube.base).not.toBe("ultima");
    expect(sube.ndvi).toBe(0.484);

    // La caída, ni con la poda en la libreta: media parcela tapada no prueba nada
    const baja = conDato(ndviDeHoy([...ANTES_DE_LA_PODA, img("2026-05-18", 0.35, 50)], HOY, { podas: [PODA] }));
    expect(baja.transicion).toEqual({ tipo: "caida", confirmada: false, por: null });
    expect(baja.ndvi).toBe(0.62);
  });

  it("el corte de despejado es 90 %: con 90 confirma, con 89 no, y sin el dato se toma como despejada", () => {
    const con = (pct: number | null) => conDato(ndviDeHoy([...ANTES_DE_LA_PODA, img("2026-05-18", 0.35, pct)], HOY, { podas: [PODA] }));
    expect(con(90).ndvi).toBe(0.35);
    expect(con(89).ndvi).toBe(0.62);
    expect(con(null).ndvi).toBe(0.35);
  });

  it("las lecturas posteriores a hoy se ignoran", () => {
    const delFuturo = img("2026-05-25", 0.9);
    expect(ndviDeHoy([...ANTES_DE_LA_PODA, delFuturo], HOY)).toEqual(ndviDeHoy(ANTES_DE_LA_PODA, HOY));
    expect(ndviDeHoy([delFuturo], HOY)).toEqual({ ok: false });
  });

  it("'dias' son los de la última imagen respecto de hoy", () => {
    const una = [img("2026-05-18", 0.45)];
    expect(conDato(ndviDeHoy(una, HOY)).dias).toBe(2);
    expect(conDato(ndviDeHoy(una, "2026-05-18")).dias).toBe(0);
    expect(conDato(ndviDeHoy(una, "2026-06-30")).dias).toBe(43);
    expect(conDato(ndviDeHoy(una, HOY)).fecha).toBe("2026-05-18");
  });

  it("con una sola imagen, el NDVI de hoy es esa imagen", () => {
    const r = conDato(ndviDeHoy([img("2026-05-18", 0.45)], HOY));
    expect(r.ndvi).toBe(0.45);
    expect(r.lecturas).toBe(1);
    expect(r.transicion).toBeNull();
  });

  it("con menos de dos lecturas en tres semanas, la ventana se estira a mes y medio", () => {
    // 38 días entre una y otra: mediana 0.51; promedio móvil 0.55·0.52 + 0.45·0.50 = 0.511
    const r = conDato(ndviDeHoy([img("2026-04-10", 0.5), img("2026-05-18", 0.52)], HOY));
    expect(r.lecturas).toBe(2);
    expect(r.ndvi).toBe(0.511);
  });

  it("no importa el orden en que lleguen las capturas", () => {
    expect(ndviDeHoy([...PODADA].reverse(), HOY, { podas: [PODA] })).toEqual(ndviDeHoy(PODADA, HOY, { podas: [PODA] }));
  });
});

// ============================================================
// LA DEMANDA: ETc = ET0 × Kc
// ============================================================

describe("coberturaSIMS: cuánto suelo cubre el follaje", () => {
  it("es la recta 1.26·NDVI − 0.18", () => {
    expect(coberturaSIMS(0.5)).toBeCloseTo(0.45, 10); // 0.63 − 0.18
    expect(coberturaSIMS(0.45)).toBeCloseTo(0.387, 10); // 0.567 − 0.18
    expect(coberturaSIMS(0.8)).toBeCloseTo(0.828, 10); // 1.008 − 0.18
  });

  it("nunca sale de 0 a 1", () => {
    expect(coberturaSIMS(0.14)).toBe(0); // −0.0036
    expect(coberturaSIMS(0)).toBe(0);
    expect(coberturaSIMS(-0.2)).toBe(0);
    expect(coberturaSIMS(0.95)).toBe(1); // 1.017
    expect(coberturaSIMS(1)).toBe(1);
  });
});

describe("kcDeSatelite: el Kc de lo que el satélite ve hoy", () => {
  it("suelo casi desnudo (NDVI 0.14 o menos): el Kc mínimo, 0.15", () => {
    // fc = 1.26 × 0.14 − 0.18 = −0.0036 → 0; Kd 0; Kc = 0.15
    for (const ndvi of [0.14, 0.1, 0]) {
      const k = conDato(kcDeSatelite(lectura(ndvi)));
      expect(k.fc).toBe(0);
      expect(k.kd).toBe(0);
      expect(k.kc).toBe(KC_MIN_SATELITE);
    }
  });

  it("NDVI 0.15: apenas asoma follaje y el Kc ya es 0.16", () => {
    // fc = 0.189 − 0.18 = 0.009; Kd = 1.5 × 0.009 = 0.0135
    // Kc = 0.15 + 0.0135 × (0.90 − 0.15) = 0.160125 → 0.16
    const k = conDato(kcDeSatelite(lectura(0.15)));
    expect(k.fc).toBe(0.01);
    expect(k.kd).toBe(0.01);
    expect(k.kc).toBe(0.16);
  });

  it("NDVI 0.45: copa a medio cubrir, Kc 0.59", () => {
    // fc = 0.567 − 0.18 = 0.387; Kd = 0.5805
    // Kc = 0.15 + 0.5805 × 0.75 = 0.585375 → 0.59
    const k = conDato(kcDeSatelite(lectura(0.45)));
    expect(k.fc).toBe(0.39);
    expect(k.kd).toBe(0.58);
    expect(k.kc).toBe(0.59);
  });

  it("NDVI 0.80: copa cerrada, el Kc pleno de la higuera (0.90)", () => {
    // fc = 1.008 − 0.18 = 0.828; Kd = min(1, 1.242) = 1; Kc = 0.15 + 0.75 = 0.90
    const k = conDato(kcDeSatelite(lectura(0.8)));
    expect(k.fc).toBe(0.83);
    expect(k.kd).toBe(1);
    expect(k.kc).toBe(0.9);
    expect(k.kcPleno).toBe(KC_HIGO.media);
  });

  it("redondea a 2 decimales el Kc, la cobertura y la densidad (y el NDVI a 3)", () => {
    // fc = 0.41958 − 0.18 = 0.23958; Kd = 0.35937; Kc = 0.15 + 0.2695275 = 0.4195275
    const k = conDato(kcDeSatelite(lectura(0.3333)));
    expect(k.fc).toBe(0.24);
    expect(k.kd).toBe(0.36);
    expect(k.kc).toBe(0.42);
    expect(k.ndvi).toBe(0.333);
  });

  it("nunca baja del mínimo ni pasa del Kc pleno, vea lo que vea el satélite", () => {
    for (let ndvi = -0.2; ndvi <= 1.0001; ndvi += 0.05) {
      const k = conDato(kcDeSatelite(lectura(ndvi)));
      expect(k.kc).toBeGreaterThanOrEqual(KC_MIN_SATELITE);
      expect(k.kc).toBeLessThanOrEqual(KC_HIGO.media);
    }
  });

  it("lleva la fecha y los días de la imagen de donde salió", () => {
    const k = conDato(kcDeSatelite(lectura(0.45, 12)));
    expect(k.fecha).toBe(hace(12));
    expect(k.dias).toBe(12);
  });

  it("con la última imagen de más de 30 días no se usa: imagen_vieja", () => {
    expect(kcDeSatelite(lectura(0.45, 30)).ok).toBe(true);
    expect(kcDeSatelite(lectura(0.45, 31))).toEqual({ ok: false, motivo: "imagen_vieja", dias: 31 });
  });

  it("sin lectura: sin_imagen", () => {
    expect(kcDeSatelite(SIN_IMAGEN)).toEqual({ ok: false, motivo: "sin_imagen" });
  });
});

describe("demandaDelCultivo: lo que pediría la higuera bien regada", () => {
  it("la ET0 es la media de los días CON dato, no la suma entre 7", () => {
    // 4 + 5 + 6 + 5 + 5 = 25 mm en 5 días → 5.00 mm/día (entre 7 daría 3.57)
    const d = conDato(demandaDelCultivo(conEt0([4, 5, null, 6, null, 5, 5]), lectura(0.8), HOY));
    expect(d.et0).toBe(5);
    expect(d.diasConEt0).toBe(5);
    expect(d.desde).toBe(LUNES);
    expect(d.hasta).toBe(ANTIER);
  });

  it("ETc = ET0 × el Kc que ve el satélite", () => {
    // Copa a medio cubrir: 5 × 0.59 = 2.95 mm/día
    const media = conDato(demandaDelCultivo(semana(), lectura(0.45), HOY));
    expect(media.kc).toBe(0.59);
    expect(media.etc).toBe(2.95);
    expect(media.kcFuente).toBe("satelite");
    expect(media.sateliteMotivo).toBeNull();
    expect(media.ndvi).toBe(0.45);
    expect(media.fc).toBe(0.39);
    expect(media.fechaNdvi).toBe(hace(2));
    expect(media.diasNdvi).toBe(2);

    // Copa cerrada: 5 × 0.90 = 4.50 mm/día
    const cerrada = conDato(demandaDelCultivo(semana(), lectura(0.8), HOY));
    expect(cerrada.kc).toBe(0.9);
    expect(cerrada.etc).toBe(4.5);
  });

  it("redondea la ET0 y la ETc a 2 decimales, y la ETc sale de la ET0 sin redondear", () => {
    // 36.15 mm en 7 días → 5.1643 mm/día; × 0.59 = 3.0469 → 3.05
    // (con la ET0 ya redondeada, 5.16 × 0.59 = 3.0444, daría 3.04)
    const d = conDato(demandaDelCultivo(conEt0([4.11, 5.27, 6.33, 4.95, 5.5, 5.12, 4.87]), lectura(0.45), HOY));
    expect(d.et0).toBe(5.16);
    expect(d.etc).toBe(3.05);
  });

  it("solo cuenta la semana: el clima de antes no entra en la media", () => {
    const anterior = semana({ et0: 9 }, "2026-05-11");
    const d = conDato(demandaDelCultivo([...anterior, ...semana()], lectura(0.8), HOY));
    expect(d.et0).toBe(5);
    expect(d.diasConEt0).toBe(7);
  });

  it("tampoco entra el pronóstico", () => {
    const pronostico = [dia("2026-05-21", { et0: 9 }), dia("2026-05-22", { et0: 9 })];
    expect(conDato(demandaDelCultivo([...semana(), ...pronostico], lectura(0.8), HOY)).et0).toBe(5);
  });

  it("sin imagen reciente manda la tabla: el Kc pleno 0.90, que es la demanda máxima", () => {
    const sin = conDato(demandaDelCultivo(semana(), SIN_IMAGEN, HOY));
    expect(sin.kcFuente).toBe("tabla");
    expect(sin.kc).toBe(0.9);
    expect(sin.etc).toBe(4.5);
    expect(sin.sateliteMotivo).toBe("sin_imagen");
    expect(sin.ndvi).toBeNull();
    expect(sin.fechaNdvi).toBeNull();
    expect(sin.diasNdvi).toBeNull();
    expect(sin.fc).toBeNull();

    // Con una imagen de hace 31 días tampoco: no se usa su 0.59 y se dice cuántos días tiene
    const vieja = conDato(demandaDelCultivo(semana(), lectura(0.45, 31), HOY));
    expect(vieja.kcFuente).toBe("tabla");
    expect(vieja.kc).toBe(0.9);
    expect(vieja.sateliteMotivo).toBe("imagen_vieja");
    expect(vieja.diasNdvi).toBe(31);
    expect(vieja.ndvi).toBeNull();
  });

  it("sin clima: sin_clima", () => {
    expect(demandaDelCultivo([], lectura(0.8), HOY)).toEqual({ ok: false, motivo: "sin_clima" });
    expect(demandaDelCultivo(null, lectura(0.8), HOY)).toEqual({ ok: false, motivo: "sin_clima" });
    // Solo pronóstico es lo mismo que nada
    expect(demandaDelCultivo([dia("2026-05-21")], lectura(0.8), HOY)).toEqual({ ok: false, motivo: "sin_clima" });
  });

  it("con clima pero sin ET0: sin_et0", () => {
    expect(demandaDelCultivo(semana({ et0: null }), lectura(0.8), HOY)).toEqual({ ok: false, motivo: "sin_et0" });
    // Una ET0 en ceros toda la semana es un dato roto, no una demanda de cero
    expect(demandaDelCultivo(semana({ et0: 0 }), lectura(0.8), HOY)).toEqual({ ok: false, motivo: "sin_et0" });
  });
});

// ============================================================
// EL BALANCE DE LA SEMANA
// ============================================================

describe("lluviaEfectivaDia", () => {
  it("lo de menos de 5 mm no cuenta", () => {
    expect(lluviaEfectivaDia(0)).toBe(0);
    expect(lluviaEfectivaDia(0.4)).toBe(0);
    expect(lluviaEfectivaDia(4.9)).toBe(0);
    expect(lluviaEfectivaDia(4.99)).toBe(0);
  });

  it("con 5 mm o más cuenta el 80 % de TODA la lluvia del día, no solo de lo que pasa de 5", () => {
    expect(lluviaEfectivaDia(5)).toBeCloseTo(4, 10);
    expect(lluviaEfectivaDia(10)).toBeCloseTo(8, 10);
    expect(lluviaEfectivaDia(20)).toBeCloseTo(16, 10); // no 12
  });
});

describe("balanceSemanal: la lluvia contra lo que pidió el cultivo", () => {
  it("la lluvia efectiva se saca día por día y se compara en mm de 7 días", () => {
    // 4.9 no cuenta; 5 → 4; 20 → 16: 20 mm efectivos de 29.9 brutos
    // demanda 3 mm/día × 7 = 21 mm; ET0 5 × 7 = 35 mm
    const b = conDato(balanceSemanal(conLluvias([4.9, 5, 20, 0, 0, 0, 0]), demanda({ etc: 3, et0: 5 }), HOY));
    expect(b.lluviaMm).toBe(29.9);
    expect(b.maxDiaMm).toBe(20);
    expect(b.lluviaEfectivaMm).toBe(20);
    expect(b.etcDia).toBe(3);
    expect(b.etcMm).toBe(21);
    expect(b.et0Mm).toBe(35);
    expect(b.balanceMm).toBe(-1);
    expect(b.cubrePct).toBe(95);
    expect(b.dias).toBe(7);
    expect(b.desde).toBe(LUNES);
    expect(b.hasta).toBe(ANTIER);
  });

  it("la misma lluvia repartida en días de menos de 5 mm no es efectiva", () => {
    // 14 mm en un día son 11.2 efectivos; en cuatro días de 3.5, nada
    expect(conDato(balanceSemanal(conLluvias([14, 0, 0, 0, 0, 0, 0]), demanda(), HOY)).lluviaEfectivaMm).toBe(11.2);
    expect(conDato(balanceSemanal(conLluvias([3.5, 3.5, 3.5, 3.5, 0, 0, 0]), demanda(), HOY)).lluviaEfectivaMm).toBe(0);
  });

  it("con menos de 5 días con ET0 no hay balance: pocos_dias", () => {
    const cuatro = semana((i) => ({ et0: i < 3 ? null : 5, precip: 2 }));
    const b = balanceSemanal(cuatro, demanda(), HOY);
    expect(motivoDe(b)).toBe("pocos_dias");
    // La semana sí viaja, para poder decir de cuándo falta el dato
    expect(b).toMatchObject({ desde: LUNES, hasta: ANTIER });

    // Con 5 ya se calcula
    const cinco = semana((i) => ({ et0: i < 2 ? null : 5, precip: 2 }));
    expect(balanceSemanal(cinco, demanda(), HOY).ok).toBe(true);
    expect(DIAS_BALANCE_MIN).toBe(5);
    expect(DIAS_BALANCE).toBe(7);
  });

  describe("la lectura, en sus límites (demanda de 2 mm/día: 14 mm en la semana)", () => {
    const leer = (mm: (number | null)[]) => conDato(balanceSemanal(conLluvias(mm), demanda({ etc: 2 }), HOY));

    it("'cubierta' cuando la lluvia efectiva iguala la demanda", () => {
      // 10 → 8 y 7.5 → 6: 14 mm efectivos, justo los 14 de la demanda
      const b = leer([10, 7.5, 0, 0, 0, 0, 0]);
      expect(b.lluviaEfectivaMm).toBe(14);
      expect(b.cubrePct).toBe(100);
      expect(b.balanceMm).toBe(0);
      expect(b.lectura).toBe("cubierta");
    });

    it("'parcial' si le falta aunque sea una décima", () => {
      // 10 → 8 y 7.4 → 5.92: 13.92 mm
      expect(leer([10, 7.4, 0, 0, 0, 0, 0]).lectura).toBe("parcial");
    });

    it("'parcial' cuando cubre justo la mitad", () => {
      // 8.75 → 7 mm efectivos: la mitad exacta de 14
      const b = leer([8.75, 0, 0, 0, 0, 0, 0]);
      expect(b.lluviaEfectivaMm).toBe(7);
      expect(b.cubrePct).toBe(50);
      expect(b.lectura).toBe("parcial");
    });

    it("'falta' cuando cubre menos de la mitad", () => {
      // 8 → 6.4 mm efectivos: 46 %
      const b = leer([8, 0, 0, 0, 0, 0, 0]);
      expect(b.cubrePct).toBe(46);
      expect(b.superavit).toBe(false);
      expect(b.lectura).toBe("falta");
    });

    it("sin una gota, 'falta' y cubre 0 %", () => {
      const b = leer([0, 0, 0, 0, 0, 0, 0]);
      expect(b.lluviaMm).toBe(0);
      expect(b.lluviaEfectivaMm).toBe(0);
      expect(b.cubrePct).toBe(0);
      expect(b.balanceMm).toBe(-14);
      expect(b.lectura).toBe("falta");
    });
  });

  describe("superávit de lluvia", () => {
    it("con llovizna toda la semana (7 días de 4.5 mm) nunca se lee 'falta'", () => {
      // 31.5 mm brutos, 0 efectivos, contra 21 mm de demanda: la llovizna sí
      // moja aunque no cuente como efectiva
      const b = conDato(balanceSemanal(conLluvias([4.5, 4.5, 4.5, 4.5, 4.5, 4.5, 4.5]), demanda({ etc: 3 }), HOY));
      expect(b.lluviaMm).toBe(31.5);
      expect(b.lluviaEfectivaMm).toBe(0);
      expect(b.cubrePct).toBe(0);
      expect(b.superavit).toBe(true);
      expect(b.lectura).toBe("parcial");
      // Y llovizna no satura un suelo, por mucha que sea
      expect(b.saturado).toBe(false);
    });

    it("unas gotas no son superávit: hacen falta 10 mm brutos", () => {
      // 9 mm contra una demanda de 7 mm: la pasa, pero no llega a 10
      const nueve = conDato(balanceSemanal(conLluvias([4.5, 4.5, 0, 0, 0, 0, 0]), demanda({ etc: 1 }), HOY));
      expect(nueve.superavit).toBe(false);
      expect(nueve.lectura).toBe("falta");
      // Con 10 justos ya lo es
      const diez = conDato(balanceSemanal(conLluvias([4.5, 4.5, 1, 0, 0, 0, 0]), demanda({ etc: 1 }), HOY));
      expect(diez.lluviaMm).toBe(10);
      expect(diez.superavit).toBe(true);
      expect(diez.lectura).toBe("parcial");
    });

    it("y la lluvia bruta tiene que PASAR la demanda: igualarla no basta", () => {
      // 12 mm contra 21 de demanda
      const menos = conDato(balanceSemanal(conLluvias([4, 4, 4, 0, 0, 0, 0]), demanda({ etc: 3 }), HOY));
      expect(menos.superavit).toBe(false);
      expect(menos.lectura).toBe("falta");
      // 21 mm contra 21
      const igual = conDato(balanceSemanal(conLluvias([4.5, 4.5, 4.5, 4.5, 3, 0, 0]), demanda({ etc: 3 }), HOY));
      expect(igual.lluviaMm).toBe(21);
      expect(igual.superavit).toBe(false);
      expect(igual.lectura).toBe("falta");
    });
  });

  describe("suelo saturado", () => {
    const leer = (mm: number, etc: number) => conDato(balanceSemanal(conLluvias([mm, 0, 0, 0, 0, 0, 0]), demanda({ etc }), HOY));

    it("un aguacero de 30 mm que cubre la demanda: saturado", () => {
      // 24 mm efectivos contra 21 de demanda
      const b = leer(30, 3);
      expect(b.superavit).toBe(true);
      expect(b.saturado).toBe(true);
      expect(b.lectura).toBe("cubierta");
      expect(b.balanceMm).toBe(3);
      expect(b.cubrePct).toBe(114);
    });

    it("exige 25 mm brutos: con 24 no, con 25 sí", () => {
      expect(leer(24, 2).saturado).toBe(false); // 19.2 efectivos de sobra contra 14, pero no llega a 25
      expect(leer(24, 2).lectura).toBe("cubierta");
      expect(leer(25, 2).saturado).toBe(true);
    });

    it("y exige que la lluvia EFECTIVA cubra la demanda", () => {
      // 30 mm brutos pasan los 28 de la demanda (superávit), pero los 24 efectivos no
      const b = leer(30, 4);
      expect(b.superavit).toBe(true);
      expect(b.saturado).toBe(false);
      expect(b.lectura).toBe("parcial");
    });
  });

  it("un hueco de lluvia no cuenta como día con dato: con menos de 5, no hay balance", () => {
    // 4 días con dato de lluvia y 3 huecos: sumar los huecos como cero inventaría un déficit
    const cuatro = balanceSemanal(conLluvias([10, null, null, null, 0, 0, 0]), demanda(), HOY);
    expect(cuatro.ok).toBe(false);
    expect(motivoDe(cuatro)).toBe("sin_lluvia");

    // Con 5 días con dato ya se da
    const cinco = conDato(balanceSemanal(conLluvias([10, null, null, 2, 0, 0, 0]), demanda(), HOY));
    expect(cinco.lluviaMm).toBe(12);
    expect(cinco.maxDiaMm).toBe(10);
  });

  it("sin clima: sin_clima", () => {
    expect(balanceSemanal([], demanda(), HOY)).toEqual({ ok: false, motivo: "sin_clima" });
    expect(balanceSemanal(null, demanda(), HOY)).toEqual({ ok: false, motivo: "sin_clima" });
  });

  it("con la semana completa pero sin demanda que comparar: sin_et0", () => {
    const enCeros = semana({ et0: 0 });
    const sinDemanda = demandaDelCultivo(enCeros, lectura(0.8), HOY);
    expect(motivoDe(sinDemanda)).toBe("sin_et0");
    expect(motivoDe(balanceSemanal(enCeros, sinDemanda, HOY))).toBe("sin_et0");
  });

  it("el pronóstico de lluvia no entra en el balance", () => {
    const serie = [...semana(), dia("2026-05-21", { precip: 60 }), dia("2026-05-22", { precip: 60 })];
    const b = conDato(balanceSemanal(serie, demanda(), HOY));
    expect(b.lluviaMm).toBe(0);
    expect(b.hasta).toBe(ANTIER);
  });
});

// ============================================================
// LA ET REAL
// ============================================================

describe("etReal: lo que la parcela evapotranspiró de verdad", () => {
  it("ET real = ETf × la ET0 media de la MISMA semana de la demanda", () => {
    const clima = conEt0([4, 5, null, 6, null, 5, 5]); // 5.00 mm/día en 5 días
    const d = conDato(demandaDelCultivo(clima, lectura(0.8), HOY)); // ETc 4.50
    const r = conDato(etReal(termico(), clima, d, HOY));
    // 0.60 × 5.00 = 3.00 mm/día; 3.00 ÷ 4.50 = 66.7 % → 67
    expect(r.etReal).toBe(3);
    expect(r.etf).toBe(0.6);
    expect(r.et0).toBe(d.et0);
    expect(r.desde).toBe(d.desde);
    expect(r.hasta).toBe(d.hasta);
    expect(r.etc).toBe(4.5);
    expect(r.pctDemanda).toBe(67);
    expect(r.lectura).toBe("bajo");
    expect(r.sinJuicioPor).toBeNull();
    // Y de dónde salió
    expect(r.fechaUltima).toBe(hace(4));
    expect(r.diasUltima).toBe(4);
    expect(r.vieja).toBe(false);
    expect(r.n).toBe(1);
    expect(r.ventanaDias).toBe(32);
    expect(r.confianza).toBe("alta");
    expect(r.margenM).toBe(60);
  });

  it("los cortes viajan con la cifra: 70 % y 120 %", () => {
    const r = conDato(etReal(termico(), semana(), demanda(), HOY));
    expect(r.cortes).toEqual({ bajo: 70, alto: 120 });
    expect(ET_REAL_BAJA).toBe(0.7);
    expect(ET_REAL_ALTA).toBe(1.2);
  });

  it("la ETf es la mediana de hasta 4 pasadas despejadas de los últimos 32 días", () => {
    const pasadas = [
      pasada("2026-05-18", 0.9),
      pasada("2026-05-10", 0.5),
      pasada("2026-05-02", 0.7),
      pasada("2026-04-24", 0.6),
      pasada("2026-04-20", 0.1), // despejada y dentro de los 32 días, pero ya es la quinta
      pasada("2026-04-01", 0.2), // de hace 49 días
      fallida("2026-05-14", "parcela_nublada"),
    ];
    const r = conDato(etReal(termico({ pasadas }), semana(), demanda({ etc: 4.5 }), HOY));
    // mediana de 0.9, 0.5, 0.7 y 0.6 = 0.65; × 5 = 3.25 mm/día
    expect(r.n).toBe(4);
    expect(r.etf).toBe(0.65);
    expect(r.etReal).toBe(3.25);
    expect(r.fechaUltima).toBe("2026-05-18");
    expect(r.diasUltima).toBe(2);
  });

  it("una pasada con fecha posterior a hoy no cuenta", () => {
    const r = conDato(etReal(termico({ pasadas: [pasada(hace(4), 0.6), pasada(mas(HOY, 3), 1)] }), semana(), demanda(), HOY));
    expect(r.n).toBe(1);
    expect(r.etf).toBe(0.6);
  });

  describe("el veredicto contra la demanda", () => {
    // ETf, ET0 de la semana y demanda → % y lectura
    it.each([
      // Los cortes, exactos
      { etf: 0.69, et0: 5, etc: 5, pct: 69, lectura: "bajo" }, //   3.45 ÷ 5
      { etf: 0.7, et0: 5, etc: 5, pct: 70, lectura: "acorde" }, //  3.50 ÷ 5
      { etf: 0.6, et0: 5, etc: 2.5, pct: 120, lectura: "acorde" }, // 3.00 ÷ 2.5
      { etf: 0.55, et0: 5.5, etc: 2.5, pct: 121, lectura: "alto" }, // 3.025 ÷ 2.5
      // Y lejos de ellos: la mitad, lo mismo y 1.4 veces la demanda
      { etf: 0.3, et0: 5, etc: 3, pct: 50, lectura: "bajo" },
      { etf: 0.6, et0: 5, etc: 3, pct: 100, lectura: "acorde" },
      { etf: 0.84, et0: 5, etc: 3, pct: 140, lectura: "alto" },
    ])("al $pct % de la demanda es '$lectura'", ({ etf, et0, etc, pct, lectura: esperada }) => {
      const r = conDato(etReal(termico({ pasadas: [pasada(hace(4), etf)] }), semana({ et0 }), demanda({ et0, etc }), HOY));
      expect(r.pctDemanda).toBe(pct);
      expect(r.lectura).toBe(esperada);
      expect(r.sinJuicioPor).toBeNull();
    });

    it("pctDemanda es el redondeo de 100 × ET real ÷ ETc, y el corte se aplica a ese número, el que se enseña", () => {
      // 0.58 × 6 = 3.48 mm/día; ÷ 5 = 69.6 % → 70: se enseña "70 %" y se lee 'acorde'
      const r = conDato(etReal(termico({ pasadas: [pasada(hace(4), 0.58)] }), semana({ et0: 6 }), demanda({ et0: 6, etc: 5 }), HOY));
      expect(r.etReal).toBe(3.48);
      expect(r.pctDemanda).toBe(70);
      expect(r.lectura).toBe("acorde");
    });
  });

  describe("cuándo hay cifra pero NO se juzga", () => {
    it("con confianza baja (orilla de 30 m, o sin orilla): la cifra se da, el veredicto no", () => {
      for (const margenM of [30, 0]) {
        const r = conDato(etReal(termico({ margenM }), semana(), demanda({ etc: 4.5 }), HOY));
        expect(r.confianza).toBe("baja");
        expect(r.etReal).toBe(3);
        // El porcentaje existe en el objeto, pero sin lectura no se enseña ni se manda
        expect(r.pctDemanda).toBe(67);
        expect(r.lectura).toBeNull();
        expect(r.sinJuicioPor).toBe("confianza_baja");
      }
    });

    it("con confianza media (orilla de 45 m) sí se juzga", () => {
      const r = conDato(etReal(termico({ margenM: 45 }), semana(), demanda({ etc: 4.5 }), HOY));
      expect(r.confianza).toBe("media");
      expect(r.lectura).toBe("bajo");
      expect(r.sinJuicioPor).toBeNull();
    });

    it("con la última pasada de hace más de 16 días: es vieja y no se juzga", () => {
      const vieja = conDato(etReal(termico({ pasadas: [pasada(hace(17), 0.6)] }), semana(), demanda({ etc: 4.5 }), HOY));
      expect(vieja.diasUltima).toBe(17);
      expect(vieja.vieja).toBe(true);
      expect(vieja.etReal).toBe(3);
      expect(vieja.pctDemanda).toBe(67);
      expect(vieja.lectura).toBeNull();
      expect(vieja.sinJuicioPor).toBe("pasada_vieja");

      // A los 16 días justos todavía no es vieja
      const justa = conDato(etReal(termico({ pasadas: [pasada(hace(16), 0.6)] }), semana(), demanda({ etc: 4.5 }), HOY));
      expect(justa.vieja).toBe(false);
      expect(justa.lectura).toBe("bajo");
      expect(DIAS_TERMICO_VIEJO).toBe(16);
    });

    it("con la demanda de tabla (sin imagen reciente del follaje) no se juzga", () => {
      // Recién podada, la huerta pide mucho menos que el Kc pleno y saldría 'bajo' sin serlo
      const deTabla = conDato(demandaDelCultivo(semana(), SIN_IMAGEN, HOY));
      const r = conDato(etReal(termico(), semana(), deTabla, HOY));
      expect(r.etc).toBe(4.5);
      expect(r.pctDemanda).toBe(67);
      expect(r.lectura).toBeNull();
      expect(r.sinJuicioPor).toBe("demanda_sin_imagen");
    });

    it("con menos de 5 días con ET0 no hay demanda que comparar: etc null y sin_demanda", () => {
      const clima = conEt0([null, null, null, 5, 5, 5, 5]);
      const d = conDato(demandaDelCultivo(clima, lectura(0.8), HOY));
      expect(d.diasConEt0).toBe(4);
      const r = conDato(etReal(termico(), clima, d, HOY));
      // La ET real sí se da, con la ET0 de los días que hay
      expect(r.etReal).toBe(3);
      expect(r.etc).toBeNull();
      expect(r.pctDemanda).toBeNull();
      expect(r.lectura).toBeNull();
      expect(r.sinJuicioPor).toBe("sin_demanda");
    });

    it("si se juntan varios motivos, manda la confianza, luego la pasada vieja y al final la demanda", () => {
      const deTabla = demanda({ kcFuente: "tabla", kc: 0.9, etc: 4.5, ndvi: null, fechaNdvi: null, diasNdvi: null, fc: null, sateliteMotivo: "sin_imagen" });
      const vieja = [pasada(hace(20), 0.6)];
      expect(conDato(etReal(termico({ pasadas: vieja, margenM: 30 }), semana(), deTabla, HOY)).sinJuicioPor).toBe("confianza_baja");
      expect(conDato(etReal(termico({ pasadas: vieja }), semana(), deTabla, HOY)).sinJuicioPor).toBe("pasada_vieja");
      expect(conDato(etReal(termico(), semana(), deTabla, HOY)).sinJuicioPor).toBe("demanda_sin_imagen");
    });
  });

  describe("cuándo no hay cifra, y por qué", () => {
    it("parcela_chica: más chica que el pixel térmico, aunque tenga pasadas", () => {
      expect(motivoDe(etReal(termico({ chica: true }), semana(), demanda(), HOY))).toBe("parcela_chica");
    });

    it("pendiente: todavía no se ha medido ninguna pasada", () => {
      expect(motivoDe(etReal(termico({ pasadas: [] }), semana(), demanda(), HOY))).toBe("pendiente");
    });

    it("sin_servicio: no hay nada medido y faltan las credenciales", () => {
      expect(motivoDe(etReal(termico({ pasadas: [], sinServicio: true }), semana(), demanda(), HOY))).toBe("sin_servicio");
      // Con el servicio caído pero pasadas ya medidas, la cifra se sigue dando
      expect(etReal(termico({ sinServicio: true }), semana(), demanda(), HOY).ok).toBe(true);
    });

    it("sin_pasadas_despejadas: todas las pasadas de dos meses salieron nubladas", () => {
      const pasadas = [fallida(hace(4), "nublada"), fallida(hace(12), "parcela_nublada"), fallida(hace(20), "nublada")];
      expect(motivoDe(etReal(termico({ pasadas }), semana(), demanda(), HOY))).toBe("sin_pasadas_despejadas");
    });

    it("solo_pasadas_viejas: hay una buena de hace 40 días y ninguna en los últimos 32", () => {
      const pasadas = [pasada(hace(40), 0.6), fallida(hace(4), "nublada"), fallida(hace(12), "sin_contraste")];
      expect(motivoDe(etReal(termico({ pasadas }), semana(), demanda(), HOY))).toBe("solo_pasadas_viejas");
    });

    it("la ventana es de 32 días justos: a los 32 todavía cuenta, a los 33 ya no", () => {
      const a32 = conDato(etReal(termico({ pasadas: [pasada(hace(32), 0.6)] }), semana(), demanda(), HOY));
      expect(a32.diasUltima).toBe(32);
      expect(a32.vieja).toBe(true);
      expect(motivoDe(etReal(termico({ pasadas: [pasada(hace(33), 0.6)] }), semana(), demanda(), HOY))).toBe("solo_pasadas_viejas");
    });

    it("lo de hace más de 60 días ya no cuenta ni como pasada vieja", () => {
      const con = (dias: number) => etReal(termico({ pasadas: [pasada(hace(dias), 0.6), fallida(hace(4), "nublada")] }), semana(), demanda(), HOY);
      expect(motivoDe(con(60))).toBe("solo_pasadas_viejas");
      expect(motivoDe(con(61))).toBe("sin_pasadas_despejadas");
    });

    it("sin_anclas: la mayoría de las pasadas falló porque el paisaje no dio con qué comparar", () => {
      const pasadas = [
        fallida(hace(4), "sin_contraste"),
        fallida(hace(12), "sin_suelo_seco"),
        fallida(hace(20), "sin_vegetacion_densa"),
        fallida(hace(28), "nublada"),
      ];
      expect(motivoDe(etReal(termico({ pasadas }), semana(), demanda(), HOY))).toBe("sin_anclas");
    });

    it("con la mitad por anclas y la mitad por nubes no es mayoría: sin_pasadas_despejadas", () => {
      const pasadas = [fallida(hace(4), "sin_contraste"), fallida(hace(12), "sin_suelo_seco"), fallida(hace(20), "nublada"), fallida(hace(28), "nublada")];
      expect(motivoDe(etReal(termico({ pasadas }), semana(), demanda(), HOY))).toBe("sin_pasadas_despejadas");
    });

    it("sin_et0: hay fracción medida, pero no hay clima para pasarla a milímetros", () => {
      expect(motivoDe(etReal(termico(), [], demanda(), HOY))).toBe("sin_et0");
      expect(motivoDe(etReal(termico(), null, demanda(), HOY))).toBe("sin_et0");
      expect(motivoDe(etReal(termico(), semana({ et0: null }), demanda(), HOY))).toBe("sin_et0");
    });
  });
});

// ============================================================
// TODO JUNTO
// ============================================================

describe("aguaDeParcela: todo el agua de una parcela en un solo objeto", () => {
  it("junta la demanda, el balance y la ET real, las tres de la misma semana", () => {
    const a = aguaDeParcela(entrada());
    expect(a.hoy).toBe(HOY);

    const d = conDato(a.demanda);
    const b = conDato(a.balance);
    const r = conDato(a.real);
    // Copa cerrada: 5 × 0.90 = 4.50 mm/día; 31.5 mm en la semana
    expect(d.kcFuente).toBe("satelite");
    expect(d.etc).toBe(4.5);
    expect(b.etcDia).toBe(4.5);
    expect(b.etcMm).toBe(31.5);
    expect(b.lectura).toBe("falta");
    // 0.60 × 5 = 3.00 mm/día: el 67 % de la demanda
    expect(r.etReal).toBe(3);
    expect(r.etc).toBe(d.etc);
    expect(r.et0).toBe(d.et0);
    expect(r.pctDemanda).toBe(67);
    expect(r.lectura).toBe("bajo");
    // La misma semana en las tres
    expect([b.desde, b.hasta]).toEqual([d.desde, d.hasta]);
    expect([r.desde, r.hasta]).toEqual([d.desde, d.hasta]);
    expect(d.hasta).toBe(ANTIER);

    expect(a.hayDatos).toBe(true);
  });

  it("la ET real es una cifra APARTE: con o sin térmico, la demanda y el balance son los mismos", () => {
    const con = aguaDeParcela(entrada());
    const sin = aguaDeParcela(entrada({ termico: termico({ pasadas: [] }) }));
    expect(sin.real).toEqual({ ok: false, motivo: "pendiente" });
    expect(sin.demanda).toEqual(con.demanda);
    expect(sin.balance).toEqual(con.balance);
  });

  it("la poda de la libreta baja la demanda desde la primera imagen que la ve", () => {
    const ndvi = [img("2026-04-28", 0.62), img("2026-05-03", 0.61), img("2026-05-08", 0.62), img("2026-05-18", 0.35)];
    // Sin la poda registrada la caída no se cree: NDVI 0.62 → Kc 0.83 → 4.15 mm/día
    const sinPoda = conDato(aguaDeParcela(entrada({ ndvi })).demanda);
    expect(sinPoda.ndvi).toBe(0.62);
    expect(sinPoda.kc).toBe(0.83);
    expect(sinPoda.etc).toBe(4.15);
    // Con ella manda el 0.35: Kc 0.15 + 0.3915 × 0.75 = 0.44 → 2.20 mm/día
    const conPoda = conDato(aguaDeParcela(entrada({ ndvi, podas: ["2026-05-12"] })).demanda);
    expect(conPoda.ndvi).toBe(0.35);
    expect(conPoda.kc).toBe(0.44);
    expect(conPoda.etc).toBe(2.2);
  });

  it("una helada del clima (mínima de 0 °C o menos) también confirma la caída del follaje", () => {
    const ndvi = [img("2026-04-28", 0.62), img("2026-05-03", 0.61), img("2026-05-08", 0.62), img("2026-05-18", 0.35)];
    const clima = semana((i) => (i === 1 ? { tempMin: -1 } : {})); // la madrugada del 13 de mayo
    expect(conDato(aguaDeParcela(entrada({ ndvi, clima })).demanda).ndvi).toBe(0.35);
  });

  describe("la serie de la gráfica", () => {
    it("solo pasadas despejadas de los últimos 60 días, de la más vieja a la más nueva", () => {
      const pasadas = [
        pasada(hace(4), 0.6),
        pasada(hace(60), 0.4), // justo en el borde: entra
        pasada(hace(61), 0.9), // ya no
        fallida(hace(12), "nublada"),
        pasada(hace(20), 0.5555),
        fallida(hace(28), "sin_contraste"),
        pasada(mas(HOY, 2), 0.8), // con fecha de pasado mañana: no
      ];
      const a = aguaDeParcela(entrada({ termico: termico({ pasadas }) }));
      expect(a.serie.map((p) => p.fecha)).toEqual([hace(60), hace(20), hace(4)]);
      // La fracción, a 3 decimales
      expect(a.serie.map((p) => p.etf)).toEqual([0.4, 0.556, 0.6]);
    });

    it("cada punto va en mm/día con la ET0 de la semana que terminó ESE día, no con la de hoy", () => {
      // Un mes de clima: ET0 de 4 mm hasta el 5 de mayo y de 6 mm después
      const clima = Array.from({ length: 30 }, (_, i) => {
        const fecha = mas(ANTIER, i - 29);
        return dia(fecha, { et0: fecha <= "2026-05-05" ? 4 : 6 });
      });
      const a = aguaDeParcela(entrada({ clima, termico: termico({ pasadas: [pasada("2026-04-30", 0.5), pasada("2026-05-16", 0.5)] }) }));
      expect(a.serie).toEqual([
        { fecha: "2026-04-30", etf: 0.5, etRealMm: 2 }, // 0.5 × 4
        { fecha: "2026-05-16", etf: 0.5, etRealMm: 3 }, // 0.5 × 6
      ]);
    });

    it("etRealMm es null cuando la serie de clima no llega a la fecha de la pasada", () => {
      // El clima guardado empieza el 12 de mayo; la pasada del 1 de abril no tiene con qué pasarse a mm
      const a = aguaDeParcela(entrada({ termico: termico({ pasadas: [pasada("2026-04-01", 0.5), pasada("2026-05-16", 0.6)] }) }));
      expect(a.serie).toEqual([
        { fecha: "2026-04-01", etf: 0.5, etRealMm: null },
        { fecha: "2026-05-16", etf: 0.6, etRealMm: 3 },
      ]);
    });

    it("y tampoco se inventa si el clima se quedó más de 3 días atrás de la pasada", () => {
      // El clima termina el 10 de mayo: la pasada del 13 (3 días después) todavía usa esa semana; la del 16, no
      const clima = semana({}, "2026-05-10");
      const a = aguaDeParcela(entrada({ clima, termico: termico({ pasadas: [pasada("2026-05-13", 0.5), pasada("2026-05-16", 0.6)] }) }));
      expect(a.serie).toEqual([
        { fecha: "2026-05-13", etf: 0.5, etRealMm: 2.5 },
        { fecha: "2026-05-16", etf: 0.6, etRealMm: null },
      ]);
    });
  });

  it("las nubladas y las que no dieron anclas se cuentan aparte, solo las de 60 días", () => {
    const pasadas = [
      pasada(hace(8), 0.6),
      fallida(hace(4), "nublada"),
      fallida(hace(12), "parcela_nublada"),
      fallida(hace(20), "nublada"),
      fallida(hace(28), "sin_contraste"),
      fallida(hace(36), "sin_suelo_seco"),
      fallida(hace(44), "sin_vegetacion_densa"),
      fallida(hace(52), "sin_pixeles"), // ni nube ni anclas: no entra en ninguna cuenta
      fallida(hace(70), "nublada"), // de hace más de dos meses
      fallida(hace(75), "sin_contraste"),
    ];
    const a = aguaDeParcela(entrada({ termico: termico({ pasadas }) }));
    expect(a.nubladas).toBe(3);
    expect(a.sinAnclas).toBe(3);
    expect(a.serie).toHaveLength(1);
  });

  it("el último riego de la libreta viaja con sus días", () => {
    expect(aguaDeParcela(entrada({ ultimoRiego: "2026-05-14" })).ultimoRiego).toEqual({ fecha: "2026-05-14", dias: 6 });
    // Con hora: se queda la fecha
    expect(aguaDeParcela(entrada({ ultimoRiego: "2026-05-14T08:30:00" })).ultimoRiego).toEqual({ fecha: "2026-05-14", dias: 6 });
    expect(aguaDeParcela(entrada({ ultimoRiego: HOY })).ultimoRiego).toEqual({ fecha: HOY, dias: 0 });
  });

  it("sin riegos en la libreta, o con uno de fecha futura, no hay último riego", () => {
    expect(aguaDeParcela(entrada({ ultimoRiego: null })).ultimoRiego).toBeNull();
    expect(aguaDeParcela(entrada({ ultimoRiego: undefined })).ultimoRiego).toBeNull();
    expect(aguaDeParcela(entrada({ ultimoRiego: "2026-05-25" })).ultimoRiego).toBeNull();
  });

  describe("hayDatos: ¿hay alguna cifra que enseñar?", () => {
    it("sin clima, sin pasadas y sin imágenes: no", () => {
      const a = aguaDeParcela(entrada({ clima: [], termico: termico({ pasadas: [] }), ndvi: [] }));
      expect(a.hayDatos).toBe(false);
      expect(a.demanda).toEqual({ ok: false, motivo: "sin_clima" });
      expect(a.balance).toEqual({ ok: false, motivo: "sin_clima" });
      expect(a.real).toEqual({ ok: false, motivo: "pendiente" });
      expect(a.serie).toEqual([]);
      expect(a.ultimoRiego).toBeNull();
    });

    it("con solo el clima: sí, la demanda", () => {
      const a = aguaDeParcela(entrada({ termico: termico({ pasadas: [] }), ndvi: [] }));
      expect(a.hayDatos).toBe(true);
      expect(conDato(a.demanda).kcFuente).toBe("tabla");
      expect(a.real.ok).toBe(false);
    });

    it("con solo las pasadas: sí, la fracción medida, aunque no se pueda pasar a milímetros", () => {
      const a = aguaDeParcela(entrada({ clima: [] }));
      expect(a.hayDatos).toBe(true);
      expect(a.real).toEqual({ ok: false, motivo: "sin_et0" });
      expect(a.serie).toEqual([{ fecha: hace(4), etf: 0.6, etRealMm: null }]);
    });
  });
});
