/**
 * Pruebas de la ET0 llevada a condiciones de referencia (FAO-56, anexo 6).
 *
 * Lo que se comprueba:
 *  1. Que el port da las MISMAS cifras que el motor agronómico de origen
 *     (Agra Tec-Ti, services/et0Referencia.js). Los valores dorados de aquí
 *     salieron de ejecutar aquel módulo, y las pruebas ET0-1 a ET0-4 son las de
 *     su validador (scripts/validar-motor.js, sección xv) con los campos en
 *     camelCase.
 *  2. Que las fórmulas son las de FAO-56 y no solo "las mismas del origen": la
 *     radiación extraterrestre y la Penman-Monteith reproducen los ejemplos
 *     resueltos del manual.
 *  3. Que un dato que falta (null) nunca se toma por un cero: con una mínima
 *     de 0 °C o una radiación de 0 el factor sale, y sale mal.
 *  4. Que ajustar una serie dos veces no la baja dos veces, y que el día al
 *     que le falta algo se queda exactamente como vino.
 */
import { describe, it, expect } from "vitest";
import {
  FACTOR_MIN,
  KO,
  aReferencia,
  ajustarSerie,
  diaDelAnio,
  penmanMonteith,
  radiacionExtraterrestre,
  type DiaDeClima,
  type LugarDeClima,
} from "./et0Referencia";

/** El lugar de las pruebas del origen: el Valle de San Joaquín, California */
const VALLE: LugarDeClima = { lat: 37.57, elev: 20 };
/** La zona de la huerta: Morelos, a 965 m */
const HUERTA: LugarDeClima = { lat: 18.69, elev: 965 };

/** Un día sin nada: cada prueba le pone lo que necesita */
function dia(p: Partial<DiaDeClima> = {}): DiaDeClima {
  return { date: "2026-07-15", tempMax: null, tempMin: null, precip: null, et0: null, ...p };
}

/** Día de aire seco: la mínima queda 8.6 °C arriba del punto de rocío */
const seco = (p: Partial<DiaDeClima> = {}) =>
  dia({ tempMax: 36.5, tempMin: 18, rocio: 9.4, vientoMedio: 9.7, radiacion: 29.5, ...p });

/** Día de aire húmedo: la mínima a medio grado del punto de rocío */
const humedo = (p: Partial<DiaDeClima> = {}) =>
  dia({ tempMax: 31, tempMin: 22, rocio: 21.5, vientoMedio: 9.7, radiacion: 24, ...p });

/** Un día de abril, en plenas secas, en la huerta */
const deSecas = (p: Partial<DiaDeClima> = {}) =>
  dia({ date: "2026-04-15", tempMax: 34, tempMin: 15, rocio: 6, vientoMedio: 8, radiacion: 25.5, ...p });

/** Día al que le falta la radiación y el rocío: no se puede evaluar */
const sinDatos = (p: Partial<DiaDeClima> = {}) => dia({ date: "2026-07-16", tempMax: 30, tempMin: 15, ...p });

