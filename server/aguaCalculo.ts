/**
 * EL AGUA DE UNA PARCELA A CAMPO ABIERTO: cuánta pide el clima, cuánta pediría
 * la higuera bien regada y cuánta usó de verdad.
 *
 *     ET0      lo que pide el clima (pasto de referencia), mm/día
 *     ETc      la DEMANDA del cultivo: ET0 × Kc
 *     ET real  lo que la parcela evapotranspiró: ETf (Landsat) × ET0
 *
 * Todo el criterio vive AQUÍ, no en la pantalla ni en el prompt: el tablero,
 * el análisis con IA y el resumen semanal leen el mismo objeto y por eso no
 * pueden decir cosas distintas. Recibe números y devuelve números: no toca la
 * base, no llama al satélite y no mira el reloj (el "hoy" entra como dato).
 *
 * Es la lógica del motor agronómico de Agra Tec-Ti (agronomia.js): la misma
 * ventana de 7 días, el mismo Kc guiado por satélite, el mismo balance de la
 * semana y los mismos cortes de la ET real (70 % y 120 % de la demanda).
 *
 * SOLO PARA CAMPO ABIERTO. Un invernadero nunca debe llegar aquí: el satélite
 * ve el techo, la lluvia no le llega al suelo y su demanda no es la del clima
 * de afuera. Quien llama es responsable de filtrarlos antes.
 *
 * ADVERTENCIA AGRONÓMICA: los Kc de la higuera son de referencia (FAO-56 y
 * literatura de frutales caducifolios) y la validación numérica del método es
 * de almendro y nogal. Sirve para ver diferencias y tendencias; antes de
 * decidir un riego con esto, hay que confirmarlo con la humedad del suelo.
 */
import type { DiaDeClima } from "./et0Referencia";
import { DIAS_VENTANA, confianzaDe, diasEntre, mediana, resumirPasadas, type Confianza, type PasadaMedida } from "./termico";

/* ─────────────────────────── constantes ───────────────────────────
 * Las MISMAS en todas las capas: el prompt y las tarjetas las leen del objeto
 * que viaja con su cifra, nunca las escriben a mano.
 */

/** La semana del agua: 7 días, y hacen falta 5 con ET0 para dar un balance */
export const DIAS_BALANCE = 7;
export const DIAS_BALANCE_MIN = 5;
/** Lluvia efectiva diaria: lo de menos de 5 mm se lo lleva la hoja y la evaporación; del resto cuenta el 80 % */
export const LLUVIA_EF_UMBRAL_MM = 5;
export const LLUVIA_EF_FRACCION = 0.8;
/** Si la lluvia efectiva cubrió menos de la mitad de la demanda, falta agua */
export const BALANCE_RECORRER = 0.5;
/** Superávit: lluvia BRUTA de la semana de 10 mm o más y por encima de la demanda */
export const SUPERAVIT_MIN_MM = 10;
/** Con 25 mm o más en la semana y la efectiva cubriendo la demanda, el suelo pudo quedar saturado */
export const LLUVIA_7D_INTENSA = 25;

/**
 * Kc de la higuera por tramo del ciclo. Con el satélite solo se usa el pleno
 * ('media'): el NDVI ya trae dentro el tamaño de la copa y la temporada.
 */
export const KC_HIGO = Object.freeze({ inicial: 0.4, media: 0.9, final: 0.65, reposo: 0.3 });

// Kc guiado por satélite. La fracción del suelo que cubre el follaje HOY sale
// del NDVI con la recta de SIMS (NASA Ames; Johnson y Trout, 2012):
// fc = 1.26·NDVI − 0.18. El coeficiente de densidad es el de Allen y Pereira
// (2009): Kd = min(1, 1.5·fc). El Kc va del mínimo (0.15, suelo casi desnudo)
// al Kc pleno del cultivo. No se usa con la última imagen de hace más de 30 días.
export const FC_SIMS_PENDIENTE = 1.26;
export const FC_SIMS_ORIGEN = -0.18;
export const KD_ML = 1.5;
export const KC_MIN_SATELITE = 0.15;
export const DIAS_IMAGEN_KC = 30;

