import { describe, it, expect } from "vitest";
import {
  deHtmlTelegram, deMarkdownTelegram, estaAutorizado, interpretar, limpiarRespuestaDelBot, menuPara, recortar,
  respuestaDeCiclo, respuestaDeHoy, respuestaDeSemana,
} from "./whatsappTexto";

describe("los avisos de Telegram, en el formato de WhatsApp", () => {
  it("el HTML pasa a *negritas* y _cursivas_, y las ligas quedan legibles", () => {
    const html = `🌾 <b>RESUMEN DE COSECHA</b>\n📦 Cajas: <b>1,250</b> &amp; más\n🌐 <i>Creada desde la web</i>\n📍 <a href="https://maps.google.com/?q=1,2">Ver ubicación</a>`;
    expect(deHtmlTelegram(html)).toBe(
      "🌾 *RESUMEN DE COSECHA*\n📦 Cajas: *1,250* & más\n🌐 _Creada desde la web_\n📍 Ver ubicación: https://maps.google.com/?q=1,2",
    );
  });

  it("no deja etiquetas sueltas ni renglones vacíos de más", () => {
    expect(deHtmlTelegram("<b>a</b><br><br><br><br><span>b</span>")).toBe("*a*\n\nb");
  });

  it("el Markdown viejo de Telegram ya es casi el de WhatsApp", () => {
    expect(deMarkdownTelegram("👤 *NOTA ASIGNADA*\n\n📋 Folio: *N-12*\n`código` [mapa](https://x.y)")).toBe(
      "👤 *NOTA ASIGNADA*\n\n📋 Folio: *N-12*\ncódigo mapa: https://x.y",
    );
  });

  it("un mensaje larguísimo se corta en un renglón, con aviso", () => {
    const largo = Array.from({ length: 400 }, (_, i) => `renglón ${i}`).join("\n");
    const r = recortar(largo, 500);
    expect(r.length).toBeLessThanOrEqual(500);
    expect(r.endsWith("…")).toBe(true);
  });
});

describe("lo que escribieron", () => {
  it.each([
    ["hoy", "hoy"], ["¿Cómo va la cosecha?", "hoy"], ["1", "hoy"], ["Cuántas cajas llevamos", "hoy"],
    ["reporte", "ayer"], ["Mándame el reporte", "ayer"], ["2", "ayer"], ["ayer", "ayer"],
    ["semana", "semana"], ["3", "semana"], ["ciclo", "ciclo"], ["4", "ciclo"],
    ["Hola", "ayuda"], ["menú", "ayuda"], ["AYUDA", "ayuda"],
  ])("«%s» → %s, en privado y en el grupo", (texto, intencion) => {
    expect(interpretar(texto, false).intencion).toBe(intencion);
    expect(interpretar(texto, true).intencion).toBe(intencion);
  });

  it("en privado, lo demás es una pregunta para la IA, tal cual la escribieron", () => {
    expect(interpretar("¿Qué parcela cosechó más esta semana?", false)).toEqual({
      intencion: "pregunta",
      pregunta: "¿Qué parcela cosechó más esta semana?",
    });
  });

  it("en el grupo, la plática no es para el bot…", () => {
    expect(interpretar("Mañana llevo las cajas vacías", true).intencion).toBe("nada");
    expect(interpretar("ya acabamos hoy en la parcela 3", true).intencion).toBe("nada");
  });

  it("…salvo que empiecen con «bot»", () => {
    expect(interpretar("Bot, ¿qué parcela cosechó más?", true)).toEqual({ intencion: "pregunta", pregunta: "¿qué parcela cosechó más?" });
    expect(interpretar("bot hoy", true).intencion).toBe("hoy");
    expect(interpretar("bot", true).intencion).toBe("ayuda");
  });

  it("un mensaje vacío o de un par de letras no es pregunta", () => {
    expect(interpretar("", false).intencion).toBe("nada");
    expect(interpretar("ok", false).intencion).toBe("ayuda");
  });
});

describe("quién puede preguntar en privado", () => {
  const lista = "444 123 4567\n+52 1 444 765 4321, 5551234567";
  it("se comparan los últimos 10 dígitos, venga como venga el número", () => {
    expect(estaAutorizado("5214441234567", lista)).toBe(true);
    expect(estaAutorizado("524447654321", lista)).toBe(true);
    expect(estaAutorizado("525551234567@c.us".replace(/\D/g, ""), lista)).toBe(true);
  });
  it("a cualquier otro, no; y sin teléfono, tampoco", () => {
    expect(estaAutorizado("524440000000", lista)).toBe(false);
    expect(estaAutorizado("", lista)).toBe(false);
    expect(estaAutorizado("5214441234567", "")).toBe(false);
  });
});

describe("las respuestas", () => {
  const t = { cajas: 125, kg: 1250.5, kgPrimera: 1150, kgSegunda: 75.5, kgDesperdicio: 25 };

  it("hoy: cajas, kilos, calidades por peso y lo que va del ciclo", () => {
    const r = respuestaDeHoy({ hoy: "2026-12-18", totales: t, ultimaCaja: null, ciclo: { nombre: "Ciclo 2026-2027", totales: { ...t, cajas: 3450, kg: 34500 } } });
    expect(r).toContain("*Cosecha de hoy* (18 dic)");
    expect(r).toContain("📦 125 cajas · ⚖️ 1,250.5 kg");
    expect(r).toContain("🟢 1ra 92% · 🟡 2da 6% · 🔴 desp. 2%");
    expect(r).toContain("En el ciclo *Ciclo 2026-2027*: 3,450 cajas · 34,500.0 kg");
  });

  it("hoy sin cajas lo dice, sin ceros", () => {
    const r = respuestaDeHoy({ hoy: "2026-12-18", totales: null, ultimaCaja: null, ciclo: null });
    expect(r).toContain("Todavía no hay cajas registradas hoy.");
    expect(r).not.toContain("0 cajas");
  });

  it("la semana trae el total y un renglón por día", () => {
    const r = respuestaDeSemana({
      desde: "2026-12-12", hasta: "2026-12-18", totales: t,
      porDia: [{ fecha: "2026-12-17", cajas: 60, kg: 600 }, { fecha: "2026-12-18", cajas: 65, kg: 650.5 }],
    });
    expect(r).toContain("*Últimos 7 días* (12 dic al 18 dic)");
    expect(r).toContain("• 17 dic: 60 cajas · 600.0 kg");
  });

  it("sin ciclo abierto lo dice", () => {
    expect(respuestaDeCiclo({ ciclo: null, mejores: [] })).toBe("No hay un ciclo de cosecha abierto en este momento.");
  });

  it("el menú ofrece la pregunta libre solo si hay IA, y en el grupo con «bot»", () => {
    expect(menuPara(false, false)).not.toContain("pregúntame");
    expect(menuPara(false, true)).toContain("pregúntame lo que quieras de la cosecha");
    expect(menuPara(true, true)).toContain("empezando con *bot*");
  });

  it("la respuesta de la IA queda en formato de WhatsApp y corta", () => {
    expect(limpiarRespuestaDelBot("## Hola\n**La Loma** lleva 1,200 kg.")).toBe("Hola\n*La Loma* lleva 1,200 kg.");
    expect(limpiarRespuestaDelBot("x".repeat(2000)).length).toBeLessThanOrEqual(700);
  });
});
