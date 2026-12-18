/**
 * El bot de WhatsApp: contesta lo básico de la cosecha, y nada más.
 *
 * Es sencillo a propósito. Entiende unas pocas palabras (hoy, reporte, semana,
 * ciclo, ayuda, o su número del menú) y contesta con las MISMAS cifras del
 * tablero y del resumen diario. En privado, lo que no es palabra clave se le
 * pregunta a la IA, que contesta en dos o tres renglones con esos mismos datos.
 *
 * ¿A quién le contesta?
 *   · En el GRUPO de avisos (el que se eligió en Ajustes): solo a las palabras
 *     clave, o a quien empiece con "bot". La plática del grupo no es para él.
 *   · En PRIVADO: solo a los números de la lista de Ajustes. A cualquier otro
 *     no le contesta nada (el número de la huerta no es un servicio público).
 *
 * Lo que llega por el webhook viene firmado por OpenWA: sin firma válida no se
 * atiende. Y nunca contesta sus propios mensajes (así no se habla a sí mismo).
 */
import { sql } from "drizzle-orm";
import { getDb, getDashboardStats } from "./db";
import * as wa from "./whatsapp";
import {
  SISTEMA_DEL_BOT, deHtmlTelegram, estaAutorizado, fechaCorta, interpretar, kg, limpiarRespuestaDelBot, menuPara,
  promptDeLaPregunta, respuestaDeCiclo, respuestaDeHoy, respuestaDeSemana, type Intencion, type TotalesDeCosecha,
} from "./whatsappTexto";

const TAG = "[WhatsApp bot]";
const DIA = 86_400_000;
/** Respuestas por chat y por hora; la IA, menos */
const TOPE_POR_HORA = 30;
const TOPE_IA_POR_HORA = 12;

const filas = (res: any): any[] => (res?.[0] ?? res?.rows ?? []) as any[];

function hoyMx(ahora = Date.now()): string {
  return new Date(ahora).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
}
const menos = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T12:00:00Z") - dias * DIA).toISOString().slice(0, 10);

/* ─────────────────────────── las cifras ─────────────────────────── */

async function totales(desde: string, hasta: string, soloCampo = false): Promise<TotalesDeCosecha | null> {
  const s = await getDashboardStats(desde, hasta, soloCampo ? { soloCampo: true } : undefined);
  if (!s) return null;
  return { cajas: s.total, kg: s.totalWeight, kgPrimera: s.firstQualityWeight, kgSegunda: s.secondQualityWeight, kgDesperdicio: s.wasteWeight };
}

/** El ciclo de campo abierto en curso */
async function cicloEnCurso(hoy: string): Promise<{ nombre: string; desde: string } | null> {
  const drizzle = await getDb();
  if (!drizzle) return null;
  const f = filas(
    await drizzle.execute(sql`
      SELECT name, DATE_FORMAT(startDate, '%Y-%m-%d') AS desde FROM productionCycles
       WHERE startDate <= ${hoy} AND (endDate IS NULL OR endDate >= ${hoy})
       ORDER BY startDate DESC LIMIT 1
    `),
  )[0];
  return f ? { nombre: String(f.name), desde: String(f.desde) } : null;
}

async function porDia(desde: string, hasta: string) {
  const drizzle = await getDb();
  if (!drizzle) return [];
  return filas(
    await drizzle.execute(sql`
      SELECT DATE_FORMAT(submissionTime, '%Y-%m-%d') AS fecha, COUNT(*) AS cajas, SUM(weight) / 1000 AS kg
        FROM boxes
       WHERE archived = 0 AND DATE(submissionTime) >= ${desde} AND DATE(submissionTime) <= ${hasta}
       GROUP BY fecha ORDER BY fecha
    `),
  ).map((f) => ({ fecha: String(f.fecha), cajas: Number(f.cajas), kg: Number(f.kg) }));
}

