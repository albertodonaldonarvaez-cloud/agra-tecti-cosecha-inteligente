/**
 * La ET0 en CONDICIONES DE REFERENCIA (FAO-56, anexo 6).
 *
 * La ET0 es, por definición, lo que evapotranspira un pasto corto BIEN REGADO:
 * el aire sobre él es más fresco y más húmedo que sobre un terreno seco. El
 * clima del reanálisis (Open-Meteo) no sabe que debajo hay una huerta con
 * riego: en la temporada de secas entrega el aire del monte de alrededor —más
 * caliente y más seco— y la ET0 sale alta. Es el "sesgo de aridez", conocido y
 * con remedio publicado.
 *
 * El ajuste es el del anexo 6 de FAO-56 (Allen et al., 1998, ec. 6-6): sobre
 * pasto regado la mínima del día casi alcanza el punto de rocío. Si la mínima
 * queda más de Ko = 2 °C arriba del rocío, el aire NO es de referencia y se
 * corrige la mitad de la diferencia en cada sentido:
 *
 *     ΔT = Tmín − Trocío − Ko        (si es positivo)
 *     Tmáx y Tmín bajan ΔT/2 · Trocío sube ΔT/2
 *
 * Aquí no se recalcula la ET0 (la de Open-Meteo es horaria y es mejor que una
 * diaria): se calcula el FACTOR entre la Penman-Monteith diaria con el clima
 * corregido y con el clima tal cual, y ese factor multiplica la ET0 de
 * Open-Meteo. En temporada de lluvias ΔT ≤ 0 y el factor es 1: no cambia nada.
 * En secas, en la zona de la huerta, ronda 0.88.
 *
 * Es el mismo cálculo del motor agronómico de Agra Tec-Ti (et0Referencia.js),
 * con los mismos redondeos, para que las cifras coincidan entre los dos
 * sistemas. Sin dependencias y determinista: ninguna función mira el reloj.
 */

/** Ko de FAO-56 para climas áridos y semiáridos. Con 2 °C el ajuste es prudente: en húmedo no actúa. */
export const KO = 2;
/** El factor nunca baja de esto: un dato raro (un rocío de −30 °C) no puede partir la ET0 a la mitad. */
export const FACTOR_MIN = 0.75;
/** Viento a 2 m cuando el servicio no lo trae (FAO-56, el promedio mundial). */
const U2_POR_OMISION = 2;

/** Un día de clima tal como lo necesita el ajuste. Lo que falte va en null. */
export interface DiaDeClima {
  /** 'AAAA-MM-DD', día local de la huerta */
  date: string;
  /** °C */
  tempMax: number | null;
  tempMin: number | null;
  /** Lluvia del día, mm */
  precip: number | null;
  /** ET0 del día en mm. Después de `ajustarSerie` es la de referencia. */
  et0: number | null;
  /** La ET0 tal como la dio Open-Meteo, antes del ajuste */
  et0Om?: number | null;
  /** Factor aplicado (0.75 a 1). Solo existe en los días que se pudieron evaluar. */
  et0Factor?: number | null;
  /** Humedad relativa media del día, % */
  humedad?: number | null;
  /** Punto de rocío medio del día, °C */
  rocio?: number | null;
  /** Viento medio del día a 10 m, km/h */
  vientoMedio?: number | null;
  /** Viento máximo del día a 10 m, km/h (no entra al ajuste) */
  vientoMax?: number | null;
  /** Radiación solar del día, MJ/m² */
  radiacion?: number | null;
}

/** El punto del clima: la latitud y la elevación de la celda que contestó Open-Meteo */
export interface LugarDeClima {
  lat: number;
  /** metros sobre el nivel del mar; 0 si no se sabe */
  elev?: number | null;
}

const finito = (v: unknown): v is number | string => v != null && v !== "" && Number.isFinite(Number(v));

/** Presión de vapor a saturación (kPa) a t °C. */
const e0 = (t: number) => 0.6108 * Math.exp((17.27 * t) / (t + 237.3));

/** Radiación extraterrestre del día (MJ/m²/día), FAO-56 ec. 21. */
export function radiacionExtraterrestre(latGrados: number, diaDelAnio: number): number {
  const fi = (latGrados * Math.PI) / 180;
  // Entre 365 también en bisiesto: así lo hace el motor de origen y así se
  // reproducen sus cifras
  const dr = 1 + 0.033 * Math.cos((2 * Math.PI * diaDelAnio) / 365);
  const d = 0.409 * Math.sin((2 * Math.PI * diaDelAnio) / 365 - 1.39);
  const x = Math.max(-1, Math.min(1, -Math.tan(fi) * Math.tan(d)));
  const ws = Math.acos(x);
  return ((24 * 60) / Math.PI) * 0.082 * dr * (ws * Math.sin(fi) * Math.sin(d) + Math.cos(fi) * Math.cos(d) * Math.sin(ws));
}

/** Día del año (1-366) de una fecha 'AAAA-MM-DD'. Null si la fecha no se entiende. */
export function diaDelAnio(fecha: string): number | null {
  const t = Date.parse(String(fecha).slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(t)) return null;
  const a = new Date(t).getUTCFullYear();
  return Math.round((t - Date.UTC(a, 0, 1)) / 86400000) + 1;
}

export interface EntradaPenman {
  tmax: number;
  tmin: number;
  /** Punto de rocío, °C */
  tdew: number;
  /** Viento a 2 m, m/s */
  u2: number;
  /** Radiación solar, MJ/m²/día */
  rs: number;
  /** Latitud en grados */
  lat: number;
  /** Elevación en metros */
  elev: number;
  /** Día del año */
  dia: number;
}

