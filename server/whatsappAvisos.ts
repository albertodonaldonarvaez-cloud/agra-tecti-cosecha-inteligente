/**
 * Los avisos de Telegram, también por WhatsApp.
 *
 * Cada aviso que hoy sale al grupo de Telegram sale igual al grupo de WhatsApp
 * elegido en Ajustes, cada tipo con su interruptor:
 *   · cosecha       el resumen diario de ayer, a su hora (su propio reloj:
 *                   no depende de que Telegram esté configurado)
 *   · notas         nota de campo nueva, asignada o que cambió de estado
 *   · semanal       el reporte semanal de actividades
 *   · sincronizacion  el resumen de cada sincronización con Kobo (apagado de
 *                   fábrica: es para el administrador y sale varias veces al día)
 *
 * Telegram no se toca: esto se suma. Y nada de aquí puede tumbar un aviso de
 * Telegram ni una pantalla: `espejo` nunca lanza y no hay que esperarlo.
 */
import { enviarTexto, leerConfig } from "./whatsapp";
import { deHtmlTelegram, deMarkdownTelegram } from "./whatsappTexto";

const TAG = "[WhatsApp avisos]";

export type TipoDeAviso = "cosecha" | "notas" | "semanal" | "sincronizacion";

/** Manda al grupo de WhatsApp el mismo aviso que salió (o iba a salir) por Telegram */
export async function espejo(tipo: TipoDeAviso, texto: string, formato: "html" | "markdown" = "html"): Promise<void> {
  try {
    const c = await leerConfig();
    if (!c.activo || !c.grupoId) return;
    const encendido =
      tipo === "cosecha" ? c.avisoCosecha : tipo === "notas" ? c.avisoNotas : tipo === "semanal" ? c.avisoSemanal : c.avisoSincronizacion;
    if (!encendido) return;
    const mensaje = formato === "html" ? deHtmlTelegram(texto) : deMarkdownTelegram(texto);
    if (!mensaje) return;
    const r = await enviarTexto(c.grupoId, mensaje, tipo);
    if (r.ok) console.log(`${TAG} ${tipo}: enviado al grupo`);
  } catch (e: any) {
    console.warn(`${TAG} ${tipo}: ${e?.message || e}`);
  }
}

/* ─────────────────────────── el resumen diario ─────────────────────────── */

let reloj: ReturnType<typeof setInterval> | null = null;
let ultimoEnviado: string | null = null;

function horaMx(ahora = new Date()): { hora: number; minuto: number; fecha: string } {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(ahora);
  const p = (t: string) => partes.find((x) => x.type === t)?.value ?? "0";
  return { hora: Number(p("hour")) % 24, minuto: Number(p("minute")), fecha: `${p("year")}-${p("month")}-${p("day")}` };
}

/** El resumen de cosecha de ayer, ahora, al grupo (también lo usa el botón de prueba) */
export async function enviarResumenDeCosecha(): Promise<{ ok: boolean; msg?: string }> {
  const c = await leerConfig();
  if (!c.grupoId) return { ok: false, msg: "Elige primero el grupo de WhatsApp" };
  const { getYesterdayHarvest, buildHarvestMessage } = await import("./harvestNotifier");
  const datos = await getYesterdayHarvest();
  if (!datos) return { ok: false, msg: "Ayer no hubo cajas registradas: no hay resumen que mandar" };
  return enviarTexto(c.grupoId, deHtmlTelegram(buildHarvestMessage(datos)), "cosecha");
}

async function revisarHora(): Promise<void> {
  const c = await leerConfig();
  if (!c.activo || !c.avisoCosecha || !c.grupoId) return;
  const { hora, minuto, fecha } = horaMx();
  // Dentro de los 5 minutos siguientes a la hora elegida, una vez por día: si
  // el servidor estaba reiniciando justo a esa hora, igual sale
  const pasados = (hora - c.horaCosecha) * 60 + (minuto - c.minutoCosecha);
  if (pasados < 0 || pasados > 5 || ultimoEnviado === fecha) return;
  ultimoEnviado = fecha;
  const r = await enviarResumenDeCosecha();
  console.log(`${TAG} resumen de cosecha de las ${String(c.horaCosecha).padStart(2, "0")}:${String(c.minutoCosecha).padStart(2, "0")}: ${r.ok ? "enviado" : r.msg}`);
}

export function startWhatsAppAvisos(): void {
  if (reloj) return;
  reloj = setInterval(() => {
    revisarHora().catch((e) => console.error(`${TAG} error:`, e?.message || e));
  }, 60_000);
  console.log(`💬 ${TAG} Revisando cada minuto la hora del resumen de cosecha por WhatsApp`);
}

export function stopWhatsAppAvisos(): void {
  if (reloj) clearInterval(reloj);
  reloj = null;
}
