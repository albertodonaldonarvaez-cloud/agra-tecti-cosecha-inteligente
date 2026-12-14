/**
 * EL AGUA EN PALABRAS: lo que se le manda a la IA y lo que explica la pantalla.
 *
 * El principio es uno solo: EL CÓDIGO MIDE Y JUZGA, LA IA REDACTA. A la IA no
 * le llega un JSON ni una serie para que saque sus cuentas: le llegan los
 * hechos ya calculados (aguaCalculo.ts), cada cifra con su unidad, su fecha,
 * contra qué se compara, el veredicto ya hecho y hasta dónde se puede usar.
 *
 * Tres reglas que salen de errores reales del modelo:
 *   · Lo que no se puede juzgar se manda SIN la cifra que tienta. Con el
 *     porcentaje contra la demanda a la vista, el modelo escribía "es muy
 *     baja, 30 % de la ETc" justo cuando la tarjeta dice que no se compara.
 *   · Un dato que falta se declara, con su motivo y con lo que NO debe decir.
 *     Nunca se omite el bloque ni se manda un cero: "0.0 mm/día" se lee como
 *     sequía extrema.
 *   · Una ventana, una unidad: mm/día contra mm/día y mm de 7 días contra mm
 *     de 7 días, nunca mezclados en la misma frase.
 *
 * Y después de la respuesta se revisa (revisarCifrasDeAgua): toda cifra de
 * agua que escriba el modelo tiene que estar en lo que se le mandó.
 *
 * Recibe el objeto del cálculo y devuelve texto: no toca la base ni el reloj.
 */
import type { AguaDeParcela, MotivoSinEtReal } from "./aguaCalculo";
import { DIAS_HISTORIA, DIAS_TERMICO_VIEJO } from "./aguaCalculo";
import { DIAS_VENTANA, type Confianza } from "./termico";

const f2 = (v: number) => v.toFixed(2);
const f1 = (v: number) => v.toFixed(1);
const pct = (v: number) => Math.round(v * 100);
/** "hoy", "hace 1 día", "hace 7 días" */
export const hace = (dias: number) => (dias <= 0 ? "hoy" : dias === 1 ? "hace 1 día" : `hace ${dias} días`);

/** La confianza de la lectura térmica, explicada por el tamaño de la parcela */
export const CONFIANZA_EN_PALABRAS: Record<Confianza, string> = {
  alta: "alta (la parcela es bastante más grande que el pixel térmico de 100 m)",
  media: "media (la parcela apenas supera el pixel térmico de 100 m)",
  baja: "baja (la parcela es chica o angosta para el pixel térmico de 100 m: la lectura trae parte de los vecinos)",
};

/** Por qué no hay ET real, para la pantalla y para la IA */
export const MOTIVO_SIN_ET_REAL: Record<MotivoSinEtReal, string> = {
  pendiente: "todavía no se ha medido ninguna pasada de Landsat sobre esta parcela",
  sin_servicio: "el satélite térmico no está disponible (faltan las credenciales de Copernicus o el servicio no contesta)",
  parcela_chica: "la parcela es muy chica para el satélite térmico, cuyo pixel es de 100 m",
  sin_pasadas_despejadas: `no hubo pasadas despejadas de Landsat en los últimos ${DIAS_HISTORIA} días`,
  solo_pasadas_viejas: `la última pasada despejada de Landsat tiene más de ${DIAS_VENTANA} días`,
  sin_anclas: "el paisaje alrededor no dio vegetación densa y suelo seco para comparar temperaturas (pasa cuando todo está verde o todo está seco)",
  sin_et0: "hay lectura del satélite pero falta el clima de la semana para pasarla a milímetros",
};

/** El veredicto contra la demanda, tal como se enseña en la tarjeta */
export const ETIQUETA_DE_LECTURA = {
  bajo: "Consume menos de lo que pediría bien regada",
  acorde: "Consumo acorde con la demanda",
  alto: "Consume más que la demanda calculada",
} as const;