// El NDVI de hoy. Una imagen nueva pesa 55 % en el promedio móvil; un cambio
// de 0.08 o más contra la mediana de tres semanas es una transición, y solo
// cuenta si la imagen vio el 90 % de la parcela despejado.
export const ALFA_EMA = 0.55;
export const UMBRAL_TRANSICION = 0.08;
export const DESPEJADO_TRANSICION = 0.9;
export const DIAS_VENTANA_HOY = 21;
export const DIAS_VENTANA_HOY_MAX = 45;
export const DIAS_PERSISTENCIA = 20;
/** Holgura de coma flotante: 0.48 − 0.40 da 0.0799999…, y un cambio de 0.08 exacto sí cuenta */
const EPS = 1e-9;
/** Una captura con menos de la mitad de la parcela despejada no entra al NDVI de hoy: lo que mide es nube */
export const DESPEJADO_MIN_NDVI = 50;

// La ET real contra la demanda: por debajo de 70 % gasta menos de lo que
// pediría bien regada; por encima de 120 %, más. Entre los dos, acorde. Una
// pasada de hace más de 16 días (dos revisitas de Landsat) ya es vieja.
export const ET_REAL_BAJA = 0.7;
export const ET_REAL_ALTA = 1.2;
export const DIAS_TERMICO_VIEJO = 16;

/** El clima medido llega con 2 días de retraso; con más de 10 ya no describe esta semana */
export const DIAS_CLIMA_VIEJO = 10;

/** Lo que se enseña en la gráfica: las pasadas de los últimos dos meses */
export const DIAS_HISTORIA = 60;

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const finito = (v: unknown): boolean => v != null && v !== "" && Number.isFinite(Number(v));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/* ─────────────────────────── la semana ─────────────────────────── */

export interface SemanaDeClima {
  desde: string;
  hasta: string;
  dias: DiaDeClima[];
}

/**
 * LA ventana de 7 días del sistema: los 7 días de calendario que terminan en
 * el último día de la serie que no pasa de hoy. De aquí salen la ET0 de la
 * demanda, la del balance y la de la ET real, para que las tres cifras hablen
 * de los mismos días. Nunca entra un día de pronóstico.
 *
 * El clima medido llega con uno o dos días de retraso, así que la semana suele
 * terminar antier: por eso viaja con su `desde` y su `hasta`.
 */
export function ventanaSemana(serie: DiaDeClima[] | null | undefined, hoy: string): SemanaDeClima | null {
  const dias = (serie || [])
    .filter((d) => d && typeof d.date === "string" && d.date.slice(0, 10) <= hoy)
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!dias.length) return null;
  const hasta = dias[dias.length - 1].date.slice(0, 10);
  const desde = new Date(Date.parse(hasta + "T00:00:00Z") - (DIAS_BALANCE - 1) * 86400000).toISOString().slice(0, 10);
  return { desde, hasta, dias: dias.filter((d) => d.date.slice(0, 10) >= desde) };
}

/**
 * La semana de HOY: la misma ventana, pero solo si el clima está al día. Si la
 * sincronización lleva más de 10 días sin traer nada, la ET0 de "la semana"
 * sería la de hace semanas: mejor decir que no hay clima que dar por actual
 * una cifra vieja.
 */
export function semanaVigente(serie: DiaDeClima[] | null | undefined, hoy: string): SemanaDeClima | null {
  const sem = ventanaSemana(serie, hoy);
  return sem && diasEntre(sem.hasta, hoy) <= DIAS_CLIMA_VIEJO ? sem : null;
}

/** Lluvia efectiva de un día: lo de menos de 5 mm no cuenta; si llega a 5, el 80 % */
export const lluviaEfectivaDia = (p: number) => (!(p >= LLUVIA_EF_UMBRAL_MM) ? 0 : LLUVIA_EF_FRACCION * p);

/** La ET0 media (mm/día) de los días con dato de una ventana; null si ninguno la trae */
function et0Media(dias: DiaDeClima[]): { et0: number; n: number } | null {
  const con = dias.filter((d) => finito(d.et0));
  if (!con.length) return null;
  const et0 = con.reduce((a, d) => a + Number(d.et0), 0) / con.length;
  return et0 > 0 ? { et0, n: con.length } : null;
}

/* ─────────────────────────── el NDVI de hoy ─────────────────────────── */

/** Una captura despejada de Sentinel-2 sobre la parcela */
export interface LecturaNdvi {
  /** 'AAAA-MM-DD' */
  fecha: string;
  ndvi: number;
  /** Qué tanto de la parcela se veía despejado, 0 a 100; null si no se sabe */
  despejadoPct?: number | null;
  /**
   * El despejado es de la escena completa (~110 km, el catálogo), no de la
   * parcela: no sirve para descartar la captura ni para confirmar un cambio.
   */
  deEscena?: boolean;
}