describe("las piezas: día del año, radiación extraterrestre y Penman-Monteith", () => {
  it("las constantes del ajuste son las de FAO-56 y las del origen", () => {
    expect(KO).toBe(2);
    expect(FACTOR_MIN).toBe(0.75);
  });

  it("el 15 de julio es el día 196, y el bisiesto se cuenta bien", () => {
    expect(diaDelAnio("2026-07-15")).toBe(196);
    expect(diaDelAnio("2026-01-01")).toBe(1);
    expect(diaDelAnio("2026-03-01")).toBe(60);
    expect(diaDelAnio("2026-12-31")).toBe(365);
    expect(diaDelAnio("2024-03-01")).toBe(61);
    expect(diaDelAnio("2024-12-31")).toBe(366);
  });

  it("de una fecha con hora solo cuenta el día, y de una que no se entiende no sale nada", () => {
    expect(diaDelAnio("2026-07-15T23:59:00-06:00")).toBe(196);
    expect(diaDelAnio("ayer")).toBeNull();
    expect(diaDelAnio("")).toBeNull();
  });

  it("radiación extraterrestre: la cifra del origen, al último decimal", () => {
    expect(radiacionExtraterrestre(37.57, 196)).toBeCloseTo(40.8201104380048, 10);
  });

  it("radiación extraterrestre: el ejemplo 8 de FAO-56 (20° S, 3 de septiembre: 32.2 MJ/m²)", () => {
    expect(radiacionExtraterrestre(-20, 246)).toBeCloseTo(32.2, 1);
  });

  it("en la noche polar no hay radiación, y tampoco sale negativa", () => {
    expect(radiacionExtraterrestre(80, 355)).toBe(0);
  });

  it("Penman-Monteith: el ejemplo 18 de FAO-56 (Uccle, 6 de julio: 3.88 mm/día)", () => {
    // 50° 48' N, 100 m; máxima 21.5, mínima 12.3, presión de vapor 1.409 kPa
    // (punto de rocío 12.07 °C), viento 2.078 m/s a 2 m y 22.07 MJ/m² de sol
    const et0 = penmanMonteith({ tmax: 21.5, tmin: 12.3, tdew: 12.07, u2: 2.078, rs: 22.07, lat: 50.8, elev: 100, dia: 187 });
    expect(et0).toBeCloseTo(3.88, 2);
  });

  it("Penman-Monteith: las dos cifras del día seco, como salen en el origen", () => {
    const u2 = ((9.7 / 3.6) * 4.87) / Math.log(67.8 * 10 - 5.42);
    const base = { u2, rs: 29.5, lat: 37.57, elev: 20, dia: 196 };
    expect(penmanMonteith({ ...base, tmax: 36.5, tmin: 18, tdew: 9.4 })).toBeCloseTo(7.760791250726034, 10);
    expect(penmanMonteith({ ...base, tmax: 33.2, tmin: 14.7, tdew: 12.7 })).toBeCloseTo(6.80654379374784, 8);
  });
});

