/**
 * El agua en palabras: lo que se le manda a la IA y la revisión de lo que
 * contesta.
 *
 * El código mide y juzga; la IA solo redacta. Por eso aquí se cuida que el
 * texto que le llega no le deje sacar sus propias cuentas:
 *  1. Con medición vigente lleva la cifra, su unidad, su fecha, contra qué se
 *     compara y el veredicto ya hecho.
 *  2. Lo que no se puede juzgar va SIN el porcentaje que tienta: con él a la
 *     vista el modelo escribía "es muy baja, 30 % de la ETc" justo cuando la
 *     tarjeta dice que no se compara.
 *  3. Un dato que falta se declara con su motivo; nunca se manda un cero, que
 *     se lee como sequía extrema.
 *  4. Después de la respuesta, toda cifra en mm/día que escriba el modelo
 *     tiene que estar entre las que se le mandaron.
 *
 * Los casos no se arman a mano: salen de aguaDeParcela (el mismo cálculo del
 * tablero), para probar los textos con objetos que el sistema sí produce.
 */
import { describe, it, expect } from "vitest";
import { aguaDeParcela, type AguaDeParcela, type EtReal, type MotivoSinEtReal } from "./aguaCalculo";
import type { DiaDeClima } from "./et0Referencia";
import type { PasadaMedida } from "./termico";
import {
  CONFIANZA_EN_PALABRAS,
  MOTIVO_SIN_ET_REAL,
  NOTA_DE_PASADA_VIEJA,
  REGLA_DE_AGUA_PARA_IA,
  SIN_JUICIO_EN_PALABRAS,
  describirAguaParaIA,
  notaDeRevisionDeAgua,
  renglonDeAguaParaIA,
  revisarCifrasDeAgua,
} from "./aguaTexto";

const HOY = "2026-05-20";
/** El clima medido llega con retraso: la semana va del 12 al 18 de mayo */
const ANTIER = "2026-05-18";

const mas = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T00:00:00Z") + dias * 86400000).toISOString().slice(0, 10);
const hace = (dias: number) => mas(HOY, -dias);

/** Los 7 días de la semana, con la ET0 y la lluvia de cada uno (null = hueco) */
const semana = (et0: (number | null)[], lluvias: (number | null)[]): DiaDeClima[] =>
  Array.from({ length: 7 }, (_, i) => ({ date: mas(ANTIER, i - 6), tempMax: 31, tempMin: 15, precip: lluvias[i], et0: et0[i] }));

const SECA = [0, 0, 0, 0, 0, 0, 0];
const nublada = (dias: number, motivo = "nublada"): PasadaMedida => ({ fecha: hace(dias), ok: false, etf: null, motivo });

interface Caso {
  /** ET0 de cada día de la semana, mm */
  et0: number;
  /** Lluvia de cada uno de los 7 días, mm (null = hueco) */
  lluvias: (number | null)[];
  /** NDVI de la última imagen de Sentinel-2; null si no hay ninguna */
  ndvi: number | null;
  diasNdvi: number;
  /** Fracción de la ET0 que midió Landsat en la última pasada */
  etf: number;
  diasPasada: number;
  /** La orilla que se pudo quitar: 60 alta, 45 media, 30 o 0 baja */
  margenM: number | null;
  ultimoRiego: string | null;
  /** Para los casos sin medición: lo que haya en lugar de la pasada buena */
  pasadas?: PasadaMedida[];
  chica?: boolean;
  sinServicio?: boolean;
  clima?: DiaDeClima[];
}

/**
 * El agua de una parcela. Por omisión, una huerta de copa cerrada que gasta
 * poco:
 *     ET0 4.94 mm/día · Kc 0.90 (NDVI 0.80) → ETc 4.45 mm/día
 *     ETf 0.50 → ET real 2.47 mm/día, el 56 % de la demanda: 'bajo'
 * medida hace 4 días con confianza alta, sin lluvia y regada hace 6 días.
 */
function agua(p: Partial<Caso> = {}): AguaDeParcela {
  const c: Caso = { et0: 4.94, lluvias: SECA, ndvi: 0.8, diasNdvi: 3, etf: 0.5, diasPasada: 4, margenM: 60, ultimoRiego: "2026-05-14", ...p };
  return aguaDeParcela({
    hoy: HOY,
    clima: c.clima ?? semana(Array(7).fill(c.et0), c.lluvias),
    termico: {
      pasadas: c.pasadas ?? [{ fecha: hace(c.diasPasada), ok: true, etf: c.etf }],
      margenM: c.margenM,
      chica: !!c.chica,
      sinServicio: !!c.sinServicio,
    },
    ndvi: c.ndvi == null ? [] : [{ fecha: hace(c.diasNdvi), ndvi: c.ndvi, despejadoPct: 100 }],
    podas: [],
    ultimoRiego: c.ultimoRiego,
  });
}

// ── Con medición y con veredicto ──
const BAJO = agua();
/** 0.85 × 4.94 = 4.20 mm/día: el 94 % de 4.45 */
const ACORDE = agua({ etf: 0.85 });
/** Copa a medio cubrir (NDVI 0.45 → Kc 0.59 → ETc 2.91) y 0.80 × 4.94 = 3.95 mm/día: el 136 % */
const ALTO = agua({ ndvi: 0.45, etf: 0.8 });

// ── Con cifra, pero sin veredicto ──
const CONFIANZA_BAJA = agua({ margenM: 30 });
const SIN_ORILLA = agua({ margenM: 0 });
const PASADA_VIEJA = agua({ diasPasada: 17 });
const DEMANDA_DE_TABLA = agua({ ndvi: null });
const IMAGEN_VIEJA = agua({ diasNdvi: 40 });
/** Solo 4 días con ET0: hay ET real, pero no balance ni demanda que comparar */
const POCOS_DIAS = agua({ clima: semana([null, null, null, 4.94, 4.94, 4.94, 4.94], SECA) });