export type NdviDeHoy =
  | {
      ok: true;
      ndvi: number;
      /** De dónde salió: la última imagen (transición confirmada), el promedio móvil o la mediana */
      base: "ultima" | "ema" | "mediana";
      /** La última imagen limpia y cuántos días tiene */
      fecha: string;
      dias: number;
      /** El NDVI de ESA imagen (puede no ser el de hoy: una caída sin confirmar se deja fuera) */
      ndviUltima: number;
      lecturas: number;
      transicion: { tipo: "subida" | "caida"; confirmada: boolean; por: string | null } | null;
    }
  | { ok: false };

function ema(valores: number[]): number | null {
  let s: number | null = null;
  for (const x of valores) {
    if (x != null && Number.isFinite(x)) s = s == null ? x : ALFA_EMA * x + (1 - ALFA_EMA) * s;
  }
  return s;
}

/**
 * El NDVI de HOY de una parcela, con las capturas despejadas de Sentinel-2.
 *
 * No es la última imagen a secas: una nube fina tumba el NDVI un día y al
 * siguiente vuelve. Se toma la mediana de las últimas tres semanas (mes y
 * medio si hay menos de dos lecturas) y:
 *   · una SUBIDA de 0.08 o más con la parcela despejada es real (la bruma solo
 *     baja): manda la última imagen;
 *   · una CAÍDA de 0.08 o más solo cuenta confirmada: despejada y con una
 *     prueba más (la imagen anterior también abajo, una poda registrada en la
 *     libreta o una helada). En la higuera esto es clave: la poda tira el NDVI
 *     de golpe y el consumo debe bajar con ella, no tres semanas después;
 *   · una caída sin confirmar se queda fuera hasta que la siguiente imagen decida;
 *   · sin transición, lo mayor entre el promedio móvil y la mediana.
 */
export function ndviDeHoy(
  lecturas: LecturaNdvi[] | null | undefined,
  hoy: string,
  ctx: { podas?: string[]; heladas?: string[] } = {},
): NdviDeHoy {
  const ndvi = (lecturas || [])
    .filter((d) => d && finito(d.ndvi) && typeof d.fecha === "string" && d.fecha.slice(0, 10) <= hoy)
    // Sentinel-2 a veces guarda una captura a medio nublar cuando no hubo otra mejor
    .filter((d) => d.deEscena || !finito(d.despejadoPct) || Number(d.despejadoPct) >= DESPEJADO_MIN_NDVI)
    .map((d) => ({ fecha: d.fecha.slice(0, 10), ndvi: Number(d.ndvi), despejadoPct: d.despejadoPct, deEscena: !!d.deEscena }))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));
  if (!ndvi.length) return { ok: false };

  const ultima = ndvi[ndvi.length - 1];
  const ventana = (dias: number) => ndvi.filter((d) => diasEntre(d.fecha, ultima.fecha) <= dias);
  let lista = ventana(DIAS_VENTANA_HOY);
  if (lista.length < 2) lista = ventana(DIAS_VENTANA_HOY_MAX);
  if (!lista.length) lista = [ultima];

  let ndviMediana = r3(mediana(lista.map((d) => d.ndvi)) as number);
  let ndviEma = ema(lista.map((d) => d.ndvi));
  // Lo de ANTES de la última imagen, en la misma ventana: la referencia de una caída
  const previas = lista.filter((d) => d !== ultima);
  const ndviPrevia = previas.length ? r3(mediana(previas.map((d) => d.ndvi)) as number) : ndviMediana;

  const delta = ultima.ndvi - ndviMediana;
  const deltaCaida = ultima.ndvi - ndviPrevia;
  // Sin el dato se toma como despejada: la captura se guardó por ser de las buenas
  const despejada = !ultima.deEscena && (!finito(ultima.despejadoPct) || Number(ultima.despejadoPct) / 100 >= DESPEJADO_TRANSICION);

  let transicion: { tipo: "subida" | "caida"; confirmada: boolean; por: string | null } | null = null;
  if (delta >= UMBRAL_TRANSICION - EPS) {
    transicion = { tipo: "subida", confirmada: despejada, por: despejada ? "despejada" : null };
  } else if (deltaCaida <= -UMBRAL_TRANSICION + EPS) {
    const pen = ndvi.length >= 2 ? ndvi[ndvi.length - 2] : null;
    let persiste = false;
    if (pen && diasEntre(pen.fecha, ultima.fecha) <= DIAS_PERSISTENCIA) {
      const antes = ndvi.filter((d) => {
        const k = diasEntre(d.fecha, pen.fecha);
        return k > 0 && k <= DIAS_VENTANA_HOY;
      });
      const mp = antes.length ? mediana(antes.map((d) => d.ndvi)) : null;
      persiste = mp != null && pen.ndvi <= mp - UMBRAL_TRANSICION + EPS && ultima.ndvi <= mp - UMBRAL_TRANSICION + EPS;
    }
    // Una poda o una helada entre la imagen anterior y la última
    const tU = Date.parse(ultima.fecha + "T00:00:00Z");
    const tP = pen ? Date.parse(pen.fecha + "T00:00:00Z") : tU - DIAS_PERSISTENCIA * 86400000;
    const entre = (f: string, abierto: boolean) => {
      const t = Date.parse(String(f).slice(0, 10) + "T00:00:00Z");
      return Number.isFinite(t) && (abierto ? t > tP : t >= tP) && t <= tU;
    };
    const poda = (ctx.podas || []).some((f) => entre(f, false));
    const helada = (ctx.heladas || []).some((f) => entre(f, true));
    const por = !despejada ? null : persiste ? "persistencia" : poda ? "poda" : helada ? "helada" : null;
    transicion = { tipo: "caida", confirmada: !!por, por };
  }

  // Una caída SIN CONFIRMAR se queda fuera: la mediana y el promedio móvil
  // salen de la ventana sin ella
  const fuera = !!(transicion && transicion.tipo === "caida" && !transicion.confirmada && previas.length);
  if (fuera) {
    ndviMediana = ndviPrevia;
    ndviEma = ema(previas.map((d) => d.ndvi));
  }
  let base: "ultima" | "ema" | "mediana";
  let estado: number;
  if (transicion && transicion.confirmada) {
    base = "ultima";
    estado = ultima.ndvi;
  } else if (ndviEma != null && ndviEma > ndviMediana) {
    base = "ema";
    estado = ndviEma;
  } else {
    base = "mediana";
    estado = ndviMediana;
  }
  return {
    ok: true,
    ndvi: r3(estado),
    base,
    fecha: ultima.fecha,
    dias: diasEntre(ultima.fecha, hoy),
    ndviUltima: r3(ultima.ndvi),
    lecturas: (fuera ? previas : lista).length,
    transicion,
  };
}

