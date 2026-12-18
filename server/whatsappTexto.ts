/**
 * WhatsApp en palabras: lo que no toca la red ni la base.
 *
 *   · Los avisos de Telegram, pasados al formato de WhatsApp (Telegram manda
 *     HTML o Markdown; WhatsApp entiende *negritas* y _cursivas_ y nada más).
 *   · Qué quiere decir lo que escribió alguien: el bot es sencillo a propósito,
 *     contesta unas pocas cosas por palabra clave y, en privado, una pregunta
 *     suelta con la IA en dos o tres renglones.
 *   · Las respuestas, armadas con las cifras que ya calculó el sistema.
 */

/* ─────────────────────────── el formato ─────────────────────────── */

const ENTIDADES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

/** El HTML de un aviso de Telegram (parse_mode HTML) en el formato de WhatsApp */
export function deHtmlTelegram(html: string): string {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, url, texto) => `${texto}: ${url}`)
    .replace(/<\/?(?:b|strong)>/gi, "*")
    .replace(/<\/?(?:i|em)>/gi, "_")
    .replace(/<\/?(?:s|strike|del)>/gi, "~")
    .replace(/<\/?(?:code|pre)>/gi, "```")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTIDADES[e] ?? e)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** El Markdown de Telegram (el viejo: *negrita*, _cursiva_) ya es casi el de WhatsApp */
