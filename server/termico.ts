/**
 * LA ET REAL, medida con el térmico de Landsat 8 y 9. Aquí vive el CÁLCULO,
 * sin red y sin base de datos (lo que le habla a Copernicus está en
 * landsatService.ts y lo que guarda, en landsatSync.ts).
 *
 * El consumo que sale de la ET0 y del Kc es lo que el cultivo PEDIRÍA bien
 * regado. Lo que de verdad evapotranspiró no se ve en el verdor: dos huertas
 * igual de verdes pueden estar gastando 6 y 4 mm al día, y la que gasta menos
 * está más caliente. Eso sí se ve desde el satélite, en el infrarrojo térmico:
 * la hoja que transpira se enfría.
 *
 * Landsat 8 y 9 traen esa banda (B10, 100 m, remuestreada a 30 m) y pasan cada
 * 8 días entre los dos. Está en la MISMA cuenta de Copernicus que ya usa el
 * sistema para Sentinel-2 (colección landsat-ot-l1): no hace falta otra llave.
 *
 * EL MÉTODO, por pasada despejada (familia SSEBop / S-SEBI: fracción de ET
 * entre dos anclas de la propia escena, así el efecto de la atmósfera sobre la
 * temperatura de brillo —casi parejo en 20 km— se cancela):
 *
 *   Ts   temperatura de la superficie: la de brillo (B10) corregida por la
 *        emisividad, que sale del NDVI del propio Landsat
 *   Tc   ancla FRÍA: el percentil 5 de Ts entre la vegetación densa
 *        (NDVI ≥ 0.60) de una ventana de ~21 × 15 km: lo que está
 *        transpirando a tope
 *   Th   ancla CALIENTE: el percentil 85 de Ts entre el suelo sin vegetación
 *        (NDVI ≤ 0.20): el barbecho seco, que no evapora
 *   ETf  = (Th − Ts) / (Th − Tc), entre 0 y 1.05: la fracción de la ET0 que la
 *        parcela está usando
 *
 * y la ET real de la semana = mediana de la ETf de las pasadas despejadas de
 * los últimos 32 días × la ET0 de referencia de los últimos 7 días (esa cuenta
 * la hace aguaCalculo.etReal).
 *
 * Es el método del motor agronómico de Agra Tec-Ti (termicoService.js), con
 * las MISMAS constantes con que se midió allá contra 35 meses de ET real de un
 * servicio comercial de riego (almendro y nogal en California: sesgo +4 %,
 * error medio 0.68 mm/día, R² 0.71; en parcelas de 4 ha o más, R² 0.76; en
 * las de menos de 1 ha, 0.46). No está validado con higuera: es una referencia.
 *
 * LO QUE NO ES:
 *   · No es diaria: es de las pasadas despejadas; con semanas nubladas no hay.
 *   · No separa parcelas más chicas que el pixel térmico (100 m): por debajo de
 *     ~1 ha la lectura mezcla a los vecinos, y se dice (confianza 'baja').
 *   · Necesita en la ventana algo verde y algo seco para anclar: en un paisaje
 *     todo verde o todo seco (o con menos de 4 K entre las anclas) no se
 *     calcula, y se dice por qué.
 *   · No aplica a invernaderos: el satélite ve el techo, no la planta.
 */
import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";

export const COLECCION_LANDSAT = "landsat-ot-l1";
const DIA = 86400000;

// ── Las constantes del método (las mismas con que se midió) ──
/** Pasadas de los últimos 32 días */
export const DIAS_VENTANA = 32;
/** La mediana de hasta 4 pasadas despejadas */
export const PASADAS_MAX = 4;
/** Una escena casi toda nublada ni se pide */
export const NUBES_ESCENA_MAX = 90;
/** La ventana de las anclas, al menos media despejada */
export const DESPEJADO_MIN = 0.5;
/** Vegetación densa (NDVI de Landsat, sin corregir atmósfera) */
export const NDVI_VERDE = 0.6;
/** Suelo sin vegetación */
export const NDVI_SECO = 0.2;
/** Ancla fría: percentil 5 de lo verde */
export const PCT_FRIO = 5;
/** Ancla caliente: percentil 85 de lo seco */
export const PCT_CALIENTE = 85;
/** Pixeles de 100 m que debe tener cada ancla */
export const ANCLA_MIN_PIXELES = 30;
/** Con menos entre las anclas, la escena no separa nada */
export const CONTRASTE_MIN_K = 4;
export const ETF_MAX = 1.05;
/** De los pixeles térmicos de la parcela, cuántos deben verse */
export const PARCELA_DESPEJADA_MIN = 0.6;
/** Pixeles de 30 m para dar por buena una orilla */
export const PIXELES_MIN = 6;
/** Se prueba quitar esta orilla; si no quedan 6 pixeles, la siguiente */
export const MARGENES_M = [60, 45, 30];
/** La ventana de las anclas: ± grados alrededor del centro de la zona (~21 × 15 km a 18.7°) */
export const VENTANA_LON = 0.1;
export const VENTANA_LAT = 0.07;
export const RES_ANCLAS_M = 100;
export const RES_PARCELA_M = 30;
/** Las parcelas de una zona (una celda de ~5 km) comparten anclas */
export const ZONA_GRADOS = 0.05;