// ── Sin medición, uno por motivo ──
const SIN_MEDICION: Record<MotivoSinEtReal, AguaDeParcela> = {
  pendiente: agua({ pasadas: [] }),
  sin_servicio: agua({ pasadas: [], sinServicio: true }),
  parcela_chica: agua({ chica: true }),
  sin_pasadas_despejadas: agua({ pasadas: [nublada(4), nublada(12, "parcela_nublada")] }),
  solo_pasadas_viejas: agua({ diasPasada: 40 }),
  sin_anclas: agua({ pasadas: [nublada(4, "sin_contraste"), nublada(12, "sin_suelo_seco"), nublada(20)] }),
  sin_et0: agua({ clima: [] }),
};
const PENDIENTE = SIN_MEDICION.pendiente;

// ── El balance de la semana ──
/** Siete días de 4.9 mm: 34.3 mm brutos, ninguno efectivo, contra 31.2 de demanda */
const LLOVIZNA = agua({ lluvias: [4.9, 4.9, 4.9, 4.9, 4.9, 4.9, 4.9] });
/** Un aguacero de 40 mm: 32 efectivos, que cubren los 31.2 */
const AGUACERO = agua({ lluvias: [0, 0, 40, 0, 0, 0, 0] });
/** 22 mm: 17.6 efectivos, el 57 % */
const LLUVIA_A_MEDIAS = agua({ lluvias: [0, 0, 22, 0, 0, 0, 0] });
/** Recién podada (NDVI 0.10 → Kc 0.15 → 5.2 mm en la semana) y 9 mm de lluvia: la cubre sin ser superávit */
const LLUVIA_QUE_ALCANZA = agua({ ndvi: 0.1, lluvias: [0, 0, 9, 0, 0, 0, 0] });
const LLUVIA_CON_HUECOS = agua({ lluvias: [null, null, null, 0, 0, 0, 0] });

/** Todos, para las comprobaciones que deben valer siempre */
const CASOS: Record<string, AguaDeParcela> = {
  "consume menos que la demanda": BAJO,
  "consumo acorde": ACORDE,
  "consume más que la demanda": ALTO,
  "confianza baja": CONFIANZA_BAJA,
  "parcela sin orilla que quitar": SIN_ORILLA,
  "pasada vieja": PASADA_VIEJA,
  "demanda de tabla, sin imagen": DEMANDA_DE_TABLA,
  "demanda de tabla, imagen vieja": IMAGEN_VIEJA,
  "semana con pocos días de clima": POCOS_DIAS,
  "sin orilla medida": agua({ margenM: null }),
  "confianza media": agua({ margenM: 45 }),
  "llovizna con superávit": LLOVIZNA,
  "aguacero que satura": AGUACERO,
  "lluvia que cubre parte": LLUVIA_A_MEDIAS,
  "lluvia que alcanza": LLUVIA_QUE_ALCANZA,
  "lluvia con huecos": LLUVIA_CON_HUECOS,
  "sin riegos en la libreta": agua({ ultimoRiego: null }),
  "ET0 en ceros": agua({ et0: 0 }),
  "sin nada de nada": agua({ clima: [], pasadas: [], ndvi: null, ultimoRiego: null }),
  ...Object.fromEntries(Object.entries(SIN_MEDICION).map(([motivo, a]) => [`sin medición: ${motivo}`, a])),
};

/** La ET real con cifra: falla la prueba si el caso no la trae */
function real(a: AguaDeParcela): Extract<EtReal, { ok: true }> {
  expect(a.real.ok).toBe(true);
  return a.real as Extract<EtReal, { ok: true }>;
}

const renglones = (texto: string) => texto.split("\n");
/** El renglón del bloque que empieza con ese rótulo */
const renglon = (texto: string, inicio: string) => renglones(texto).find((r) => r.startsWith(inicio)) ?? "";

/**
 * Lo que el bloque dice de la ET real: del renglón "- ET REAL" en adelante.
 * (El balance de arriba sí lleva un porcentaje junto a "demanda", pero es el
 * de la lluvia y va siempre.)
 */
const parteDeEtReal = (texto: string) => {
  const r = renglones(texto);
  return r.slice(r.findIndex((x) => x.startsWith("- ET REAL"))).join("\n");
};

/**
 * Un porcentaje a menos de 80 caracteres de la palabra "demanda" en el mismo
 * renglón. No cuenta el "% de la ET0": ese es la fracción medida, no un juicio.
 */
const PCT = String.raw`\d+(?:[.,]\d+)?\s*%(?!\s*de la ET0)`;
const PORCENTAJE_CERCA_DE_DEMANDA = new RegExp(`${PCT}[^\\n]{0,80}demanda|demanda[^\\n]{0,80}?${PCT}`, "i");

/** "0 mm/día", "0.0 mm/día", "0,00 mm por día"…: un cero suelto en mm/día */
const CERO_MM_DIA = /(?<![\d.,])0+(?:[.,]0+)?\s*mm\s*(?:\/|por\s+)\s*d[ií]a/i;

// ============================================================
// EL BLOQUE DE UNA PARCELA
// ============================================================

