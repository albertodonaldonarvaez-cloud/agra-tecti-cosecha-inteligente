/**
 * El nombre de la cortadora según el ciclo.
 *
 * Lo que se cuida: que el nombre de un ciclo no se le pegue a otro (la #12 de
 * este año no es la de la temporada pasada) y que, mientras no se capturen
 * nombres por ciclo, todo se siga viendo como antes.
 */
import { describe, it, expect } from "vitest";
import { crearNombrador, etiquetaDeCortadora } from "../shared/cortadoras";

const nombrador = crearNombrador({
  globales: [
    { number: 12, customName: "Juan" },
    { number: 15, customName: "  " },
    { number: 20, customName: "Lupe" },
  ],
  porCiclo: [
    { cycleId: 2, harvesterNumber: 12, name: "Pedro" },
    { cycleId: 2, harvesterNumber: 20, name: "Lupe" },
    { cycleId: 2, harvesterNumber: 15, name: "Rosa" },
  ],
});

describe("crearNombrador", () => {
  it("cada ciclo con su nombre", () => {
    expect(nombrador.enCiclo(12, 2)).toBe("Pedro");
  });

  it("un ciclo sin nombres propios sigue con el general de siempre", () => {
    expect(nombrador.enCiclo(12, 1)).toBe("Juan");
    expect(nombrador.enCiclo(12, null)).toBe("Juan");
  });

  it("un nombre general en blanco no cuenta", () => {
    expect(nombrador.enCiclo(15, 1)).toBeNull();
    expect(nombrador.enCiclo(15, 2)).toBe("Rosa");
  });

  it("propioDelCiclo no cae al general", () => {
    expect(nombrador.propioDelCiclo(12, 1)).toBeNull();
    expect(nombrador.propioDelCiclo(12, 2)).toBe("Pedro");
  });

  it("en un periodo de dos ciclos dice los dos nombres, o uno si no cambió", () => {
    expect(nombrador.enCiclos(12, [1, 2])).toBe("Juan / Pedro");
    expect(nombrador.enCiclos(20, [1, 2])).toBe("Lupe");
    expect(nombrador.enCiclos(99, [1, 2])).toBeNull();
  });
});

describe("etiquetaDeCortadora", () => {
  it("nombre, tipo especial o número", () => {
    expect(etiquetaDeCortadora(12, "Pedro")).toBe("Pedro");
    expect(etiquetaDeCortadora(98, null)).toBe("Segunda Calidad");
    expect(etiquetaDeCortadora(7, null)).toBe("Cortadora #7");
  });
});