// Temperatura de brillo en 16 bits y NDVI en 8, dentro de un PNG de 8 bits por
// canal. Transparente: sin dato, nube, sombra, cirro o nieve (BQA de la
// colección 2: bit 0 relleno, 1 nube dilatada, 2 cirro, 3 nube, 4 sombra, 5 nieve).
// NO cambiar a UINT16 "para simplificar": el lector de abajo es de 8 bits.
export const BT_MIN_K = 200;
export const BT_RANGO_K = 150;
export const NDVI_MIN = -0.2;
export const NDVI_RANGO = 1.2;
export const EVALSCRIPT_TERMICO = `//VERSION=3
function setup() {
    return { input: [{ bands: ["B04", "B05", "B10", "BQA", "dataMask"] }], output: { bands: 4, sampleType: "UINT8" } };
}
function evaluatePixel(s) {
    var q = s.BQA;
    var tapado = s.dataMask === 0 || (q & 1) || ((q >> 1) & 1) || ((q >> 2) & 1) || ((q >> 3) & 1) || ((q >> 4) & 1) || ((q >> 5) & 1);
    if (tapado || !(s.B10 > ${BT_MIN_K})) return [0, 0, 0, 0];
    var v = Math.round(Math.max(0, Math.min(1, (s.B10 - ${BT_MIN_K}) / ${BT_RANGO_K})) * 65535);
    var d = s.B05 + s.B04;
    var n = d > 0 ? (s.B05 - s.B04) / d : 0;
    var b = Math.round(Math.max(0, Math.min(1, (n - (${NDVI_MIN})) / ${NDVI_RANGO})) * 255);
    return [Math.floor(v / 256), v % 256, b, 255];
}`;

/* ─────────────────────────── tipos ─────────────────────────── */

export interface Punto {
  lat: number;
  lng: number;
}

/** [lngMin, latMin, lngMax, latMax] */
export type Caja = [number, number, number, number];

export interface Png {
  ancho: number;
  alto: number;
  canales: number;
  pixeles: Buffer;
}

/** La imagen térmica ya decodificada: Ts en K (NaN donde no hay dato) */
export interface ImagenTermica {
  ancho: number;
  alto: number;
  ts: Float64Array;
  ndvi: Float64Array;
  claro: Uint8Array;
}

export interface Rejilla {
  bbox: Caja;
  ancho: number;
  alto: number;
  metros: number;
  /** Metros por grado de longitud y de latitud en esta rejilla */
  mx: number;
  my: number;
  dLng: number;
  dLat: number;
}

/** Por qué una escena no sirvió para anclar */
export type MotivoDeEscena = "nublada" | "sin_vegetacion_densa" | "sin_suelo_seco" | "sin_contraste";

export type Anclas =
  | { ok: true; tc: number; th: number; despejado: number; verdes: number; secos: number }
  | { ok: false; motivo: MotivoDeEscena; despejado: number; tc?: number; th?: number };

export interface PixelesDeParcela {
  /** Índices de la rejilla que son de la parcela (ya sin la orilla) */
  indices: number[];
  /** La orilla que se pudo quitar: 60, 45, 30 o 0 */
  margenM: number;
  /** Cuántos centros de pixel caen dentro del polígono, con o sin orilla */
  dentro: number;
}

export type Fraccion =
  | { ok: true; etf: number; ts: number; pixeles: number }
  | { ok: false; motivo: "parcela_nublada" | "sin_pixeles" };