/** Para que "llovieron 31 mm y la efectiva cubrió el 0 %" no se lea como una contradicción */
export const QUE_ES_LA_LLUVIA_EFECTIVA =
  "La efectiva sale menor que la bruta porque lo de menos de 5 mm en un día no cuenta (se lo llevan la hoja y la evaporación) y del resto cuenta el 80 %.";

/** Por qué una ET real con cifra no se compara con la demanda */
export const SIN_JUICIO_EN_PALABRAS = {
  confianza_baja: "la parcela es chica o angosta para el pixel térmico",
  pasada_vieja: "la última pasada despejada ya es vieja (pudo ser antes de un cambio en la parcela, como una poda)",
  sin_demanda: "el clima de la semana trae menos de 5 días con dato, y con tan poco la demanda no sirve para comparar",
  demanda_sin_imagen: "no hay imagen reciente del follaje para estimar la demanda de hoy",
} as const;

/**
 * La regla de agua que acompaña a cualquier prompt que lleve el bloque. Va UNA
 * vez por prompt, no una por parcela.
 */
export const REGLA_DE_AGUA_PARA_IA =
  `CÓMO LEER EL AGUA: todas las cifras del bloque AGUA Y EVAPOTRANSPIRACIÓN ya vienen calculadas y juzgadas por el sistema. ` +
  `Cítalas tal cual, con su unidad y su fecha; no las recalcules, no las redondees distinto y no saques porcentajes que no vengan escritos. ` +
  `La ETc es la DEMANDA: lo que la higuera pediría bien regada. La ET real es otra cosa: lo que la parcela evapotranspiró de verdad según el satélite térmico; no las sumes ni las cambies una por otra. ` +
  `Si para una parcela dice que no hay medición o que no se compara, dilo así y no opines sobre estrés hídrico ni sobre si es mucha o poca agua. ` +
  `No des láminas, horas ni litros de riego: no vienen en los datos. No digas que el riego "es insuficiente" ni que hay "sequía" solo con estas cifras; el balance de lluvia no sabe del riego que ya se aplicó. ` +
  `Compara milímetros por día solo con milímetros por día, y milímetros de 7 días solo con milímetros de 7 días. ` +
  `El NDMI de Sentinel-2 no es humedad del suelo: si no coincide con la ET real, manda la ET real, que es una medida. ` +
  `La ET real es de las pasadas despejadas de Landsat, no un dato diario: úsala para señalar una diferencia a confirmar en campo (humedad a 30 cm), no para ordenar un riego.`;

/**
 * El bloque de agua de UNA parcela a campo abierto, para el análisis con IA.
 * Siempre devuelve texto: cuando falta un dato lo dice, con su porqué.
 */