describe("describirAguaParaIA: con medición vigente", () => {
  it("encabeza con la fecha del cálculo y con que solo aplica a campo abierto", () => {
    expect(renglones(describirAguaParaIA(BAJO))[0]).toBe(
      "AGUA Y EVAPOTRANSPIRACIÓN (calculado por el sistema al 2026-05-20; solo aplica a campo abierto):",
    );
  });

  it("consume MENOS: la cifra, su fecha, el porcentaje, el corte y qué hacer con eso", () => {
    const t = describirAguaParaIA(BAJO);
    expect(real(BAJO).lectura).toBe("bajo");
    expect(t).toContain("la parcela evapotranspiró ≈2.47 mm/día: usa el 50 % de la ET0 (4.94 mm/día)");
    expect(t).toContain("Mediana de 1 pasada(s) despejada(s) de los últimos 32 días; la última, del 2026-05-16 (hace 4 días).");
    expect(t).toContain("- Contra la demanda (ETc 4.45 mm/día): 56 %. Está gastando MENOS agua de la que pediría bien regada (menos de 70 %).");
    // Es una diferencia medida, a confirmar en campo; no una sentencia
    expect(t).toContain("pide confirmarla con la humedad a 30 cm");
    expect(t).toContain("No lo llames sequía ni digas que el riego es insuficiente.");
  });

  it("consumo ACORDE: la cifra con sus 2 decimales, el porcentaje y los dos cortes", () => {
    const t = describirAguaParaIA(ACORDE);
    expect(real(ACORDE).lectura).toBe("acorde");
    // 4.2 se escribe 4.20: siempre dos decimales
    expect(t).toContain("la parcela evapotranspiró ≈4.20 mm/día: usa el 85 % de la ET0 (4.94 mm/día)");
    expect(t).toContain("la última, del 2026-05-16 (hace 4 días)");
    expect(t).toContain("- Contra la demanda (ETc 4.45 mm/día): 94 %. El consumo real va acorde con la demanda (entre 70 % y 120 %).");
  });

  it("consume MÁS: la cifra, el porcentaje, el corte y que no es un problema por sí mismo", () => {
    const t = describirAguaParaIA(ALTO);
    expect(real(ALTO).lectura).toBe("alto");
    expect(t).toContain("la parcela evapotranspiró ≈3.95 mm/día: usa el 80 % de la ET0 (4.94 mm/día)");
    expect(t).toContain("la última, del 2026-05-16 (hace 4 días)");
    expect(t).toContain("- Contra la demanda (ETc 2.91 mm/día): 136 %. Está evapotranspirando MÁS que la demanda calculada (más de 120 %)");
    expect(t).toContain("No es un problema por sí mismo.");
  });

  it("la ET0 va con la semana de la que salió y cuántos días traían dato", () => {
    expect(describirAguaParaIA(BAJO)).toContain(
      "- Lo que pide el clima (ET0 de referencia): 4.94 mm/día, media del 2026-05-12 al 2026-05-18 (7 días con dato).",
    );
  });

  it("la demanda dice de dónde salió su Kc: el NDVI, la fecha de la imagen y hace cuánto", () => {
    expect(describirAguaParaIA(BAJO)).toContain(
      "- Demanda de la higuera (ETc = ET0 × Kc 0.90): 4.45 mm/día. El Kc sale del follaje que el satélite ve hoy (NDVI 0.80, imagen del 2026-05-17, hace 3 días).",
    );
  });

  it("la confianza va en palabras, por el tamaño de la parcela", () => {
    expect(describirAguaParaIA(BAJO)).toContain(`- Confianza ${CONFIANZA_EN_PALABRAS.alta}.`);
    expect(describirAguaParaIA(CASOS["confianza media"])).toContain(`- Confianza ${CONFIANZA_EN_PALABRAS.media}.`);
    // Sin orilla medida no se inventa una confianza
    expect(describirAguaParaIA(CASOS["sin orilla medida"])).not.toContain("- Confianza");
  });

  it("dice cómo citarla: estimada por satélite térmico, con su fecha, y que no es diaria", () => {
    expect(describirAguaParaIA(BAJO)).toContain('- Cítala como "ET real estimada por satélite térmico", con su fecha. Es de las pasadas despejadas, no diaria.');
  });

  it("deja claro que la ET real no es la demanda", () => {
    expect(renglon(describirAguaParaIA(BAJO), "- ET REAL")).toContain("NO es la demanda");
  });
});

describe("describirAguaParaIA: con cifra pero sin veredicto, va SIN el porcentaje", () => {
  it("(control) cuando sí se juzga, el porcentaje contra la demanda está en el texto", () => {
    for (const a of [BAJO, ACORDE, ALTO]) {
      const t = describirAguaParaIA(a);
      expect(parteDeEtReal(t)).toMatch(PORCENTAJE_CERCA_DE_DEMANDA);
      expect(t).toContain(`${real(a).pctDemanda} %`);
    }
  });

  it.each([
    ["con confianza baja (orilla de 30 m)", CONFIANZA_BAJA, "confianza_baja"],
    ["sin orilla que quitar (margen 0)", SIN_ORILLA, "confianza_baja"],
    ["con la última pasada de hace 17 días", PASADA_VIEJA, "pasada_vieja"],
    ["con la demanda de tabla", DEMANDA_DE_TABLA, "demanda_sin_imagen"],
  ] as const)("%s: el texto NO lleva el porcentaje y dice que NO se compara", (_nombre, a, porque) => {
    const e = real(a);
    // El cálculo sí tiene el número (56 %); lo que no hay es veredicto
    expect(e.pctDemanda).toBe(56);
    expect(e.lectura).toBeNull();
    expect(e.sinJuicioPor).toBe(porque);

    const t = describirAguaParaIA(a);
    // La cifra medida sigue ahí
    expect(t).toContain("la parcela evapotranspiró ≈2.47 mm/día");
    // Y la orden de no compararla, con su porqué
    expect(t).toContain(`- NO se compara con la demanda del cultivo: ${SIN_JUICIO_EN_PALABRAS[porque]}.`);
    expect(t).toContain("No calcules ni cites un porcentaje contra la ETc, y no digas si es mucha o poca agua.");
    // Pero el porcentaje no: ni el número, ni el renglón, ni otro cerca de "demanda"
    expect(t).not.toMatch(/\b56\s*%/);
    expect(t).not.toContain("Contra la demanda");
    expect(parteDeEtReal(t)).not.toMatch(PORCENTAJE_CERCA_DE_DEMANDA);
    // Ni un veredicto colado
    expect(t).not.toContain("MENOS agua de la que pediría");
    expect(t).not.toContain("acorde con la demanda");
  });

  it("con pocos días de clima tampoco se compara, y ahí ni el cálculo tiene porcentaje", () => {
    const e = real(POCOS_DIAS);
    expect(e.pctDemanda).toBeNull();
    const t = describirAguaParaIA(POCOS_DIAS);
    expect(t).toContain(`- NO se compara con la demanda del cultivo: ${SIN_JUICIO_EN_PALABRAS.sin_demanda}.`);
    expect(parteDeEtReal(t)).not.toMatch(PORCENTAJE_CERCA_DE_DEMANDA);
  });

  it("con confianza baja, además, pide no sacar conclusiones de la cifra", () => {
    const t = describirAguaParaIA(CONFIANZA_BAJA);
    expect(t).toContain(`- Confianza ${CONFIANZA_EN_PALABRAS.baja}.`);
    expect(t).toContain("Con confianza baja no saques conclusiones de esta cifra: solo menciónala como aproximada.");
    // Con confianza alta esa advertencia no va
    expect(describirAguaParaIA(BAJO)).not.toContain("no saques conclusiones");
  });

  it("con la pasada vieja, lo dice junto a la fecha", () => {
    expect(describirAguaParaIA(PASADA_VIEJA)).toContain("la última, del 2026-05-03 (hace 17 días: ya es vieja, dilo).");
    expect(describirAguaParaIA(BAJO)).not.toContain("ya es vieja");
  });

  it("la nota de la tarjeta para la pasada vieja lleva los 16 días del corte", () => {
    expect(NOTA_DE_PASADA_VIEJA).toContain("más de 16 días");
    expect(NOTA_DE_PASADA_VIEJA).toContain("no se compara con la demanda");
  });
});