export type Confianza = "alta" | "media" | "baja";

/** Una pasada ya medida de una parcela, tal como se guarda */
export interface PasadaMedida {
  /** 'AAAA-MM-DD' */
  fecha: string;
  ok: boolean;
  etf?: number | null;
  motivo?: string | null;
}

export type ResumenDePasadas =
  | { ok: true; etf: number; fechaUltima: string; diasUltima: number; n: number; pasadas: PasadaMedida[] }
  | { ok: false; motivo: "sin_pasadas_despejadas" };

/* ─────────────────────────── PNG → pixeles ─────────────────────────── */

/**
 * Lee un PNG de 8 bits por canal (lo que manda Copernicus con 4 bandas UINT8).
 *
 * Se lee a mano y no con sharp a propósito: aquí cada byte es un dato (la
 * temperatura va partida en dos canales) y cualquier gestión de color,
 * premultiplicado o remuestreo lo corrompería. Solo necesita zlib.
 */
export function leerPNG(buf: Buffer): Png {
  const firma = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!buf || buf.length < 33 || firma.some((b, i) => buf[i] !== b)) throw new Error("no es un PNG");
  let p = 8;
  let ancho = 0;
  let alto = 0;
  let prof = 0;
  let tipo = 0;
  let entrelazado = 0;
  const datos: Buffer[] = [];
  while (p + 8 <= buf.length) {
    const largo = buf.readUInt32BE(p);
    const clase = buf.toString("ascii", p + 4, p + 8);
    const cuerpo = buf.subarray(p + 8, p + 8 + largo);
    if (clase === "IHDR") {
      ancho = cuerpo.readUInt32BE(0);
      alto = cuerpo.readUInt32BE(4);
      prof = cuerpo[8];
      tipo = cuerpo[9];
      entrelazado = cuerpo[12];
    } else if (clase === "IDAT") datos.push(cuerpo);
    else if (clase === "IEND") break;
    p += 12 + largo;
  }
  const canales = ({ 6: 4, 2: 3, 4: 2, 0: 1 } as Record<number, number>)[tipo];
  if (prof !== 8 || !canales || entrelazado) {
    throw new Error(`PNG no soportado (profundidad ${prof}, tipo ${tipo}${entrelazado ? ", entrelazado" : ""})`);
  }
  const crudo = inflateSync(Buffer.concat(datos));
  const fila = ancho * canales;
  if (crudo.length < alto * (fila + 1)) throw new Error("PNG incompleto");
  const out = Buffer.alloc(alto * fila);
  for (let y = 0; y < alto; y++) {
    const filtro = crudo[y * (fila + 1)];
    const src = crudo.subarray(y * (fila + 1) + 1, (y + 1) * (fila + 1));
    const dst = out.subarray(y * fila, (y + 1) * fila);
    const arriba = y ? out.subarray((y - 1) * fila, y * fila) : null;
    for (let x = 0; x < fila; x++) {
      const a = x >= canales ? dst[x - canales] : 0;
      const b = arriba ? arriba[x] : 0;
      const c = arriba && x >= canales ? arriba[x - canales] : 0;
      let v = src[x];
      if (filtro === 1) v += a;
      else if (filtro === 2) v += b;
      else if (filtro === 3) v += (a + b) >> 1;
      else if (filtro === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      dst[x] = v & 255;
    }
  }
  return { ancho, alto, canales, pixeles: out };
}

/* ─────────────────────────── el cálculo ─────────────────────────── */

const finito = (v: unknown): boolean => v != null && Number.isFinite(Number(v));

/** Percentil p (0-100) de un arreglo de números, con interpolación lineal. */
export function percentil(valores: ArrayLike<number>, p: number): number | null {
  const v = Array.from(valores).filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * (p / 100);
  const a = Math.floor(i);
  const b = Math.ceil(i);
  return a === b ? v[a] : v[a] + (v[b] - v[a]) * (i - a);
}
export const mediana = (v: ArrayLike<number>) => percentil(v, 50);

/**
 * Emisividad de la superficie según el NDVI (Sobrino et al.): 0.966 el suelo,
 * 0.986 la vegetación cerrada, y entre los dos por la fracción de vegetación.
 */