export function describirAguaParaIA(a: AguaDeParcela): string {
  const r: string[] = [`AGUA Y EVAPOTRANSPIRACIÓN (calculado por el sistema al ${a.hoy}; solo aplica a campo abierto):`];

  // ── La demanda ──
  if (a.demanda.ok) {
    const d = a.demanda;
    r.push(`- Lo que pide el clima (ET0 de referencia): ${f2(d.et0)} mm/día, media del ${d.desde} al ${d.hasta} (${d.diasConEt0} días con dato).`);
    r.push(
      d.kcFuente === "satelite" && d.caidaSinConfirmar && d.ndviUltima != null
        ? // El NDVI de hoy NO es el de la última imagen: decirlo, o el modelo le pone a esa fecha un número que no fue
          `- Demanda de la higuera (ETc = ET0 × Kc ${f2(d.kc)}): ${f2(d.etc)} mm/día. El Kc sale del NDVI de hoy, ${f2(d.ndvi as number)}, que es de las imágenes limpias de antes: la última, del ${d.fechaNdvi} (${hace(d.diasNdvi as number)}), dio ${f2(d.ndviUltima)}, una caída sin confirmar que todavía no se toma en cuenta (puede ser bruma, o follaje que se está yendo). No escribas que el ${d.fechaNdvi} el NDVI fue ${f2(d.ndvi as number)}. Si la próxima imagen confirma la caída, la demanda será menor: dilo si comparas el consumo con ella.`
        : d.kcFuente === "satelite"
        ? `- Demanda de la higuera (ETc = ET0 × Kc ${f2(d.kc)}): ${f2(d.etc)} mm/día. El Kc sale del follaje que el satélite ve hoy (NDVI ${f2(d.ndvi as number)}, imagen del ${d.fechaNdvi}, ${hace(d.diasNdvi as number)}).`
        : `- Demanda MÁXIMA de la higuera (ETc = ET0 × Kc ${f2(d.kc)}, el Kc pleno): ${f2(d.etc)} mm/día. No hay imagen reciente del follaje, así que NO es la demanda de hoy: si la huerta está recién podada o sin hoja, pide mucho menos. No la uses para juzgar el consumo.`,
    );
  } else {
    r.push(`- Demanda del cultivo: no se calculó (falta el clima de la semana). No estimes la ET0 ni la ETc por tu cuenta.`);
  }

  // ── El balance de la semana: mm de 7 días contra mm de 7 días ──
  if (a.balance.ok) {
    const b = a.balance;
    // Sin imagen reciente del follaje la demanda es la MÁXIMA: la lluvia cubrió AL MENOS eso
    const maxima = b.contraDemandaMaxima;
    const lectura = b.saturado
      ? "SUPERÁVIT DE LLUVIA: llovió más de lo que pidió el cultivo y el suelo pudo quedar saturado. No hables de déficit ni de sequía esta semana."
      : b.superavit
        ? "SUPERÁVIT DE LLUVIA: la lluvia bruta pasó la demanda de la semana. No hables de déficit ni de sequía esta semana." +
          (b.cubrePct != null && b.cubrePct < 100 ? ` ${QUE_ES_LA_LLUVIA_EFECTIVA}` : "")
        : b.lectura === "cubierta"
          ? "La lluvia cubrió la demanda de la semana."
          : maxima
            ? "Es contra la demanda MÁXIMA (sin imagen reciente del follaje): la de hoy puede ser menor, así que no digas cuánto faltó ni que el resto salió del riego."
            : b.lectura === "parcial"
              ? "La lluvia cubrió parte de la demanda de la semana."
              : "La lluvia cubrió menos de la mitad de la demanda de la semana: el resto tuvo que salir del riego o de la reserva del suelo.";
    const cubrio = b.cubrePct != null ? ` (la lluvia efectiva cubrió ${maxima ? "al menos " : ""}el ${b.cubrePct} %)` : "";
    r.push(
      `- Balance de la semana (mm de 7 días, del ${b.desde} al ${b.hasta}): lluvia ${f1(b.lluviaMm)} mm, lluvia efectiva ${f1(b.lluviaEfectivaMm)} mm ` +
        `contra una demanda${maxima ? " MÁXIMA" : ""} de ${f1(b.etcMm)} mm${cubrio}. ${lectura} Este balance NO incluye el riego aplicado.`,
    );
  } else if (a.balance.motivo === "pocos_dias") {
    r.push(`- Balance de la semana: no se calculó (el clima trae menos de 5 días con dato). No lo estimes.`);
  } else if (a.balance.motivo === "sin_lluvia") {
    r.push(`- Balance de la semana: no se calculó (faltan los datos de lluvia de varios días). No lo estimes ni digas que no llovió.`);
  }

  // ── La ET real ──
  if (a.real.ok) {
    const e = a.real;
    r.push(
      `- ET REAL (medida con el infrarrojo térmico de Landsat; NO es la demanda): la parcela evapotranspiró ≈${f2(e.etReal)} mm/día: usa el ${pct(e.etf)} % de la ET0 (${f2(e.et0)} mm/día). ` +
        `Mediana de ${e.n} pasada(s) despejada(s) de los últimos ${e.ventanaDias} días; la última, del ${e.fechaUltima} (${hace(e.diasUltima)}${e.vieja ? ": ya es vieja, dilo" : ""}).`,
    );
    if (e.lectura && e.pctDemanda != null && e.etc != null) {
      const veredicto =
        e.lectura === "bajo"
          ? `Está gastando MENOS agua de la que pediría bien regada (menos de ${e.cortes.bajo} %). Puede ser riego corto, menos follaje del supuesto o suelo seco entre hileras: dilo como una diferencia MEDIDA y pide confirmarla con la humedad a 30 cm y el riego que se aplica. No lo llames sequía ni digas que el riego es insuficiente.`
          : e.lectura === "alto"
            ? `Está evapotranspirando MÁS que la demanda calculada (más de ${e.cortes.alto} %): suele ser suelo mojado por lluvia o riego recientes, o maleza en la calle. No es un problema por sí mismo.`
            : `El consumo real va acorde con la demanda (entre ${e.cortes.bajo} % y ${e.cortes.alto} %).`;
      r.push(`- Contra la demanda (ETc ${f2(e.etc)} mm/día): ${e.pctDemanda} %. ${veredicto}`);
    } else {
      // Sin el porcentaje a propósito: con él a la vista el modelo lo juzga igual
      const porque = e.sinJuicioPor ? SIN_JUICIO_EN_PALABRAS[e.sinJuicioPor] : "no hay con qué compararla";
      r.push(`- NO se compara con la demanda del cultivo: ${porque}. No calcules ni cites un porcentaje contra la ETc, y no digas si es mucha o poca agua.`);
    }
    if (e.confianza) {
      r.push(`- Confianza ${CONFIANZA_EN_PALABRAS[e.confianza]}.${e.confianza === "baja" ? " Con confianza baja no saques conclusiones de esta cifra: solo menciónala como aproximada." : ""}`);
    }
    r.push(`- Cítala como "ET real estimada por satélite térmico", con su fecha. Es de las pasadas despejadas, no diaria.`);
  } else {
    r.push(
      `- ET REAL: sin medición (${MOTIVO_SIN_ET_REAL[a.real.motivo]}). Si lo mencionas, di solo que no hay medición y por qué; no des ninguna cifra de ET real ni de consumo real de esta parcela, y no concluyas estrés hídrico con el satélite.`,
    );
  }

  // ── El riego que sí se sabe ──
  r.push(
    a.ultimoRiego
      ? `- Último riego en la libreta: ${a.ultimoRiego.fecha} (${hace(a.ultimoRiego.dias)}). La libreta no registra cuánta agua se aplicó.`
      : `- La libreta no tiene riegos registrados en esta parcela: no supongas que se riega ni que no.`,
  );
  return r.join("\n");
}

