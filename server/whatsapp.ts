/**
 * WhatsApp por OpenWA: lo único que le habla al gateway.
 *
 * OpenWA (github.com/rmyndharis/OpenWA) es un gateway propio: tiene vinculado
 * el número de la huerta como una «sesión» y expone una API HTTP con la llave
 * en la cabecera X-API-Key. Lo que se usa aquí:
 *
 *   POST /api/auth/validate                         ¿la llave sirve?
 *   GET  /api/sessions                              las sesiones (números)
 *   GET  /api/sessions/{id}                         su estado: ready, qr_ready…
 *   GET  /api/sessions/{id}/groups                  sus grupos, para elegir a dónde avisar
 *   POST /api/sessions/{id}/messages/send-text      { chatId, text }
 *   GET  /api/sessions/{id}/contacts/{id}/phone     el teléfono detrás de un «…@lid»
 *   POST /api/sessions/{id}/webhooks                { url, events, secret } → lo que LLEGA
 *
 * Lo que hay que saber (lo aprendió el otro sistema, Agra Tec-Ti):
 *   · Usa un cliente NO oficial de WhatsApp. Una ráfaga de mensajes es la forma
 *     de que restrinjan el número: aquí todo sale de uno en uno, con pausa.
 *   · Si el teléfono se desvincula, la sesión queda en «qr_ready» y hay que
 *     volver a escanear el QR en el panel de OpenWA. Mientras, los envíos
 *     fallan y nada más se detiene.
 *   · Lo que llega viene firmado con HMAC-SHA256 del cuerpo exacto
 *     (X-OpenWA-Signature): sin la firma correcta no se atiende.
 *
 * La llave se guarda cifrada y nunca vuelve a la pantalla ni a un log. Ningún
 * envío por aquí detiene lo demás: si WhatsApp falla, Telegram y la pantalla
 * siguen igual.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { decryptSecret, encryptSecret, isEncrypted } from "./encryption";
import { recortar } from "./whatsappTexto";

const TAG = "[WhatsApp]";
const PAUSA_ENTRE_ENVIOS_MS = 1500;
const FORMA_LLAVE = /^owa_[A-Za-z0-9_]{16,200}$/;
const FORMA_URL = /^https?:\/\/[^\s/]+/i;
/** Un chat: una persona («521…@c.us», «…@lid») o un grupo («…@g.us») */
export const FORMA_CHAT = /^[0-9A-Za-z._:-]{3,80}@(?:c\.us|lid|g\.us|s\.whatsapp\.net)$/;

const filas = (res: any): any[] => (res?.[0] ?? res?.rows ?? []) as any[];
const si = (v: unknown) => v === true || v === 1 || v === "1";

/* ─────────────────────────── la configuración ─────────────────────────── */

export interface ConfigWhatsApp {
  url: string;
  tieneLlave: boolean;
  sessionId: string;
  grupoId: string;
  grupoNombre: string;
  activo: boolean;
  avisoCosecha: boolean;
  horaCosecha: number;
  minutoCosecha: number;
  avisoNotas: boolean;
  avisoSemanal: boolean;
  avisoSincronizacion: boolean;
  responder: boolean;
  numerosAutorizados: string;
  webhookConectado: boolean;
  webhookUrl: string;
}

const VACIA: ConfigWhatsApp = {
  url: "", tieneLlave: false, sessionId: "", grupoId: "", grupoNombre: "", activo: false,
  avisoCosecha: true, horaCosecha: 7, minutoCosecha: 0, avisoNotas: true, avisoSemanal: true,
  avisoSincronizacion: false, responder: true, numerosAutorizados: "", webhookConectado: false, webhookUrl: "",
};

/** La fila de configuración tal cual (con la llave y el secreto cifrados) */
async function filaDeConfig(): Promise<any | null> {
  const drizzle = await getDb();
  if (!drizzle) return null;
  try {
    return filas(await drizzle.execute(sql`SELECT * FROM whatsappConfig WHERE id = 1`))[0] ?? null;
  } catch {
    return null; // la migración todavía no corrió
  }
}

