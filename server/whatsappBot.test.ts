import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHmac } from "node:crypto";

// La configuración de WhatsApp, como la dejaría Ajustes
let fila: Record<string, unknown> | null = null;
const baseFalsa = {
  execute: async (q: any) => {
    const texto = JSON.stringify(q);
    if (texto.includes("whatsappConfig")) return [fila ? [fila] : [], []];
    return [[], []];
  },
};
vi.mock("./db", () => ({ getDb: async () => baseFalsa, getDashboardStats: async () => null }));
vi.mock("./encryption", () => ({
  encryptSecret: (s: string) => `cifrado:${s}`,
  decryptSecret: (s: string) => s.replace(/^cifrado:/, ""),
  isEncrypted: (s: string) => s.startsWith("cifrado:"),
}));

const { atenderEvento, recibirWebhook } = await import("./whatsappBot");
import type { DependenciasDelBot } from "./whatsappBot";
import type { ConfigWhatsApp } from "./whatsapp";

const GRUPO = "120363000000000001@g.us";
const CONFIG: ConfigWhatsApp = {
  url: "https://openwa.ejemplo.com", tieneLlave: true, sessionId: "s1", grupoId: GRUPO, grupoNombre: "Cosecha",
  activo: true, avisoCosecha: true, horaCosecha: 7, minutoCosecha: 0, avisoNotas: true, avisoSemanal: true,
  avisoSincronizacion: false, responder: true, numerosAutorizados: "444 123 4567", webhookConectado: true, webhookUrl: "",
};

let enviados: { chatId: string; texto: string }[];
let preguntas: string[];
function deps(config: Partial<ConfigWhatsApp> = {}, ia: string | null = "*La Loma* lleva 1,200 kg."): DependenciasDelBot {
  return {
    config: async () => ({ ...CONFIG, ...config }),
    enviar: async (chatId, texto) => {
      enviados.push({ chatId, texto });
      return { ok: true };
    },
    telefonoDe: async (id) => (id === "999@lid" ? "5214441234567" : ""),
    responder: async (intencion) => `respuesta de ${intencion}`,
    preguntar: async (p) => {
      preguntas.push(p);
      return ia;
    },
  };
}
const mensaje = (data: Record<string, unknown>) => ({ event: "message.received", data: { type: "chat", ...data } });

let reloj = 1_800_000_000_000;
beforeEach(() => {
  enviados = [];
  preguntas = [];
  reloj += 10 * 3_600_000; // cada prueba, con su propia hora: los topes no se cruzan
});

describe("a quién le contesta", () => {
  it("en privado, a un número de la lista", async () => {
    const r = await atenderEvento(mensaje({ from: "5214441234567@c.us", body: "hoy" }), deps(), reloj);
    expect(r).toMatchObject({ atendido: true, intencion: "hoy" });
    expect(enviados).toEqual([{ chatId: "5214441234567@c.us", texto: "respuesta de hoy" }]);
  });

  it("con un id privado de WhatsApp («…@lid») busca el teléfono antes de decidir", async () => {
    const r = await atenderEvento(mensaje({ from: "999@lid", body: "reporte" }), deps(), reloj);
    expect(r.atendido).toBe(true);
    expect(enviados[0].texto).toBe("respuesta de ayer");
  });

  it("a un número que no está en la lista no le contesta nada", async () => {
    const r = await atenderEvento(mensaje({ from: "5215550000000@c.us", body: "hoy" }), deps(), reloj);
    expect(r).toMatchObject({ atendido: false, motivo: "no_autorizado" });
    expect(enviados).toEqual([]);
  });

  it("en el grupo de avisos contesta las palabras clave a cualquiera", async () => {
    const r = await atenderEvento(mensaje({ from: GRUPO, author: "5215550000000@c.us", isGroup: true, body: "semana" }), deps(), reloj);
    expect(r.atendido).toBe(true);
    expect(enviados[0].chatId).toBe(GRUPO);
  });

  it("pero no la plática del grupo, ni otros grupos", async () => {
    expect((await atenderEvento(mensaje({ from: GRUPO, isGroup: true, body: "ya vamos para allá" }), deps(), reloj)).motivo).toBe("no_es_para_el_bot");
    expect((await atenderEvento(mensaje({ from: "120363999@g.us", isGroup: true, body: "hoy" }), deps(), reloj)).motivo).toBe("otro_grupo");
    expect(enviados).toEqual([]);
  });

  it("nunca contesta sus propios mensajes (así no se habla a sí mismo)", async () => {
    const r = await atenderEvento(mensaje({ from: GRUPO, fromMe: true, body: "hoy" }), deps(), reloj);
    expect(r.motivo).toBe("propio");
    expect(enviados).toEqual([]);
  });

  it("apagado, o con las respuestas apagadas, no contesta", async () => {
    expect((await atenderEvento(mensaje({ from: GRUPO, body: "hoy" }), deps({ activo: false }), reloj)).motivo).toBe("apagado");
    expect((await atenderEvento(mensaje({ from: GRUPO, body: "hoy" }), deps({ responder: false }), reloj)).motivo).toBe("apagado");
  });

  it("ni fotos, ni estados, ni otros eventos", async () => {
    expect((await atenderEvento(mensaje({ from: GRUPO, type: "image", body: "" }), deps(), reloj)).motivo).toBe("sin_texto");
    expect((await atenderEvento(mensaje({ from: "status@broadcast", body: "hoy" }), deps(), reloj)).motivo).toBe("no_es_chat");
    expect((await atenderEvento({ event: "session.status", data: {} }, deps(), reloj)).motivo).toBe("evento");
  });
});