/* ─────────────────────────── la demanda: ETc = ET0 × Kc ─────────────────────────── */

/** fc de SIMS: la fracción del suelo que cubre el follaje, 1.26·NDVI − 0.18, entre 0 y 1 */
export function coberturaSIMS(ndvi: number): number {
  return clamp(FC_SIMS_PENDIENTE * ndvi + FC_SIMS_ORIGEN, 0, 1);
}

export type KcDeSatelite =
  | { ok: true; kc: number; fc: number; kd: number; ndvi: number; fecha: string; dias: number; kcPleno: number }
  | { ok: false; motivo: "sin_imagen" | "imagen_vieja"; dias?: number };

/**
 * El Kc que corresponde a lo que el satélite ve HOY:
 *     fc = 1.26·NDVI − 0.18          cuánto suelo cubre el follaje (SIMS)
 *     Kd = min(1, 1.5·fc)            coeficiente de densidad
 *     Kc = 0.15 + Kd·(Kc pleno − 0.15)
 * Trae dentro el tamaño de la copa Y la temporada (la hoja que apenas sale
 * después de la poda, el árbol joven, la huerta sin hoja en invierno).
 */
export function kcDeSatelite(lectura: NdviDeHoy): KcDeSatelite {
  if (!lectura.ok) return { ok: false, motivo: "sin_imagen" };
  if (!(lectura.dias <= DIAS_IMAGEN_KC)) return { ok: false, motivo: "imagen_vieja", dias: lectura.dias };
  const pleno = KC_HIGO.media;
  const fc = coberturaSIMS(lectura.ndvi);
  const kd = Math.min(1, KD_ML * fc);
  const kc = KC_MIN_SATELITE + kd * (pleno - KC_MIN_SATELITE);
  return { ok: true, kc: r2(kc), fc: r2(fc), kd: r2(kd), ndvi: r3(lectura.ndvi), fecha: lectura.fecha, dias: lectura.dias, kcPleno: r2(pleno) };
}