export function deMarkdownTelegram(md: string): string {
  return String(md || "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1: $2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** WhatsApp corta en 4096; se deja aire */
export const LIMITE_MENSAJE = 3900;

export function recortar(texto: string, maximo = LIMITE_MENSAJE): string {
  const t = String(texto || "");
  if (t.length <= maximo) return t;
  const corte = t.lastIndexOf("\n", maximo - 20);
  return t.slice(0, corte > maximo / 2 ? corte : maximo - 20).trimEnd() + "\n…";
}

/* ─────────────────────────── lo que escribieron ─────────────────────────── */

export type Intencion = "ayuda" | "hoy" | "ayer" | "semana" | "ciclo" | "pregunta" | "nada";

/** Minúsculas, sin acentos ni signos, con los espacios colapsados */
export function normalizar(texto: string): string {
  return String(texto || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[¿?¡!.,;:*_~"'()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PALABRAS: { intencion: Exclude<Intencion, "pregunta" | "nada">; patron: RegExp }[] = [
  { intencion: "ayuda", patron: /^(?:0|ayuda|menu|help|opciones|inicio|hola|buenas|buenos dias|buenas tardes|buenas noches|que puedes hacer|que haces)$/ },
  { intencion: "hoy", patron: /^(?:1|hoy|cosecha|cosecha de hoy|como va|como vamos|como va la cosecha|como va la cosecha hoy|como vamos hoy|cuanto llevamos|cuanto va|cuantas cajas|cuantas cajas llevamos|cuantos kilos)$/ },
  { intencion: "ayer", patron: /^(?:2|ayer|reporte|el reporte|reporte de ayer|resumen|resumen de ayer|mandame el reporte|manda el reporte|pasame el reporte)$/ },
  { intencion: "semana", patron: /^(?:3|semana|la semana|esta semana|ultimos 7 dias|reporte de la semana|resumen de la semana|como va la semana)$/ },
  { intencion: "ciclo", patron: /^(?:4|ciclo|el ciclo|temporada|la temporada|todo el ciclo|como va el ciclo|como va la temporada)$/ },
];

/**
 * Qué quiere quien escribió.
 *
 * En un GRUPO solo se contesta a las palabras clave del menú: la plática del
 * grupo no es para el bot. Para hacerle una pregunta libre en el grupo se
 * empieza con "bot" ("bot, ¿qué parcela cosechó más esta semana?").
 * En PRIVADO, lo que no es palabra clave es una pregunta para la IA.
 */
export function interpretar(texto: string, enGrupo: boolean): { intencion: Intencion; pregunta: string } {
  let t = normalizar(texto);
  if (!t) return { intencion: "nada", pregunta: "" };
  let llamado = false;
  const conNombre = /^(?:bot|agra|agratecti|agra tecti)\b\s*/.exec(t);
  if (conNombre) {
    llamado = true;
    t = t.slice(conNombre[0].length).trim();
  }
  for (const p of PALABRAS) if (p.patron.test(t)) return { intencion: p.intencion, pregunta: "" };
  if (llamado && !t) return { intencion: "ayuda", pregunta: "" };
  if (enGrupo && !llamado) return { intencion: "nada", pregunta: "" };
  if (t.length < 3) return { intencion: "ayuda", pregunta: "" };
  // La pregunta va tal cual la escribió (con acentos), sin el "bot" del principio
  const original = String(texto || "").trim().replace(/^\s*(?:bot|agra\s*tec-?ti|agratecti|agra)\b[\s,:-]*/i, "");
  return { intencion: "pregunta", pregunta: original.slice(0, 500) };
}

/* ─────────────────────────── las respuestas ─────────────────────────── */

export interface TotalesDeCosecha {
  cajas: number;
  kg: number;
  kgPrimera: number;
  kgSegunda: number;
  kgDesperdicio: number;
}

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** '2026-12-18' → '18 dic' */
export function fechaCorta(fecha: string): string {
  const [, m, d] = String(fecha).slice(0, 10).split("-").map(Number);
  return m && d ? `${d} ${MESES[m - 1]}` : String(fecha);
}

export const kg = (v: number) => `${v.toLocaleString("es-MX", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kg`;
const entero = (v: number) => v.toLocaleString("es-MX");
const pct = (parte: number, total: number) => (total > 0 ? `${Math.round((100 * parte) / total)}%` : "—");

/** Una línea de calidades, en porcentaje del peso (como el resumen diario) */
export function lineaDeCalidad(t: TotalesDeCosecha): string {
  return `🟢 1ra ${pct(t.kgPrimera, t.kg)} · 🟡 2da ${pct(t.kgSegunda, t.kg)} · 🔴 desp. ${pct(t.kgDesperdicio, t.kg)}`;
}

export const MENU =
  `🤖 *Agra Tec-Ti · Cosecha*\n` +
  `Escríbeme una de estas:\n` +
  `*1* · *hoy* — cómo va la cosecha de hoy\n` +
  `*2* · *reporte* — el resumen de ayer por parcela\n` +
  `*3* · *semana* — los últimos 7 días\n` +
  `*4* · *ciclo* — lo que va del ciclo`;

/** En privado se puede preguntar libre; en el grupo, empezando con "bot" */
export function menuPara(enGrupo: boolean, conIA: boolean): string {
  if (!conIA) return MENU;
  return MENU + (enGrupo ? `\n\nO pregúntame lo que quieras empezando con *bot*.` : `\n\nO pregúntame lo que quieras de la cosecha.`);
}

export function respuestaDeHoy(d: {
  hoy: string;
  totales: TotalesDeCosecha | null;
  ultimaCaja: string | null;
  ciclo: { nombre: string; totales: TotalesDeCosecha | null } | null;
}): string {
  const r: string[] = [`🌾 *Cosecha de hoy* (${fechaCorta(d.hoy)})`];
  if (d.totales && d.totales.cajas > 0) {
    r.push(`📦 ${entero(d.totales.cajas)} cajas · ⚖️ ${kg(d.totales.kg)}`);
    r.push(lineaDeCalidad(d.totales));
    if (d.ultimaCaja) r.push(`_Última caja registrada: ${d.ultimaCaja}_`);
  } else {
    r.push("Todavía no hay cajas registradas hoy.");
  }
  if (d.ciclo?.totales && d.ciclo.totales.cajas > 0) {
    r.push("", `En el ciclo *${d.ciclo.nombre}*: ${entero(d.ciclo.totales.cajas)} cajas · ${kg(d.ciclo.totales.kg)}`);
  }
  return r.join("\n");
}

export function respuestaDeSemana(d: {
  desde: string;
  hasta: string;
  totales: TotalesDeCosecha | null;
  porDia: { fecha: string; cajas: number; kg: number }[];
}): string {
  const r: string[] = [`📅 *Últimos 7 días* (${fechaCorta(d.desde)} al ${fechaCorta(d.hasta)})`];
  if (!d.totales || d.totales.cajas === 0) {
    r.push("No hubo cajas registradas en estos días.");
    return r.join("\n");
  }
  r.push(`📦 ${entero(d.totales.cajas)} cajas · ⚖️ ${kg(d.totales.kg)}`, lineaDeCalidad(d.totales), "");
  for (const dia of d.porDia) r.push(`• ${fechaCorta(dia.fecha)}: ${entero(dia.cajas)} cajas · ${kg(dia.kg)}`);
  return r.join("\n");
}

export function respuestaDeCiclo(d: {
  ciclo: { nombre: string; desde: string; totales: TotalesDeCosecha | null } | null;
  mejores: { parcela: string; kg: number }[];
}): string {
  if (!d.ciclo) return "No hay un ciclo de cosecha abierto en este momento.";
  const r: string[] = [`🗓️ *${d.ciclo.nombre}* (desde el ${fechaCorta(d.ciclo.desde)})`];
  if (!d.ciclo.totales || d.ciclo.totales.cajas === 0) {
    r.push("Todavía no hay cajas en este ciclo.");
    return r.join("\n");
  }
  r.push(`📦 ${entero(d.ciclo.totales.cajas)} cajas · ⚖️ ${kg(d.ciclo.totales.kg)}`, lineaDeCalidad(d.ciclo.totales));
  if (d.mejores.length) {
    r.push("", "Las que más llevan:");
    for (const m of d.mejores) r.push(`• ${m.parcela}: ${kg(m.kg)}`);
  }
  return r.join("\n");
}

/* ─────────────────────────── la pregunta libre ─────────────────────────── */

/** Lo que se le pide a la IA: corto, con los datos que se le dan y nada más */
export const SISTEMA_DEL_BOT =
  "Eres el asistente de WhatsApp del sistema de cosecha de higo de Agra Tec-Ti, en México. " +
  "Contestas en español de México, como en un chat: directo, amable y MUY breve (de 1 a 3 renglones, máximo 350 caracteres). " +
  "Solo usas las cifras de los DATOS que se te dan; si lo que preguntan no está ahí, dilo en una frase y sugiere escribir *ayuda*. " +
  "No inventes cifras, fechas ni parcelas. No des recomendaciones agronómicas ni de riego. " +
  "Formato de WhatsApp: *negritas* con un asterisco, sin títulos, sin tablas, sin listas largas.";

export function promptDeLaPregunta(pregunta: string, datos: string): string {
  return `DATOS DEL SISTEMA (al momento):\n${datos}\n\nPREGUNTA: ${pregunta}`;
}

/** La respuesta de la IA, ya lista para WhatsApp y con su tope */
export function limpiarRespuestaDelBot(texto: string): string {
  return recortar(
    String(texto || "")
      .replace(/\*\*([^*]+)\*\*/g, "*$1*")
      .replace(/^#+\s*/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    700,
  );
}

/** Los dígitos de un teléfono, sin lada de país si trae la de México con 1 (521 → 52) */
export function digitosDe(telefono: string): string {
  let d = String(telefono || "").replace(/\D+/g, "");
  if (d.startsWith("521") && d.length === 13) d = "52" + d.slice(3);
  return d;
}

/**
 * ¿Este teléfono está en la lista? Se comparan los últimos 10 dígitos: en la
 * lista la gente escribe "444 123 4567" o "+52 1 444…" y WhatsApp lo trae con lada.
 */
export function estaAutorizado(telefono: string, lista: string): boolean {
  const d = digitosDe(telefono);
  if (d.length < 10) return false;
  const fin = d.slice(-10);
  return String(lista || "")
    .split(/[\n,;]+/)
    .map((x) => digitosDe(x))
    .filter((x) => x.length >= 10)
    .some((x) => x.slice(-10) === fin);
}
