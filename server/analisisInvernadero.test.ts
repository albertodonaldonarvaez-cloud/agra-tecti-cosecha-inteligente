/**
 * La perspectiva de cosecha del invernadero.
 *
 * Es un número que alguien va a usar para planear cajas, gente y ventas, así
 * que lo que se cuida es que cada método diga lo que dice que hace y que el
 * elegido sea el más confiable disponible — no el más optimista.
 */
import { describe, it, expect } from "vitest";
import { proyectarCosecha, faseDelCiclo, type DatosDeProyeccion } from "./analisisInvernadero";

const BASE: DatosDeProyeccion = {
  hoy: "2026-11-30",
  inicioCosecha: "2026-10-05", // hace 56 días: va en la semana 8
  cosechaTerminada: false,
  kgCosechados: 0,
  semanas: [],
  semanasAnterior: null,
  kgTotalAnterior: null,
  plantasProductivas: null,
  metaKgPorPlanta: null,
  semanasEsperadas: null,
  aforo: null,
};

/** n semanas seguidas con los kilos dados, desde la 0 */
const semanas = (...kg: number[]) => kg.map((k, semana) => ({ semana, kg: k, cajas: Math.round(k / 5) }));

describe("ritmo y tendencia", () => {
  it("sin cosecha no hay ritmo ni estimación", () => {
    const p = proyectarCosecha({ ...BASE, inicioCosecha: null });
    expect(p.semanaActual).toBeNull();
    expect(p.ritmoReciente).toBeNull();
    expect(p.estimacion).toBeNull();
  });

  it("el ritmo es el promedio de las últimas 4 semanas completas, no la que va a medias", () => {
    // semanas 0..7 completas; la 8 va a medias con poco
    const s = [...semanas(10, 20, 30, 40, 50, 60, 70, 80), { semana: 8, kg: 5, cajas: 1 }];
    const p = proyectarCosecha({ ...BASE, semanas: s, kgCosechados: 365 });
    expect(p.semanaActual).toBe(8);
    expect(p.ritmoReciente).toBe(65); // (50+60+70+80)/4
    expect(p.tendencia).toBe("sube"); // (70+80)/2 contra (50+60)/2
    expect(p.proximas4Semanas).toBe(260);
  });

  it("una semana sin cajas cuenta como cero, no desaparece", () => {
    const p = proyectarCosecha({ ...BASE, semanas: [...semanas(40, 40, 40, 40, 40), { semana: 7, kg: 40, cajas: 8 }], kgCosechados: 240 });
    // semanas 4..7 = 40, 0, 0, 40
    expect(p.ritmoReciente).toBe(20);
  });
});

describe("métodos", () => {
  it("por meta: plantas × kilos por planta", () => {
    const p = proyectarCosecha({ ...BASE, plantasProductivas: 500, metaKgPorPlanta: 4, kgCosechados: 600 });
    expect(p.porMeta).toEqual({ esperadoKg: 2000, avancePct: 30, faltanteKg: 1400 });
  });

  it("por ciclo anterior: escala su total con la diferencia a la misma semana", () => {
    const p = proyectarCosecha({
      ...BASE,
      semanas: semanas(10, 10, 10, 10, 10, 10, 10, 10),
      semanasAnterior: semanas(8, 8, 8, 8, 8, 8, 8, 8, 20, 20),
      kgTotalAnterior: 1000,
      kgCosechados: 80,
    });
    expect(p.porCicloAnterior?.diferenciaPct).toBe(25);
    expect(p.porCicloAnterior?.totalEstimado).toBe(1250);
  });

  it("por aforo: lo cosechado al contar más lo que queda en las plantas", () => {
    const p = proyectarCosecha({
      ...BASE,
      plantasProductivas: 400,
      kgCosechados: 900,
      aforo: { fecha: "2026-11-20", frutosPorPlanta: 25, pesoFrutoG: 50, kgHastaAforo: 700 },
    });
    expect(p.porAforo).toEqual({ kgPendientes: 500, totalEstimado: 1200, diasDesdeAforo: 10 });
    expect(p.estimacion).toEqual({ totalKg: 1200, faltanteKg: 300, metodo: "aforo" });
  });

  it("por ritmo: lo cosechado más el ritmo durante las semanas que faltan", () => {
    const p = proyectarCosecha({ ...BASE, semanas: semanas(20, 20, 20, 20, 20, 20, 20, 20), kgCosechados: 160, semanasEsperadas: 12 });
    expect(p.porRitmo).toEqual({ semanasRestantes: 3, totalEstimado: 220 });
  });
});

describe("la estimación elegida", () => {
  const completo: DatosDeProyeccion = {
    ...BASE,
    semanas: semanas(10, 10, 10, 10, 10, 10, 10, 10),
    semanasAnterior: semanas(10, 10, 10, 10, 10, 10, 10, 10),
    kgTotalAnterior: 300,
    kgCosechados: 80,
    plantasProductivas: 100,
    metaKgPorPlanta: 5,
    semanasEsperadas: 20,
  };

  it("sin aforo manda el ciclo anterior sobre la meta y el ritmo", () => {
    expect(proyectarCosecha(completo).estimacion?.metodo).toBe("ciclo_anterior");
  });

  it("un aforo viejo no se usa para la estimación, aunque se sigue mostrando", () => {
    const p = proyectarCosecha({ ...completo, aforo: { fecha: "2026-09-01", frutosPorPlanta: 30, pesoFrutoG: 40, kgHastaAforo: 0 } });
    expect(p.porAforo).not.toBeNull();
    expect(p.estimacion?.metodo).toBe("ciclo_anterior");
  });

  it("nunca estima menos de lo que ya se cosechó", () => {
    const p = proyectarCosecha({ ...BASE, plantasProductivas: 10, metaKgPorPlanta: 2, kgCosechados: 50 });
    expect(p.estimacion).toEqual({ totalKg: 50, faltanteKg: 0, metodo: "meta" });
  });

  it("con la cosecha terminada ya no hay nada que estimar", () => {
    const p = proyectarCosecha({ ...completo, cosechaTerminada: true });
    expect(p.estimacion).toBeNull();
    expect(p.proximas4Semanas).toBeNull();
    expect(p.porRitmo).toBeNull();
  });
});

describe("faseDelCiclo", () => {
  const hoy = "2026-11-30";
  it("distingue las cuatro fases", () => {
    expect(faseDelCiclo({ endDate: "2026-10-01", harvestEndDate: null, kgCosechados: 0 }, hoy)).toBe("cerrado");
    expect(faseDelCiclo({ endDate: null, harvestEndDate: "2026-11-20", kgCosechados: 10 }, hoy)).toBe("post_cosecha");
    expect(faseDelCiclo({ endDate: null, harvestEndDate: null, kgCosechados: 10 }, hoy)).toBe("cosecha");
    expect(faseDelCiclo({ endDate: null, harvestEndDate: null, kgCosechados: 0 }, hoy)).toBe("desarrollo");
  });
});