export function emisividad(ndvi: number): number {
  const fv = Math.pow(Math.max(0, Math.min(1, (ndvi - 0.2) / 0.5)), 2);
  return 0.966 + 0.02 * fv;
}

/** Temperatura de la superficie (K) desde la de brillo de B10 (10.9 µm) y el NDVI. */
export function temperaturaDeSuperficie(bt: number, ndvi: number): number {
  return bt / (1 + 7.572e-4 * bt * Math.log(emisividad(ndvi)));
}

/** El PNG del evalscript térmico → Ts, NDVI y qué pixeles se ven */
export function decodificar(png: Png): ImagenTermica {
  const N = png.ancho * png.alto;
  const ts = new Float64Array(N);
  const ndvi = new Float64Array(N);
  const claro = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const o = i * png.canales;
    const alfa = png.canales === 4 ? png.pixeles[o + 3] : 255;
    if (!alfa) {
      ts[i] = NaN;
      ndvi[i] = NaN;
      continue;
    }
    const bt = BT_MIN_K + (((png.pixeles[o] << 8) | png.pixeles[o + 1]) / 65535) * BT_RANGO_K;
    const n = (png.pixeles[o + 2] / 255) * NDVI_RANGO + NDVI_MIN;
    ndvi[i] = n;
    ts[i] = temperaturaDeSuperficie(bt, n);
    claro[i] = 1;
  }
  return { ancho: png.ancho, alto: png.alto, ts, ndvi, claro };
}

/**
 * Las anclas de una escena, de la ventana ancha ya decodificada.
 * Cuando no sirve dice por qué: nublada, sin vegetación densa, sin suelo seco
 * o sin contraste entre las dos.
 */
export function anclasDeEscena(img: ImagenTermica): Anclas {
  const N = img.ts.length;
  let claros = 0;
  const verdes: number[] = [];
  const secos: number[] = [];
  for (let i = 0; i < N; i++) {
    if (!img.claro[i]) continue;
    claros++;
    if (img.ndvi[i] >= NDVI_VERDE) verdes.push(img.ts[i]);
    else if (img.ndvi[i] <= NDVI_SECO) secos.push(img.ts[i]);
  }
  const despejado = N ? Number((claros / N).toFixed(2)) : 0;
  if (despejado < DESPEJADO_MIN) return { ok: false, motivo: "nublada", despejado };
  if (verdes.length < ANCLA_MIN_PIXELES) return { ok: false, motivo: "sin_vegetacion_densa", despejado };
  if (secos.length < ANCLA_MIN_PIXELES) return { ok: false, motivo: "sin_suelo_seco", despejado };
  const tc = percentil(verdes, PCT_FRIO) as number;
  const th = percentil(secos, PCT_CALIENTE) as number;
  if (!(th - tc >= CONTRASTE_MIN_K)) {
    return { ok: false, motivo: "sin_contraste", despejado, tc: Number(tc.toFixed(2)), th: Number(th.toFixed(2)) };
  }
  return { ok: true, tc: Number(tc.toFixed(2)), th: Number(th.toFixed(2)), despejado, verdes: verdes.length, secos: secos.length };
}

/** Una rejilla en grados: el recuadro con pixeles de `metros`, y el centro de cada pixel. */
export function rejilla(bbox: Caja, metros: number): Rejilla {
  const lat0 = (bbox[1] + bbox[3]) / 2;
  const mx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const my = 110540;
  const ancho = Math.max(1, Math.round(((bbox[2] - bbox[0]) * mx) / metros));
  const alto = Math.max(1, Math.round(((bbox[3] - bbox[1]) * my) / metros));
  return { bbox, ancho, alto, metros, mx, my, dLng: (bbox[2] - bbox[0]) / ancho, dLat: (bbox[3] - bbox[1]) / alto };
}

/**
 * La rejilla fina de una zona, ANCLADA al centro de la zona.
 *
 * Los pixeles caen siempre en la misma cuadrícula, sin importar qué parcelas
 * entren en el recuadro: así agregar, quitar o redibujar una parcela no mueve
 * los pixeles de las demás ni cambia su orilla o su confianza de una pasada a
 * otra. El recuadro se estira hacia afuera hasta la línea de la cuadrícula y
 * se le suman `holgura` pixeles por lado.
 */