/**
 * Un renglón por parcela para el resumen semanal: solo el veredicto y las dos
 * o tres cifras que lo sostienen. El bloque completo va en el análisis de cada
 * parcela.
 */
export function renglonDeAguaParaIA(nombre: string, a: AguaDeParcela): string {
  if (!a.real.ok) return `- ${nombre}: sin medición de ET real (${MOTIVO_SIN_ET_REAL[a.real.motivo]}).`;
  const e = a.real;
  const cuando = `Landsat del ${e.fechaUltima}, ${hace(e.diasUltima)}${e.vieja ? ", ya vieja" : ""}`;
  if (e.lectura && e.pctDemanda != null && e.etc != null) {
    const veredicto =
      e.lectura === "bajo"
        ? "gasta MENOS de lo que pediría bien regada (confirmar con humedad a 30 cm)"
        : e.lectura === "alto"
          ? "gasta más que la demanda calculada (suelo mojado o maleza; no es un problema por sí mismo)"
          : "consumo acorde con la demanda";
    return `- ${nombre} (${cuando}): ET real ≈${f2(e.etReal)} mm/día contra una demanda de ${f2(e.etc)} mm/día (${e.pctDemanda} %): ${veredicto}.`;
  }
  const porque = e.sinJuicioPor ? SIN_JUICIO_EN_PALABRAS[e.sinJuicioPor] : "sin demanda con qué comparar";
  return `- ${nombre} (${cuando}): ET real ≈${f2(e.etReal)} mm/día (${pct(e.etf)} % de la ET0); NO se compara con la demanda: ${porque}.`;
}