describe("aReferencia: el factor de un día", () => {
  it("ET0-1 · aire seco: la ET0 baja con el factor de Penman-Monteith corregida ÷ cruda", () => {
    const r = aReferencia(seco(), VALLE);
    expect(r).toEqual({ factor: 0.877, deltaT: 6.6 });

    // La misma cuenta hecha a mano, como la hace el validador del origen
    const u2 = ((9.7 / 3.6) * 4.87) / Math.log(67.8 * 10 - 5.42);
    const dT = 18 - 9.4 - KO;
    const base = { u2, rs: 29.5, lat: 37.57, elev: 20, dia: 196 };
    const aMano =
      penmanMonteith({ ...base, tmax: 36.5 - dT / 2, tmin: 18 - dT / 2, tdew: 9.4 + dT / 2 }) /
      penmanMonteith({ ...base, tmax: 36.5, tmin: 18, tdew: 9.4 });
    expect(r!.factor).toBe(Number(aMano.toFixed(3)));
    expect(r!.deltaT).toBe(Number(dT.toFixed(1)));
    expect(r!.factor).toBeGreaterThan(0.8);
    expect(r!.factor).toBeLessThan(0.95);
  });

  it("ET0-2 · aire húmedo (mínima a menos de 2 °C del rocío): el factor es 1, no cambia nada", () => {
    expect(aReferencia(humedo(), VALLE)).toEqual({ factor: 1, deltaT: 0 });
  });

  it("la frontera es Ko: con la mínima a 2 °C del rocío (o menos) no se ajusta; una décima más allá, ya sí", () => {
    // Mínima de 18 °C: el rocío de 16 °C es justo la frontera
    expect(aReferencia(seco({ rocio: 16.5 }), VALLE)).toEqual({ factor: 1, deltaT: 0 });
    expect(aReferencia(seco({ rocio: 16 }), VALLE)).toEqual({ factor: 1, deltaT: 0 });
    expect(aReferencia(seco({ rocio: 15.9 }), VALLE)).toEqual({ factor: 0.998, deltaT: 0.1 });
    expect(aReferencia(seco({ rocio: 15 }), VALLE)).toEqual({ factor: 0.978, deltaT: 1 });
  });

  it("entre más seco el aire, más baja la ET0", () => {
    const factores = [16, 15, 14, 12, 9.4, 5].map((rocio) => aReferencia(seco({ rocio }), VALLE)!.factor);
    for (let i = 1; i < factores.length; i++) expect(factores[i]).toBeLessThan(factores[i - 1]);
    expect(factores[0]).toBe(1);
    expect(factores[factores.length - 1]).toBeGreaterThanOrEqual(FACTOR_MIN);
  });

  it("ET0-3 · sin radiación, o sin humedad ni rocío, no se ajusta", () => {
    expect(aReferencia(seco({ radiacion: null }), VALLE)).toBeNull();
    expect(aReferencia(seco({ rocio: null }), VALLE)).toBeNull();
    expect(aReferencia(seco({ rocio: null, humedad: null }), VALLE)).toBeNull();
  });

  it("ET0-3 · un rocío absurdo no baja el factor del mínimo", () => {
    const r = aReferencia(seco({ rocio: -60 }), VALLE);
    expect(r).toEqual({ factor: 0.75, deltaT: 76 });
    expect(r!.factor).toBe(FACTOR_MIN);
  });

  it("sin punto de rocío lo saca de la humedad relativa", () => {
    expect(aReferencia(seco({ rocio: null, humedad: 35 }), VALLE)).toEqual({ factor: 0.894, deltaT: 5.5 });
  });

  it("si vienen el rocío y la humedad, manda el rocío", () => {
    expect(aReferencia(seco({ humedad: 95 }), VALLE)).toEqual({ factor: 0.877, deltaT: 6.6 });
  });

  it("con el aire saturado (o una humedad de más de 100 %) no hay nada que corregir", () => {
    expect(aReferencia(seco({ rocio: null, humedad: 100 }), VALLE)).toEqual({ factor: 1, deltaT: 0 });
    expect(aReferencia(seco({ rocio: null, humedad: 150 }), VALLE)).toEqual({ factor: 1, deltaT: 0 });
  });

  it("una humedad de 0 % no es un dato: sin rocío, no se ajusta", () => {
    expect(aReferencia(seco({ rocio: null, humedad: 0 }), VALLE)).toBeNull();
  });

  it("el rocío nunca pasa de la mínima: si viene más alto, el aire es húmedo y el factor es 1", () => {
    expect(aReferencia(seco({ rocio: 25 }), VALLE)).toEqual({ factor: 1, deltaT: 0 });
  });

  it("en la zona de la huerta, en secas, el factor ronda 0.88", () => {
    expect(aReferencia(deSecas(), HUERTA)).toEqual({ factor: 0.882, deltaT: 7 });
  });

  it("la elevación cuenta; si no se sabe, se toma el nivel del mar", () => {
    const alNivelDelMar = { factor: 0.871, deltaT: 7 };
    expect(aReferencia(deSecas(), { lat: 18.69, elev: 0 })).toEqual(alNivelDelMar);
    expect(aReferencia(deSecas(), { lat: 18.69, elev: null })).toEqual(alNivelDelMar);
    expect(aReferencia(deSecas(), { lat: 18.69 })).toEqual(alNivelDelMar);
  });

  it("sin dato de viento usa 2 m/s (el promedio mundial de FAO-56), no viento en calma", () => {
    expect(aReferencia(seco({ vientoMedio: null }), VALLE)).toEqual({ factor: 0.878, deltaT: 6.6 });
    // Con el viento en calma de verdad (0 km/h, que se topa en 0.5 m/s) la cifra es otra
    expect(aReferencia(seco({ vientoMedio: 0 }), VALLE)).toEqual({ factor: 0.964, deltaT: 6.6 });
  });

  it("con una Penman-Monteith casi nula no divide entre casi nada: el factor se queda en 1", () => {
    // Un día de enero a 60° N, sin sol y sin viento
    const invierno = dia({ date: "2026-01-10", tempMax: 2, tempMin: 1, rocio: -4, vientoMedio: 0, radiacion: 0.5 });
    const cruda = penmanMonteith({ tmax: 2, tmin: 1, tdew: -4, u2: 0.5, rs: 0.5, lat: 60, elev: 0, dia: 10 });
    expect(cruda).toBeLessThanOrEqual(0.2);
    expect(aReferencia(invierno, { lat: 60, elev: 0 })).toEqual({ factor: 1, deltaT: 3 });
  });

  it("sin día, sin lugar o con una fecha que no se entiende no se ajusta", () => {
    expect(aReferencia(null, VALLE)).toBeNull();
    expect(aReferencia(undefined, VALLE)).toBeNull();
    expect(aReferencia(seco(), null)).toBeNull();
    expect(aReferencia(seco(), undefined)).toBeNull();
    expect(aReferencia(seco({ date: "ayer" }), VALLE)).toBeNull();
  });

  it("acepta las cifras como texto, que es como MySQL devuelve un DECIMAL", () => {
    const deLaBase = { date: "2026-07-15", tempMax: "36.50", tempMin: "18.00", rocio: "9.40", vientoMedio: "9.70", radiacion: "29.50" };
    expect(aReferencia(deLaBase as any, { lat: "37.57", elev: "20" } as any)).toEqual({ factor: 0.877, deltaT: 6.6 });
  });

  it("no toca el día que recibe", () => {
    const d = seco({ et0: 7.6 });
    const antes = structuredClone(d);
    aReferencia(d, VALLE);
    expect(d).toStrictEqual(antes);
  });
});