describe("describirAguaParaIA: sin medición", () => {
  const motivos = Object.keys(SIN_MEDICION) as MotivoSinEtReal[];

  it("hay un texto para cada motivo, y cada caso cae en el suyo", () => {
    expect(Object.keys(MOTIVO_SIN_ET_REAL).sort()).toEqual([...motivos].sort());
    for (const motivo of motivos) expect(SIN_MEDICION[motivo].real).toEqual({ ok: false, motivo });
  });

  it.each(motivos)("%s: dice 'sin medición' con su motivo y la orden de no hablar de ET real", (motivo) => {
    const t = describirAguaParaIA(SIN_MEDICION[motivo]);
    expect(t).toContain(
      `- ET REAL: sin medición (${MOTIVO_SIN_ET_REAL[motivo]}). Si lo mencionas, di solo que no hay medición y por qué; no des ninguna cifra de ET real ni de consumo real de esta parcela, y no concluyas estrés hídrico con el satélite.`,
    );
    // Ni cifra medida, ni comparación, ni confianza
    expect(t).not.toContain("evapotranspiró");
    expect(t).not.toContain("≈");
    expect(t).not.toContain("Contra la demanda");
    expect(t).not.toContain("- Confianza");
    expect(t).not.toContain("Cítala como");
  });

  it.each(motivos)("%s: NUNCA manda un cero por el dato que falta", (motivo) => {
    const t = describirAguaParaIA(SIN_MEDICION[motivo]);
    expect(t).not.toContain("0.00 mm/día");
    expect(t).not.toContain("0 mm/día");
    expect(t).not.toMatch(CERO_MM_DIA);
    expect(renglonDeAguaParaIA("La Loma", SIN_MEDICION[motivo])).not.toMatch(CERO_MM_DIA);
  });

  it("sin medición, la demanda y el balance del clima sí van", () => {
    const t = describirAguaParaIA(PENDIENTE);
    expect(t).toContain("4.94 mm/día");
    expect(t).toContain("4.45 mm/día");
    expect(t).toContain("- Balance de la semana");
  });

  it("sin clima tampoco hay demanda: lo dice y pide no estimarla; no queda ni una cifra en mm/día", () => {
    const t = describirAguaParaIA(SIN_MEDICION.sin_et0);
    expect(t).toContain("- Demanda del cultivo: no se calculó (falta el clima de la semana). No estimes la ET0 ni la ETc por tu cuenta.");
    expect(t).not.toContain("mm/día");
    expect(t).not.toContain("Balance de la semana");
  });

  it("una ET0 en ceros es un dato roto: no se manda como demanda de cero", () => {
    const t = describirAguaParaIA(CASOS["ET0 en ceros"]);
    expect(t).toContain("- Demanda del cultivo: no se calculó");
    expect(t).not.toMatch(CERO_MM_DIA);
  });

  it("sin nada de nada, el bloque sigue saliendo y explica cada hueco", () => {
    const t = describirAguaParaIA(CASOS["sin nada de nada"]);
    expect(renglones(t)).toEqual([
      "AGUA Y EVAPOTRANSPIRACIÓN (calculado por el sistema al 2026-05-20; solo aplica a campo abierto):",
      "- Demanda del cultivo: no se calculó (falta el clima de la semana). No estimes la ET0 ni la ETc por tu cuenta.",
      `- ET REAL: sin medición (${MOTIVO_SIN_ET_REAL.pendiente}). Si lo mencionas, di solo que no hay medición y por qué; no des ninguna cifra de ET real ni de consumo real de esta parcela, y no concluyas estrés hídrico con el satélite.`,
      "- La libreta no tiene riegos registrados en esta parcela: no supongas que se riega ni que no.",
    ]);
  });
});