/* ─────────────────────────── la revisión de la respuesta ─────────────────────────── */

/** Las cifras en mm/día que el modelo puede citar de una parcela */
function cifrasPermitidas(a: AguaDeParcela): number[] {
  const v: number[] = [];
  if (a.demanda.ok) v.push(a.demanda.et0, a.demanda.etc);
  if (a.real.ok) {
    v.push(a.real.etReal, a.real.et0);
    if (a.real.etc != null) v.push(a.real.etc);
  }
  return v;
}

const MENCION_DE_ET_REAL = /\bET\s+real\b|evapotranspir(?:ó|o|a)\s+de\s+verdad/i;
/** "Consumo real" solo cuenta si la frase habla de agua: el consumo real de un fertilizante no es la ET real */
const CONSUMO_REAL = /\bconsumo\s+real\b/i;
const DE_AGUA = /\bagua\b|\bmm\b|evapotranspir|h[ií]dric|\briego|\bETc?\b/i;
/** Una frase de lluvia o pronóstico que no habla de ET ni de demanda: sus mm/día no son consumo del cultivo */
const DE_LLUVIA = /lluvi|llov|llueve|pron[oó]stico|precipita/i;
const DE_ET = /\bET(?:0|c)?\b|evapotranspir|demanda|consum/i;
/** Donde se habla de la demanda o de la ET real, un porcentaje es una comparación */
const CONTRA_LA_DEMANDA = /\bETc\b|demanda|\bET\s+real\b/i;
/** Una frase que dice que NO hay medición: eso es justo lo que la regla le pide al modelo */
const NEGACION = /\b(?:no|sin|falta|faltan|ning[uú]n|ninguna|todav[ií]a|tampoco|carece|pendiente)\b/i;

/**
 * ¿El texto AFIRMA algo de la ET real? Decir "no hay medición de ET real" no
 * cuenta: se mira frase por frase y solo vale la que la menciona sin negarla.
 */
function afirmaEtReal(texto: string): boolean {
  return frasesDe(texto).some(
    (frase) => (MENCION_DE_ET_REAL.test(frase) || (CONSUMO_REAL.test(frase) && DE_AGUA.test(frase))) && !NEGACION.test(frase),
  );
}

/**
 * Las frases de un texto. No corta en los dos puntos ("ET real: sin medición"
 * es UNA frase, y su negación va en ella) ni en el punto de un decimal (2.47).
 */
function frasesDe(texto: string): string[] {
  return texto.split(/(?<=[.;!?])\s+|\n+/).filter((f) => f.trim().length > 0);
}

/** Los porcentajes que el modelo puede escribir junto a la demanda o la ET real: los que venían escritos */
function porcentajesPermitidos(a: AguaDeParcela): number[] {
  const v: number[] = [];
  if (a.real.ok) {
    v.push(pct(a.real.etf));
    if (a.real.lectura && a.real.pctDemanda != null) v.push(a.real.pctDemanda, a.real.cortes.bajo, a.real.cortes.alto);
  }
  if (a.balance.ok && a.balance.cubrePct != null) v.push(a.balance.cubrePct);
  return v;
}

/**
 * Revisa lo que escribió la IA contra lo que se le mandó.
 *
 * Devuelve las faltas en palabras (vacío si no hay ninguna):
 *   · una cifra en mm/día que no está entre las enviadas (con la tolerancia de
 *     redondear a un decimal);
 *   · habla de "ET real" o "consumo real" cuando ninguna parcela traía medición;
 *   · cuando hay una ET real que no se compara con la demanda, un porcentaje
 *     junto a la demanda o la ET real que no venía escrito.
 *
 * Las frases de lluvia o pronóstico que no hablan de ET ni de demanda no se
 * revisan: "se esperan 12 mm/día el jueves" no es consumo del cultivo.
 *
 * No reescribe nada: reescribir a ciegas rompe más de lo que arregla. Quien
 * llama decide si reintenta con la nota o solo lo deja registrado.
 */