export type Demanda =
  | {
      ok: true;
      desde: string;
      hasta: string;
      /** Días de la semana que traen ET0 */
      diasConEt0: number;
      /** ET0 de referencia media de la semana, mm/día */
      et0: number;
      /** La demanda del cultivo, mm/día */
      etc: number;
      kc: number;
      /** 'satelite': Kc de lo que se ve hoy. 'tabla': sin imagen reciente, el Kc pleno de la higuera (el de mayor demanda). */
      kcFuente: "satelite" | "tabla";
      kcPleno: number;
      /** Lo que vio el satélite para ese Kc; null si mandó la tabla */
      ndvi: number | null;
      fechaNdvi: string | null;
      diasNdvi: number | null;
      /**
       * La última imagen bajó 0.08 o más y nada lo confirma todavía (ni poda, ni
       * helada, ni la imagen anterior): el NDVI de hoy sale de las de antes y la
       * última, con su `ndviUltima`, queda fuera. El texto lo tiene que decir.
       */
      caidaSinConfirmar: boolean;
      ndviUltima: number | null;
      fc: number | null;
      /** Por qué no se usó el satélite, cuando no se usó */
      sateliteMotivo: "sin_imagen" | "imagen_vieja" | null;
    }
  | { ok: false; motivo: "sin_clima" | "sin_et0" };

/**
 * La ÚNICA ETc del sistema: la usan el balance de la semana y la comparación
 * con la ET real, así la cifra de consumo es la misma en la tarjeta y en el
 * prompt.
 */
export function demandaDelCultivo(serie: DiaDeClima[] | null | undefined, lectura: NdviDeHoy, hoy: string): Demanda {
  const sem = semanaVigente(serie, hoy);
  if (!sem) return { ok: false, motivo: "sin_clima" };
  const m = et0Media(sem.dias);
  if (!m) return { ok: false, motivo: "sin_et0" };
  const ks = kcDeSatelite(lectura);
  const kc = ks.ok ? ks.kc : r2(KC_HIGO.media);
  return {
    ok: true,
    desde: sem.desde,
    hasta: sem.hasta,
    diasConEt0: m.n,
    et0: r2(m.et0),
    etc: r2(m.et0 * kc),
    kc,
    kcFuente: ks.ok ? "satelite" : "tabla",
    kcPleno: r2(KC_HIGO.media),
    ndvi: ks.ok ? ks.ndvi : null,
    fechaNdvi: ks.ok ? ks.fecha : null,
    diasNdvi: ks.ok ? ks.dias : ks.dias ?? null,
    caidaSinConfirmar: !!(ks.ok && lectura.ok && lectura.transicion && lectura.transicion.tipo === "caida" && !lectura.transicion.confirmada),
    ndviUltima: ks.ok && lectura.ok ? lectura.ndviUltima : null,
    fc: ks.ok ? ks.fc : null,
    sateliteMotivo: ks.ok ? null : ks.motivo,
  };
}

/* ─────────────────────────── el balance de la semana ─────────────────────────── */

export type Balance =
  | {
      ok: true;
      desde: string;
      hasta: string;
      dias: number;
      /** Lluvia bruta de la semana, mm */
      lluviaMm: number;
      maxDiaMm: number;
      lluviaEfectivaMm: number;
      /** Demanda del cultivo, mm/día y mm de 7 días */
      etcDia: number;
      etcMm: number;
      et0Mm: number;
      /** Lluvia efectiva menos demanda, mm de 7 días (negativo: faltó agua de lluvia) */
      balanceMm: number;
      /** Qué parte de la demanda cubrió la lluvia efectiva, % */
      cubrePct: number | null;
      /** La lluvia bruta pasó la demanda de la semana */
      superavit: boolean;
      /** Superávit con 25 mm o más y la lluvia efectiva cubriendo la demanda */
      saturado: boolean;
      /**
       * Qué pide la semana SOLO por lluvia contra demanda (no sabe del riego
       * que ya se aplicó): 'cubierta' la lluvia alcanzó; 'parcial' cubrió la
       * mitad o más; 'falta' cubrió menos de la mitad.
       */
      lectura: "cubierta" | "parcial" | "falta";
      /**
       * La demanda es la MÁXIMA (Kc pleno, sin imagen reciente del follaje): la de
       * hoy puede ser menor, así que la lluvia cubrió AL MENOS ese porcentaje y
       * parcial o falta no se pueden afirmar.
       */
      contraDemandaMaxima: boolean;
    }
  | { ok: false; motivo: "sin_clima" | "pocos_dias" | "sin_lluvia" | "sin_et0"; desde?: string; hasta?: string };

/**
 * El balance de la semana: la lluvia efectiva contra lo que pidió el cultivo
 * esos mismos 7 días. Siempre mm de 7 días contra mm de 7 días.
 *
 * NO conoce el riego aplicado: dice cuánto de la demanda cubrió la lluvia, no
 * si a la parcela le falta agua. Con superávit de lluvia nunca se lee 'falta'
 * (la llovizna sí moja, aunque no cuente como efectiva).
 *
 * Con menos de 5 días con dato de lluvia no hay balance ('sin_lluvia'): un día
 * sin dato no es un día sin lluvia, y sumarlo como cero inventaría un déficit.
 */