describe("un dato que falta (null) no es un cero", () => {
  // Number(null) vale 0. Si el null se colara como cero, cada uno de estos
  // casos daría un factor en vez de "no se puede evaluar", y se nota: con el
  // cero de verdad el factor SÍ sale (y es otro).
  it("sin máxima no hay factor; con una máxima de 0 °C sí", () => {
    expect(aReferencia(seco({ tempMax: null }), VALLE)).toBeNull();
    expect(aReferencia(seco({ tempMax: 0 }), VALLE)).not.toBeNull();
  });

  it("sin mínima no hay factor; con una mínima de 0 °C sí", () => {
    expect(aReferencia(seco({ tempMin: null }), VALLE)).toBeNull();
    // Mínima 0 y rocío topado en 0: el aire es de referencia
    expect(aReferencia(seco({ tempMin: 0 }), VALLE)).toEqual({ factor: 1, deltaT: 0 });
  });

  it("sin radiación no hay factor; con radiación 0 sí", () => {
    expect(aReferencia(seco({ radiacion: null }), VALLE)).toBeNull();
    expect(aReferencia(seco({ radiacion: 0 }), VALLE)).not.toBeNull();
  });

  it("sin rocío no hay factor; con un rocío de 0 °C sí (y con sus 16 °C de diferencia)", () => {
    expect(aReferencia(seco({ rocio: null }), VALLE)).toBeNull();
    const r = aReferencia(seco({ rocio: 0 }), VALLE);
    expect(r).not.toBeNull();
    expect(r!.deltaT).toBe(16); // 18 de mínima − 0 de rocío − 2 de Ko
  });

  it("sin latitud no hay factor; en el ecuador (latitud 0) sí", () => {
    expect(aReferencia(seco(), { lat: null as any, elev: 20 })).toBeNull();
    expect(aReferencia(seco(), { lat: 0, elev: 20 })).not.toBeNull();
  });

  it("un campo vacío ('') tampoco es un cero", () => {
    expect(aReferencia(seco({ radiacion: "" as any }), VALLE)).toBeNull();
    expect(aReferencia(seco({ tempMin: "" as any }), VALLE)).toBeNull();
    expect(aReferencia(seco(), { lat: "" as any })).toBeNull();
  });

  it("en la serie, una ET0 que falta se queda en null: no se vuelve 0 ni se cuenta", () => {
    const serie = [seco({ et0: null })];
    const resumen = ajustarSerie(serie, VALLE);
    expect(serie[0].et0).toBeNull();
    expect(serie[0]).not.toHaveProperty("et0Om");
    expect(serie[0]).not.toHaveProperty("et0Factor");
    expect(resumen.dias).toBe(0);
  });

  it("en cambio una ET0 de 0 mm sí es un dato: se evalúa y se queda en 0", () => {
    const serie = [seco({ et0: 0 })];
    const resumen = ajustarSerie(serie, VALLE);
    expect(serie[0]).toMatchObject({ et0: 0, et0Om: 0, et0Factor: 0.877 });
    expect(resumen.dias).toBe(1);
  });
});

