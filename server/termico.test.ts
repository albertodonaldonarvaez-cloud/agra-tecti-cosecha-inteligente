/**
 * Pruebas del cálculo térmico: la ET real con Landsat 8 y 9, sin red y sin base.
 *
 * Lo que se comprueba:
 *  1. Que el lector de PNG devuelve cada byte tal como lo mandó Copernicus, con
 *     cualquiera de los cinco filtros del formato: aquí cada byte es un dato
 *     (la temperatura va partida en dos canales) y un byte mal des-filtrado es
 *     un grado de más o de menos.
 *  2. Que el evalscript y el decodificador hablan el mismo idioma.
 *  3. Que el método da las cifras del motor de origen (Agra Tec-Ti,
 *     services/termicoService.js): las pruebas TERM-1 a TERM-6 son las de su
 *     validador (scripts/validar-motor.js, sección xv), con los campos en
 *     camelCase y con `resumirPasadas` recibiendo el día local en vez de un
 *     instante. Las cuentas de pixeles de cada parcela son las que da el
 *     origen, y además se revisan por fuerza bruta.
 *  4. Lo que el port agrega: la rejilla anclada a la zona (que una parcela
 *     nueva no mueva los pixeles de las demás), la parcela más chica que el
 *     pixel térmico, las zonas y la clave del polígono.
 */
import { describe, it, expect } from "vitest";
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  ANCLA_MIN_PIXELES,
  BT_MIN_K,
  BT_RANGO_K,
  COLECCION_LANDSAT,
  CONTRASTE_MIN_K,
  DESPEJADO_MIN,
  DIAS_VENTANA,
  ETF_MAX,
  EVALSCRIPT_TERMICO,
  MARGENES_M,
  NDVI_MIN,
  NDVI_RANGO,
  NDVI_SECO,
  NDVI_VERDE,
  NUBES_ESCENA_MAX,
  PARCELA_DESPEJADA_MIN,
  PASADAS_MAX,
  PCT_CALIENTE,
  PCT_FRIO,
  PIXELES_MIN,
  RES_ANCLAS_M,
  RES_PARCELA_M,
  VENTANA_LAT,
  VENTANA_LON,
  ZONA_GRADOS,
  anclasDeEscena,
  centroDe,
  claveDePoligono,
  confianzaDe,
  decodificar,
  diasEntre,
  emisividad,
  esParcelaChica,
  fraccionDePasada,
  leerPNG,
  mediana,
  percentil,
  pixelesDeParcela,
  puntosDeAnillo,
  recuadro,
  rejilla,
  rejillaAnclada,
  rejillaDeAnclas,
  resumirPasadas,
  temperaturaDeSuperficie,
  zonaDe,
  type ImagenTermica,
  type PasadaMedida,
  type PixelesDeParcela,
  type Punto,
  type Rejilla,
} from "./termico";

// ============================================================
// UN PNG HECHO A MANO, como el de Copernicus
// ============================================================

const TABLA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABLA_CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Un trozo del PNG: largo, clase, cuerpo y el CRC de la clase con el cuerpo */
function trozo(clase: string, cuerpo: Buffer): Buffer {
  const largo = Buffer.alloc(4);
  largo.writeUInt32BE(cuerpo.length);
  const claseYCuerpo = Buffer.concat([Buffer.from(clase, "ascii"), cuerpo]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(claseYCuerpo));
  return Buffer.concat([largo, claseYCuerpo, crc]);
}

const FIRMA_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const NONE = 0;
const SUB = 1;
const UP = 2;
const AVERAGE = 3;
const PAETH = 4;
const LOS_CINCO_FILTROS = [NONE, SUB, UP, AVERAGE, PAETH];

/** El predictor de Paeth, tal como lo define la norma del PNG */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Filtra los renglones como lo hace un codificador: a cada byte le resta lo
 * que predice su filtro (a: el de la izquierda, b: el de arriba, c: el de
 * arriba a la izquierda) y pone el número del filtro al principio del renglón.
 */
function filtrar(planos: Buffer, alto: number, fila: number, bpp: number, filtros: number[]): Buffer {
  const crudo = Buffer.alloc(alto * (fila + 1));
  for (let y = 0; y < alto; y++) {
    const f = filtros[y % filtros.length];
    crudo[y * (fila + 1)] = f;
    for (let x = 0; x < fila; x++) {
      const a = x >= bpp ? planos[y * fila + x - bpp] : 0;
      const b = y ? planos[(y - 1) * fila + x] : 0;
      const c = y && x >= bpp ? planos[(y - 1) * fila + x - bpp] : 0;
      const prediccion = f === SUB ? a : f === UP ? b : f === AVERAGE ? (a + b) >> 1 : f === PAETH ? paeth(a, b, c) : 0;
      crudo[y * (fila + 1) + 1 + x] = (planos[y * fila + x] - prediccion) & 255;
    }
  }
  return crudo;
}

interface OpcionesDePng {
  /** El filtro de cada renglón; si hay más renglones que filtros, se repiten */
  filtros?: number[];
  canales?: 1 | 2 | 3 | 4;
  /** Lo que dice la cabecera, para fabricar los PNG que NO se deben aceptar */
  profundidad?: number;
  tipo?: number;
  entrelazado?: number;
  /** En cuántos trozos IDAT se reparte el flujo comprimido */
  partes?: number;
  /** Trozos auxiliares que van antes del primer IDAT */
  antes?: Buffer[];
}

/** Un PNG con los bytes de `planos` (renglón por renglón, sin filtrar) */
function fabricarPNG(ancho: number, alto: number, planos: Buffer, o: OpcionesDePng = {}): Buffer {
  const canales = o.canales ?? 4;
  const profundidad = o.profundidad ?? 8;
  const bpp = canales * (profundidad / 8);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr[8] = profundidad;
  ihdr[9] = o.tipo ?? { 4: 6, 3: 2, 2: 4, 1: 0 }[canales];
  ihdr[12] = o.entrelazado ?? 0;
  const comprimido = deflateSync(filtrar(planos, alto, ancho * bpp, bpp, o.filtros ?? [NONE]));
  const paso = Math.ceil(comprimido.length / (o.partes ?? 1));
  const idat: Buffer[] = [];
  for (let i = 0; i < comprimido.length; i += paso) idat.push(trozo("IDAT", comprimido.subarray(i, i + paso)));
  return Buffer.concat([FIRMA_PNG, trozo("IHDR", ihdr), ...(o.antes ?? []), ...idat, trozo("IEND", Buffer.alloc(0))]);
}

/** Bytes revueltos pero siempre los mismos, para que cada filtro tenga algo que predecir */
function bytesDePrueba(n: number, semilla = 2026): Buffer {
  const out = Buffer.alloc(n);
  let s = semilla;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out[i] = (s >>> 16) & 255;
  }
  return out;
}

/**
 * El codificador del evalscript: la temperatura de brillo en 16 bits (dos
 * canales), el NDVI en 8 y el alfa en 255 (despejado).
 */
function px(bt: number, ndvi: number): number[] {
  const v = Math.round(((bt - 200) / 150) * 65535);
  return [v >> 8, v & 255, Math.round(((ndvi + 0.2) / 1.2) * 255), 255];
}
/** Sin dato, nube, sombra, cirro o nieve: el pixel llega transparente */
const TAPADO = [0, 0, 0, 0];

/** Un PNG térmico: `pixel(c, r)` da los cuatro bytes de la columna c del renglón r (el 0 es el de arriba) */
function pngTermico(ancho: number, alto: number, pixel: (c: number, r: number) => number[]): Buffer {
  const planos = Buffer.alloc(ancho * alto * 4);
  for (let r = 0; r < alto; r++) for (let c = 0; c < ancho; c++) planos.set(pixel(c, r), (r * ancho + c) * 4);
  return fabricarPNG(ancho, alto, planos, { filtros: LOS_CINCO_FILTROS });
}

/** De la temperatura de superficie de vuelta a la de brillo (la inversa de `temperaturaDeSuperficie`) */
function brilloDe(ts: number, ndvi: number): number {
  return ts / (1 - 7.572e-4 * ts * Math.log(emisividad(ndvi)));
}

/** La Ts que debe salir de un pixel px(bt, ndvi), ya con el redondeo a bytes del PNG */
function tsEsperada(bt: number, ndvi: number): number {
  const [alto, bajo, n] = px(bt, ndvi);
  return temperaturaDeSuperficie(200 + ((alto * 256 + bajo) / 65535) * 150, (n / 255) * 1.2 - 0.2);
}

// ============================================================
// PARCELAS Y REJILLAS DE PRUEBA
// ============================================================

/** Un rectángulo de ladoX × ladoY metros con la esquina noroeste en (lat, lng) */
function rectangulo(ladoX: number, ladoY: number, lat: number, lng: number): Punto[] {
  const dLat = ladoY / 110540;
  const dLng = ladoX / (111320 * Math.cos((lat * Math.PI) / 180));
  return [
    { lat, lng },
    { lat, lng: lng + dLng },
    { lat: lat - dLat, lng: lng + dLng },
    { lat: lat - dLat, lng },
  ];
}

/** El cuadro del validador de origen: m metros de lado, en 25° N, 103° O */
const cuadro = (m: number) => rectangulo(m, m, 25, -103);

/** El centro del pixel i de una rejilla. El renglón 0 es el del norte, como en el PNG. */
function centroDePixel(g: Rejilla, i: number): Punto {
  const r = Math.floor(i / g.ancho);
  const c = i % g.ancho;
  return { lat: g.bbox[3] - (r + 0.5) * g.dLat, lng: g.bbox[0] + (c + 0.5) * g.dLng };
}

const centrosDe = (g: Rejilla, pix: PixelesDeParcela) => pix.indices.map((i) => centroDePixel(g, i));

/** ¿El punto cae dentro del rectángulo (alineado con los ejes)? */
function enRectangulo(p: Punto, rect: Punto[]): boolean {
  const lats = rect.map((v) => v.lat);
  const lngs = rect.map((v) => v.lng);
  return p.lat > Math.min(...lats) && p.lat < Math.max(...lats) && p.lng > Math.min(...lngs) && p.lng < Math.max(...lngs);
}

/** Metros de un punto a la orilla de un rectángulo alineado con los ejes; negativo si cae fuera */
function alBordeDelRectangulo(p: Punto, rect: Punto[], g: Rejilla): number {
  const lats = rect.map((v) => v.lat);
  const lngs = rect.map((v) => v.lng);
  return Math.min(
    (p.lng - Math.min(...lngs)) * g.mx,
    (Math.max(...lngs) - p.lng) * g.mx,
    (p.lat - Math.min(...lats)) * g.my,
    (Math.max(...lats) - p.lat) * g.my,
  );
}

/** Por fuerza bruta: los pixeles con el centro dentro y a `margen` metros o más de la orilla */
function pixelesA(g: Rejilla, margen: number, alBorde: (p: Punto) => number): number[] {
  const out: number[] = [];
  for (let i = 0; i < g.ancho * g.alto; i++) {
    const d = alBorde(centroDePixel(g, i));
    if (d > 0 && d >= margen) out.push(i);
  }
  return out;
}

// ============================================================
// LAS CONSTANTES
// ============================================================