describe("describirAguaParaIA: la demanda de tabla", () => {
  it.each([
    ["sin ninguna imagen", DEMANDA_DE_TABLA],
    ["con la última imagen de hace 40 días", IMAGEN_VIEJA],
  ])("%s: dice que es la demanda MÁXIMA y que no se use para juzgar", (_nombre, a) => {
    const t = describirAguaParaIA(a);
    expect(t).toContain("- Demanda MÁXIMA de la higuera (ETc = ET0 × Kc 0.90, el Kc pleno): 4.45 mm/día.");
    expect(t).toContain("No hay imagen reciente del follaje, así que NO es la demanda de hoy");
    expect(t).toContain("No la uses para juzgar el consumo.");
    // No presume de un follaje que no vio
    expect(t).not.toContain("El Kc sale del follaje que el satélite ve hoy");
    expect(t).not.toContain("NDVI");
    // Y la ET real se queda sin comparar por eso mismo
    expect(t).toContain(`- NO se compara con la demanda del cultivo: ${SIN_JUICIO_EN_PALABRAS.demanda_sin_imagen}.`);
  });
});

describe("describirAguaParaIA: el balance de la semana", () => {
  const balance = (a: AguaDeParcela) => renglon(describirAguaParaIA(a), "- Balance de la semana");

  it("una ventana, una unidad: mm de 7 días con sus fechas, nunca mm/día", () => {
    const r = balance(BAJO);
    expect(r).toContain("- Balance de la semana (mm de 7 días, del 2026-05-12 al 2026-05-18): lluvia 0.0 mm, lluvia efectiva 0.0 mm contra una demanda de 31.2 mm (la lluvia efectiva cubrió el 0 %).");
    for (const a of Object.values(CASOS)) expect(balance(a)).not.toContain("mm/día");
  });

  it("siempre avisa que el balance no sabe del riego", () => {
    for (const a of [BAJO, LLOVIZNA, AGUACERO, LLUVIA_A_MEDIAS, LLUVIA_QUE_ALCANZA]) {
      expect(balance(a).endsWith("Este balance NO incluye el riego aplicado.")).toBe(true);
    }
  });

  it("sin lluvia: cubrió menos de la mitad, sin hablar de sequía", () => {
    const r = balance(BAJO);
    expect(r).toContain("La lluvia cubrió menos de la mitad de la demanda de la semana: el resto tuvo que salir del riego o de la reserva del suelo.");
    expect(r).not.toContain("SUPERÁVIT");
  });

  it("lluvia a medias: cubrió parte", () => {
    const r = balance(LLUVIA_A_MEDIAS);
    expect(r).toContain("lluvia 22.0 mm, lluvia efectiva 17.6 mm contra una demanda de 31.2 mm (la lluvia efectiva cubrió el 57 %).");
    expect(r).toContain("La lluvia cubrió parte de la demanda de la semana.");
  });

  it("lluvia que alcanza sin ser superávit: cubrió la demanda", () => {
    const r = balance(LLUVIA_QUE_ALCANZA);
    expect(r).toContain("La lluvia cubrió la demanda de la semana.");
    expect(r).not.toContain("SUPERÁVIT");
  });

  it("SUPERÁVIT con llovizna: lo dice con la cifra bruta y prohíbe hablar de déficit, pero no de suelo saturado", () => {
    const r = balance(LLOVIZNA);
    expect(r).toContain("lluvia 34.3 mm, lluvia efectiva 0.0 mm contra una demanda de 31.2 mm (la lluvia efectiva cubrió el 0 %).");
    expect(r).toContain("SUPERÁVIT DE LLUVIA: la lluvia bruta pasó la demanda de la semana. No hables de déficit ni de sequía esta semana.");
    expect(r).not.toContain("saturado");
    // Y no se contradice diciendo, además, que cubrió menos de la mitad
    expect(r).not.toContain("menos de la mitad");
  });

  it("SATURADO con un aguacero: superávit y el suelo pudo quedar saturado", () => {
    const r = balance(AGUACERO);
    expect(r).toContain("lluvia 40.0 mm, lluvia efectiva 32.0 mm contra una demanda de 31.2 mm (la lluvia efectiva cubrió el 103 %).");
    expect(r).toContain("SUPERÁVIT DE LLUVIA: llovió más de lo que pidió el cultivo y el suelo pudo quedar saturado. No hables de déficit ni de sequía esta semana.");
  });

  it("con huecos en la lluvia no hay balance: un día sin dato no es un día sin lluvia", () => {
    const r = balance(LLUVIA_CON_HUECOS);
    expect(r).toBe("- Balance de la semana: no se calculó (faltan los datos de lluvia de varios días). No lo estimes ni digas que no llovió.");
  });

  it("con menos de 5 días de clima dice que no se calculó y pide no estimarlo", () => {
    expect(balance(POCOS_DIAS)).toBe("- Balance de la semana: no se calculó (el clima trae menos de 5 días con dato). No lo estimes.");
  });
});

describe("describirAguaParaIA: el riego que sí se sabe", () => {
  it("con riego en la libreta: la fecha, hace cuántos días, y que no se sabe cuánta agua fue", () => {
    const t = describirAguaParaIA(BAJO);
    expect(renglones(t).at(-1)).toBe("- Último riego en la libreta: 2026-05-14 (hace 6 días). La libreta no registra cuánta agua se aplicó.");
  });

  it("sin riegos en la libreta: lo dice y pide no suponer nada", () => {
    const t = describirAguaParaIA(CASOS["sin riegos en la libreta"]);
    expect(renglones(t).at(-1)).toBe("- La libreta no tiene riegos registrados en esta parcela: no supongas que se riega ni que no.");
    expect(t).not.toContain("Último riego");
  });

  it("el renglón del riego va siempre, haya o no medición", () => {
    for (const a of Object.values(CASOS)) {
      expect(renglones(describirAguaParaIA(a)).at(-1)).toMatch(/^- (Último riego en la libreta|La libreta no tiene riegos)/);
    }
  });
});

// ============================================================
// EL RENGLÓN DEL RESUMEN SEMANAL
// ============================================================

