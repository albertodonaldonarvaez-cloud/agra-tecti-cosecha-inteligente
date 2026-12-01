/**
 * El ciclo de cada caja por su fecha, y los códigos que se renombraron de más.
 *
 * Lo que se cuida: el folio vuelve a empezar en cada ciclo, así que la
 * 01-000001 del ciclo nuevo y la del pasado tienen que vivir juntas sin que una
 * le cambie el código a la otra. Y una caja que de verdad se repite dentro de
 * su ciclo se sigue quedando renombrada.
 */
import { describe, it, expect } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  codigoAntesDelRenombre,
  expresionDeCiclo,
  planearDevoluciones,
} from "./ciclosDeCajas";
import { cicloDeFecha, rangosDeCiclo } from "../shared/ciclos";

const dialecto = new MySqlDialect();

describe("expresionDeCiclo", () => {
  it("sin ciclos, ninguna caja tiene ciclo", () => {
    expect(dialecto.sqlToQuery(expresionDeCiclo([])).sql).toBe("NULL");
  });

  it("pregunta los rangos en el mismo orden que cicloDeFecha", () => {
    // El nuevo arrancó con el anterior todavía abierto: el traslape es del nuevo
    const ciclos = [
      { id: 2, startDate: "2026-11-15", endDate: null },
      { id: 1, startDate: "2026-01-10", endDate: null },
    ];
    const rangos = rangosDeCiclo(ciclos, "2026-12-01");
    const { sql, params } = dialecto.sqlToQuery(expresionDeCiclo(rangos));

    expect(sql).toContain("CASE");
    expect(sql).toContain("DATE(submissionTime) BETWEEN");
    expect(params).toEqual(["2026-11-15", "2026-12-01", 2, "2026-01-10", "2026-11-14", 1]);

    // El primer WHEN que coincide da lo mismo que la pantalla de cajas
    expect(cicloDeFecha("2026-11-20", rangos)).toBe(2);
    expect(cicloDeFecha("2026-11-14", rangos)).toBe(1);
  });

  it("un rango que se quedó sin días no se pregunta", () => {
    const { params } = dialecto.sqlToQuery(
      expresionDeCiclo([
        { id: 3, desde: "2026-05-01", hasta: "2026-04-30" },
        { id: 4, desde: "2026-05-01", hasta: "2026-06-30" },
      ]),
    );
    expect(params).toEqual(["2026-05-01", "2026-06-30", 4]);
  });
});

describe("codigoAntesDelRenombre", () => {
  it("reconoce lo que hace la auto-resolución: un número pegado al final", () => {
    expect(codigoAntesDelRenombre("01-0000011", "01-000001")).toBe("01-000001");
    expect(codigoAntesDelRenombre("01-0000012", "01-000001")).toBe("01-000001");
  });

  it("no toca códigos que alguien escribió distinto", () => {
    expect(codigoAntesDelRenombre("02-000001", "01-000001")).toBeNull();
    expect(codigoAntesDelRenombre("01-000001-A", "01-000001")).toBeNull();
    expect(codigoAntesDelRenombre("01-000001123", "01-000001")).toBeNull();
  });

  it("sin original o sin cambio no hay nada que devolver", () => {
    expect(codigoAntesDelRenombre("01-000001", null)).toBeNull();
    expect(codigoAntesDelRenombre("01-000001", "01-000001")).toBeNull();
  });
});

describe("planearDevoluciones", () => {
  it("recupera el código si el mismo número es de OTRO ciclo", () => {
    const plan = planearDevoluciones(
      [{ id: 10, boxCode: "01-0000011", originalBoxCode: "01-000001", cycleId: 2 }],
      [{ id: 1, boxCode: "01-000001", cycleId: 1 }],
    );
    expect(plan).toEqual([{ id: 10, de: "01-0000011", a: "01-000001" }]);
  });

  it("se queda renombrada si el código ya lo tiene otra caja de su ciclo", () => {
    const plan = planearDevoluciones(
      [{ id: 10, boxCode: "01-0000011", originalBoxCode: "01-000001", cycleId: 2 }],
      [{ id: 5, boxCode: "01-000001", cycleId: 2 }],
    );
    expect(plan).toEqual([]);
  });

  it("dos renombradas desde el mismo código en un ciclo: solo la primera lo recupera", () => {
    const plan = planearDevoluciones(
      [
        { id: 10, boxCode: "01-0000011", originalBoxCode: "01-000001", cycleId: 2 },
        { id: 11, boxCode: "01-0000012", originalBoxCode: "01-000001", cycleId: 2 },
      ],
      [{ id: 1, boxCode: "01-000001", cycleId: 1 }],
    );
    expect(plan).toEqual([{ id: 10, de: "01-0000011", a: "01-000001" }]);
  });

  it("las que no caen en ningún ciclo se comparan entre ellas", () => {
    const ocupadaSinCiclo = [{ id: 1, boxCode: "01-000001", cycleId: null }];
    expect(
      planearDevoluciones(
        [{ id: 10, boxCode: "01-0000011", originalBoxCode: "01-000001", cycleId: null }],
        ocupadaSinCiclo,
      ),
    ).toEqual([]);
    expect(
      planearDevoluciones(
        [{ id: 10, boxCode: "01-0000011", originalBoxCode: "01-000001", cycleId: 3 }],
        ocupadaSinCiclo,
      ),
    ).toHaveLength(1);
  });

  it("una edición a mano con otra forma no se revierte", () => {
    const plan = planearDevoluciones(
      [{ id: 10, boxCode: "05-000001", originalBoxCode: "01-000001", cycleId: 2 }],
      [],
    );
    expect(plan).toEqual([]);
  });
});
