/**
 * El polígono que se dibuja en el mapa y el que se guarda tienen que ser el
 * mismo: lo que aquí se rechaza, la pantalla no lo deja guardar, y lo que se
 * acepta es lo que después leen el mapa, el satélite y la detección de cajas
 * "sin polígono".
 */
import { describe, it, expect } from "vitest";
import { areaEnMetros, leerPoligono, normalizarAnillo, poligonoDesdeAnillo } from "../shared/poligonos";

const CUADRO = [[-102.30, 21.88], [-102.29, 21.88], [-102.29, 21.89], [-102.30, 21.89]];

describe("normalizarAnillo", () => {
  it("cierra el anillo", () => {
    const a = normalizarAnillo(CUADRO)!;
    expect(a).toHaveLength(5);
    expect(a[4]).toEqual(a[0]);
  });

  it("no duplica el cierre si ya venía cerrado", () => {
    expect(normalizarAnillo([...CUADRO, CUADRO[0]])).toHaveLength(5);
  });

  it("quita las esquinas repetidas de un doble clic", () => {
    expect(normalizarAnillo([CUADRO[0], CUADRO[1], CUADRO[1], CUADRO[2]])).toHaveLength(4);
  });

  it("menos de tres esquinas no es un polígono", () => {
    expect(normalizarAnillo([CUADRO[0], CUADRO[1]])).toBeNull();
    expect(normalizarAnillo([CUADRO[0], CUADRO[0], CUADRO[0]])).toBeNull();
  });

  it("rechaza coordenadas fuera del planeta o que no son números", () => {
    expect(normalizarAnillo([[0, 0], [1, 95], [2, 2]])).toBeNull();
    expect(normalizarAnillo([[0, 0], ["a", 1], [2, 2]])).toBeNull();
    expect(normalizarAnillo("no es una lista")).toBeNull();
  });
});

describe("leerPoligono", () => {
  it("lee el GeoJSON que deja la carga de KML", () => {
    const guardado = JSON.stringify(poligonoDesdeAnillo(CUADRO));
    expect(leerPoligono(guardado)?.coordinates[0]).toHaveLength(5);
  });

  it("lee el formato viejo de lista { lat, lng }", () => {
    const viejo = JSON.stringify(CUADRO.map(([lng, lat]) => ({ lat, lng })));
    expect(leerPoligono(viejo)?.coordinates[0][0]).toEqual([-102.30, 21.88]);
  });

  it("sin polígono o ilegible es null", () => {
    expect(leerPoligono(null)).toBeNull();
    expect(leerPoligono("")).toBeNull();
    expect(leerPoligono("{roto")).toBeNull();
    expect(leerPoligono('{"type":"Point","coordinates":[0,0]}')).toBeNull();
  });
});

describe("areaEnMetros", () => {
  it("un cuadro de 0.01° en Aguascalientes mide alrededor de 1.15 km²", () => {
    const area = areaEnMetros(poligonoDesdeAnillo(CUADRO)!);
    // 0.01° de longitud a 21.9° ≈ 1,032 m; 0.01° de latitud ≈ 1,112 m
    expect(area).toBeGreaterThan(1_100_000);
    expect(area).toBeLessThan(1_200_000);
  });
});