export function rejillaAnclada(centro: Punto, caja: Caja, metros: number, holgura = 2): Rejilla {
  const mx = 111320 * Math.cos((centro.lat * Math.PI) / 180);
  const my = 110540;
  const dLng = metros / mx;
  const dLat = metros / my;
  const c0 = Math.floor((caja[0] - centro.lng) / dLng) - holgura;
  const c1 = Math.ceil((caja[2] - centro.lng) / dLng) + holgura;
  const r0 = Math.floor((caja[1] - centro.lat) / dLat) - holgura;
  const r1 = Math.ceil((caja[3] - centro.lat) / dLat) + holgura;
  return {
    bbox: [centro.lng + c0 * dLng, centro.lat + r0 * dLat, centro.lng + c1 * dLng, centro.lat + r1 * dLat],
    ancho: Math.max(1, c1 - c0),
    alto: Math.max(1, r1 - r0),
    metros,
    mx,
    my,
    dLng,
    dLat,
  };
}

/**
 * Los pixeles de la rejilla que son de la parcela: el centro dentro del
 * polígono y a `margen` metros o más de su orilla (el pixel térmico nativo es
 * de 100 m: cerca de la orilla trae al vecino). Se prueba con 60, 45 y 30 m; si
 * ni con 30 quedan 6 pixeles, todos los de dentro (margen 0: la parcela es más
 * chica que el pixel térmico y la lectura mezcla lo de alrededor).
 */
type XY = { x: number; y: number };

/** Metros desde el centro de la rejilla: así se miden orillas y distancias */
function proyeccion(g: Rejilla) {
  const lat0 = (g.bbox[1] + g.bbox[3]) / 2;
  const lng0 = (g.bbox[0] + g.bbox[2]) / 2;
  const aM = (p: Punto): XY => ({ x: (Number(p.lng) - lng0) * g.mx, y: (Number(p.lat) - lat0) * g.my });
  /** El centro del pixel de la fila r y la columna c (la fila 0 es el norte) */
  const centro = (r: number, c: number) => aM({ lat: g.bbox[3] - (r + 0.5) * g.dLat, lng: g.bbox[0] + (c + 0.5) * g.dLng });
  return { aM, centro };
}

function dentroDeAnillo(anillo: XY[], q: XY): boolean {
  let si = false;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const a = anillo[i];
    const b = anillo[j];
    if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) si = !si;
  }
  return si;
}

function distanciaAlBorde(anillo: XY[], q: XY): number {
  let d = Infinity;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const a = anillo[j];
    const b = anillo[i];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const l2 = vx * vx + vy * vy;
    const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.y - a.y) * vy) / l2)) : 0;
    d = Math.min(d, Math.hypot(q.x - a.x - t * vx, q.y - a.y - t * vy));
  }
  return d;
}

/**
 * Las filas y columnas de la rejilla cuyo centro puede caer dentro del
 * recuadro del polígono (con un pixel de holgura). Fuera de ahí ningún centro
 * puede estar dentro: así recorrer una parcela no cuesta lo que la zona entera.
 */
function ventanaDePixeles(poligono: Punto[], g: Rejilla): { r0: number; r1: number; c0: number; c1: number } | null {
  if (!poligono.length) return null;
  const [minLng, minLat, maxLng, maxLat] = recuadro(poligono);
  if (![minLng, minLat, maxLng, maxLat].every(Number.isFinite)) return null;
  const r0 = Math.max(0, Math.floor((g.bbox[3] - maxLat) / g.dLat - 0.5) - 1);
  const r1 = Math.min(g.alto - 1, Math.ceil((g.bbox[3] - minLat) / g.dLat - 0.5) + 1);
  const c0 = Math.max(0, Math.floor((minLng - g.bbox[0]) / g.dLng - 0.5) - 1);
  const c1 = Math.min(g.ancho - 1, Math.ceil((maxLng - g.bbox[0]) / g.dLng - 0.5) + 1);
  return r0 > r1 || c0 > c1 ? null : { r0, r1, c0, c1 };
}