describe("renglonDeAguaParaIA: un renglón por parcela para el resumen semanal", () => {
  it("consume MENOS", () => {
    expect(renglonDeAguaParaIA("La Loma", BAJO)).toBe(
      "- La Loma (Landsat del 2026-05-16, hace 4 días): ET real ≈2.47 mm/día contra una demanda de 4.45 mm/día (56 %): gasta MENOS de lo que pediría bien regada (confirmar con humedad a 30 cm).",
    );
  });

  it("consumo ACORDE", () => {
    expect(renglonDeAguaParaIA("La Loma", ACORDE)).toBe(
      "- La Loma (Landsat del 2026-05-16, hace 4 días): ET real ≈4.20 mm/día contra una demanda de 4.45 mm/día (94 %): consumo acorde con la demanda.",
    );
  });

  it("consume MÁS", () => {
    expect(renglonDeAguaParaIA("La Loma", ALTO)).toBe(
      "- La Loma (Landsat del 2026-05-16, hace 4 días): ET real ≈3.95 mm/día contra una demanda de 2.91 mm/día (136 %): gasta más que la demanda calculada (suelo mojado o maleza; no es un problema por sí mismo).",
    );
  });

  it("sin juicio: la cifra y la fracción de la ET0, sin el porcentaje contra la demanda", () => {
    const r = renglonDeAguaParaIA("La Loma", CONFIANZA_BAJA);
    expect(r).toBe(
      "- La Loma (Landsat del 2026-05-16, hace 4 días): ET real ≈2.47 mm/día (50 % de la ET0); NO se compara con la demanda: la parcela es chica o angosta para el pixel térmico.",
    );
    expect(r).not.toMatch(/\b56\s*%/);
    expect(r).not.toMatch(PORCENTAJE_CERCA_DE_DEMANDA);
  });

  it.each([
    ["pasada vieja", PASADA_VIEJA, "pasada_vieja"],
    ["demanda de tabla", DEMANDA_DE_TABLA, "demanda_sin_imagen"],
    ["pocos días de clima", POCOS_DIAS, "sin_demanda"],
  ] as const)("sin juicio por %s: dice por qué y no lleva porcentaje contra la demanda", (_nombre, a, porque) => {
    const r = renglonDeAguaParaIA("La Loma", a);
    expect(r).toContain(`ET real ≈2.47 mm/día (50 % de la ET0); NO se compara con la demanda: ${SIN_JUICIO_EN_PALABRAS[porque]}.`);
    expect(r).not.toMatch(PORCENTAJE_CERCA_DE_DEMANDA);
    expect(r).not.toContain("contra una demanda de");
  });

  it("la pasada vieja se rotula junto a su fecha", () => {
    expect(renglonDeAguaParaIA("La Loma", PASADA_VIEJA)).toContain("(Landsat del 2026-05-03, hace 17 días, ya vieja)");
  });

  it("sin medición: lo dice con su motivo y sin ninguna cifra de agua", () => {
    expect(renglonDeAguaParaIA("La Loma", PENDIENTE)).toBe(
      "- La Loma: sin medición de ET real (todavía no se ha medido ninguna pasada de Landsat sobre esta parcela).",
    );
    for (const [motivo, a] of Object.entries(SIN_MEDICION)) {
      const r = renglonDeAguaParaIA("La Loma", a);
      expect(r).toBe(`- La Loma: sin medición de ET real (${MOTIVO_SIN_ET_REAL[motivo as MotivoSinEtReal]}).`);
      // Los motivos sí traen números (el pixel de 100 m, los 60 días), pero ni milímetros ni porcentajes
      expect(r).not.toContain("mm");
      expect(r).not.toContain("%");
    }
  });

  it("es un solo renglón y empieza con el nombre de la parcela", () => {
    for (const a of Object.values(CASOS)) {
      const r = renglonDeAguaParaIA("El Higueral", a);
      expect(r.startsWith("- El Higueral")).toBe(true);
      expect(r).not.toContain("\n");
    }
  });
});

// ============================================================
// LO QUE DEBE VALER SIEMPRE
// ============================================================