describe("la pregunta libre", () => {
  it("en privado va a la IA y se contesta con lo que dijo", async () => {
    await atenderEvento(mensaje({ from: "5214441234567@c.us", body: "¿Qué parcela va mejor?" }), deps(), reloj);
    expect(preguntas).toEqual(["¿Qué parcela va mejor?"]);
    expect(enviados[0].texto).toBe("*La Loma* lleva 1,200 kg.");
  });

  it("sin IA (sin clave o sin saldo) no se queda callado: manda el menú", async () => {
    await atenderEvento(mensaje({ from: "5214441234567@c.us", body: "¿Qué parcela va mejor?" }), deps({}, null), reloj);
    expect(enviados[0].texto).toContain("No pude contestar eso ahorita.");
    expect(enviados[0].texto).toContain("respuesta de ayuda");
  });

  it("tiene tope por hora: a la pregunta 13 ya no llama a la IA", async () => {
    const d = deps();
    for (let i = 0; i < 13; i++) await atenderEvento(mensaje({ from: "5214441234567@c.us", body: `pregunta número ${i}` }), d, reloj + i);
    expect(preguntas).toHaveLength(12);
    expect(enviados).toHaveLength(13);
  });
});

describe("el webhook", () => {
  const cuerpo = Buffer.from(JSON.stringify(mensaje({ from: GRUPO, isGroup: true, body: "hoy" })));
  const firma = (secreto: string, b = cuerpo) => "sha256=" + createHmac("sha256", secreto).update(b).digest("hex");

  beforeEach(() => {
    fila = { webhookSecretEnc: "cifrado:secreto-de-prueba", webhookId: "w1" };
  });

  it("sin firma, o con otra, se rechaza", async () => {
    expect((await recibirWebhook(cuerpo, {})).status).toBe(401);
    expect((await recibirWebhook(cuerpo, { "x-openwa-signature": firma("otro") })).status).toBe(401);
    // La firma es sobre los bytes EXACTOS: un espacio de más ya no coincide
    expect((await recibirWebhook(Buffer.from(cuerpo.toString() + " "), { "x-openwa-signature": firma("secreto-de-prueba") })).status).toBe(401);
  });

  it("con la firma buena se acepta, y la misma llave de idempotencia no se atiende dos veces", async () => {
    const cab = { "x-openwa-signature": firma("secreto-de-prueba"), "x-openwa-idempotency-key": "evt-123" };
    const primera = await recibirWebhook(cuerpo, cab);
    expect(primera.status).toBe(200);
    expect(typeof primera.despues).toBe("function");
    const segunda = await recibirWebhook(cuerpo, cab);
    expect(segunda.status).toBe(200);
    expect(segunda.despues).toBeUndefined();
  });

  it("sin webhook conectado (sin secreto) nada pasa", async () => {
    fila = null;
    expect((await recibirWebhook(cuerpo, { "x-openwa-signature": firma("secreto-de-prueba") })).status).toBe(401);
  });
});