export function balanceSemanal(serie: DiaDeClima[] | null | undefined, demanda: Demanda, hoy: string): Balance {
  const sem = semanaVigente(serie, hoy);
  if (!sem) return { ok: false, motivo: "sin_clima" };
  const lluvias = sem.dias.map((d) => (finito(d.precip) ? Number(d.precip) : 0));
  const lluvia = lluvias.reduce((a, b) => a + b, 0);
  const conLluvia = sem.dias.filter((d) => finito(d.precip)).length;
  const conEt0 = sem.dias.filter((d) => finito(d.et0)).length;
  if (conEt0 < DIAS_BALANCE_MIN) return { ok: false, motivo: "pocos_dias", desde: sem.desde, hasta: sem.hasta };
  if (conLluvia < DIAS_BALANCE_MIN) return { ok: false, motivo: "sin_lluvia", desde: sem.desde, hasta: sem.hasta };
  if (!demanda.ok) return { ok: false, motivo: "sin_et0", desde: sem.desde, hasta: sem.hasta };

  const etcDia = demanda.etc;
  const etcMm = etcDia * DIAS_BALANCE;
  const pe = lluvias.reduce((a, x) => a + lluviaEfectivaDia(x), 0);
  const superavit = lluvia >= SUPERAVIT_MIN_MM && lluvia > etcMm;
  // Sobre el porcentaje YA redondeado, el mismo que se enseña: así nunca se lee
  // "cubrió el 50 %" junto a "menos de la mitad"
  const cubrePct = etcMm > 0 ? Math.round((100 * pe) / etcMm) : null;
  let lectura: "cubierta" | "parcial" | "falta" =
    cubrePct == null || cubrePct >= 100 ? "cubierta" : cubrePct >= BALANCE_RECORRER * 100 ? "parcial" : "falta";
  if (superavit && lectura === "falta") lectura = "parcial";
  return {
    ok: true,
    desde: sem.desde,
    hasta: sem.hasta,
    dias: sem.dias.length,
    lluviaMm: r1(lluvia),
    maxDiaMm: r1(Math.max(...lluvias)),
    lluviaEfectivaMm: r1(pe),
    etcDia,
    etcMm: r1(etcMm),
    et0Mm: r1(demanda.et0 * DIAS_BALANCE),
    // Con las dos cifras tal como se enseñan, para que la resta cuadre a la vista
    balanceMm: r1(r1(pe) - r1(etcMm)),
    cubrePct,
    superavit,
    saturado: superavit && lluvia >= LLUVIA_7D_INTENSA && pe >= etcMm,
    lectura,
    contraDemandaMaxima: demanda.kcFuente === "tabla",
  };
}

/* ─────────────────────────── la ET real (térmico) ─────────────────────────── */

/** Por qué no hay ET real de una parcela */
export type MotivoSinEtReal =
  | "pendiente" // todavía no se ha medido ninguna pasada
  | "sin_servicio" // faltan las credenciales de Copernicus o el servicio no contesta
  | "parcela_chica" // más chica que el pixel térmico
  | "sin_pasadas_despejadas" // ninguna pasada despejada en dos meses
  | "solo_pasadas_viejas" // hay pasadas buenas, pero ninguna de los últimos 32 días
  | "sin_anclas" // el paisaje no dio vegetación densa y suelo seco para comparar
  | "sin_et0"; // hay fracción, pero no hay clima para pasarla a mm

export type EtReal =
  | {
      ok: true;
      /** mm/día */
      etReal: number;
      /** Fracción de la ET0 que usa la parcela (0 a 1.05) */
      etf: number;
      et0: number;
      desde: string;
      hasta: string;
      fechaUltima: string;
      diasUltima: number;
      /** La última pasada despejada es de hace más de 16 días */
      vieja: boolean;
      /** Pasadas despejadas en la mediana (1 a 4) */
      n: number;
      ventanaDias: number;
      confianza: Confianza | null;
      margenM: number | null;
      /** La demanda con que se compara, mm/día; null si no se pudo calcular */
      etc: number | null;
      /** ET real ÷ demanda, %. OJO: puede venir con número y `lectura` null. */
      pctDemanda: number | null;
      /**
       * El juicio contra la demanda. Null cuando NO se compara: confianza
       * baja, pasada vieja, o demanda sin imagen reciente de la copa. En ese
       * caso el porcentaje no se enseña ni se le manda a la IA.
       */
      lectura: "bajo" | "acorde" | "alto" | null;
      /** Por qué no se compara, cuando no se compara */
      sinJuicioPor: "confianza_baja" | "pasada_vieja" | "sin_demanda" | "demanda_sin_imagen" | null;
      cortes: { bajo: number; alto: number };
    }
  | { ok: false; motivo: MotivoSinEtReal };