describe("ningún texto sale con un dato roto", () => {
  const ROTO = /\bundefined\b|\bnull\b|\bNaN\b|Infinity|\[object/;

  it.each(Object.entries(CASOS))("%s: sin 'undefined', 'null' ni 'NaN'", (_nombre, a) => {
    const bloque = describirAguaParaIA(a);
    const linea = renglonDeAguaParaIA("La Loma", a);
    expect(bloque).not.toMatch(ROTO);
    expect(linea).not.toMatch(ROTO);
    // Ni renglones vacíos, ni puntos dobles, ni espacios dobles de una pieza que faltó
    for (const r of [...renglones(bloque), linea]) {
      expect(r.trim()).not.toBe("");
      expect(r).not.toContain("..");
      expect(r).not.toContain("  ");
    }
  });

  it.each(Object.entries(CASOS))("%s: toda cifra en mm/día va con 2 decimales", (_nombre, a) => {
    const texto = describirAguaParaIA(a) + "\n" + renglonDeAguaParaIA("La Loma", a);
    const cifras = Array.from(texto.matchAll(/(\d+(?:[.,]\d+)?)\s*mm\/día/g)).map((m) => m[1]);
    for (const c of cifras) expect(c).toMatch(/^\d+\.\d{2}$/);
    // Con clima o con medición hay al menos una
    if (a.demanda.ok || a.real.ok) expect(cifras.length).toBeGreaterThan(0);
  });

  it("la regla general y la nota de corrección tampoco", () => {
    expect(REGLA_DE_AGUA_PARA_IA).not.toMatch(ROTO);
    expect(notaDeRevisionDeAgua(["cita 6.80 mm/día, que no está en los datos de agua enviados"])).not.toMatch(ROTO);
  });
});

describe("REGLA_DE_AGUA_PARA_IA: la regla que acompaña al bloque", () => {
  it("nombra el bloque tal como se llama, para que el modelo lo encuentre", () => {
    const titulo = renglones(describirAguaParaIA(BAJO))[0];
    expect(titulo.startsWith("AGUA Y EVAPOTRANSPIRACIÓN")).toBe(true);
    expect(REGLA_DE_AGUA_PARA_IA).toContain("bloque AGUA Y EVAPOTRANSPIRACIÓN");
  });

  it("pide citar sin recalcular, separa demanda de ET real y prohíbe recetar riego", () => {
    expect(REGLA_DE_AGUA_PARA_IA).toContain("no las recalcules");
    expect(REGLA_DE_AGUA_PARA_IA).toContain("no saques porcentajes que no vengan escritos");
    expect(REGLA_DE_AGUA_PARA_IA).toContain("La ETc es la DEMANDA");
    expect(REGLA_DE_AGUA_PARA_IA).toContain("No des láminas, horas ni litros de riego");
    expect(REGLA_DE_AGUA_PARA_IA).toContain("humedad a 30 cm");
  });
});

// ============================================================
// LA REVISIÓN DE LO QUE ESCRIBIÓ LA IA
// ============================================================

describe("revisarCifrasDeAgua", () => {
  // Lo que se le mandó de BAJO: ET0 4.94, ETc 4.45 y ET real 2.47 mm/día
  const INVENTADA = "cita 6.80 mm/día, que no está en los datos de agua enviados";
  const SIN_MEDIR = "habla de ET real o de consumo real como si hubiera medición, pero ninguna parcela la traía";

  it("acepta las cifras tal cual se mandaron", () => {
    const texto = "La ET real fue de 2.47 mm/día contra una demanda de 4.45 mm/día; el clima pidió 4.94 mm/día.";
    expect(revisarCifrasDeAgua(texto, [BAJO])).toEqual([]);
  });

  it("acepta la misma cifra redondeada a un decimal: 2.47 → '2.5 mm/día'", () => {
    expect(revisarCifrasDeAgua("La ET real ronda los 2.5 mm/día.", [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua("El clima pidió 4.9 mm/día.", [BAJO])).toEqual([]);
  });

  it("y redondeada a entero: 4.94 → '5 mm/día'", () => {
    expect(revisarCifrasDeAgua("El clima pidió unos 5 mm/día.", [BAJO])).toEqual([]);
  });

  it("acepta la coma decimal", () => {
    expect(revisarCifrasDeAgua("La ET real fue de 2,47 mm/día y la demanda de 4,45 mm/día.", [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua("La ET real ronda los 2,5 mm/día.", [BAJO])).toEqual([]);
  });

  it("acepta 'mm por día', sin acento y con la cifra pegada a la unidad", () => {
    expect(revisarCifrasDeAgua("La ET real fue de 2.47 mm por día.", [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua("La ET real fue de 2.47 mm/dia y el clima pidió 4,9 mm por dia.", [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua("La ET real fue de 2.47mm/día.", [BAJO])).toEqual([]);
  });

  it("marca una cifra inventada, con la cifra tal como la escribió", () => {
    expect(revisarCifrasDeAgua("La parcela está gastando 6.80 mm/día.", [BAJO])).toEqual([INVENTADA]);
    expect(revisarCifrasDeAgua("La parcela está gastando 6,8 mm por día.", [BAJO])).toEqual([
      "cita 6,8 mm/día, que no está en los datos de agua enviados",
    ]);
  });

  it("un redondeo que no es el de esa cifra también es inventado", () => {
    // 2.47 se redondea a 2.5 o a 2; nunca a 2.6, a 2.52 ni a 3
    for (const escrito of ["2.6", "2.52", "3"]) {
      expect(revisarCifrasDeAgua(`La ET real fue de ${escrito} mm/día.`, [BAJO])).toEqual([
        `cita ${escrito} mm/día, que no está en los datos de agua enviados`,
      ]);
    }
  });

  it("los milímetros de la semana pasados a 'mm/día' son una cifra inventada", () => {
    // 31.2 mm es la demanda de 7 días: escrita en mm/día es otra cosa
    expect(revisarCifrasDeAgua("La demanda fue de 31.2 mm/día.", [BAJO])).toEqual([
      "cita 31.2 mm/día, que no está en los datos de agua enviados",
    ]);
  });

  it("no repite la misma falta aunque la cifra salga varias veces", () => {
    const texto = "Gasta 6.80 mm/día. Repito: 6.80 mm/día, y otra vez 6.80 mm por día.";
    expect(revisarCifrasDeAgua(texto, [BAJO])).toEqual([INVENTADA]);
  });

  it("cada cifra inventada distinta es una falta", () => {
    expect(revisarCifrasDeAgua("Gasta 6.80 mm/día y debería gastar 9.1 mm/día.", [BAJO])).toEqual([
      INVENTADA,
      "cita 9.1 mm/día, que no está en los datos de agua enviados",
    ]);
  });

  it("valen las cifras de TODAS las parcelas que se mandaron, y solo esas", () => {
    // 3.95 mm/día es la ET real de la otra parcela
    expect(revisarCifrasDeAgua("Una gasta 2.47 mm/día y la otra 3.95 mm/día.", [BAJO, ALTO])).toEqual([]);
    expect(revisarCifrasDeAgua("Una gasta 2.47 mm/día y la otra 3.95 mm/día.", [BAJO])).toEqual([
      "cita 3.95 mm/día, que no está en los datos de agua enviados",
    ]);
  });

  it("marca la mención de 'ET real' cuando ninguna parcela traía medición", () => {
    expect(revisarCifrasDeAgua("La ET real de la parcela va por debajo de lo esperado.", [PENDIENTE])).toEqual([SIN_MEDIR]);
  });

  it("y la de 'consumo real'", () => {
    expect(revisarCifrasDeAgua("El consumo real de agua es bajo.", [PENDIENTE])).toEqual([SIN_MEDIR]);
    expect(revisarCifrasDeAgua("La parcela evapotranspiró de verdad muy poco.", [PENDIENTE])).toEqual([SIN_MEDIR]);
  });

  it("con una parcela medida entre las enviadas, hablar de ET real no es falta", () => {
    expect(revisarCifrasDeAgua("La ET real de La Loma va por debajo de la demanda.", [PENDIENTE, BAJO])).toEqual([]);
  });

  it("de una parcela sin medición sí se pueden citar la ET0 y la demanda que se mandaron", () => {
    expect(revisarCifrasDeAgua("El clima pidió 4.94 mm/día y la higuera, 4.45 mm/día.", [PENDIENTE])).toEqual([]);
  });

  it("sin bloque de agua (un invernadero), cualquier cifra o mención es falta", () => {
    expect(revisarCifrasDeAgua("La ET real fue de 6.80 mm/día.", [])).toEqual([INVENTADA, SIN_MEDIR]);
  });

  it("no marca nada en un texto sin cifras de agua", () => {
    const texto = "### Estado actual\nEl noreste está débil, NDVI 0.18 contra 0.55 del resto. Revisar el goteo el jueves 21 de mayo.";
    expect(revisarCifrasDeAgua(texto, [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua(texto, [PENDIENTE])).toEqual([]);
  });

  it("'mm' a secas (lluvia) NO se revisa", () => {
    const texto = "Llovieron 37.4 mm en la semana, con 12 mm el martes; se esperan 8,5 mm más.";
    expect(revisarCifrasDeAgua(texto, [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua(texto, [PENDIENTE])).toEqual([]);
  });

  it("un texto vacío no tiene faltas", () => {
    expect(revisarCifrasDeAgua("", [BAJO])).toEqual([]);
    expect(revisarCifrasDeAgua("", [])).toEqual([]);
  });

  it("el bloque que se le manda pasa su propia revisión: todas sus cifras están permitidas", () => {
    for (const [nombre, a] of Object.entries(CASOS)) {
      if (!a.real.ok) continue; // los de sin medición nombran la "ET real" para prohibirla
      expect(revisarCifrasDeAgua(describirAguaParaIA(a), [a]), nombre).toEqual([]);
      expect(revisarCifrasDeAgua(renglonDeAguaParaIA("La Loma", a), [a]), nombre).toEqual([]);
    }
  });

  // DEFECTO (aguaTexto.ts, líneas 194 y 227). La revisión marca CUALQUIER
  // aparición de "ET real" cuando ninguna parcela traía medición, también la
  // frase que el propio sistema le pide al modelo: REGLA_DE_AGUA_PARA_IA dice
  // "Si para una parcela dice que no hay medición […], dilo así", y el prompt
  // del análisis (parcelAnalysisService.ts, punto 6) "si no se compara o no
  // hay medición, dilo en una frase y sigue". El modelo obedece, la revisión
  // lo da por falta y parcelAnalysisService paga un segundo llamado a
  // DeepSeek con una "CORRECCIÓN OBLIGATORIA" que no corrige nada; en una
  // parcela chica, que nunca va a tener medición, pasa en cada análisis.
  // (De paso: /ET\s+real/i no tiene límite de palabra y también salta con
  // "internet realmente".)
  it("decir que NO hay medición de ET real no es una falta: es lo que la regla pide", () => {
    expect(revisarCifrasDeAgua("No hay medición de ET real por satélite para esta parcela.", [PENDIENTE])).toEqual([]);
    expect(revisarCifrasDeAgua("Sin medición de ET real: la parcela es muy chica para el satélite térmico.", [SIN_MEDICION.parcela_chica])).toEqual([]);
  });

  // DEFECTO (aguaTexto.ts, línea 212). El patrón exige que la unidad venga
  // pegada al número (\d+…\s*mm). FORMATO_TEXTO (deepseek.ts) le permite al
  // modelo poner en negritas "la cifra que más importa": si escribe
  // "**6.80** mm/día", entre el número y la unidad quedan los asteriscos y la
  // cifra inventada pasa sin revisar. ("**6.80 mm/día**", con la unidad
  // dentro de la negrita, sí se revisa.)
  it("una cifra inventada en negritas tampoco se escapa", () => {
    expect(revisarCifrasDeAgua("La parcela está gastando **6.80** mm/día.", [BAJO])).toEqual([
      "cita 6.80 mm/día, que no está en los datos de agua enviados",
    ]);
  });
});

describe("notaDeRevisionDeAgua: la nota del único reintento", () => {
  const faltas = [
    "cita 6.80 mm/día, que no está en los datos de agua enviados",
    "habla de ET real o de consumo real como si hubiera medición, pero ninguna parcela la traía",
  ];

  it("incluye todas las faltas, tal como salieron de la revisión", () => {
    const nota = notaDeRevisionDeAgua(faltas);
    for (const f of faltas) expect(nota).toContain(f);
    expect(nota).toContain(`tu respuesta anterior ${faltas[0]}; ${faltas[1]}.`);
  });

  it("es una corrección obligatoria que manda de vuelta al bloque de agua", () => {
    const nota = notaDeRevisionDeAgua(faltas);
    expect(nota).toContain("CORRECCIÓN OBLIGATORIA");
    expect(nota).toContain("ÚNICAMENTE las cifras de agua que vienen en el bloque AGUA Y EVAPOTRANSPIRACIÓN");
    // Se pega al final del prompt: empieza con un renglón en blanco
    expect(nota.startsWith("\n\n")).toBe(true);
  });

  it("de punta a punta: lo que marca la revisión es lo que dice la nota", () => {
    const marcadas = revisarCifrasDeAgua("La parcela gasta 7.3 mm/día.", [BAJO]);
    expect(marcadas).toHaveLength(1);
    expect(notaDeRevisionDeAgua(marcadas)).toContain("cita 7.3 mm/día, que no está en los datos de agua enviados");
  });
});