export function pixelesDeParcela(poligono: Punto[], g: Rejilla): PixelesDeParcela {
  const { aM, centro } = proyeccion(g);
  const anillo = poligono.map(aM);
  const dentro: { i: number; d: number }[] = [];
  const v = ventanaDePixeles(poligono, g);
  if (v) {
    for (let r = v.r0; r <= v.r1; r++) {
      for (let c = v.c0; c <= v.c1; c++) {
        const q = centro(r, c);
        if (dentroDeAnillo(anillo, q)) dentro.push({ i: r * g.ancho + c, d: distanciaAlBorde(anillo, q) });
      }
    }
  }
  for (const margen of MARGENES_M) {
    const sel = dentro.filter((x) => x.d >= margen);
    if (sel.length >= PIXELES_MIN) return { indices: sel.map((x) => x.i), margenM: margen, dentro: dentro.length };
  }
  return { indices: dentro.map((x) => x.i), margenM: 0, dentro: dentro.length };
}

/** Lo que se aleja de un techo: el pixel térmico nativo es de 100 m y cerca del techo trae su calor */
export const DISTANCIA_A_TECHOS_M = 60;

/**
 * Quita de los pixeles de una parcela a campo abierto los que caen bajo un
 * invernadero, o a menos de `distanciaM` de su orilla. Es para cuando un
 * invernadero está dibujado DENTRO (o pegado) de una parcela abierta: medir su
 * techo como si fuera huerta es justo lo que no se debe hacer.
 *
 * La orilla de la parcela no cambia. Si después de quitar el techo no quedan
 * 6 pixeles, lo que queda es demasiado chico para el pixel térmico y la
 * parcela se trata como chica (margen 0).
 */
export function quitarTechos(pix: PixelesDeParcela, g: Rejilla, techos: Punto[][], distanciaM = DISTANCIA_A_TECHOS_M): PixelesDeParcela {
  const validos = (techos || []).filter((t) => t && t.length >= 3);
  if (!validos.length || !pix.indices.length) return pix;
  const { aM, centro } = proyeccion(g);
  const anillos = validos.map((t) => t.map(aM));
  const indices = pix.indices.filter((i) => {
    const q = centro(Math.floor(i / g.ancho), i % g.ancho);
    return !anillos.some((a) => dentroDeAnillo(a, q) || distanciaAlBorde(a, q) < distanciaM);
  });
  if (indices.length === pix.indices.length) return pix;
  return { indices, margenM: indices.length >= PIXELES_MIN ? pix.margenM : 0, dentro: pix.dentro };
}

/**
 * Más chica que el pixel térmico: ni 6 pixeles de 30 m dentro (~0.5 ha). Lo
 * que se leería es de los vecinos, así que no se mide.
 */
export function esParcelaChica(pix: PixelesDeParcela): boolean {
  return pix.margenM === 0 && pix.indices.length < PIXELES_MIN;
}

/** La fracción de ET de UNA parcela en UNA pasada. */
export function fraccionDePasada(anclas: { tc: number; th: number }, img: ImagenTermica, pix: PixelesDeParcela): Fraccion {
  if (!pix.indices.length) return { ok: false, motivo: "sin_pixeles" };
  let n = 0;
  let suma = 0;
  for (const i of pix.indices) {
    if (img.claro[i]) {
      n++;
      suma += img.ts[i];
    }
  }
  if (n < Math.max(1, PARCELA_DESPEJADA_MIN * pix.indices.length)) return { ok: false, motivo: "parcela_nublada" };
  const ts = suma / n;
  const etf = Math.max(0, Math.min(ETF_MAX, (anclas.th - ts) / (anclas.th - anclas.tc)));
  return { ok: true, etf: Number(etf.toFixed(3)), ts: Number(ts.toFixed(2)), pixeles: n };
}

/**
 * Qué tanto se le puede creer, por el tamaño de la parcela contra el pixel
 * térmico (100 m nativos): 'alta' si se pudo quitar una orilla de 60 m (la
 * parcela pasa de unas 4 ha y hay pixeles que son sólo suyos); 'media' con
 * 45 m; 'baja' con 30 m o sin quitar orilla (la lectura trae al vecino: en la
 * validación, las de 2 a 3 ha salieron con ±20 a 30 % de sesgo).
 */
export function confianzaDe(margenM: number): Confianza {
  return margenM >= 60 ? "alta" : margenM >= 45 ? "media" : "baja";
}

/** Días de calendario de `desde` a `hasta` (las dos 'AAAA-MM-DD') */
export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(hasta.slice(0, 10) + "T00:00:00Z") - Date.parse(desde.slice(0, 10) + "T00:00:00Z")) / DIA);
}