async function mejoresParcelas(desde: string, hasta: string, cuantas: number) {
  const drizzle = await getDb();
  if (!drizzle) return [];
  return filas(
    await drizzle.execute(sql`
      SELECT COALESCE(p.name, b.parcelName, b.parcelCode) AS parcela, SUM(b.weight) / 1000 AS kg
        FROM boxes b LEFT JOIN parcels p ON p.code = b.parcelCode
       WHERE b.archived = 0 AND DATE(b.submissionTime) >= ${desde} AND DATE(b.submissionTime) <= ${hasta}
       GROUP BY parcela ORDER BY kg DESC LIMIT ${cuantas}
    `),
  ).map((f) => ({ parcela: String(f.parcela), kg: Number(f.kg) }));
}

export async function textoDeHoy(hoy = hoyMx()): Promise<string> {
  const ciclo = await cicloEnCurso(hoy);
  return respuestaDeHoy({
    hoy,
    totales: await totales(hoy, hoy),
    ultimaCaja: null,
    ciclo: ciclo ? { nombre: ciclo.nombre, totales: await totales(ciclo.desde, hoy, true) } : null,
  });
}

/** El resumen de ayer: el mismo que manda cada mañana el aviso de cosecha */
export async function textoDeAyer(): Promise<string> {
  const { getYesterdayHarvest, buildHarvestMessage } = await import("./harvestNotifier");
  const datos = await getYesterdayHarvest();
  return datos ? deHtmlTelegram(buildHarvestMessage(datos)) : "Ayer no hubo cajas registradas.";
}

export async function textoDeSemana(hoy = hoyMx()): Promise<string> {
  const desde = menos(hoy, 6);
  return respuestaDeSemana({ desde, hasta: hoy, totales: await totales(desde, hoy), porDia: await porDia(desde, hoy) });
}

export async function textoDeCiclo(hoy = hoyMx()): Promise<string> {
  const ciclo = await cicloEnCurso(hoy);
  if (!ciclo) return respuestaDeCiclo({ ciclo: null, mejores: [] });
  return respuestaDeCiclo({
    ciclo: { ...ciclo, totales: await totales(ciclo.desde, hoy, true) },
    mejores: await mejoresParcelas(ciclo.desde, hoy, 3),
  });
}

/** Lo que sabe la IA para contestar: cifras ya calculadas, en renglones cortos */
export async function datosParaLaIA(hoy = hoyMx()): Promise<string> {
  const r: string[] = [`Hoy es ${hoy} (${fechaCorta(hoy)}).`];
  const linea = (t: TotalesDeCosecha | null) =>
    t && t.cajas > 0
      ? `${t.cajas} cajas, ${kg(t.kg)} (1ra ${kg(t.kgPrimera)}, 2da ${kg(t.kgSegunda)}, desperdicio ${kg(t.kgDesperdicio)})`
      : "sin cajas";
  r.push(`Cosecha de hoy: ${linea(await totales(hoy, hoy))}.`);
  r.push(`Cosecha de ayer (${menos(hoy, 1)}): ${linea(await totales(menos(hoy, 1), menos(hoy, 1)))}.`);
  const semana = await porDia(menos(hoy, 6), hoy);
  r.push(`Por día, últimos 7 días: ${semana.length ? semana.map((d) => `${d.fecha} ${d.cajas} cajas ${kg(d.kg)}`).join("; ") : "sin cajas"}.`);
  const p7 = await mejoresParcelas(menos(hoy, 6), hoy, 5);
  if (p7.length) r.push(`Parcelas con más kilos en los últimos 7 días: ${p7.map((p) => `${p.parcela} ${kg(p.kg)}`).join("; ")}.`);
  const ciclo = await cicloEnCurso(hoy);
  if (ciclo) {
    r.push(`Ciclo en curso: "${ciclo.nombre}", desde ${ciclo.desde}: ${linea(await totales(ciclo.desde, hoy, true))}.`);
    const pc = await mejoresParcelas(ciclo.desde, hoy, 5);
    if (pc.length) r.push(`Parcelas con más kilos en el ciclo: ${pc.map((p) => `${p.parcela} ${kg(p.kg)}`).join("; ")}.`);
  } else {
    r.push("No hay un ciclo de cosecha abierto.");
  }
  return r.join("\n");
}