export function revisarCifrasDeAgua(texto: string, aguas: AguaDeParcela[]): string[] {
  const faltas: string[] = [];
  if (!texto) return faltas;
  const permitidas = aguas.flatMap(cifrasPermitidas);
  const vistas = new Set<string>();
  // Entre la cifra y la unidad puede haber negritas ("**6.80** mm/día"), y la
  // unidad puede venir con letra ("milímetros por día")
  // También "al día", "diarios" y "mm/d"
  const re = /(\d+(?:[.,]\d+)?)[\s*_]*(?:mm|mil[ií]metros)[\s*_]*(?:(?:\/|por\s+|al\s+)\s*d[ií]a|\/\s*d(?![a-zí])|diarios?)/gi;
  for (const frase of frasesDe(texto)) {
    if (DE_LLUVIA.test(frase) && !DE_ET.test(frase)) continue;
    for (const m of Array.from(frase.matchAll(re))) {
      const escrito = m[1];
      if (vistas.has(escrito)) continue;
      vistas.add(escrito);
      const valor = Number(escrito.replace(",", "."));
      if (!Number.isFinite(valor)) continue;
      const decimales = (escrito.split(/[.,]/)[1] || "").length;
      // Vale la cifra exacta o la misma redondeada a los decimales con que la escribió
      const tolerancia = decimales >= 2 ? 0.011 : decimales === 1 ? 0.051 : 0.51;
      if (!permitidas.some((p) => Math.abs(p - valor) <= tolerancia)) {
        faltas.push(`cita ${escrito} mm/día, que no está en los datos de agua enviados`);
      }
    }
  }
  // Con una ET real que NO se compara, un porcentaje contra la demanda solo puede
  // salir de dividir dos cifras del bloque: justo lo que se le pidió no hacer
  if (aguas.some((a) => a.real.ok && !a.real.lectura)) {
    const pcts = aguas.flatMap(porcentajesPermitidos);
    const vistos = new Set<string>();
    for (const frase of frasesDe(texto)) {
      if (!CONTRA_LA_DEMANDA.test(frase)) continue;
      for (const m of Array.from(frase.matchAll(/(\d+(?:[.,]\d+)?)[\s*_]*(?:%|por\s*ciento)/gi))) {
        if (vistos.has(m[1])) continue;
        vistos.add(m[1]);
        const valor = Number(m[1].replace(",", "."));
        if (Number.isFinite(valor) && !pcts.some((p) => Math.abs(p - valor) <= 0.5)) {
          faltas.push(`escribe ${m[1]} % al hablar de la demanda o de la ET real, y ese porcentaje no venía en los datos`);
        }
      }
    }
  }
  if (!aguas.some((a) => a.real.ok) && afirmaEtReal(texto)) {
    faltas.push("habla de ET real o de consumo real como si hubiera medición, pero ninguna parcela la traía");
  }
  return faltas;
}

/** La nota para el único reintento, con lo que el modelo escribió de más */
export function notaDeRevisionDeAgua(faltas: string[]): string {
  return (
    `\n\nCORRECCIÓN OBLIGATORIA: tu respuesta anterior ${faltas.join("; ")}. ` +
    `Vuelve a escribir el análisis completo usando ÚNICAMENTE las cifras de agua que vienen en el bloque AGUA Y EVAPOTRANSPIRACIÓN, tal cual, sin calcular otras.`
  );
}

/** Lo que una pasada vieja significa, para el pie de la tarjeta */
export const NOTA_DE_PASADA_VIEJA = `Con más de ${DIAS_TERMICO_VIEJO} días la pasada puede no reflejar lo de esta semana, así que no se compara con la demanda.`;