/**
 * El resumen de las pasadas de una parcela: la mediana de la ETf de hasta 4
 * pasadas despejadas de los últimos 32 días.
 *
 * `hoy` es el día LOCAL de la huerta ('AAAA-MM-DD'), no el de UTC: por la
 * tarde en México el día de UTC ya es mañana y la pasada saldría con un día de
 * más. Se recalcula cada vez que se lee, nunca se guarda: "hace N días" tiene
 * que ser de hoy, no del día en que se midió.
 */
export function resumirPasadas(pasadas: PasadaMedida[] | null | undefined, hoy: string): ResumenDePasadas {
  const buenas = (pasadas || [])
    .filter((p) => p && p.ok && finito(p.etf) && p.fecha <= hoy && diasEntre(p.fecha, hoy) <= DIAS_VENTANA)
    .sort((a, b) => (a.fecha < b.fecha ? 1 : -1))
    .slice(0, PASADAS_MAX);
  if (!buenas.length) return { ok: false, motivo: "sin_pasadas_despejadas" };
  const ult = buenas[0];
  return {
    ok: true,
    etf: Number((mediana(buenas.map((p) => Number(p.etf))) as number).toFixed(2)),
    fechaUltima: ult.fecha,
    diasUltima: diasEntre(ult.fecha, hoy),
    n: buenas.length,
    pasadas: buenas.slice().reverse(),
  };
}

/* ─────────────────────────── zonas y polígonos ─────────────────────────── */

/** El recuadro de una lista de puntos, con un margen opcional en grados */
export function recuadro(puntos: Punto[], margenGrados = 0): Caja {
  const lats = puntos.map((p) => Number(p.lat));
  const lngs = puntos.map((p) => Number(p.lng));
  return [Math.min(...lngs) - margenGrados, Math.min(...lats) - margenGrados, Math.max(...lngs) + margenGrados, Math.max(...lats) + margenGrados];
}

export function centroDe(pol: Punto[]): Punto {
  const n = pol.length;
  return { lat: pol.reduce((a, v) => a + Number(v.lat), 0) / n, lng: pol.reduce((a, v) => a + Number(v.lng), 0) / n };
}

/**
 * La zona de un punto: su centro redondeado a 0.05° (~5 km). Las anclas son
 * de la escena, no de la parcela: todas las parcelas de la zona las comparten
 * y se piden una sola vez por pasada.
 */
export function zonaDe(c: Punto): { clave: string; lat: number; lng: number } {
  const lat = Math.round(c.lat / ZONA_GRADOS) * ZONA_GRADOS;
  const lng = Math.round(c.lng / ZONA_GRADOS) * ZONA_GRADOS;
  return { clave: `${lat.toFixed(2)}_${lng.toFixed(2)}`, lat: Number(lat.toFixed(2)), lng: Number(lng.toFixed(2)) };
}

/** La ventana ancha de las anclas de una zona, a 100 m */
export function rejillaDeAnclas(zona: Punto): Rejilla {
  return rejilla([zona.lng - VENTANA_LON, zona.lat - VENTANA_LAT, zona.lng + VENTANA_LON, zona.lat + VENTANA_LAT], RES_ANCLAS_M);
}

/**
 * La clave de un polígono: sus esquinas a 5 decimales (≈1 m). Si la parcela se
 * redibuja es otra clave, y lo medido con el contorno viejo deja de contar.
 */
export function claveDePoligono(pol: Punto[]): string {
  const t = pol.map((v) => Number(v.lat).toFixed(5) + "," + Number(v.lng).toFixed(5)).join(";");
  return createHash("sha1").update(t).digest("hex").slice(0, 16);
}

/** El anillo GeoJSON [[lng, lat], …] como lista de puntos, sin repetir el último */
export function puntosDeAnillo(anillo: number[][] | null | undefined): Punto[] {
  // null y '' no son cero: Number(null) vale 0 y mandaría la esquina al golfo de Guinea
  const esNumero = (v: unknown) => v != null && v !== "" && Number.isFinite(Number(v));
  const pts = (anillo || [])
    .filter((p) => Array.isArray(p) && esNumero(p[0]) && esNumero(p[1]))
    .map((p) => ({ lng: Number(p[0]), lat: Number(p[1]) }));
  if (pts.length > 1) {
    const a = pts[0];
    const z = pts[pts.length - 1];
    if (a.lat === z.lat && a.lng === z.lng) pts.pop();
  }
  return pts;
}