async function respuestaDeLaIA(pregunta: string): Promise<string | null> {
  const { pedirADeepSeek } = await import("./deepseek");
  const r = await pedirADeepSeek({
    etiqueta: TAG,
    sistema: SISTEMA_DEL_BOT,
    prompt: promptDeLaPregunta(pregunta, await datosParaLaIA()),
    rapida: true,
    maxTokens: 400,
    temperatura: 0.4,
  });
  return r.ok ? limpiarRespuestaDelBot(r.texto) : null;
}

/* ─────────────────────────── lo que llega ─────────────────────────── */

/** Lo que hace falta de afuera; en las pruebas se cambia */
export interface DependenciasDelBot {
  config: () => Promise<wa.ConfigWhatsApp>;
  enviar: (chatId: string, texto: string) => Promise<{ ok: boolean }>;
  telefonoDe: (id: string) => Promise<string>;
  responder: (intencion: Exclude<Intencion, "pregunta" | "nada">, enGrupo: boolean) => Promise<string>;
  preguntar: (pregunta: string) => Promise<string | null>;
}

const DEPENDENCIAS: DependenciasDelBot = {
  config: wa.leerConfig,
  enviar: (chatId, texto) => wa.enviarTexto(chatId, texto, "respuesta"),
  telefonoDe: wa.telefonoDe,
  responder: async (intencion, enGrupo) => {
    if (intencion === "hoy") return textoDeHoy();
    if (intencion === "ayer") return textoDeAyer();
    if (intencion === "semana") return textoDeSemana();
    if (intencion === "ciclo") return textoDeCiclo();
    const { claveDeDeepSeek } = await import("./deepseek");
    return menuPara(enGrupo, !!(await claveDeDeepSeek()).key);
  },
  preguntar: respuestaDeLaIA,
};

/** Cuántas respuestas lleva cada chat en la última hora */
const cuenta = new Map<string, number[]>();
function cabeOtra(clave: string, tope: number, ahora: number): boolean {
  const recientes = (cuenta.get(clave) ?? []).filter((t) => ahora - t < 3_600_000);
  if (recientes.length >= tope) {
    cuenta.set(clave, recientes);
    return false;
  }
  recientes.push(ahora);
  cuenta.set(clave, recientes);
  return true;
}

export interface Atendido {
  atendido: boolean;
  motivo: string;
  intencion?: Intencion;
}

/** Los últimos 4 dígitos, para el log */
const enmascarar = (tel: string) => (tel ? `…${tel.slice(-4)}` : "desconocido");

/**
 * Un evento que mandó OpenWA. Decide si se contesta y contesta.
 * Nunca lanza: lo que no es para el bot se deja pasar con su motivo.
 */