export async function leerConfig(): Promise<ConfigWhatsApp> {
  const f = await filaDeConfig();
  if (!f) return { ...VACIA };
  return {
    url: String(f.url || ""),
    tieneLlave: !!f.apiKeyEnc,
    sessionId: String(f.sessionId || ""),
    grupoId: String(f.groupChatId || ""),
    grupoNombre: String(f.groupName || ""),
    activo: si(f.enabled),
    avisoCosecha: si(f.avisoCosecha),
    horaCosecha: Number(f.horaCosecha ?? 7),
    minutoCosecha: Number(f.minutoCosecha ?? 0),
    avisoNotas: si(f.avisoNotas),
    avisoSemanal: si(f.avisoSemanal),
    avisoSincronizacion: si(f.avisoSincronizacion),
    responder: si(f.responder),
    numerosAutorizados: String(f.numerosAutorizados || ""),
    webhookConectado: !!(f.webhookId && f.webhookSecretEnc),
    webhookUrl: String(f.webhookUrl || ""),
  };
}

function descifrar(v: unknown): string {
  const s = String(v || "");
  if (!s) return "";
  try {
    return isEncrypted(s) ? decryptSecret(s) : s;
  } catch {
    return ""; // cifrada con otro JWT_SECRET: hay que volver a guardarla
  }
}

async function credenciales(): Promise<{ url: string; llave: string; sesion: string } | null> {
  const f = await filaDeConfig();
  if (!f) return null;
  const url = String(f.url || "").replace(/\/+$/, "");
  const llave = descifrar(f.apiKeyEnc);
  const sesion = String(f.sessionId || "");
  return url && llave ? { url, llave, sesion } : null;
}

/* ─────────────────────────── la API ─────────────────────────── */

export interface RespuestaOpenWA {
  ok: boolean;
  status: number;
  datos: any;
  msg: string;
}

/** Una llamada a OpenWA. Nunca lanza y nunca pone la llave en un mensaje. */
export async function api(
  metodo: string,
  ruta: string,
  cuerpo?: unknown,
  op: { url?: string; llave?: string; plazoMs?: number } = {},
): Promise<RespuestaOpenWA> {
  const c = op.url && op.llave ? { url: op.url, llave: op.llave } : await credenciales();
  if (!c) return { ok: false, status: 0, datos: null, msg: "Falta la dirección o la llave de OpenWA (Ajustes → WhatsApp)" };
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), op.plazoMs ?? 20000);
  try {
    const r = await fetch(c.url.replace(/\/+$/, "") + "/api" + ruta, {
      method: metodo,
      headers: { "X-API-Key": c.llave, Accept: "application/json", ...(cuerpo ? { "Content-Type": "application/json" } : {}) },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      signal: control.signal,
    });
    let datos: any = null;
    try {
      datos = await r.json();
    } catch {
      datos = null;
    }
    const m = datos && (Array.isArray(datos.message) ? datos.message.join("; ") : datos.message);
    return { ok: r.ok, status: r.status, datos, msg: r.ok ? "" : String(m || `HTTP ${r.status}`).slice(0, 200) };
  } catch (e: any) {
    return { ok: false, status: 0, datos: null, msg: e?.name === "AbortError" ? "OpenWA no contestó a tiempo" : "No se pudo conectar con OpenWA" };
  } finally {
    clearTimeout(reloj);
  }
}

const rutaSesion = (sesion: string) => `/sessions/${encodeURIComponent(sesion)}`;
export const SESION_DESCONECTADA = "El número no está conectado en OpenWA: vuelve a escanear el QR en su panel";
const desconectada = (r: RespuestaOpenWA) => r.status === 409 || /not (?:connected|ready|active)/i.test(r.msg);