export interface TermicoDeParcela {
  pasadas: PasadaMedida[];
  /** La orilla que se pudo quitar en la última medición; null si no se ha medido */
  margenM: number | null;
  chica: boolean;
  /** El servicio no está disponible (sin credenciales) y no hay nada medido */
  sinServicio?: boolean;
  /**
   * La zona ya se revisó y en dos meses no hubo ninguna escena utilizable (todas
   * de más de 90 % de nubes, o ninguna en el catálogo): no es que falte medir,
   * es que no hubo qué medir.
   */
  sinEscenas?: boolean;
}

const MOTIVOS_DE_ANCLAS = ["sin_contraste", "sin_vegetacion_densa", "sin_suelo_seco"];

/**
 * LA ET REAL de la semana: lo que la parcela evapotranspiró de verdad, no lo
 * que pediría.
 *
 *     ET real = ETf × ET0          pctDemanda = ET real ÷ ETc
 *
 * La ETf es la mediana de hasta 4 pasadas despejadas de Landsat de los últimos
 * 32 días; la ET0 es la MISMA de la demanda (la media de la ventana de 7 días).
 *
 * Es una cifra APARTE: no cambia la demanda ni el balance. Sirve para decir
 * "está gastando el 65 % de lo que pediría": riego corto, una copa más chica
 * que la supuesta o un suelo seco; o más del 120 %: suelo mojado o maleza.
 */
export function etReal(termico: TermicoDeParcela, serie: DiaDeClima[] | null | undefined, demanda: Demanda, hoy: string): EtReal {
  if (termico.chica) return { ok: false, motivo: "parcela_chica" };
  const recientes = (termico.pasadas || []).filter((p) => p.fecha <= hoy && diasEntre(p.fecha, hoy) <= DIAS_HISTORIA);
  if (!recientes.length) {
    return { ok: false, motivo: termico.sinServicio ? "sin_servicio" : termico.sinEscenas ? "sin_pasadas_despejadas" : "pendiente" };
  }
  const resumen = resumirPasadas(recientes, hoy);
  if (!resumen.ok) {
    if (recientes.some((p) => p.ok)) return { ok: false, motivo: "solo_pasadas_viejas" };
    const deAnclas = recientes.filter((p) => MOTIVOS_DE_ANCLAS.includes(String(p.motivo))).length;
    return { ok: false, motivo: deAnclas > recientes.length / 2 ? "sin_anclas" : "sin_pasadas_despejadas" };
  }
  const sem = semanaVigente(serie, hoy);
  const m = sem ? et0Media(sem.dias) : null;
  if (!sem || !m) return { ok: false, motivo: "sin_et0" };

  const real = resumen.etf * m.et0;
  // La demanda solo se compara con la semana completa (5 días o más con ET0),
  // igual que el balance
  const etc = demanda.ok && demanda.diasConEt0 >= DIAS_BALANCE_MIN && demanda.etc > 0 ? demanda.etc : null;
  const pctDemanda = etc ? Math.round((100 * real) / etc) : null;
  const cortes = { bajo: Math.round(ET_REAL_BAJA * 100), alto: Math.round(ET_REAL_ALTA * 100) };
  const confianza = termico.margenM != null ? confianzaDe(termico.margenM) : null;
  const vieja = resumen.diasUltima > DIAS_TERMICO_VIEJO;
  // Con confianza baja (parcela chica contra el pixel térmico) o con la última
  // pasada de hace más de 16 días, la cifra se enseña pero no se juzga contra
  // la demanda: la pasada de hace tres semanas pudo ser de antes de la poda.
  // Tampoco si la demanda salió del Kc de tabla por falta de imagen: recién
  // podada, la huerta pide mucho menos que el Kc pleno y saldría "bajo" sin serlo.
  const sinJuicioPor =
    pctDemanda == null
      ? "sin_demanda"
      : confianza === "baja"
        ? "confianza_baja"
        : vieja
          ? "pasada_vieja"
          : demanda.ok && demanda.kcFuente === "tabla"
            ? "demanda_sin_imagen"
            : null;
  return {
    ok: true,
    etReal: r2(real),
    etf: r2(resumen.etf),
    et0: r2(m.et0),
    desde: sem.desde,
    hasta: sem.hasta,
    fechaUltima: resumen.fechaUltima,
    diasUltima: resumen.diasUltima,
    vieja,
    n: resumen.n,
    ventanaDias: DIAS_VENTANA,
    confianza,
    margenM: termico.margenM,
    etc: etc != null ? r2(etc) : null,
    pctDemanda,
    lectura: sinJuicioPor || pctDemanda == null ? null : pctDemanda < cortes.bajo ? "bajo" : pctDemanda > cortes.alto ? "alto" : "acorde",
    sinJuicioPor,
    cortes,
  };
}