export async function atenderEvento(evento: any, deps: DependenciasDelBot = DEPENDENCIAS, ahora = Date.now()): Promise<Atendido> {
  if (evento?.event && evento.event !== "message.received") return { atendido: false, motivo: evento.event === "test" ? "prueba" : "evento" };
  const d = evento?.data ?? {};
  if (d.fromMe) return { atendido: false, motivo: "propio" };
  const chat = String(d.chatId || d.from || "");
  if (!wa.FORMA_CHAT.test(chat) || chat === "status@broadcast") return { atendido: false, motivo: "no_es_chat" };
  const cuerpo = String(d.body || "").trim();
  if (!cuerpo || (d.type && d.type !== "chat" && d.type !== "text")) return { atendido: false, motivo: "sin_texto" };

  const c = await deps.config();
  if (!c.activo || !c.responder) return { atendido: false, motivo: "apagado" };

  const enGrupo = chat.endsWith("@g.us") || !!d.isGroup;
  if (enGrupo) {
    if (!c.grupoId || chat !== c.grupoId) return { atendido: false, motivo: "otro_grupo" };
  } else {
    // ¿Quién escribe? WhatsApp ya conoce a mucha gente por un id privado («…@lid»)
    let tel = String(d.senderPhone || d.contact?.number || (/@c\.us$/.test(chat) ? chat : "")).replace(/\D+/g, "");
    if (!tel && /@lid$/.test(chat)) tel = await deps.telefonoDe(chat).catch(() => "");
    if (!estaAutorizado(tel, c.numerosAutorizados)) {
      console.log(`${TAG} mensaje de ${enmascarar(tel)} sin autorización: no se contesta`);
      return { atendido: false, motivo: "no_autorizado" };
    }
  }

  const { intencion, pregunta } = interpretar(cuerpo, enGrupo);
  if (intencion === "nada") return { atendido: false, motivo: "no_es_para_el_bot", intencion };
  if (!cabeOtra(chat, TOPE_POR_HORA, ahora)) return { atendido: false, motivo: "tope", intencion };

  let texto: string;
  try {
    if (intencion === "pregunta") {
      const respuesta = cabeOtra(`ia|${chat}`, TOPE_IA_POR_HORA, ahora) ? await deps.preguntar(pregunta) : null;
      // Sin IA (sin clave, sin saldo o al tope) no se queda callado: el menú
      texto = respuesta ?? `No pude contestar eso ahorita.\n\n${await deps.responder("ayuda", enGrupo)}`;
    } else {
      texto = await deps.responder(intencion, enGrupo);
    }
  } catch (e: any) {
    console.error(`${TAG} no se pudo armar la respuesta (${intencion}):`, e?.message);
    texto = "No pude consultar la cosecha en este momento. Intenta en unos minutos.";
  }
  const r = await deps.enviar(chat, texto);
  return { atendido: r.ok, motivo: r.ok ? "contestado" : "no_salio", intencion };
}

/* ─────────────────────────── el webhook ─────────────────────────── */

/** Las llaves de idempotencia ya vistas: OpenWA reintenta y no se contesta dos veces */
const vistas = new Map<string, number>();
let ultimoAvisoDeFirma = 0;

/**
 * Lo que entra por POST /api/webhooks/whatsapp, con el cuerpo CRUDO (la firma
 * es sobre los bytes exactos). Contesta de inmediato y atiende después: OpenWA
 * no tiene por qué esperar a la base ni a la IA.
 */
export async function recibirWebhook(crudo: Buffer, cabeceras: Record<string, unknown>): Promise<{ status: number; despues?: () => Promise<void> }> {
  if (!(await wa.firmaValida(crudo, cabeceras["x-openwa-signature"]))) {
    if (Date.now() - ultimoAvisoDeFirma > 60_000) {
      ultimoAvisoDeFirma = Date.now();
      console.warn(`${TAG} webhook rechazado: sin la firma de nuestro OpenWA (si cambió, vuelve a "Conectar respuestas" en Ajustes)`);
    }
    return { status: 401 };
  }
  let evento: any;
  try {
    evento = JSON.parse(crudo.toString("utf8"));
  } catch {
    return { status: 400 };
  }
  const llave = String(cabeceras["x-openwa-idempotency-key"] || evento?.idempotencyKey || "").slice(0, 200);
  if (llave) {
    const ahora = Date.now();
    vistas.forEach((t, k) => {
      if (ahora - t > DIA) vistas.delete(k);
    });
    if (vistas.has(llave)) return { status: 200 };
    vistas.set(llave, ahora);
  }
  return {
    status: 200,
    despues: async () => {
      const r = await atenderEvento(evento);
      if (r.atendido || !["propio", "evento", "no_es_para_el_bot", "apagado"].includes(r.motivo)) {
        console.log(`${TAG} ${r.intencion ?? "?"}: ${r.motivo}`);
      }
    },
  };
}