/** Las sesiones (números) de OpenWA, para elegir la de la huerta sin copiar ids */
export async function sesiones(): Promise<{ ok: boolean; msg?: string; sesiones: { id: string; nombre: string; estado: string; numero: string }[] }> {
  const r = await api("GET", "/sessions");
  if (!r.ok) return { ok: false, msg: r.msg, sesiones: [] };
  const lista: any[] = Array.isArray(r.datos) ? r.datos : r.datos?.data ?? r.datos?.sessions ?? [];
  return {
    ok: true,
    sesiones: lista.map((s) => ({ id: String(s.id), nombre: String(s.name || ""), estado: String(s.status || ""), numero: String(s.phone || "") })),
  };
}

/** Cómo está la sesión elegida: con «ready» es la única con la que se manda */
export async function estado(): Promise<{ ok: boolean; estado: string; numero: string; msg?: string }> {
  const c = await credenciales();
  if (!c?.sesion) return { ok: false, estado: "sin_sesion", numero: "", msg: "Elige la sesión del número de la huerta" };
  const r = await api("GET", rutaSesion(c.sesion));
  if (!r.ok) return { ok: false, estado: "error", numero: "", msg: r.msg };
  return { ok: true, estado: String(r.datos?.status || ""), numero: String(r.datos?.phone || "") };
}

/** Los grupos del número, para elegir a cuál mandar los avisos */
export async function grupos(): Promise<{ ok: boolean; msg?: string; grupos: { id: string; nombre: string }[] }> {
  const c = await credenciales();
  if (!c?.sesion) return { ok: false, msg: "Elige primero la sesión", grupos: [] };
  const r = await api("GET", `${rutaSesion(c.sesion)}/groups`, undefined, { plazoMs: 30000 });
  if (!r.ok) return { ok: false, msg: desconectada(r) ? SESION_DESCONECTADA : r.msg, grupos: [] };
  const lista: any[] = Array.isArray(r.datos) ? r.datos : r.datos?.data ?? r.datos?.groups ?? [];
  return {
    ok: true,
    grupos: lista
      .map((g) => ({ id: String(g.id?._serialized ?? g.id ?? ""), nombre: String(g.name ?? g.subject ?? "") }))
      .filter((g) => FORMA_CHAT.test(g.id))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, "es")),
  };
}

/** El teléfono detrás de un id privado de WhatsApp («…@lid»); '' si no lo sabe */
const telefonos = new Map<string, { t: number; tel: string }>();
export async function telefonoDe(contactoId: string): Promise<string> {
  const id = String(contactoId || "").trim();
  const ya = telefonos.get(id);
  if (ya && Date.now() - ya.t < 86_400_000) return ya.tel;
  const c = await credenciales();
  if (!id || !c?.sesion) return "";
  const r = await api("GET", `${rutaSesion(c.sesion)}/contacts/${encodeURIComponent(id)}/phone`, undefined, { plazoMs: 8000 });
  const tel = r.ok && r.datos?.phone ? String(r.datos.phone).replace(/\D+/g, "") : "";
  if (r.ok) telefonos.set(id, { t: Date.now(), tel });
  return tel;
}

/* ─────────────────────────── mandar ─────────────────────────── */

// De uno en uno y con pausa: una ráfaga es lo que hace que WhatsApp restrinja
// un número que manda con un cliente no oficial
let fila: Promise<unknown> = Promise.resolve();
function enFila<T>(fn: () => Promise<T>): Promise<T> {
  const turno = fila.then(fn, fn);
  fila = turno.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, PAUSA_ENTRE_ENVIOS_MS)));
  return turno;
}

/**
 * Manda un texto a un chat (una persona o un grupo). Nunca lanza.
 * `motivo` es solo para el log: "cosecha", "notas", "respuesta"…
 */