/* ─────────────────────────── todo junto ─────────────────────────── */

export interface EntradaDeAgua {
  /** Día local de la huerta, 'AAAA-MM-DD' */
  hoy: string;
  /** La serie diaria de clima, con la ET0 ya llevada a referencia */
  clima: DiaDeClima[];
  termico: TermicoDeParcela;
  /** Capturas despejadas de Sentinel-2 de la parcela */
  ndvi: LecturaNdvi[];
  /** Fechas de poda de la parcela en la libreta */
  podas?: string[];
  /** Fecha del último riego de la parcela en la libreta; null si no hay ninguno */
  ultimoRiego?: string | null;
}

export interface PuntoDeSerie {
  fecha: string;
  /** Fracción de la ET0 medida en esa pasada */
  etf: number;
  /** mm/día de esa pasada, con la ET0 de la semana que terminó ese día; null sin clima */
  etRealMm: number | null;
}

export interface AguaDeParcela {
  hoy: string;
  demanda: Demanda;
  balance: Balance;
  real: EtReal;
  /** Las pasadas despejadas de los últimos 60 días, de la más vieja a la más nueva */
  serie: PuntoDeSerie[];
  /** Pasadas de los últimos 60 días que no sirvieron por nubes */
  nubladas: number;
  /** Pasadas de los últimos 60 días en que el paisaje no dio anclas para comparar */
  sinAnclas: number;
  ultimoRiego: { fecha: string; dias: number } | null;
  /** ¿Hay alguna cifra que enseñar? Si no, la tarjeta solo explica por qué. */
  hayDatos: boolean;
}

/**
 * Todo el agua de una parcela a campo abierto, en un solo objeto. Es lo que
 * pinta el tablero y lo que se redacta para la IA.
 */
export function aguaDeParcela(e: EntradaDeAgua): AguaDeParcela {
  const heladas = (e.clima || []).filter((d) => finito(d.tempMin) && Number(d.tempMin) <= 0).map((d) => d.date);
  const lectura = ndviDeHoy(e.ndvi, e.hoy, { podas: e.podas, heladas });
  const demanda = demandaDelCultivo(e.clima, lectura, e.hoy);
  const balance = balanceSemanal(e.clima, demanda, e.hoy);
  const real = etReal(e.termico, e.clima, demanda, e.hoy);

  const recientes = (e.termico.pasadas || []).filter((p) => p.fecha <= e.hoy && diasEntre(p.fecha, e.hoy) <= DIAS_HISTORIA);
  const serie: PuntoDeSerie[] = recientes
    .filter((p) => p.ok && finito(p.etf))
    .sort((a, b) => (a.fecha < b.fecha ? -1 : 1))
    .map((p) => {
      const sem = ventanaSemana(e.clima, p.fecha);
      // Solo con el clima de ESA semana: si la serie no llega hasta la pasada, no se inventa
      const m = sem && diasEntre(sem.hasta, p.fecha) <= 3 ? et0Media(sem.dias) : null;
      return { fecha: p.fecha, etf: r3(Number(p.etf)), etRealMm: m ? r2(Number(p.etf) * m.et0) : null };
    });

  const ultimoRiego =
    e.ultimoRiego && e.ultimoRiego.slice(0, 10) <= e.hoy
      ? { fecha: e.ultimoRiego.slice(0, 10), dias: diasEntre(e.ultimoRiego, e.hoy) }
      : null;

  return {
    hoy: e.hoy,
    demanda,
    balance,
    real,
    serie,
    nubladas: recientes.filter((p) => !p.ok && (p.motivo === "nublada" || p.motivo === "parcela_nublada")).length,
    sinAnclas: recientes.filter((p) => !p.ok && MOTIVOS_DE_ANCLAS.includes(String(p.motivo))).length,
    ultimoRiego,
    hayDatos: real.ok || demanda.ok || serie.length > 0,
  };
}