describe("ajustarSerie: la serie diaria, en su lugar", () => {
  /** La serie del validador del origen: un día seco, uno húmedo y uno sin datos */
  const serieDelOrigen = () => [seco({ et0: 7.6 }), humedo({ et0: 5.1 }), sinDatos({ et0: 6 })];

  it("ET0-4 · queda et0 ajustada y et0Om con la de Open-Meteo; el día sin datos se queda como vino", () => {
    const serie = serieDelOrigen();
    const resumen = ajustarSerie(serie, VALLE);

    // El seco: 7.6 × 0.877 = 6.67
    expect(serie[0]).toMatchObject({ et0: 6.67, et0Om: 7.6, et0Factor: 0.877 });
    expect(serie[0].et0).toBe(Number((7.6 * 0.877).toFixed(2)));
    // El húmedo se evalúa y no cambia
    expect(serie[1]).toMatchObject({ et0: 5.1, et0Om: 5.1, et0Factor: 1 });
    // Al que le faltan datos no se le pone ni et0Om ni factor
    expect(serie[2].et0).toBe(6);
    expect(serie[2]).not.toHaveProperty("et0Om");
    expect(serie[2]).not.toHaveProperty("et0Factor");

    expect(resumen.dias).toBe(2);
    expect(resumen.ajustados).toBe(1);
  });

  it("el resumen: días evaluados, cuántos bajaron, el factor medio y el Ko", () => {
    expect(ajustarSerie(serieDelOrigen(), VALLE)).toEqual({ dias: 2, ajustados: 1, factorMedio: 0.939, ko: 2 });
  });

  it("ET0-4 · volver a ajustarla no cambia nada: ni la serie ni el resumen", () => {
    const serie = serieDelOrigen();
    const primera = ajustarSerie(serie, VALLE);
    const copia = structuredClone(serie);

    const segunda = ajustarSerie(serie, VALLE);
    expect(serie).toStrictEqual(copia);
    expect(segunda).toEqual(primera);

    const tercera = ajustarSerie(serie, VALLE);
    expect(serie).toStrictEqual(copia);
    expect(tercera).toEqual(primera);
  });

  it("la serie que vuelve de la base (ya ajustada, con su et0Om) no se baja otra vez", () => {
    const guardado = seco({ et0: 6.67, et0Om: 7.6, et0Factor: 0.877 });
    ajustarSerie([guardado], VALLE);
    expect(guardado).toMatchObject({ et0: 6.67, et0Om: 7.6, et0Factor: 0.877 });
  });

  it("siempre parte de et0Om: si la ET0 guardada quedó desfasada, la corrige", () => {
    const desfasado = seco({ et0: 7.6, et0Om: 7.6 });
    ajustarSerie([desfasado], VALLE);
    expect(desfasado.et0).toBe(6.67);
  });

  it("por eso se guardan las dos cifras: sin et0Om, la ya ajustada se volvería a bajar", () => {
    const soloLaAjustada = seco({ et0: 6.67 });
    ajustarSerie([soloLaAjustada], VALLE);
    expect(soloLaAjustada.et0).toBe(5.85); // 6.67 × 0.877
    expect(soloLaAjustada.et0Om).toBe(6.67);
  });

  it("un et0Om en null no cuenta: se parte de la ET0", () => {
    const d = seco({ et0: 7.6, et0Om: null });
    ajustarSerie([d], VALLE);
    expect(d).toMatchObject({ et0: 6.67, et0Om: 7.6, et0Factor: 0.877 });
  });

  it("un día sin radiación se queda con su ET0 y sin et0Factor", () => {
    const d = seco({ radiacion: null, et0: 7.6 });
    const antes = structuredClone(d);
    const resumen = ajustarSerie([d], VALLE);
    expect(d).toStrictEqual(antes);
    expect(d.et0).toBe(7.6);
    expect(d).not.toHaveProperty("et0Factor");
    expect(resumen).toEqual({ dias: 0, ajustados: 0, factorMedio: null, ko: 2 });
  });

  it("un día sin ET0 no se toca, aunque tenga todo lo demás", () => {
    const d = seco({ et0: null });
    const antes = structuredClone(d);
    ajustarSerie([d], VALLE);
    expect(d).toStrictEqual(antes);
  });

  it("un día que no se puede evaluar no estorba a los que sí", () => {
    const serie = [sinDatos({ et0: 6 }), seco({ et0: null }), seco({ et0: 7.6 })];
    const resumen = ajustarSerie(serie, VALLE);
    expect(serie[2].et0).toBe(6.67);
    expect(resumen).toEqual({ dias: 1, ajustados: 1, factorMedio: 0.877, ko: 2 });
  });

  it("si ningún día baja, el factor medio es 1 y no hay ajustados", () => {
    const serie = [humedo({ et0: 5.1 }), humedo({ date: "2026-07-16", et0: 4.8 })];
    expect(ajustarSerie(serie, VALLE)).toEqual({ dias: 2, ajustados: 0, factorMedio: 1, ko: 2 });
    expect(serie.map((d) => d.et0)).toEqual([5.1, 4.8]);
  });

  it("sin serie, con la serie vacía o sin lugar no hay nada que resumir (y no truena)", () => {
    const vacio = { dias: 0, ajustados: 0, factorMedio: null, ko: 2 };
    expect(ajustarSerie(null, VALLE)).toEqual(vacio);
    expect(ajustarSerie(undefined, VALLE)).toEqual(vacio);
    expect(ajustarSerie([], VALLE)).toEqual(vacio);

    const serie = [seco({ et0: 7.6 })];
    expect(ajustarSerie(serie, null)).toEqual(vacio);
    expect(serie[0].et0).toBe(7.6);
    expect(serie[0]).not.toHaveProperty("et0Om");
  });

  it("se salta los huecos de la serie", () => {
    const serie = [null, seco({ et0: 7.6 }), undefined] as unknown as DiaDeClima[];
    expect(ajustarSerie(serie, VALLE).dias).toBe(1);
  });

  it("acepta la serie con las cifras como texto y deja la ET0 como número", () => {
    const fila: any = {
      date: "2026-07-15", tempMax: "36.50", tempMin: "18.00", precip: "0.00", et0: "7.60",
      rocio: "9.40", vientoMedio: "9.70", radiacion: "29.50", et0Om: null, et0Factor: null,
    };
    expect(ajustarSerie([fila], VALLE)).toEqual({ dias: 1, ajustados: 1, factorMedio: 0.877, ko: 2 });
    expect(fila).toMatchObject({ et0: 6.67, et0Om: 7.6, et0Factor: 0.877 });
  });

  it("en la zona de la huerta: una semana de secas baja alrededor de 12 %", () => {
    const semana = Array.from({ length: 7 }, (_, i) => deSecas({ date: `2026-04-${15 + i}`, et0: 6.5 }));
    const resumen = ajustarSerie(semana, HUERTA);
    expect(resumen.dias).toBe(7);
    expect(resumen.ajustados).toBe(7);
    expect(resumen.factorMedio).toBeGreaterThan(0.86);
    expect(resumen.factorMedio).toBeLessThan(0.9);
    for (const d of semana) {
      expect(d.et0Om).toBe(6.5);
      expect(d.et0).toBe(Number((6.5 * d.et0Factor!).toFixed(2)));
      expect(d.et0!).toBeLessThan(6.5);
    }
  });
});