export function enviarTexto(chatId: string, texto: string, motivo: string): Promise<{ ok: boolean; msg?: string }> {
  return enFila(async () => {
    const c = await credenciales();
    if (!c?.sesion) return { ok: false, msg: "Falta configurar OpenWA" };
    if (!FORMA_CHAT.test(chatId)) return { ok: false, msg: "Ese chat no es válido" };
    const r = await api("POST", `${rutaSesion(c.sesion)}/messages/send-text`, { chatId, text: recortar(texto) });
    if (r.ok) return { ok: true };
    const msg = desconectada(r) ? SESION_DESCONECTADA : r.msg;
    console.warn(`${TAG} ${motivo}: no salió (${msg})`);
    return { ok: false, msg };
  });
}

/* ─────────────────────────── guardar ─────────────────────────── */

export interface CambiosDeConfig {
  url?: string;
  llave?: string;
  sessionId?: string;
  grupoId?: string;
  grupoNombre?: string;
  activo?: boolean;
  avisoCosecha?: boolean;
  horaCosecha?: number;
  minutoCosecha?: number;
  avisoNotas?: boolean;
  avisoSemanal?: boolean;
  avisoSincronizacion?: boolean;
  responder?: boolean;
  numerosAutorizados?: string;
}

/** Lo que guarda la pantalla de Ajustes. Se revisa todo antes de escribir nada. */
export async function guardarConfig(d: CambiosDeConfig): Promise<{ ok: boolean; msg?: string; campo?: string }> {
  const drizzle = await getDb();
  if (!drizzle) return { ok: false, msg: "Base de datos no disponible" };
  const url = d.url != null ? d.url.trim().replace(/\/+$/, "").replace(/\/api$/, "") : null;
  if (url && !FORMA_URL.test(url)) return { ok: false, campo: "url", msg: "La dirección de OpenWA va completa, como https://openwa.tu-dominio.com" };
  const llave = d.llave?.trim() || "";
  if (llave && !FORMA_LLAVE.test(llave)) return { ok: false, campo: "llave", msg: "Esa no parece una llave de OpenWA: empieza con owa_ y se crea en su panel (API Keys)" };
  if (d.grupoId && !FORMA_CHAT.test(d.grupoId)) return { ok: false, campo: "grupo", msg: "Ese grupo no es válido" };
  if (d.horaCosecha != null && !(d.horaCosecha >= 0 && d.horaCosecha <= 23)) return { ok: false, campo: "hora", msg: "La hora va de 0 a 23" };
  if (d.minutoCosecha != null && !(d.minutoCosecha >= 0 && d.minutoCosecha <= 59)) return { ok: false, campo: "hora", msg: "Los minutos van de 0 a 59" };

  // Con dirección o llave nueva, se comprueba antes de guardar
  if (url || llave) {
    const actual = await credenciales();
    const probarUrl = url || actual?.url || "";
    const probarLlave = llave || actual?.llave || "";
    if (probarUrl && probarLlave) {
      const v = await api("POST", "/auth/validate", undefined, { url: probarUrl, llave: probarLlave });
      if (!v.status) return { ok: false, campo: "url", msg: v.msg };
      if (!v.ok || !v.datos?.valid) return { ok: false, campo: llave ? "llave" : "url", msg: `OpenWA no aceptó la llave: ${v.msg || "no es válida"}` };
    }
  }

  const cambios: [string, unknown][] = [];
  if (url != null) cambios.push(["url", url]);
  if (llave) cambios.push(["apiKeyEnc", encryptSecret(llave)]);
  if (d.sessionId != null) cambios.push(["sessionId", d.sessionId.trim()]);
  if (d.grupoId != null) cambios.push(["groupChatId", d.grupoId.trim()], ["groupName", String(d.grupoNombre || "").slice(0, 255)]);
  if (d.activo != null) cambios.push(["enabled", d.activo ? 1 : 0]);
  if (d.avisoCosecha != null) cambios.push(["avisoCosecha", d.avisoCosecha ? 1 : 0]);
  if (d.horaCosecha != null) cambios.push(["horaCosecha", Math.round(d.horaCosecha)]);
  if (d.minutoCosecha != null) cambios.push(["minutoCosecha", Math.round(d.minutoCosecha)]);
  if (d.avisoNotas != null) cambios.push(["avisoNotas", d.avisoNotas ? 1 : 0]);
  if (d.avisoSemanal != null) cambios.push(["avisoSemanal", d.avisoSemanal ? 1 : 0]);
  if (d.avisoSincronizacion != null) cambios.push(["avisoSincronizacion", d.avisoSincronizacion ? 1 : 0]);
  if (d.responder != null) cambios.push(["responder", d.responder ? 1 : 0]);
  if (d.numerosAutorizados != null) cambios.push(["numerosAutorizados", d.numerosAutorizados.slice(0, 4000)]);

  try {
    await drizzle.execute(sql`INSERT IGNORE INTO whatsappConfig (id) VALUES (1)`);
    for (const [col, valor] of cambios) {
      // Las columnas salen de la lista de arriba, nunca de lo que mandó el navegador
      await drizzle.execute(sql`UPDATE whatsappConfig SET ${sql.raw("`" + col + "`")} = ${valor} WHERE id = 1`);
    }
  } catch (e: any) {
    return { ok: false, msg: `No se pudo guardar: ${String(e?.message || e).slice(0, 120)}` };
  }
  return { ok: true };
}