describe("las constantes del método", () => {
  it("son las mismas con que se midió en el origen: cambiarlas invalida la validación", () => {
    expect({
      COLECCION_LANDSAT, DIAS_VENTANA, PASADAS_MAX, NUBES_ESCENA_MAX, DESPEJADO_MIN, NDVI_VERDE, NDVI_SECO,
      PCT_FRIO, PCT_CALIENTE, ANCLA_MIN_PIXELES, CONTRASTE_MIN_K, ETF_MAX, PARCELA_DESPEJADA_MIN, PIXELES_MIN,
      MARGENES_M, VENTANA_LON, VENTANA_LAT, RES_ANCLAS_M, RES_PARCELA_M, BT_MIN_K, BT_RANGO_K, NDVI_MIN, NDVI_RANGO,
    }).toEqual({
      COLECCION_LANDSAT: "landsat-ot-l1", DIAS_VENTANA: 32, PASADAS_MAX: 4, NUBES_ESCENA_MAX: 90, DESPEJADO_MIN: 0.5,
      NDVI_VERDE: 0.6, NDVI_SECO: 0.2, PCT_FRIO: 5, PCT_CALIENTE: 85, ANCLA_MIN_PIXELES: 30, CONTRASTE_MIN_K: 4,
      ETF_MAX: 1.05, PARCELA_DESPEJADA_MIN: 0.6, PIXELES_MIN: 6, MARGENES_M: [60, 45, 30], VENTANA_LON: 0.1,
      VENTANA_LAT: 0.07, RES_ANCLAS_M: 100, RES_PARCELA_M: 30, BT_MIN_K: 200, BT_RANGO_K: 150, NDVI_MIN: -0.2,
      NDVI_RANGO: 1.2,
    });
  });

  it("las zonas son celdas de 0.05° (unos 5 km)", () => {
    expect(ZONA_GRADOS).toBe(0.05);
  });
});

// ============================================================
// (1) EL LECTOR DE PNG
// ============================================================

