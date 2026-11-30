/**
 * Qué labor es de la libreta de campo y cuál de la de invernadero, y cómo se
 * le describe el invernadero a la IA.
 *
 * Lo primero decide qué ve cada quien: si una labor de invernadero se cuela en
 * la libreta de campo, la separación no sirve; si una de campo desaparece de
 * su libreta, alguien la va a buscar y no la va a encontrar.
 */
import { describe, it, expect } from "vitest";
import { actividadEnAmbito, describirParaIA, type AnalisisDeInvernadero } from "./invernaderos";

describe("actividadEnAmbito", () => {
  const porAmbito = {
    conInvernadero: new Set([10, 30]),
    conCampo: new Set([20, 30]),
  };

  it("la labor del invernadero va solo a su libreta", () => {
    expect(actividadEnAmbito(10, "invernadero", porAmbito)).toBe(true);
    expect(actividadEnAmbito(10, "campo", porAmbito)).toBe(false);
  });

  it("la labor de campo va solo a la de campo", () => {
    expect(actividadEnAmbito(20, "campo", porAmbito)).toBe(true);
    expect(actividadEnAmbito(20, "invernadero", porAmbito)).toBe(false);
  });

  it("una labor sin parcela es de campo, como siempre fue", () => {
    expect(actividadEnAmbito(99, "campo", porAmbito)).toBe(true);
    expect(actividadEnAmbito(99, "invernadero", porAmbito)).toBe(false);
  });

  it("una labor en parcela e invernadero a la vez sale en las dos", () => {
    expect(actividadEnAmbito(30, "campo", porAmbito)).toBe(true);
    expect(actividadEnAmbito(30, "invernadero", porAmbito)).toBe(true);
  });

  it("sin invernaderos todo es campo", () => {
    const vacio = { conInvernadero: new Set<number>(), conCampo: new Set<number>() };
    expect(actividadEnAmbito(1, "campo", vacio)).toBe(true);
    expect(actividadEnAmbito(1, "invernadero", vacio)).toBe(false);
  });
});

describe("describirParaIA", () => {
  const analisis = {
    invernadero: { parcelId: 7, code: "INV1", name: "Invernadero 1", tienePoligono: true },
    ficha: {
      plantingType: "maceta", potLiters: 40, substrate: null, structureType: "macrotunel", irrigationType: "goteo",
      targetKgPerPlant: "3.5", expectedHarvestWeeks: 16, totalTrees: 600, productiveTrees: 540, newTrees: 60,
      cropId: 1, varietyId: 2, cropName: "Higo", varietyName: "Black Mission", establishedAt: "2024-03-01",
      areaM2: 2400, plantasPorM2: 0.25,
    },
    ciclo: {
      id: 3, name: "Invernadero 1 2026", startDate: "2026-08-01", endDate: null, harvestEndDate: null,
      inicioCosecha: "2026-10-05", ultimaCosecha: "2026-11-28", fase: "cosecha", diasDesdeInicio: 121,
      diasAPrimeraCosecha: 65, aforo: null,
    },
    cicloAnterior: null,
    cosecha: { cajas: 120, kg: 610.5, primeraPct: 88, segundaPct: 9, desperdicioPct: 3, kgPorCaja: 5.09, kgPorPlanta: 1.13, kgPorM2: 0.25 },
    curva: [{ semana: 0, kg: 40, cajas: 8 }, { semana: 1, kg: 75, cajas: 15 }],
    curvaAnterior: [],
    proyeccion: {
      semanaActual: 8, ritmoReciente: 82, tendencia: "estable", proximas4Semanas: 328,
      porAforo: null, porCicloAnterior: null,
      porMeta: { esperadoKg: 1890, avancePct: 32, faltanteKg: 1279.5 },
      porRitmo: null,
      estimacion: { totalKg: 1890, faltanteKg: 1279.5, metodo: "meta" },
    },
    labores: {
      hechas: 14, pendientes: 2, porTipo: { riego: 10, fertilizacion: 4 },
      ultimoRiego: "2026-11-27", ultimaFertilizacion: "2026-11-15", ultimaFitosanitaria: null, ultimaPoda: null,
      insumos: [{ nombre: "Nitrato de calcio", unidad: "kg", total: 12, veces: 3 }],
    },
    notas: { abiertas: 0, urgentes: 0, recientes: [] },
    cortadoras: [],
  } as unknown as AnalisisDeInvernadero;

  const texto = describirParaIA(analisis, "2026-11-30");

  it("dice las cosas con nombre, no con el valor guardado", () => {
    expect(texto).toContain("Tipo de plantación: Maceta");
    expect(texto).toContain("Estructura: Macrotúnel");
    expect(texto).toContain("Higo Black Mission");
    expect(texto).toContain("por meta de kilos por planta");
  });

  it("no le pasa huecos ni 'null' a la IA", () => {
    expect(texto).not.toMatch(/\bnull\b|\bundefined\b/);
    // El sustrato no se capturó: la línea no aparece en vez de salir vacía
    expect(texto).not.toContain("Sustrato");
  });

  it("le recuerda que es cultivo protegido y sin satélite", () => {
    expect(texto).toContain("no tiene datos satelitales");
  });
});