/* ─────────────────────────── lo que llega ─────────────────────────── */

/**
 * Le pide a OpenWA que avise aquí de los mensajes que llegan, con un secreto
 * nuevo cada vez (el de antes deja de servir). `url` es la pública de este
 * servidor: OpenWA no manda a direcciones privadas.
 */
export async function conectarWebhook(url: string): Promise<{ ok: boolean; msg?: string }> {
  const u = String(url || "").trim();
  if (!/^https:\/\/[^\s/]+\/api\/webhooks\/whatsapp$/i.test(u)) {
    return { ok: false, msg: "La dirección del webhook va completa, como https://tu-sistema.com/api/webhooks/whatsapp" };
  }
  const c = await credenciales();
  if (!c?.sesion) return { ok: false, msg: "Elige primero la sesión" };
  const secreto = randomBytes(24).toString("hex");
  const cuerpo = { url: u, events: ["message.received"], secret: secreto, retryCount: 3 };
  const f = await filaDeConfig();
  const ya = String(f?.webhookId || "");
  let r = ya ? await api("PUT", `${rutaSesion(c.sesion)}/webhooks/${encodeURIComponent(ya)}`, cuerpo) : null;
  if (!r || r.status === 404) r = await api("POST", `${rutaSesion(c.sesion)}/webhooks`, cuerpo);
  if (!r.ok) return { ok: false, msg: `OpenWA no aceptó el webhook: ${r.msg}` };
  const drizzle = await getDb();
  if (!drizzle) return { ok: false, msg: "Base de datos no disponible" };
  await drizzle.execute(sql`INSERT IGNORE INTO whatsappConfig (id) VALUES (1)`);
  await drizzle.execute(sql`
    UPDATE whatsappConfig SET webhookId = ${String(r.datos?.id || ya || "")}, webhookSecretEnc = ${encryptSecret(secreto)}, webhookUrl = ${u}
     WHERE id = 1
  `);
  return { ok: true };
}

/** ¿La firma de lo que llegó es de nuestro OpenWA? Sobre el cuerpo EXACTO. */
export async function firmaValida(crudo: Buffer, cabecera: unknown): Promise<boolean> {
  if (typeof cabecera !== "string" || !cabecera) return false;
  const secreto = descifrar((await filaDeConfig())?.webhookSecretEnc);
  if (!secreto) return false;
  const esperada = "sha256=" + createHmac("sha256", secreto).update(crudo).digest("hex");
  const a = Buffer.from(cabecera);
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}