describe("leerPNG: cada byte como lo mandó Copernicus", () => {
  const ANCHO = 16;
  const ALTO = 15;
  /** Tres vueltas a los cinco filtros, con un pixel transparente en medio */
  const planos = bytesDePrueba(ANCHO * ALTO * 4);
  const TRANSPARENTE = (7 * ANCHO + 5) * 4;
  planos.set(TAPADO, TRANSPARENTE);

  it("el fabricante de PNG de estas pruebas es de fiar: su CRC es el de la norma", () => {
    // El valor de comprobación del CRC-32 de toda la vida
    expect(crc32(Buffer.from("123456789", "ascii"))).toBe(0xcbf43926);
    // Y el IEND de cualquier PNG, que siempre es el mismo
    expect(trozo("IEND", Buffer.alloc(0)).toString("hex")).toBe("0000000049454e44ae426082");
  });

  it("los datos de prueba hacen que Paeth elija sus tres ramas (izquierda, arriba y esquina)", () => {
    const fila = ANCHO * 4;
    const veces = { izquierda: 0, arriba: 0, esquina: 0 };
    for (let y = 0; y < ALTO; y++) {
      if (LOS_CINCO_FILTROS[y % 5] !== PAETH) continue;
      for (let x = 4; x < fila; x++) {
        const a = planos[y * fila + x - 4];
        const b = planos[(y - 1) * fila + x];
        const c = planos[(y - 1) * fila + x - 4];
        if (a === b || a === c || b === c) continue;
        const elegido = paeth(a, b, c);
        if (elegido === a) veces.izquierda++;
        else if (elegido === b) veces.arriba++;
        else veces.esquina++;
      }
    }
    expect(veces.izquierda).toBeGreaterThan(0);
    expect(veces.arriba).toBeGreaterThan(0);
    expect(veces.esquina).toBeGreaterThan(0);
  });

  it("ida y vuelta con renglones en None, Sub, Up, Average y Paeth", () => {
    const leido = leerPNG(fabricarPNG(ANCHO, ALTO, planos, { filtros: LOS_CINCO_FILTROS }));
    expect(leido.ancho).toBe(ANCHO);
    expect(leido.alto).toBe(ALTO);
    expect(leido.canales).toBe(4);
    expect(leido.pixeles).toHaveLength(ANCHO * ALTO * 4);
    expect(leido.pixeles.equals(planos)).toBe(true);
  });

  it("cada filtro por separado, con la imagen entera", () => {
    for (const filtro of LOS_CINCO_FILTROS) {
      const leido = leerPNG(fabricarPNG(ANCHO, ALTO, planos, { filtros: [filtro] }));
      expect(leido.pixeles.equals(planos), `filtro ${filtro}`).toBe(true);
    }
  });

  it("cada filtro también en el primer renglón, donde no hay renglón de arriba", () => {
    const renglon = planos.subarray(0, ANCHO * 4);
    for (const filtro of LOS_CINCO_FILTROS) {
      const leido = leerPNG(fabricarPNG(ANCHO, 1, renglon, { filtros: [filtro] }));
      expect(leido.pixeles.equals(renglon), `filtro ${filtro}`).toBe(true);
    }
  });

  it("el pixel transparente llega transparente, y sus vecinos intactos", () => {
    const leido = leerPNG(fabricarPNG(ANCHO, ALTO, planos, { filtros: LOS_CINCO_FILTROS }));
    expect(Array.from(leido.pixeles.subarray(TRANSPARENTE, TRANSPARENTE + 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(leido.pixeles.subarray(TRANSPARENTE - 4, TRANSPARENTE))).toEqual(Array.from(planos.subarray(TRANSPARENTE - 4, TRANSPARENTE)));
    expect(Array.from(leido.pixeles.subarray(TRANSPARENTE + 4, TRANSPARENTE + 8))).toEqual(Array.from(planos.subarray(TRANSPARENTE + 4, TRANSPARENTE + 8)));
  });

  it("junta los IDAT cuando vienen partidos y se salta los trozos que no le sirven", () => {
    const texto = trozo("tEXt", Buffer.from("Software\0Sentinel Hub", "latin1"));
    const buf = fabricarPNG(ANCHO, ALTO, planos, { filtros: LOS_CINCO_FILTROS, partes: 3, antes: [texto] });
    // De verdad quedó partido en tres
    expect(buf.toString("latin1").split("IDAT").length - 1).toBe(3);
    expect(leerPNG(buf).pixeles.equals(planos)).toBe(true);
  });

  it("lee también RGB, gris con alfa y gris de 8 bits", () => {
    for (const canales of [3, 2, 1] as const) {
      const datos = bytesDePrueba(ANCHO * ALTO * canales, 7 + canales);
      const leido = leerPNG(fabricarPNG(ANCHO, ALTO, datos, { canales, filtros: LOS_CINCO_FILTROS }));
      expect(leido.canales).toBe(canales);
      expect(leido.pixeles.equals(datos), `${canales} canales`).toBe(true);
    }
  });

  it("lo que no es un PNG se rechaza: «no es un PNG»", () => {
    expect(() => leerPNG(Buffer.from("esto no es una imagen, es un mensaje de error del servidor"))).toThrow("no es un PNG");
    expect(() => leerPNG(Buffer.from('{"error":{"status":400,"message":"Invalid evalscript"}}'))).toThrow("no es un PNG");
    expect(() => leerPNG(Buffer.alloc(64))).toThrow("no es un PNG");
    expect(() => leerPNG(Buffer.alloc(0))).toThrow("no es un PNG");
    expect(() => leerPNG(null as unknown as Buffer)).toThrow("no es un PNG");
    // La pura firma, sin cabecera
    expect(() => leerPNG(FIRMA_PNG)).toThrow("no es un PNG");
  });

  it("16 bits por canal: «PNG no soportado»", () => {
    const de16 = fabricarPNG(2, 2, bytesDePrueba(2 * 2 * 8), { profundidad: 16 });
    expect(() => leerPNG(de16)).toThrow("PNG no soportado (profundidad 16, tipo 6)");
  });

  it("entrelazado: «PNG no soportado», y dice que es por eso", () => {
    // Solo la bandera de la cabecera: se tiene que rechazar antes de leer los datos
    const entrelazado = fabricarPNG(2, 2, bytesDePrueba(16), { entrelazado: 1 });
    expect(() => leerPNG(entrelazado)).toThrow("PNG no soportado (profundidad 8, tipo 6, entrelazado)");
  });

  it("con paleta de colores: «PNG no soportado»", () => {
    const conPaleta = fabricarPNG(2, 2, bytesDePrueba(4), { canales: 1, tipo: 3 });
    expect(() => leerPNG(conPaleta)).toThrow("PNG no soportado (profundidad 8, tipo 3)");
  });

  it("si la cabecera promete más renglones de los que vienen: «PNG incompleto»", () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(3, 0);
    ihdr.writeUInt32BE(4, 4); // dice cuatro renglones
    ihdr[8] = 8;
    ihdr[9] = 6;
    const dosRenglones = deflateSync(filtrar(bytesDePrueba(2 * 3 * 4), 2, 3 * 4, 4, [NONE]));
    const corto = Buffer.concat([FIRMA_PNG, trozo("IHDR", ihdr), trozo("IDAT", dosRenglones), trozo("IEND", Buffer.alloc(0))]);
    expect(() => leerPNG(corto)).toThrow("PNG incompleto");
  });

  it("un PNG cortado a media descarga truena: nunca devuelve media imagen", () => {
    const entero = fabricarPNG(ANCHO, ALTO, planos, { filtros: LOS_CINCO_FILTROS });
    expect(() => leerPNG(entero.subarray(0, entero.length - 40))).toThrow();
    expect(() => leerPNG(entero.subarray(0, Math.floor(entero.length / 2)))).toThrow();
    expect(() => leerPNG(entero.subarray(0, 40))).toThrow();
  });
});

// ============================================================
// (2) DEL PNG A LA TEMPERATURA
// ============================================================

describe("decodificar: del PNG a temperatura de superficie y NDVI", () => {
  const unPixel = (bytes: number[]) => decodificar({ ancho: 1, alto: 1, canales: 4, pixeles: Buffer.from(bytes) });

  it("TERM-4 · 16 bits de temperatura de brillo, 8 de NDVI, transparente = sin dato", () => {
    const dec = decodificar({ ancho: 1, alto: 2, canales: 4, pixeles: Buffer.from([170, 170, 191, 255, 0, 0, 0, 0]) });
    expect(Math.abs(dec.ts[0] - temperaturaDeSuperficie(300, 0.6988))).toBeLessThan(0.05);
    expect(Math.abs(dec.ndvi[0] - 0.6988)).toBeLessThan(0.001);
    expect(dec.claro[0]).toBe(1);
    expect(dec.claro[1]).toBe(0);
    expect(dec.ts[1]).toBeNaN();
  });

  it("px(300, 0.75) pasa por el PNG y vuelve como 300.00 K de brillo", () => {
    expect(px(300, 0.75)).toEqual([170, 170, 202, 255]);
    const png = pngTermico(2, 2, (c, r) => (c === 1 && r === 0 ? TAPADO : px(300, 0.75)));
    const dec = decodificar(leerPNG(png));
    expect(dec.ancho).toBe(2);
    expect(dec.alto).toBe(2);
    for (const i of [0, 2, 3]) {
      expect(dec.claro[i]).toBe(1);
      expect(dec.ndvi[i]).toBeCloseTo(0.75, 2);
      expect(brilloDe(dec.ts[i], dec.ndvi[i])).toBeCloseTo(300, 2);
      // La superficie está más caliente que lo que ve el sensor: 300.96 K
      expect(dec.ts[i]).toBeCloseTo(300.96, 2);
    }
  });

  it("y con los dos bytes distintos (300 K son dos bytes iguales): px(310.37, 0.12) vuelve como 310.37 K", () => {
    expect(px(310.37, 0.12)).toEqual([188, 93, 68, 255]);
    const dec = decodificar(leerPNG(pngTermico(3, 3, () => px(310.37, 0.12))));
    for (let i = 0; i < 9; i++) {
      expect(dec.ndvi[i]).toBeCloseTo(0.12, 2);
      expect(brilloDe(dec.ts[i], dec.ndvi[i])).toBeCloseTo(310.37, 2);
    }
  });

  it("alfa 0 → sin dato: Ts y NDVI en NaN y claro en 0", () => {
    const dec = decodificar(leerPNG(pngTermico(2, 2, (c, r) => (c === 1 && r === 0 ? TAPADO : px(300, 0.75)))));
    expect(dec.claro[1]).toBe(0);
    expect(dec.ts[1]).toBeNaN();
    expect(dec.ndvi[1]).toBeNaN();
    expect(Array.from(dec.claro)).toEqual([1, 0, 1, 1]);
  });

  it("un pixel tapado no se lee aunque traiga basura en los otros canales", () => {
    const dec = unPixel([170, 170, 202, 0]);
    expect(dec.claro[0]).toBe(0);
    expect(dec.ts[0]).toBeNaN();
  });

  it("la temperatura va partida en dos canales: el alto vale 256 veces el bajo", () => {
    const ndvi = (202 / 255) * 1.2 - 0.2;
    const brillo = (alto: number, bajo: number) => brilloDe(unPixel([alto, bajo, 202, 255]).ts[0], ndvi);
    const paso = 150 / 65535; // lo que vale un escalón de los 65 535: 0.0023 K
    expect(brillo(170, 171) - brillo(170, 170)).toBeCloseTo(paso, 6);
    expect(brillo(171, 170) - brillo(170, 170)).toBeCloseTo(256 * paso, 6);
    // Con un solo canal de 8 bits el escalón sería de 0.59 K: por eso van dos
    expect(brillo(170, 255) - brillo(170, 0)).toBeCloseTo(255 * paso, 6);
  });

  it("los extremos de la escala: 200 a 350 K y NDVI de −0.2 a 1", () => {
    const frio = unPixel(px(200, -0.2));
    expect(frio.claro[0]).toBe(1);
    expect(frio.ndvi[0]).toBeCloseTo(-0.2, 10);
    expect(brilloDe(frio.ts[0], frio.ndvi[0])).toBeCloseTo(200, 6);

    const caliente = unPixel(px(350, 1));
    expect(caliente.ndvi[0]).toBeCloseTo(1, 10);
    expect(brilloDe(caliente.ts[0], caliente.ndvi[0])).toBeCloseTo(350, 6);
  });

  it("una imagen sin canal alfa (RGB) se da toda por despejada", () => {
    const dec = decodificar({ ancho: 2, alto: 1, canales: 3, pixeles: Buffer.from([170, 170, 202, 0, 0, 0]) });
    expect(Array.from(dec.claro)).toEqual([1, 1]);
    expect(brilloDe(dec.ts[0], dec.ndvi[0])).toBeCloseTo(300, 2);
    expect(brilloDe(dec.ts[1], dec.ndvi[1])).toBeCloseTo(200, 2);
  });
});

describe("el evalscript y el decodificador hablan el mismo idioma", () => {
  // El evalscript es JavaScript que corre del lado de Copernicus. Aquí se
  // ejecuta tal cual, para ver que lo que él escribe es lo que se lee.
  const { setup, evaluatePixel } = new Function(`${EVALSCRIPT_TERMICO}\nreturn { setup, evaluatePixel };`)() as {
    setup: () => { input: { bands: string[] }[]; output: { bands: number; sampleType: string } };
    evaluatePixel: (muestra: Record<string, number>) => number[];
  };
  /** Un pixel despejado de higuera: 300 K, NDVI 0.75 y la BQA de "despejado" de la colección 2 */
  const muestra = (p: Record<string, number> = {}) => ({ B04: 0.05, B05: 0.35, B10: 300, BQA: 21824, dataMask: 1, ...p });

  it("pide las bandas del térmico y contesta 4 canales de 8 bits (no UINT16: el lector es de 8)", () => {
    const s = setup();
    expect(s.input[0].bands).toEqual(["B04", "B05", "B10", "BQA", "dataMask"]);
    expect(s.output).toEqual({ bands: 4, sampleType: "UINT8" });
  });

  it("lo que escribe el evalscript es lo que lee decodificar: 300 K y NDVI 0.75", () => {
    const bytes = evaluatePixel(muestra());
    expect(bytes).toEqual(px(300, 0.75));
    const dec = decodificar(leerPNG(pngTermico(1, 1, () => bytes)));
    expect(dec.claro[0]).toBe(1);
    expect(dec.ndvi[0]).toBeCloseTo(0.75, 2);
    expect(brilloDe(dec.ts[0], dec.ndvi[0])).toBeCloseTo(300, 2);
  });

  it("parte la temperatura en el mismo orden en que se lee: primero el byte alto", () => {
    // 310.37 K son los bytes 188 y 93; con 300 K (170 y 170) el orden no se notaría
    expect(evaluatePixel(muestra({ B10: 310.37, B04: 0.1, B05: 0.3 }))).toEqual(px(310.37, 0.5));
    expect(evaluatePixel(muestra({ B10: 310.37, B04: 0.1, B05: 0.3 })).slice(0, 2)).toEqual([188, 93]);
    expect(evaluatePixel(muestra({ B10: 287.4, B04: 0.2, B05: 0.25 }))).toEqual(px(287.4, 0.05 / 0.45));
  });

  it("la temperatura no pierde más que el escalón de los 16 bits (0.0023 K)", () => {
    for (const bt of [273.15, 287.431, 301.9, 318.07, 329.999]) {
      const dec = decodificar({ ancho: 1, alto: 1, canales: 4, pixeles: Buffer.from(evaluatePixel(muestra({ B10: bt }))) });
      expect(Math.abs(brilloDe(dec.ts[0], dec.ndvi[0]) - bt)).toBeLessThan(150 / 65535);
    }
  });

  it("nube, nube dilatada, cirro, sombra, nieve y relleno llegan transparentes", () => {
    // Valores típicos de la BQA de la colección 2; el bit que se prende va al lado
    const tapados: Record<string, number> = {
      "relleno (bit 0)": 1,
      "nube dilatada (bit 1)": 21826,
      "cirro (bit 2)": 54596,
      "nube (bit 3)": 22280,
      "sombra de nube (bit 4)": 23888,
      "nieve (bit 5)": 30048,
    };
    for (const [que, bqa] of Object.entries(tapados)) {
      expect(evaluatePixel(muestra({ BQA: bqa })), que).toEqual(TAPADO);
    }
    for (let bit = 0; bit <= 5; bit++) expect(evaluatePixel(muestra({ BQA: 1 << bit })), `bit ${bit}`).toEqual(TAPADO);
  });

  it("lo despejado y el agua sí se ven", () => {
    expect(evaluatePixel(muestra({ BQA: 21824 }))[3]).toBe(255);
    expect(evaluatePixel(muestra({ BQA: 21888 }))[3]).toBe(255); // agua (bit 7)
    expect(evaluatePixel(muestra({ BQA: 1 << 6 }))[3]).toBe(255);
  });

  it("sin dato (dataMask 0) o con una temperatura imposible, transparente", () => {
    expect(evaluatePixel(muestra({ dataMask: 0 }))).toEqual(TAPADO);
    expect(evaluatePixel(muestra({ B10: 0 }))).toEqual(TAPADO);
    expect(evaluatePixel(muestra({ B10: 200 }))).toEqual(TAPADO);
  });

  it("lo que pasa de 350 K se topa, y sin luz en rojo ni infrarrojo el NDVI es 0", () => {
    expect(evaluatePixel(muestra({ B10: 400 })).slice(0, 2)).toEqual([255, 255]);
    const sinLuz = decodificar({ ancho: 1, alto: 1, canales: 4, pixeles: Buffer.from(evaluatePixel(muestra({ B04: 0, B05: 0 }))) });
    expect(sinLuz.ndvi[0]).toBeCloseTo(0, 2);
  });
});

// ============================================================
// (3) EMISIVIDAD, TEMPERATURA DE SUPERFICIE Y PERCENTILES
// ============================================================

describe("emisividad, temperatura de superficie y percentiles", () => {
  it("emisividad: 0.966 el suelo, 0.986 la vegetación cerrada y entre los dos por la cobertura", () => {
    expect(emisividad(0.2)).toBeCloseTo(0.966, 12);
    expect(emisividad(0.7)).toBeCloseTo(0.986, 12);
    // A media cobertura: fv = ((0.45 − 0.2) / 0.5)² = 0.25 → 0.966 + 0.02 × 0.25
    expect(emisividad(0.45)).toBeCloseTo(0.971, 12);
  });

  it("emisividad: fuera del rango no sigue subiendo ni bajando", () => {
    expect(emisividad(-0.1)).toBeCloseTo(0.966, 12);
    expect(emisividad(0)).toBeCloseTo(0.966, 12);
    expect(emisividad(0.95)).toBeCloseTo(0.986, 12);
  });

  it("temperatura de superficie: las cifras del origen", () => {
    expect(temperaturaDeSuperficie(300, 0.75)).toBeCloseTo(300.96390059428865, 9);
    expect(temperaturaDeSuperficie(300, 0.1)).toBeCloseTo(302.37600795587866, 9);
    expect(temperaturaDeSuperficie(310, 0.45)).toBeCloseTo(312.15633965656383, 9);
  });

  it("temperatura de superficie: la cuenta a mano para 300 K sobre vegetación cerrada", () => {
    // Ts = BT / (1 + (λ·BT/ρ)·ln ε), con λ/ρ = 7.572e-4 para B10
    expect(temperaturaDeSuperficie(300, 0.75)).toBeCloseTo(300 / (1 + 7.572e-4 * 300 * Math.log(0.986)), 9);
    expect(temperaturaDeSuperficie(300, 0.75)).toBeCloseTo(300.96, 2);
  });

  it("la superficie siempre sale más caliente que el brillo, y el suelo desnudo se corrige más", () => {
    for (const bt of [280, 300, 320]) {
      expect(temperaturaDeSuperficie(bt, 0.75)).toBeGreaterThan(bt);
      expect(temperaturaDeSuperficie(bt, 0.1)).toBeGreaterThan(temperaturaDeSuperficie(bt, 0.75));
    }
  });

  it("percentil con interpolación lineal", () => {
    expect(percentil([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentil([1, 2, 3, 4], 25)).toBe(1.75);
    expect(percentil([10, 20], 85)).toBeCloseTo(18.5, 12);
    expect(percentil([7], 5)).toBe(7);
  });

  it("percentil: los extremos, y da igual el orden en que lleguen", () => {
    expect(percentil([4, 1, 3, 2], 0)).toBe(1);
    expect(percentil([4, 1, 3, 2], 100)).toBe(4);
    expect(percentil([4, 1, 3, 2], 50)).toBe(2.5);
  });

  it("percentil: lo que no es un número (NaN de una nube) no cuenta, y sin números no hay percentil", () => {
    expect(percentil([5, NaN, 1], 50)).toBe(3);
    expect(percentil([NaN, Infinity], 50)).toBeNull();
    expect(percentil([], 50)).toBeNull();
  });

  it("percentil: acepta arreglos tipados y no desordena el que recibe", () => {
    const valores = new Float64Array([3, 1, 2]);
    expect(percentil(valores, 50)).toBe(2);
    expect(Array.from(valores)).toEqual([3, 1, 2]);
  });

  it("la mediana es el percentil 50", () => {
    expect(mediana([3, 1, 2])).toBe(2);
    expect(mediana([0.9, 0.5, 0.7, 0.6])).toBeCloseTo(0.65, 12);
    expect(mediana([])).toBeNull();
  });
});

// ============================================================
// (4) LAS ANCLAS DE LA ESCENA
// ============================================================

describe("anclasDeEscena: el ancla fría y la caliente de la ventana", () => {
  const N = 400;

  /**
   * La escena del validador de origen: 400 pixeles, uno verde (NDVI 0.75) y uno
   * seco (NDVI 0.12) alternados, con 1.8 K de abanico en cada grupo. Solo se
   * ven los primeros `despejados`; los demás, como los deja `decodificar`.
   */
  function escena(despejados: number, tsVerde: number, tsSeco: number): ImagenTermica {
    const ts = new Float64Array(N);
    const ndvi = new Float64Array(N);
    const claro = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (i >= despejados) {
        ts[i] = NaN;
        ndvi[i] = NaN;
        continue;
      }
      claro[i] = 1;
      const verde = i % 2 === 0;
      ndvi[i] = verde ? 0.75 : 0.12;
      ts[i] = (verde ? tsVerde : tsSeco) + (i % 10) * 0.2;
    }
    return { ancho: 20, alto: 20, ts, ndvi, claro };
  }

  /** Una escena a la medida: tantos pixeles de cada NDVI, todos despejados, y el resto tapados */
  function escenaDe(grupos: { n: number; ndvi: number; ts: number }[], tapados = 0): ImagenTermica {
    const total = grupos.reduce((a, g) => a + g.n, 0) + tapados;
    const ts = new Float64Array(total).fill(NaN);
    const ndvi = new Float64Array(total).fill(NaN);
    const claro = new Uint8Array(total);
    let i = 0;
    for (const g of grupos) {
      for (let k = 0; k < g.n; k++, i++) {
        ts[i] = g.ts;
        ndvi[i] = g.ndvi;
        claro[i] = 1;
      }
    }
    return { ancho: total, alto: 1, ts, ndvi, claro };
  }

  it("TERM-1 · fría: percentil 5 de lo verde; caliente: percentil 85 de lo seco", () => {
    const an = anclasDeEscena(escena(N, 300, 318));
    // Lo verde va de 300.0 a 301.6 K y lo seco de 318.2 a 319.8 K
    expect(an).toEqual({ ok: true, tc: 300, th: 319.8, despejado: 1, verdes: 200, secos: 200 });
  });

  it("las nubes de una escena medio tapada no ensucian las anclas", () => {
    const an = anclasDeEscena(escena(300, 300, 318));
    expect(an).toEqual({ ok: true, tc: 300, th: 319.8, despejado: 0.75, verdes: 150, secos: 150 });
  });

  it("un pixel tapado no cuenta aunque traiga cifras: la cima helada de una nube no es el ancla fría", () => {
    const img = escena(300, 300, 318);
    // Los 100 tapados, con la temperatura de la cima de una nube y un "verdor" cualquiera
    for (let i = 300; i < N; i++) {
      img.ts[i] = 250;
      img.ndvi[i] = i % 2 === 0 ? 0.8 : 0.1;
    }
    expect(anclasDeEscena(img)).toEqual({ ok: true, tc: 300, th: 319.8, despejado: 0.75, verdes: 150, secos: 150 });
  });

  it("TERM-2 · escena nublada: no se usa, y dice por qué", () => {
    expect(anclasDeEscena(escena(150, 300, 318))).toEqual({ ok: false, motivo: "nublada", despejado: 0.38 });
  });

  it("con la mitad exacta despejada todavía sirve", () => {
    expect(anclasDeEscena(escena(200, 300, 318))).toMatchObject({ ok: true, despejado: 0.5 });
    expect(anclasDeEscena(escena(190, 300, 318))).toMatchObject({ ok: false, motivo: "nublada" });
  });

  it("TERM-2 · sin vegetación densa: no hay con qué poner el ancla fría", () => {
    const todoSeco = { ...escena(N, 300, 318), ndvi: new Float64Array(N).fill(0.1) };
    expect(anclasDeEscena(todoSeco)).toEqual({ ok: false, motivo: "sin_vegetacion_densa", despejado: 1 });
  });

  it("sin suelo seco: no hay con qué poner el ancla caliente", () => {
    const todoVerde = { ...escena(N, 300, 318), ndvi: new Float64Array(N).fill(0.75) };
    expect(anclasDeEscena(todoVerde)).toEqual({ ok: false, motivo: "sin_suelo_seco", despejado: 1 });
  });

  it("TERM-2 · sin contraste: menos de 4 K entre las anclas, y las dice", () => {
    expect(anclasDeEscena(escena(N, 300, 301))).toEqual({ ok: false, motivo: "sin_contraste", despejado: 1, tc: 300, th: 302.8 });
  });

  it("con 4 K justos entre las anclas sí hay contraste; con 3.9 no", () => {
    const con = (th: number) => anclasDeEscena(escenaDe([{ n: 50, ndvi: 0.8, ts: 300 }, { n: 50, ndvi: 0.1, ts: th }]));
    expect(con(304)).toMatchObject({ ok: true, tc: 300, th: 304 });
    expect(con(303.9)).toMatchObject({ ok: false, motivo: "sin_contraste", tc: 300, th: 303.9 });
  });

  it("cada ancla necesita 30 pixeles: con 29 no alcanza", () => {
    const verdes = (n: number) => anclasDeEscena(escenaDe([{ n, ndvi: 0.8, ts: 300 }, { n: 100, ndvi: 0.1, ts: 318 }]));
    const secos = (n: number) => anclasDeEscena(escenaDe([{ n: 100, ndvi: 0.8, ts: 300 }, { n, ndvi: 0.1, ts: 318 }]));
    expect(verdes(30)).toMatchObject({ ok: true, verdes: 30 });
    expect(verdes(29)).toMatchObject({ ok: false, motivo: "sin_vegetacion_densa" });
    expect(secos(30)).toMatchObject({ ok: true, secos: 30 });
    expect(secos(29)).toMatchObject({ ok: false, motivo: "sin_suelo_seco" });
  });

  it("los umbrales entran: NDVI 0.60 es verde y 0.20 es seco; lo de en medio no es ancla de nada", () => {
    const an = anclasDeEscena(
      escenaDe([
        { n: 40, ndvi: 0.6, ts: 300 },
        { n: 40, ndvi: 0.2, ts: 318 },
        { n: 500, ndvi: 0.4, ts: 250 }, // ni verde ni seco: aunque esté helado, no mueve nada
        { n: 500, ndvi: 0.59, ts: 250 },
        { n: 500, ndvi: 0.21, ts: 350 },
      ]),
    );
    expect(an).toEqual({ ok: true, tc: 300, th: 318, despejado: 1, verdes: 40, secos: 40 });
  });

  it("los percentiles dejan fuera lo raro: un pixel verde helado o uno seco ardiendo no son el ancla", () => {
    const an = anclasDeEscena(
      escenaDe([
        { n: 2, ndvi: 0.8, ts: 280 }, // una nube que se coló
        { n: 98, ndvi: 0.8, ts: 300 },
        { n: 95, ndvi: 0.1, ts: 318 },
        { n: 5, ndvi: 0.1, ts: 345 }, // un techo de lámina
      ]),
    );
    expect(an).toMatchObject({ ok: true, tc: 300, th: 318 });
  });

  it("si faltan varias cosas dice primero la nube, luego lo verde y luego lo seco", () => {
    const nubladaYSinVerde = escenaDe([{ n: 10, ndvi: 0.1, ts: 318 }], 90);
    expect(anclasDeEscena(nubladaYSinVerde)).toMatchObject({ motivo: "nublada", despejado: 0.1 });
    const sinVerdeNiSeco = escenaDe([{ n: 100, ndvi: 0.4, ts: 310 }]);
    expect(anclasDeEscena(sinVerdeNiSeco)).toMatchObject({ motivo: "sin_vegetacion_densa" });
  });

  it("una imagen vacía es una escena nublada, no un error", () => {
    const vacia: ImagenTermica = { ancho: 0, alto: 0, ts: new Float64Array(0), ndvi: new Float64Array(0), claro: new Uint8Array(0) };
    expect(anclasDeEscena(vacia)).toEqual({ ok: false, motivo: "nublada", despejado: 0 });
  });
});

// ============================================================
// (5) LA REJILLA Y LOS PIXELES DE LA PARCELA
// ============================================================

describe("rejilla y pixelesDeParcela: qué pixeles son de la parcela", () => {
  /** La rejilla del validador de origen: ~700 × 660 m a 30 m */
  const g = rejilla([-103.001, 24.995, -102.994, 25.001], 30);
  const alBorde = (pol: Punto[]) => (p: Punto) => alBordeDelRectangulo(p, pol, g);

  it("la rejilla reparte el recuadro en pixeles de ~30 m", () => {
    // 0.007° de longitud a 25° N son 706 m (24 pixeles); 0.006° de latitud, 663 m (22)
    expect(g.ancho).toBe(24);
    expect(g.alto).toBe(22);
    expect(g.metros).toBe(30);
    expect(g.my).toBe(110540);
    expect(g.mx).toBeCloseTo(111320 * Math.cos((24.998 * Math.PI) / 180), 6);
    expect(g.dLng * g.ancho).toBeCloseTo(0.007, 12);
    expect(g.dLat * g.alto).toBeCloseTo(0.006, 12);
    expect(Math.abs(g.dLng * g.mx - 30)).toBeLessThan(1);
    expect(Math.abs(g.dLat * g.my - 30)).toBeLessThan(1);
  });

  it("un recuadro sin tamaño da una rejilla de un pixel, no de cero", () => {
    const punto = rejilla([-99, 18, -99, 18], 30);
    expect(punto.ancho).toBe(1);
    expect(punto.alto).toBe(1);
  });

  it("TERM-5 · parcela grande (10 ha): se le quita una orilla de 60 m → confianza alta", () => {
    const pol = cuadro(320);
    const pix = pixelesDeParcela(pol, g);
    expect(pix.margenM).toBe(60);
    expect(pix.indices.length).toBeGreaterThanOrEqual(PIXELES_MIN);
    expect(confianzaDe(pix.margenM)).toBe("alta");
    // Las cuentas del origen: 42 pixeles de los 110 que caen dentro
    expect(pix.indices).toHaveLength(42);
    expect(pix.dentro).toBe(110);
    // Y por fuerza bruta: son exactamente los que están a 60 m o más de la orilla
    expect(pix.indices).toEqual(pixelesA(g, 60, alBorde(pol)));
    expect(pix.dentro).toBe(pixelesA(g, 0, alBorde(pol)).length);
    expect(esParcelaChica(pix)).toBe(false);
  });

  it("parcela mediana (2.9 ha): con 60 m no quedan 6 pixeles, se queda en 45 m → confianza media", () => {
    const pol = cuadro(170);
    const pix = pixelesDeParcela(pol, g);
    expect(pixelesA(g, 60, alBorde(pol)).length).toBeLessThan(PIXELES_MIN);
    expect(pix.margenM).toBe(45);
    expect(confianzaDe(pix.margenM)).toBe("media");
    expect(pix.indices).toHaveLength(9);
    expect(pix.dentro).toBe(30);
    expect(pix.indices).toEqual(pixelesA(g, 45, alBorde(pol)));
    expect(esParcelaChica(pix)).toBe(false);
  });

  it("parcela mediana (2.2 ha): ni con 45 m, se queda en 30 m → confianza baja", () => {
    const pol = cuadro(150);
    const pix = pixelesDeParcela(pol, g);
    expect(pixelesA(g, 45, alBorde(pol)).length).toBeLessThan(PIXELES_MIN);
    expect(pix.margenM).toBe(30);
    expect(confianzaDe(pix.margenM)).toBe("baja");
    expect(pix.indices).toHaveLength(12);
    expect(pix.dentro).toBe(30);
    expect(pix.indices).toEqual(pixelesA(g, 30, alBorde(pol)));
    expect(esParcelaChica(pix)).toBe(false);
  });

  it("parcela de 1 ha: no se le puede quitar orilla, pero tiene sus 6 pixeles → se mide, con confianza baja", () => {
    const pol = cuadro(100);
    const pix = pixelesDeParcela(pol, g);
    expect(pixelesA(g, 30, alBorde(pol)).length).toBeLessThan(PIXELES_MIN);
    expect(pix.margenM).toBe(0);
    expect(pix.indices).toHaveLength(12);
    expect(pix.dentro).toBe(12);
    expect(pix.indices).toEqual(pixelesA(g, 0, alBorde(pol)));
    expect(esParcelaChica(pix)).toBe(false);
    expect(confianzaDe(pix.margenM)).toBe("baja");
  });

  it("TERM-5 · parcela chica (0.25 ha): margen 0, menos de 6 pixeles → es más chica que el pixel térmico", () => {
    const pol = cuadro(50);
    const pix = pixelesDeParcela(pol, g);
    expect(pix.margenM).toBe(0);
    expect(pix.indices.length).toBeLessThan(PIXELES_MIN);
    expect(pix.indices).toHaveLength(2);
    expect(pix.dentro).toBe(2);
    expect(pix.indices).toEqual(pixelesA(g, 0, alBorde(pol)));
    expect(esParcelaChica(pix)).toBe(true);
  });

  it("con 6 pixeles justos alcanza: no se recorta la orilla de más ni pasa por parcela chica", () => {
    // 4 ha: quitando 60 m quedan 6 pixeles exactos → se queda con los 60 m
    const de4ha = pixelesDeParcela(cuadro(200), g);
    expect(pixelesA(g, 60, alBorde(cuadro(200)))).toHaveLength(PIXELES_MIN);
    expect(de4ha).toEqual({ indices: pixelesA(g, 60, alBorde(cuadro(200))), margenM: 60, dentro: 42 });

    // 2 ha: con 45 m quedan 4 y con 30 m, 6 exactos → se queda con los 30 m
    const de2ha = pixelesDeParcela(cuadro(140), g);
    expect(pixelesA(g, 45, alBorde(cuadro(140))).length).toBeLessThan(PIXELES_MIN);
    expect(pixelesA(g, 30, alBorde(cuadro(140)))).toHaveLength(PIXELES_MIN);
    expect(de2ha).toEqual({ indices: pixelesA(g, 30, alBorde(cuadro(140))), margenM: 30, dentro: 20 });

    // 0.64 ha: sin orilla, 6 pixeles exactos → todavía se mide; con 4 (0.36 ha) ya no
    const de064ha = pixelesDeParcela(cuadro(80), g);
    expect(de064ha).toEqual({ indices: pixelesA(g, 0, alBorde(cuadro(80))), margenM: 0, dentro: PIXELES_MIN });
    expect(esParcelaChica(de064ha)).toBe(false);
    const de036ha = pixelesDeParcela(cuadro(60), g);
    expect(de036ha.indices).toHaveLength(4);
    expect(esParcelaChica(de036ha)).toBe(true);
  });

  it("una parcela en la que no cae ni un centro de pixel sale sin pixeles", () => {
    const pix = pixelesDeParcela(cuadro(10), g);
    expect(pix).toEqual({ indices: [], margenM: 0, dentro: 0 });
    expect(esParcelaChica(pix)).toBe(true);
  });

  it("esParcelaChica: solo sin orilla y con menos de 6 pixeles", () => {
    expect(esParcelaChica({ indices: [1, 2, 3, 4, 5], margenM: 0, dentro: 5 })).toBe(true);
    expect(esParcelaChica({ indices: [], margenM: 0, dentro: 0 })).toBe(true);
    expect(esParcelaChica({ indices: [1, 2, 3, 4, 5, 6], margenM: 0, dentro: 6 })).toBe(false);
    expect(esParcelaChica({ indices: [1, 2, 3, 4, 5, 6], margenM: 30, dentro: 20 })).toBe(false);
  });

  it("da igual en qué sentido se dibujó el contorno, o si viene cerrado con el primer punto repetido", () => {
    const pol = cuadro(320);
    const base = pixelesDeParcela(pol, g);
    expect(pixelesDeParcela([...pol].reverse(), g)).toEqual(base);
    expect(pixelesDeParcela([...pol, pol[0]], g)).toEqual(base);
    expect(pixelesDeParcela([pol[2], pol[3], pol[0], pol[1]], g)).toEqual(base);
  });

  it("una parcela en L: la muesca no es de la parcela, y su esquina también es orilla", () => {
    // Un cuadro de ~420 × 440 m al que le falta la esquina sureste
    const ELE: Punto[] = [
      { lat: 20.0, lng: -103.0 }, { lat: 20.0, lng: -102.996 }, { lat: 19.9985, lng: -102.996 },
      { lat: 19.9985, lng: -102.998 }, { lat: 19.996, lng: -102.998 }, { lat: 19.996, lng: -103.0 },
    ];
    // El recuadro va a propósito desalineado de la parcela: con uno simétrico una
    // columna de centros de pixel cae justo SOBRE la orilla poniente, y ahí
    // "dentro o fuera" lo decide el último bit del punto flotante
    const gL = rejilla([-103.0011, 19.9949, -102.9948, 20.0012], 30);
    const enLaMuesca = (p: Punto) => p.lng >= -102.998 && p.lat <= 19.9985;
    // La orilla de una L: las cuatro paredes del cuadro completo y la muesca,
    // que es un rectángulo al que se le mide la distancia desde fuera
    const alBordeDeLaL = (p: Punto) => {
      if (enLaMuesca(p)) return -1;
      const alCuadro = Math.min((p.lng + 103.0) * gL.mx, (-102.996 - p.lng) * gL.mx, (p.lat - 19.996) * gL.my, (20.0 - p.lat) * gL.my);
      const aLaMuesca = Math.hypot(Math.max(0, -102.998 - p.lng) * gL.mx, Math.max(0, p.lat - 19.9985) * gL.my);
      return Math.min(alCuadro, aLaMuesca);
    };

    const pix = pixelesDeParcela(ELE, gL);
    expect(pix.margenM).toBe(60);
    // Las cuentas del origen: 47 pixeles de los 147 que caen dentro
    expect(pix.indices).toHaveLength(47);
    expect(pix.dentro).toBe(147);
    expect(centrosDe(gL, pix).some(enLaMuesca)).toBe(false);
    expect(pix.indices).toEqual(pixelesA(gL, 60, alBordeDeLaL));
    expect(pix.dentro).toBe(pixelesA(gL, 0, alBordeDeLaL).length);

    // Los pixeles de dentro, a ~900 m² cada uno, dan la superficie de la L (12.7 ha)
    const area = 0.004 * gL.mx * 0.004 * gL.my - 0.002 * gL.mx * 0.0025 * gL.my;
    const medida = pix.dentro * gL.dLng * gL.mx * gL.dLat * gL.my;
    expect(Math.abs(medida - area) / area).toBeLessThan(0.1);
  });
});

// ============================================================
// (6) LA REJILLA ANCLADA A LA ZONA
// ============================================================

describe("rejillaAnclada: la cuadrícula de la zona no se mueve", () => {
  /** Una parcela de 7.8 ha en la zona de la huerta */
  const A = rectangulo(260, 300, 18.6957, -99.1843);
  /** Otras dos de la misma zona, lejos: una a casi 5 km al noroeste y otra a casi 2 km al sureste */
  const AL_NOROESTE = rectangulo(120, 120, 18.722, -99.222);
  const AL_SURESTE = rectangulo(150, 150, 18.68, -99.178);
  const zona = zonaDe(centroDe(A));
  const sola = rejillaAnclada(zona, recuadro(A), RES_PARCELA_M);

  const esEntero = (x: number) => Math.abs(x - Math.round(x)) < 1e-6;

  it("las tres parcelas son de la misma zona", () => {
    expect(zona).toEqual({ clave: "18.70_-99.20", lat: 18.7, lng: -99.2 });
    expect(zonaDe(centroDe(AL_NOROESTE)).clave).toBe(zona.clave);
    expect(zonaDe(centroDe(AL_SURESTE)).clave).toBe(zona.clave);
  });

  it("los pixeles miden 30 m exactos y la cuadrícula pasa por el centro de la zona", () => {
    expect(sola.metros).toBe(30);
    expect(sola.my).toBe(110540);
    expect(sola.mx).toBeCloseTo(111320 * Math.cos((18.7 * Math.PI) / 180), 6);
    expect(sola.dLng * sola.mx).toBeCloseTo(30, 9);
    expect(sola.dLat * sola.my).toBeCloseTo(30, 9);
    // Del borde de la rejilla al centro de la zona hay un número entero de pixeles
    expect(esEntero((zona.lng - sola.bbox[0]) / sola.dLng)).toBe(true);
    expect(esEntero((zona.lat - sola.bbox[1]) / sola.dLat)).toBe(true);
    // Y el recuadro mide justo sus pixeles
    expect(sola.bbox[2] - sola.bbox[0]).toBeCloseTo(sola.ancho * sola.dLng, 12);
    expect(sola.bbox[3] - sola.bbox[1]).toBeCloseTo(sola.alto * sola.dLat, 12);
  });

  it("cubre a la parcela con dos pixeles de holgura por lado (y no más de tres)", () => {
    const caja = recuadro(A);
    const sobra = [
      (caja[0] - sola.bbox[0]) / sola.dLng,
      (sola.bbox[2] - caja[2]) / sola.dLng,
      (caja[1] - sola.bbox[1]) / sola.dLat,
      (sola.bbox[3] - caja[3]) / sola.dLat,
    ];
    for (const s of sobra) {
      expect(s).toBeGreaterThanOrEqual(2);
      expect(s).toBeLessThan(3);
    }
    // 260 × 300 m son 9 × 10 pixeles; estirados a la cuadrícula y con la holgura, 13 × 15
    expect(sola.ancho).toBe(13);
    expect(sola.alto).toBe(15);
  });

  it("la holgura se puede cambiar: sin holgura, el recuadro solo se estira hasta la cuadrícula", () => {
    const caja = recuadro(A);
    const justa = rejillaAnclada(zona, caja, RES_PARCELA_M, 0);
    expect(justa.ancho).toBe(sola.ancho - 4);
    expect(justa.alto).toBe(sola.alto - 4);
    expect(justa.bbox[0]).toBeLessThanOrEqual(caja[0]);
    expect(justa.bbox[1]).toBeLessThanOrEqual(caja[1]);
    expect(justa.bbox[2]).toBeGreaterThanOrEqual(caja[2]);
    expect(justa.bbox[3]).toBeGreaterThanOrEqual(caja[3]);
    expect((caja[0] - justa.bbox[0]) / justa.dLng).toBeLessThan(1);
    expect((justa.bbox[2] - caja[2]) / justa.dLng).toBeLessThan(1);
  });

  it("agregar una parcela lejos no mueve los pixeles de la primera ni le cambia la orilla", () => {
    const enLaSola = pixelesDeParcela(A, sola);
    expect(enLaSola.margenM).toBe(60);
    expect(enLaSola.indices.length).toBeGreaterThanOrEqual(PIXELES_MIN);

    const vecinas: Record<string, Punto[]> = {
      "una al noroeste": [...A, ...AL_NOROESTE],
      "una al sureste": [...A, ...AL_SURESTE],
      "las dos": [...AL_SURESTE, ...A, ...AL_NOROESTE],
    };
    for (const [caso, puntos] of Object.entries(vecinas)) {
      const conVecinas = rejillaAnclada(zona, recuadro(puntos), RES_PARCELA_M);
      // El recuadro sí es otro, y mucho más grande…
      expect(conVecinas.ancho * conVecinas.alto, caso).toBeGreaterThan(sola.ancho * sola.alto * 4);
      // …pero el tamaño del pixel es el mismo
      expect(conVecinas.dLng, caso).toBe(sola.dLng);
      expect(conVecinas.dLat, caso).toBe(sola.dLat);

      const p = pixelesDeParcela(A, conVecinas);
      expect(p.margenM, caso).toBe(enLaSola.margenM);
      expect(p.dentro, caso).toBe(enLaSola.dentro);
      expect(p.indices, caso).toHaveLength(enLaSola.indices.length);
      // Los índices cambian (la rejilla es otra), los pixeles en el mapa no
      expect(p.indices, caso).not.toEqual(enLaSola.indices);
      const antes = centrosDe(sola, enLaSola);
      const despues = centrosDe(conVecinas, p);
      for (let k = 0; k < antes.length; k++) {
        // 1e-9° son 0.1 mm; el pixel mide 0.00028°
        expect(Math.abs(despues[k].lat - antes[k].lat), `${caso}, pixel ${k}`).toBeLessThan(1e-9);
        expect(Math.abs(despues[k].lng - antes[k].lng), `${caso}, pixel ${k}`).toBeLessThan(1e-9);
      }
    }
  });

  it("redibujar la vecina tampoco mueve nada", () => {
    const antes = rejillaAnclada(zona, recuadro([...A, ...AL_SURESTE]), RES_PARCELA_M);
    const redibujada = AL_SURESTE.map((v) => ({ lat: v.lat - 0.00037, lng: v.lng + 0.00051 }));
    const despues = rejillaAnclada(zona, recuadro([...A, ...redibujada]), RES_PARCELA_M);
    const p1 = pixelesDeParcela(A, antes);
    const p2 = pixelesDeParcela(A, despues);
    expect(p2.margenM).toBe(p1.margenM);
    const c1 = centrosDe(antes, p1);
    const c2 = centrosDe(despues, p2);
    expect(c2).toHaveLength(c1.length);
    for (let k = 0; k < c1.length; k++) {
      expect(Math.abs(c2[k].lat - c1[k].lat)).toBeLessThan(1e-9);
      expect(Math.abs(c2[k].lng - c1[k].lng)).toBeLessThan(1e-9);
    }
  });

  it("(control) con la rejilla sin anclar los pixeles SÍ se mueven: por eso existe la anclada", () => {
    // Si esta comprobación dejara de cumplirse, la de arriba ya no estaría probando nada
    const sinAnclar = rejilla(recuadro(A, 0.001), RES_PARCELA_M);
    const sinAnclarConVecina = rejilla(recuadro([...A, ...AL_NOROESTE], 0.001), RES_PARCELA_M);
    const c1 = centrosDe(sinAnclar, pixelesDeParcela(A, sinAnclar));
    const c2 = centrosDe(sinAnclarConVecina, pixelesDeParcela(A, sinAnclarConVecina));
    const seMovio = c1.length !== c2.length || c1.some((p, k) => Math.abs(p.lat - c2[k].lat) > 1e-6 || Math.abs(p.lng - c2[k].lng) > 1e-6);
    expect(seMovio).toBe(true);
  });
});

// ============================================================
// (7) LA FRACCIÓN DE ET DE UNA PASADA
// ============================================================

describe("fraccionDePasada: cuánto de la ET0 está usando la parcela", () => {
  /** Las anclas de la escena buena del validador de origen */
  const ANCLAS = { tc: 300, th: 319.8 };
  const NUEVE: PixelesDeParcela = { indices: [0, 1, 2, 3, 4, 5, 6, 7, 8], margenM: 60, dentro: 9 };

  /** Una imagen de 3 × 3 con esas temperaturas; NaN es un pixel tapado */
  function imagen(ts: number[]): ImagenTermica {
    return {
      ancho: 3,
      alto: 3,
      ts: new Float64Array(ts),
      ndvi: new Float64Array(9).fill(0.5),
      claro: new Uint8Array(ts.map((t) => (Number.isNaN(t) ? 0 : 1))),
    };
  }
  /** Toda a la misma temperatura, con solo los primeros `claros` pixeles despejados */
  const pareja = (t: number, claros = 9) => imagen(Array.from({ length: 9 }, (_, i) => (i < claros ? t : NaN)));

  it("TERM-3 · más fría que el ancla fría: tope de 1.05", () => {
    expect(fraccionDePasada(ANCLAS, pareja(ANCLAS.tc - 5), NUEVE)).toEqual({ ok: true, etf: ETF_MAX, ts: 295, pixeles: 9 });
    expect(ETF_MAX).toBe(1.05);
  });

  it("TERM-3 · más caliente que el ancla caliente: 0, nunca negativa", () => {
    expect(fraccionDePasada(ANCLAS, pareja(ANCLAS.th + 3), NUEVE)).toEqual({ ok: true, etf: 0, ts: 322.8, pixeles: 9 });
  });

  it("TERM-3 · a la mitad entre las anclas: 0.5", () => {
    const medio = (ANCLAS.tc + ANCLAS.th) / 2;
    expect(fraccionDePasada(ANCLAS, pareja(medio), NUEVE)).toEqual({ ok: true, etf: 0.5, ts: 309.9, pixeles: 9 });
  });

  it("justo en las anclas: 1 en la fría y 0 en la caliente", () => {
    expect(fraccionDePasada(ANCLAS, pareja(ANCLAS.tc), NUEVE)).toMatchObject({ ok: true, etf: 1 });
    expect(fraccionDePasada(ANCLAS, pareja(ANCLAS.th), NUEVE)).toMatchObject({ ok: true, etf: 0 });
  });

  it("entre 1 y 1.05 no se recorta: medio grado más fría que el ancla es 1.025", () => {
    expect(fraccionDePasada(ANCLAS, pareja(ANCLAS.tc - 0.5), NUEVE)).toMatchObject({ ok: true, etf: 1.025 });
  });

  it("TERM-3 · la parcela tapada: «parcela_nublada»", () => {
    expect(fraccionDePasada(ANCLAS, pareja(305, 0), NUEVE)).toEqual({ ok: false, motivo: "parcela_nublada" });
  });

  it("hace falta ver el 60 % de sus pixeles: con 6 de 9 se mide, con 5 no", () => {
    expect(PARCELA_DESPEJADA_MIN).toBe(0.6);
    expect(fraccionDePasada(ANCLAS, pareja(305, 6), NUEVE)).toEqual({ ok: true, etf: 0.747, ts: 305, pixeles: 6 });
    expect(fraccionDePasada(ANCLAS, pareja(305, 5), NUEVE)).toEqual({ ok: false, motivo: "parcela_nublada" });
  });

  it("sin pixeles (la parcela no alcanzó ni un centro): «sin_pixeles»", () => {
    expect(fraccionDePasada(ANCLAS, pareja(305), { indices: [], margenM: 0, dentro: 0 })).toEqual({ ok: false, motivo: "sin_pixeles" });
  });

  it("con un solo pixel, si se ve, se mide", () => {
    expect(fraccionDePasada(ANCLAS, pareja(305), { indices: [4], margenM: 0, dentro: 1 })).toEqual({ ok: true, etf: 0.747, ts: 305, pixeles: 1 });
    expect(fraccionDePasada(ANCLAS, pareja(305, 4), { indices: [4], margenM: 0, dentro: 1 })).toEqual({ ok: false, motivo: "parcela_nublada" });
  });

  it("promedia solo los pixeles despejados de la parcela, no los tapados ni los del vecino", () => {
    // Los tres primeros son de la parcela y se ven; el cuarto, suyo, está tapado;
    // los demás son del vecino y están ardiendo
    const img = imagen([302, 304, 306, NaN, 340, 340, 340, 340, 340]);
    const f = fraccionDePasada(ANCLAS, img, { indices: [0, 1, 2, 3], margenM: 30, dentro: 4 });
    // (319.8 − 304) / (319.8 − 300) = 0.798
    expect(f).toEqual({ ok: true, etf: 0.798, ts: 304, pixeles: 3 });
  });

  it("la fracción sale con 3 decimales y la temperatura con 2", () => {
    const f = fraccionDePasada(ANCLAS, imagen([303.333, 303.333, 303.334, 303.333, 303.333, 303.334, 303.333, 303.333, 303.334]), NUEVE);
    expect(f).toEqual({ ok: true, etf: 0.832, ts: 303.33, pixeles: 9 });
  });
});

// ============================================================
// (8) LA CONFIANZA
// ============================================================

describe("confianzaDe: qué tanto se le puede creer, por la orilla que se pudo quitar", () => {
  it("60 m alta, 45 m media, 30 m y sin orilla baja", () => {
    expect(confianzaDe(60)).toBe("alta");
    expect(confianzaDe(45)).toBe("media");
    expect(confianzaDe(30)).toBe("baja");
    expect(confianzaDe(0)).toBe("baja");
  });

  it("cada una de las orillas que se prueban tiene su confianza", () => {
    expect(MARGENES_M.map(confianzaDe)).toEqual(["alta", "media", "baja"]);
  });
});

// ============================================================
// (9) EL RESUMEN DE LAS PASADAS
// ============================================================

describe("resumirPasadas: la mediana de las pasadas despejadas", () => {
  const HOY = "2026-10-14";
  const despejada = (fecha: string, etf: number): PasadaMedida => ({ fecha, ok: true, etf });
  const nublada = (fecha: string): PasadaMedida => ({ fecha, ok: false, motivo: "parcela_nublada" });

  /** Las pasadas del validador de origen */
  const PASADAS: PasadaMedida[] = [
    despejada("2026-10-12", 0.9),
    despejada("2026-10-04", 0.5),
    despejada("2026-09-28", 0.7),
    despejada("2026-09-20", 0.6),
    despejada("2026-09-16", 0.1), // despejada y dentro de los 32 días, pero es la quinta
    despejada("2026-08-01", 0.2), // de hace 74 días
    nublada("2026-10-10"),
  ];

  it("TERM-6 · la mediana de las 4 despejadas más recientes de 32 días, no las viejas ni las nubladas", () => {
    const res = resumirPasadas(PASADAS, HOY);
    expect(res).toEqual({
      ok: true,
      etf: 0.65, // la mediana de 0.9, 0.5, 0.7 y 0.6
      fechaUltima: "2026-10-12",
      diasUltima: 2,
      n: 4,
      // Las que se usaron, de la más vieja a la más reciente
      pasadas: [despejada("2026-09-20", 0.6), despejada("2026-09-28", 0.7), despejada("2026-10-04", 0.5), despejada("2026-10-12", 0.9)],
    });
    expect(PASADAS_MAX).toBe(4);
    expect(DIAS_VENTANA).toBe(32);
  });

  it("TERM-6 · solo con pasadas viejas o nubladas: «sin_pasadas_despejadas»", () => {
    expect(resumirPasadas(PASADAS.slice(5), HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
  });

  it("sin pasadas, lo mismo", () => {
    expect(resumirPasadas([], HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
    expect(resumirPasadas(null, HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
    expect(resumirPasadas(undefined, HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
  });

  it("da igual el orden en que lleguen, y no desordena la lista que recibe", () => {
    const revueltas = [PASADAS[3], PASADAS[6], PASADAS[0], PASADAS[5], PASADAS[2], PASADAS[4], PASADAS[1]];
    const copia = structuredClone(revueltas);
    expect(resumirPasadas(revueltas, HOY)).toEqual(resumirPasadas(PASADAS, HOY));
    expect(revueltas).toEqual(copia);
  });

  it("la pasada de hace 32 días todavía entra; la de hace 33 ya no", () => {
    expect(resumirPasadas([despejada("2026-09-12", 0.4)], HOY)).toMatchObject({ ok: true, etf: 0.4, diasUltima: 32, n: 1 });
    expect(resumirPasadas([despejada("2026-09-11", 0.4)], HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
  });

  it("una pasada con fecha de mañana se descarta; la de hoy cuenta, con 0 días", () => {
    expect(resumirPasadas([despejada("2026-10-15", 0.4)], HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
    expect(resumirPasadas([despejada("2026-10-14", 0.4)], HOY)).toMatchObject({ ok: true, fechaUltima: "2026-10-14", diasUltima: 0 });
    // La futura tampoco desplaza a las buenas ni pasa por "la última"
    const res = resumirPasadas([despejada("2026-10-20", 0.1), ...PASADAS], HOY);
    expect(res).toMatchObject({ ok: true, etf: 0.65, fechaUltima: "2026-10-12", n: 4 });
  });

  it("«hace N días» se cuenta con el día LOCAL de la huerta, no con el de UTC", () => {
    // Las 7 de la tarde del 12 de octubre en Morelos: en UTC ya es día 13
    const instante = new Date("2026-10-13T01:00:00Z");
    const hoyLocal = instante.toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
    const hoyUtc = instante.toISOString().slice(0, 10);
    expect(hoyLocal).toBe("2026-10-12");
    expect(hoyUtc).toBe("2026-10-13");

    const deEstaManana = [despejada("2026-10-12", 0.8)];
    expect(resumirPasadas(deEstaManana, hoyLocal)).toMatchObject({ ok: true, fechaUltima: "2026-10-12", diasUltima: 0 });
    // Con el día de UTC la pasada de esta mañana saldría como "de ayer"
    expect(resumirPasadas(deEstaManana, hoyUtc)).toMatchObject({ ok: true, diasUltima: 1 });
  });

  it("los 32 días también se cuentan desde el día local", () => {
    // El 14 de octubre en la huerta, la pasada del 12 de septiembre tiene 32 días: entra.
    // Contada desde el 15 (el día de UTC por la tarde) tendría 33 y se perdería.
    const vieja = [despejada("2026-09-12", 0.4)];
    expect(resumirPasadas(vieja, "2026-10-14")).toMatchObject({ ok: true, n: 1 });
    expect(resumirPasadas(vieja, "2026-10-15")).toMatchObject({ ok: false });
  });

  it("con dos pasadas es el promedio; con tres, la de en medio; con una, esa", () => {
    expect(resumirPasadas([despejada("2026-10-12", 0.9), despejada("2026-10-04", 0.4)], HOY)).toMatchObject({ etf: 0.65, n: 2 });
    expect(resumirPasadas([despejada("2026-10-12", 0.9), despejada("2026-10-04", 0.2), despejada("2026-09-28", 0.7)], HOY)).toMatchObject({ etf: 0.7, n: 3 });
    expect(resumirPasadas([despejada("2026-10-12", 0.9)], HOY)).toMatchObject({ etf: 0.9, n: 1 });
  });

  it("la mediana aguanta una pasada rara: un 0.05 entre tres de 0.8 no la tumba", () => {
    const res = resumirPasadas(
      [despejada("2026-10-12", 0.05), despejada("2026-10-04", 0.8), despejada("2026-09-28", 0.82), despejada("2026-09-20", 0.78)],
      HOY,
    );
    expect(res).toMatchObject({ ok: true, etf: 0.79 });
  });

  it("una fracción de 0 es un dato (la parcela no está transpirando); una sin fracción no cuenta", () => {
    expect(resumirPasadas([despejada("2026-10-12", 0)], HOY)).toMatchObject({ ok: true, etf: 0, n: 1 });
    expect(resumirPasadas([{ fecha: "2026-10-12", ok: true, etf: null }], HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
    expect(resumirPasadas([{ fecha: "2026-10-12", ok: true }], HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
  });

  it("una pasada marcada como no buena no cuenta aunque traiga fracción", () => {
    expect(resumirPasadas([{ fecha: "2026-10-12", ok: false, etf: 0.8 }], HOY)).toEqual({ ok: false, motivo: "sin_pasadas_despejadas" });
  });

  it("acepta la fracción como texto, que es como MySQL devuelve un DECIMAL", () => {
    const deLaBase = [
      { fecha: "2026-10-12", ok: true, etf: "0.700" },
      { fecha: "2026-10-04", ok: true, etf: "0.500" },
    ] as unknown as PasadaMedida[];
    expect(resumirPasadas(deLaBase, HOY)).toMatchObject({ ok: true, etf: 0.6, n: 2 });
  });
});

// ============================================================
// (10) ZONAS, POLÍGONOS Y FECHAS
// ============================================================

describe("zonaDe: las parcelas de una celda de ~5 km comparten anclas", () => {
  it("la huerta cae en la zona 18.70_-99.20", () => {
    expect(zonaDe({ lat: 18.69, lng: -99.18 })).toEqual({ clave: "18.70_-99.20", lat: 18.7, lng: -99.2 });
  });

  it("dos parcelas de la misma celda dan la misma zona; la de la celda de junto, otra", () => {
    const clave = zonaDe({ lat: 18.69, lng: -99.18 }).clave;
    expect(zonaDe({ lat: 18.71, lng: -99.21 }).clave).toBe(clave);
    expect(zonaDe({ lat: 18.7249, lng: -99.2249 }).clave).toBe(clave);
    expect(zonaDe({ lat: 18.6751, lng: -99.1751 }).clave).toBe(clave);
    expect(zonaDe({ lat: 18.74, lng: -99.18 })).toEqual({ clave: "18.75_-99.20", lat: 18.75, lng: -99.2 });
    expect(zonaDe({ lat: 18.69, lng: -99.13 }).clave).toBe("18.70_-99.15");
  });

  it("el centro de la zona sale redondo a dos decimales, sin colas de punto flotante", () => {
    for (const p of [{ lat: 18.69, lng: -99.18 }, { lat: 21.88, lng: -102.3 }, { lat: 37.57, lng: -120.9 }]) {
      const z = zonaDe(p);
      expect(z.lat).toBe(Number(z.lat.toFixed(2)));
      expect(z.lng).toBe(Number(z.lng.toFixed(2)));
      expect(z.clave).toBe(`${z.lat.toFixed(2)}_${z.lng.toFixed(2)}`);
      // El centro queda a no más de media celda del punto
      expect(Math.abs(z.lat - p.lat)).toBeLessThanOrEqual(ZONA_GRADOS / 2 + 1e-9);
      expect(Math.abs(z.lng - p.lng)).toBeLessThanOrEqual(ZONA_GRADOS / 2 + 1e-9);
    }
  });

  it("la ventana de las anclas: ~21 × 15 km alrededor del centro de la zona, a 100 m", () => {
    const g = rejillaDeAnclas({ lat: 18.7, lng: -99.2 });
    expect(g.metros).toBe(100);
    expect(g.bbox[0]).toBeCloseTo(-99.3, 10);
    expect(g.bbox[1]).toBeCloseTo(18.63, 10);
    expect(g.bbox[2]).toBeCloseTo(-99.1, 10);
    expect(g.bbox[3]).toBeCloseTo(18.77, 10);
    // 0.2° de longitud a 18.7° N son 21.1 km; 0.14° de latitud, 15.5 km
    expect(g.ancho).toBe(211);
    expect(g.alto).toBe(155);
  });
});

describe("recuadro y centroDe", () => {
  const pol: Punto[] = [
    { lat: 18.69, lng: -99.18 }, { lat: 18.69, lng: -99.178 }, { lat: 18.688, lng: -99.178 }, { lat: 18.688, lng: -99.18 },
  ];

  it("el recuadro va como [lngMin, latMin, lngMax, latMax], que es como lo pide Copernicus", () => {
    expect(recuadro(pol)).toEqual([-99.18, 18.688, -99.178, 18.69]);
  });

  it("con margen, crece eso por cada lado", () => {
    const r = recuadro(pol, 0.01);
    expect(r[0]).toBeCloseTo(-99.19, 10);
    expect(r[1]).toBeCloseTo(18.678, 10);
    expect(r[2]).toBeCloseTo(-99.168, 10);
    expect(r[3]).toBeCloseTo(18.7, 10);
  });

  it("el centro es el promedio de las esquinas", () => {
    const c = centroDe(pol);
    expect(c.lat).toBeCloseTo(18.689, 10);
    expect(c.lng).toBeCloseTo(-99.179, 10);
  });
});

describe("claveDePoligono: lo medido es de UN contorno", () => {
  const pol: Punto[] = [
    { lat: 18.69, lng: -99.18 }, { lat: 18.69, lng: -99.178 }, { lat: 18.688, lng: -99.178 }, { lat: 18.688, lng: -99.18 },
  ];

  it("es el SHA-1 de las esquinas a 5 decimales, recortado a 16 letras (cabe en el CHAR(16) de la tabla)", () => {
    const texto = "18.69000,-99.18000;18.69000,-99.17800;18.68800,-99.17800;18.68800,-99.18000";
    expect(claveDePoligono(pol)).toBe(createHash("sha1").update(texto).digest("hex").slice(0, 16));
    expect(claveDePoligono(pol)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("es estable: el mismo contorno da la misma clave, aunque venga con ruido de punto flotante o como texto", () => {
    const clave = claveDePoligono(pol);
    expect(claveDePoligono(pol.map((v) => ({ ...v })))).toBe(clave);
    expect(claveDePoligono(pol.map((v) => ({ lat: v.lat + 1e-7, lng: v.lng - 1e-7 })))).toBe(clave);
    expect(claveDePoligono(pol.map((v) => ({ lat: String(v.lat), lng: String(v.lng) })) as unknown as Punto[])).toBe(clave);
  });

  it("cambia si cambia el contorno: una esquina que se mueve, aunque sea un metro, o una esquina de más", () => {
    const clave = claveDePoligono(pol);
    const movida11m = pol.map((v, i) => (i === 2 ? { lat: v.lat - 0.0001, lng: v.lng } : v));
    const movida1m = pol.map((v, i) => (i === 2 ? { lat: v.lat - 0.00001, lng: v.lng } : v));
    const conOtraEsquina = [...pol, { lat: 18.689, lng: -99.181 }];
    expect(claveDePoligono(movida11m)).not.toBe(clave);
    expect(claveDePoligono(movida1m)).not.toBe(clave);
    expect(claveDePoligono(conOtraEsquina)).not.toBe(clave);
    expect(new Set([clave, claveDePoligono(movida11m), claveDePoligono(movida1m), claveDePoligono(conOtraEsquina)]).size).toBe(4);
  });
});

describe("puntosDeAnillo: del anillo GeoJSON a la lista de esquinas", () => {
  it("quita el punto de cierre (el primero repetido al final) y voltea [lng, lat] a { lat, lng }", () => {
    const anillo = [[-99.2, 18.7], [-99.19, 18.7], [-99.19, 18.69], [-99.2, 18.7]];
    expect(puntosDeAnillo(anillo)).toEqual([
      { lat: 18.7, lng: -99.2 },
      { lat: 18.7, lng: -99.19 },
      { lat: 18.69, lng: -99.19 },
    ]);
  });

  it("si el anillo viene abierto no le quita nada", () => {
    const anillo = [[-99.2, 18.7], [-99.19, 18.7], [-99.19, 18.69]];
    expect(puntosDeAnillo(anillo)).toHaveLength(3);
  });

  it("solo quita el cierre: un punto repetido a media vuelta se queda", () => {
    const anillo = [[-99.2, 18.7], [-99.19, 18.7], [-99.19, 18.7], [-99.19, 18.69], [-99.2, 18.7]];
    expect(puntosDeAnillo(anillo)).toHaveLength(4);
  });

  it("el anillo cerrado y el abierto dan la misma clave de polígono", () => {
    const abierto = [[-99.2, 18.7], [-99.19, 18.7], [-99.19, 18.69]];
    expect(claveDePoligono(puntosDeAnillo([...abierto, abierto[0]]))).toBe(claveDePoligono(puntosDeAnillo(abierto)));
  });

  it("no altera el anillo que recibe", () => {
    const anillo = [[-99.2, 18.7], [-99.19, 18.7], [-99.19, 18.69], [-99.2, 18.7]];
    const copia = structuredClone(anillo);
    puntosDeAnillo(anillo);
    expect(anillo).toEqual(copia);
  });

  it("sin anillo no hay puntos", () => {
    expect(puntosDeAnillo(null)).toEqual([]);
    expect(puntosDeAnillo(undefined)).toEqual([]);
    expect(puntosDeAnillo([])).toEqual([]);
  });

  it("se salta lo que no es un punto y no hace caso de la altura", () => {
    const sucio = [[-99.2, 18.7, 1200], "x", [NaN, 18.7], [-99.19], [], [-99.19, 18.69, 1200]] as unknown as number[][];
    expect(puntosDeAnillo(sucio)).toEqual([
      { lat: 18.7, lng: -99.2 },
      { lat: 18.69, lng: -99.19 },
    ]);
  });

  // DEFECTO del módulo (termico.ts, puntosDeAnillo, el filtro de las líneas 530 a 532):
  // decide si un punto es válido con Number.isFinite(Number(p[0])), y Number(null) y
  // Number("") valen 0. Un punto [null, null] o ["", ""] no se descarta: se convierte en
  // la esquina (lat 0, lng 0), en el golfo de Guinea, y el recuadro de la parcela cruzaría
  // medio planeta. Hoy no llega a pasar en producción porque el único que la llama
  // (aguaParcela.parcelasDeCampoAbierto) le pasa un anillo que ya validó
  // shared/poligonos.leerPoligono, que sí rechaza los null. Se deja la prueba para cuando
  // se corrija el filtro (por ejemplo, exigiendo typeof "number" o descartando null y "").
  it("un punto con las coordenadas en null o vacías se descarta, no se va a (0, 0)", () => {
    const buenos = [
      { lat: 18.7, lng: -99.2 },
      { lat: 18.69, lng: -99.19 },
    ];
    expect(puntosDeAnillo([[-99.2, 18.7], [null, null], [-99.19, 18.69]] as unknown as number[][])).toEqual(buenos);
    expect(puntosDeAnillo([[-99.2, 18.7], ["", ""], [-99.19, 18.69]] as unknown as number[][])).toEqual(buenos);
  });
});

describe("diasEntre: días de calendario entre dos fechas", () => {
  it("del 12 al 14 de octubre van 2; el mismo día, 0; al revés, negativo", () => {
    expect(diasEntre("2026-10-12", "2026-10-14")).toBe(2);
    expect(diasEntre("2026-10-14", "2026-10-14")).toBe(0);
    expect(diasEntre("2026-10-14", "2026-10-12")).toBe(-2);
  });

  it("cruza bien el fin de mes, el de año y el 29 de febrero", () => {
    expect(diasEntre("2026-09-28", "2026-10-04")).toBe(6);
    expect(diasEntre("2025-12-31", "2026-01-01")).toBe(1);
    expect(diasEntre("2026-02-28", "2026-03-01")).toBe(1);
    expect(diasEntre("2024-02-28", "2024-03-01")).toBe(2);
  });

  it("no le afecta el cambio de horario: cuenta días de calendario, no horas", () => {
    // Estados Unidos adelanta el reloj el 8 de marzo de 2026 y lo atrasa el 1 de noviembre
    expect(diasEntre("2026-03-07", "2026-03-09")).toBe(2);
    expect(diasEntre("2026-10-31", "2026-11-02")).toBe(2);
  });

  it("de una fecha con hora solo toma el día", () => {
    expect(diasEntre("2026-04-04T23:00:00", "2026-04-06T01:00:00")).toBe(2);
  });
});

// ============================================================
// LA PASADA COMPLETA
// ============================================================

describe("la pasada completa: del PNG de Copernicus a la fracción de cada parcela", () => {
  /** Dos parcelas de 7.8 ha de la misma zona, en diagonal: una al noroeste y otra al sureste */
  const NORTE = rectangulo(260, 300, 18.6957, -99.1843);
  const SUR = rectangulo(260, 300, 18.69, -99.179);
  const zona = zonaDe(centroDe(NORTE));

  // La ventana ancha, a 100 m: la mitad poniente es huerta regada (295 K de
  // brillo, NDVI 0.75) y la oriente barbecho seco (320 K, NDVI 0.10), con una
  // franja de nubes en los 20 renglones del norte
  const gAnclas = rejillaDeAnclas(zona);
  const ventana = pngTermico(gAnclas.ancho, gAnclas.alto, (c, r) => (r < 20 ? TAPADO : c < gAnclas.ancho / 2 ? px(295, 0.75) : px(320, 0.1)));
  const anclas = anclasDeEscena(decodificar(leerPNG(ventana)));

  // La imagen fina, a 30 m: la parcela del norte está como el ancla fría, la del
  // sur a medio camino y todo lo demás como el ancla caliente
  const gFina = rejillaAnclada(zona, recuadro([...NORTE, ...SUR]), RES_PARCELA_M);
  const pintar = (nubeAlSur: boolean) =>
    pngTermico(gFina.ancho, gFina.alto, (c, r) => {
      const p = centroDePixel(gFina, r * gFina.ancho + c);
      if (nubeAlSur && p.lat < 18.6915) return TAPADO;
      if (enRectangulo(p, NORTE)) return px(295, 0.75);
      if (enRectangulo(p, SUR)) return px(307.5, 0.4);
      return px(320, 0.1);
    });
  const pixNorte = pixelesDeParcela(NORTE, gFina);
  const pixSur = pixelesDeParcela(SUR, gFina);

  /** La fracción que debe salir de un pixel px(bt, ndvi) con estas anclas */
  const fraccionEsperada = (bt: number, ndvi: number) => {
    if (!anclas.ok) throw new Error("la escena de prueba debía dar anclas");
    return Number(Math.max(0, Math.min(1.05, (anclas.th - tsEsperada(bt, ndvi)) / (anclas.th - anclas.tc))).toFixed(3));
  };

  it("las dos parcelas son de la misma zona y se les puede quitar la orilla de 60 m", () => {
    expect(zonaDe(centroDe(SUR)).clave).toBe(zona.clave);
    expect(pixNorte.margenM).toBe(60);
    expect(pixSur.margenM).toBe(60);
    // Ningún pixel es de las dos
    expect(pixNorte.indices.filter((i) => pixSur.indices.includes(i))).toEqual([]);
  });

  it("las anclas salen de la ventana ancha: la huerta regada es la fría y el barbecho la caliente", () => {
    expect(anclas).toEqual({
      ok: true,
      tc: Number(tsEsperada(295, 0.75).toFixed(2)),
      th: Number(tsEsperada(320, 0.1).toFixed(2)),
      despejado: 0.87, // 135 de 155 renglones
      verdes: 135 * 106,
      secos: 135 * 105,
    });
    // En cifras, las que da el motor de origen con esos mismos bytes: 295.93 K y 322.70 K
    expect(anclas).toMatchObject({ tc: 295.93, th: 322.7 });
  });

  it("cada parcela lee SUS pixeles: el norte del PNG es el norte del mapa", () => {
    if (!anclas.ok) throw new Error("la escena de prueba debía dar anclas");
    const img = decodificar(leerPNG(pintar(false)));
    expect(img.ancho).toBe(gFina.ancho);
    expect(img.alto).toBe(gFina.alto);

    // La del norte está como el ancla fría: usa toda la ET0
    const norte = fraccionDePasada(anclas, img, pixNorte);
    expect(norte).toEqual({ ok: true, etf: fraccionEsperada(295, 0.75), ts: Number(tsEsperada(295, 0.75).toFixed(2)), pixeles: pixNorte.indices.length });
    expect(norte).toMatchObject({ etf: 1 });

    // La del sur, a medio camino entre las anclas: usa cerca de la mitad
    // (0.484 es también lo que da el motor de origen con estas anclas y estos bytes)
    const sur = fraccionDePasada(anclas, img, pixSur);
    expect(sur).toEqual({ ok: true, etf: fraccionEsperada(307.5, 0.4), ts: Number(tsEsperada(307.5, 0.4).toFixed(2)), pixeles: pixSur.indices.length });
    expect(sur).toMatchObject({ etf: 0.484 });
  });

  it("con una nube sobre la parcela del sur, esa no se mide y la del norte sale igual", () => {
    if (!anclas.ok) throw new Error("la escena de prueba debía dar anclas");
    const img = decodificar(leerPNG(pintar(true)));
    expect(fraccionDePasada(anclas, img, pixSur)).toEqual({ ok: false, motivo: "parcela_nublada" });
    expect(fraccionDePasada(anclas, img, pixNorte)).toMatchObject({ ok: true, etf: 1, pixeles: pixNorte.indices.length });
  });
});