/** Penman-Monteith FAO-56 con datos diarios (ec. 6), mm/día. */
export function penmanMonteith(c: EntradaPenman): number {
  const T = (c.tmax + c.tmin) / 2;
  const P = 101.3 * Math.pow((293 - 0.0065 * c.elev) / 293, 5.26);
  const gam = 0.000665 * P;
  const delta = (4098 * e0(T)) / Math.pow(T + 237.3, 2);
  const es = (e0(c.tmax) + e0(c.tmin)) / 2;
  const ea = e0(c.tdew);
  const Ra = radiacionExtraterrestre(c.lat, c.dia);
  const Rso = (0.75 + 2e-5 * c.elev) * Ra;
  const nub = Rso > 0 ? Math.max(0.3, Math.min(1, c.rs / Rso)) : 0.7;
  const Rnl =
    ((4.903e-9 * (Math.pow(c.tmax + 273.16, 4) + Math.pow(c.tmin + 273.16, 4))) / 2) *
    (0.34 - 0.14 * Math.sqrt(Math.max(0, ea))) *
    (1.35 * nub - 0.35);
  const Rn = 0.77 * c.rs - Rnl;
  return (0.408 * delta * Rn + ((gam * 900) / (T + 273)) * c.u2 * Math.max(0, es - ea)) / (delta + gam * (1 + 0.34 * c.u2));
}

export interface AjusteDelDia {
  /** Entre FACTOR_MIN y 1 */
  factor: number;
  /** Los grados que el aire está más seco que sobre pasto regado (0 si no hay ajuste) */
  deltaT: number;
}

/**
 * El factor que lleva la ET0 de un día a condiciones de referencia.
 *
 * Devuelve null si falta un dato para decidir (entonces la ET0 se queda como
 * vino): máxima, mínima, radiación, latitud, o punto de rocío y humedad a la vez.
 */
export function aReferencia(d: DiaDeClima | null | undefined, lugar: LugarDeClima | null | undefined): AjusteDelDia | null {
  if (!d || !lugar || !finito(d.tempMax) || !finito(d.tempMin) || !finito(d.radiacion) || !finito(lugar.lat)) return null;
  const tmax = Number(d.tempMax);
  const tmin = Number(d.tempMin);
  let tdew: number | null = null;
  if (finito(d.rocio)) tdew = Number(d.rocio);
  else if (finito(d.humedad) && Number(d.humedad) > 0) {
    // Sin punto de rocío: el de la humedad media a la temperatura media (FAO-56, ec. 14 invertida).
    const ea = (Math.min(100, Number(d.humedad)) / 100) * e0((tmax + tmin) / 2);
    const l = Math.log(ea / 0.6108);
    tdew = (237.3 * l) / (17.27 - l);
  }
  const dia = diaDelAnio(d.date);
  if (tdew == null || dia == null) return null;
  tdew = Math.min(tdew, tmin); // el rocío no pasa de la mínima
  const dT = tmin - tdew - KO;
  if (!(dT > 0)) return { factor: 1, deltaT: 0 };
  // Viento a 10 m (km/h) → a 2 m (m/s), FAO-56 ec. 47.
  const u2 = finito(d.vientoMedio)
    ? Math.max(0.5, ((Number(d.vientoMedio) / 3.6) * 4.87) / Math.log(67.8 * 10 - 5.42))
    : U2_POR_OMISION;
  const base = { u2, rs: Number(d.radiacion), lat: Number(lugar.lat), elev: finito(lugar.elev) ? Number(lugar.elev) : 0, dia };
  const cruda = penmanMonteith({ ...base, tmax, tmin, tdew });
  const cond = penmanMonteith({ ...base, tmax: tmax - dT / 2, tmin: tmin - dT / 2, tdew: tdew + dT / 2 });
  if (!(cruda > 0.2) || !Number.isFinite(cond)) return { factor: 1, deltaT: Number(dT.toFixed(1)) };
  const factor = Math.max(FACTOR_MIN, Math.min(1, cond / cruda));
  return { factor: Number(factor.toFixed(3)), deltaT: Number(dT.toFixed(1)) };
}

export interface ResumenDelAjuste {
  /** Días que se pudieron evaluar */
  dias: number;
  /** De esos, los que bajaron (factor < 1) */
  ajustados: number;
  factorMedio: number | null;
  ko: number;
}

/**
 * Aplica el ajuste a una serie diaria EN SU LUGAR: `et0` pasa a ser la de
 * referencia y la de Open-Meteo se conserva en `et0Om`, con su `et0Factor`.
 *
 * Un día sin los datos del ajuste se queda con su ET0 y sin `et0Factor`.
 * Volver a aplicarlo no cambia nada, porque siempre parte de `et0Om`: por eso
 * hay que guardar las dos cifras y no solo la ajustada.
 */
export function ajustarSerie(serie: DiaDeClima[] | null | undefined, lugar: LugarDeClima | null | undefined): ResumenDelAjuste {
  let dias = 0;
  let ajustados = 0;
  let suma = 0;
  for (const d of serie || []) {
    if (!d) continue;
    const origen = d.et0Om != null ? d.et0Om : d.et0;
    if (!finito(origen)) continue;
    const om = Number(origen);
    const r = aReferencia(d, lugar);
    if (!r) continue;
    d.et0Om = om;
    d.et0Factor = r.factor;
    d.et0 = Number((om * r.factor).toFixed(2));
    dias++;
    suma += r.factor;
    if (r.factor < 1) ajustados++;
  }
  return { dias, ajustados, factorMedio: dias ? Number((suma / dias).toFixed(3)) : null, ko: KO };
}
