/**
 * Las guardas del agua que no vienen del motor de origen: son propias de este
 * sistema, donde el clima y las capturas se LEEN de la base (allá se piden en
 * el momento) y donde lo que sale va también a agentes externos.
 *
 *   · el clima atrasado no se da por actual;
 *   · una captura de Sentinel-2 a medio nublar no entra al NDVI de hoy;
 *   · el balance se lee sobre el porcentaje que se enseña;
 *   · "hace 1 día" va en singular;
 *   · a un agente no le llega el porcentaje que no se debe juzgar.
 */
import { describe, it, expect } from "vitest";
import {
  DESPEJADO_MIN_NDVI, DIAS_CLIMA_VIEJO, aguaDeParcela, balanceSemanal, demandaDelCultivo, ndviDeHoy, semanaVigente,
  ventanaSemana, type EntradaDeAgua, type LecturaNdvi,
} from "./aguaCalculo";
import { describirAguaParaIA, hace, revisarCifrasDeAgua } from "./aguaTexto";
import { DISTANCIA_A_TECHOS_M, esParcelaChica, pixelesDeParcela, quitarTechos, recuadro, rejillaAnclada } from "./termico";
import { textosDeAgua } from "./aguaParcela";
import { aguaParaAgente, serieParaAgente } from "./api/agua";
import type { DiaDeClima } from "./et0Referencia";

const HOY = "2026-05-20";
const menos = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T00:00:00Z") - dias * 86400000).toISOString().slice(0, 10);

/** Siete días de clima que terminan en `hasta`, con ET0 de 5 mm y sin lluvia */
function semana(hasta: string, lluvias: (number | null)[] = [0, 0, 0, 0, 0, 0, 0]): DiaDeClima[] {
  return lluvias.map((precip, i) => ({ date: menos(hasta, 6 - i), tempMax: 32, tempMin: 16, precip, et0: 5 }));
}

const captura = (dias: number, ndvi: number, despejadoPct: number | null = 100): LecturaNdvi => ({ fecha: menos(HOY, dias), ndvi, despejadoPct });

/** Una parcela grande con tres pasadas despejadas recientes y la huerta con hoja */
function entrada(p: Partial<EntradaDeAgua> = {}): EntradaDeAgua {
  return {
    hoy: HOY,
    clima: semana(menos(HOY, 2)),
    termico: {
      pasadas: [
        { fecha: menos(HOY, 20), ok: true, etf: 0.6 },
        { fecha: menos(HOY, 12), ok: true, etf: 0.7 },
        { fecha: menos(HOY, 4), ok: true, etf: 0.8 },
      ],
      margenM: 60,
      chica: false,
    },
    ndvi: [captura(12, 0.7), captura(7, 0.7), captura(2, 0.7)],
    podas: [],
    ultimoRiego: null,
    ...p,
  };
}

describe("el clima atrasado no se da por actual", () => {
  it("con el clima al día (termina antier) hay semana, demanda y ET real", () => {
    const a = aguaDeParcela(entrada());
    expect(a.demanda.ok).toBe(true);
    expect(a.balance.ok).toBe(true);
    expect(a.real.ok).toBe(true);
  });

  it(`a los ${DIAS_CLIMA_VIEJO} días todavía vale; un día después ya no`, () => {
    expect(semanaVigente(semana(menos(HOY, DIAS_CLIMA_VIEJO)), HOY)).not.toBeNull();
    expect(semanaVigente(semana(menos(HOY, DIAS_CLIMA_VIEJO + 1)), HOY)).toBeNull();
    // La ventana a secas sigue existiendo: es la que fecha cada pasada vieja de la gráfica
    expect(ventanaSemana(semana(menos(HOY, DIAS_CLIMA_VIEJO + 1)), HOY)).not.toBeNull();
  });

  it("con tres semanas sin clima nuevo no hay demanda ni balance, y la ET real dice que falta el clima", () => {
    const a = aguaDeParcela(entrada({ clima: semana(menos(HOY, 21)) }));
    expect(a.demanda).toEqual({ ok: false, motivo: "sin_clima" });
    expect(a.balance).toEqual({ ok: false, motivo: "sin_clima" });
    expect(a.real).toEqual({ ok: false, motivo: "sin_et0" });
    // Y a la IA se le dice, sin una sola cifra en mm/día
    const texto = describirAguaParaIA(a);
    expect(texto).toContain("Demanda del cultivo: no se calculó");
    expect(texto).toContain("ET REAL: sin medición");
    expect(texto).not.toMatch(/\d\s*mm\/día/);
  });
});

describe("una captura a medio nublar no entra al NDVI de hoy", () => {
  it(`por debajo de ${DESPEJADO_MIN_NDVI} % despejado se ignora: lo que mide es nube`, () => {
    const limpio = ndviDeHoy([captura(12, 0.7), captura(7, 0.7)], HOY);
    const conNube = ndviDeHoy([captura(12, 0.7), captura(7, 0.7), captura(2, 0.25, 30)], HOY);
    expect(limpio.ok && conNube.ok).toBe(true);
    if (limpio.ok && conNube.ok) {
      expect(conNube.ndvi).toBe(limpio.ndvi);
      // La última imagen útil sigue siendo la de hace 7 días
      expect(conNube.fecha).toBe(menos(HOY, 7));
      expect(conNube.dias).toBe(7);
    }
  });

  it("en el límite exacto y sin dato de nubosidad sí cuenta", () => {
    const enElLimite = ndviDeHoy([captura(3, 0.5, DESPEJADO_MIN_NDVI)], HOY);
    const sinDato = ndviDeHoy([captura(3, 0.5, null)], HOY);
    expect(enElLimite.ok).toBe(true);
    expect(sinDato.ok).toBe(true);
  });

  it("si todas las capturas están nubladas no hay NDVI de hoy y la demanda sale del Kc de tabla, sin juzgar", () => {
    const a = aguaDeParcela(entrada({ ndvi: [captura(7, 0.3, 20), captura(2, 0.28, 10)] }));
    expect(a.demanda.ok && a.demanda.kcFuente).toBe("tabla");
    expect(a.real.ok && a.real.lectura).toBeNull();
    expect(a.real.ok && a.real.sinJuicioPor).toBe("demanda_sin_imagen");
  });
});

describe("el balance se lee sobre el porcentaje que se enseña", () => {
  // Demanda: ET0 5 × Kc 0.90 (NDVI 0.80) = 4.50 mm/día → 31.5 mm en la semana
  const lecturaPlena = ndviDeHoy([captura(2, 0.8)], HOY);

  it("49.5 % o más se enseña como 50 % y se lee 'parcial', nunca 'menos de la mitad'", () => {
    // Un solo día de 19.6 mm: efectiva 15.68 mm → 49.8 % de 31.5 mm
    const clima = semana(menos(HOY, 2), [0, 0, 19.6, 0, 0, 0, 0]);
    const b = balanceSemanal(clima, demandaDelCultivo(clima, lecturaPlena, HOY), HOY);
    expect(b.ok).toBe(true);
    if (b.ok) {
      expect(b.cubrePct).toBe(50);
      expect(b.lectura).toBe("parcial");
    }
  });

  it("el balance es la resta de las dos cifras tal como se enseñan", () => {
    const clima = semana(menos(HOY, 2));
    const b = balanceSemanal(clima, demandaDelCultivo(clima, lecturaPlena, HOY), HOY);
    expect(b.ok).toBe(true);
    if (b.ok) expect(b.balanceMm).toBe(Math.round((b.lluviaEfectivaMm - b.etcMm) * 10) / 10);
  });
});

describe("'hace N días' en buen español", () => {
  it("hoy, un día en singular, y de ahí en adelante en plural", () => {
    expect(hace(0)).toBe("hoy");
    expect(hace(1)).toBe("hace 1 día");
    expect(hace(7)).toBe("hace 7 días");
  });

  it("una pasada de ayer no sale como 'hace 1 días' en lo que lee la IA", () => {
    const e = entrada();
    e.termico.pasadas.push({ fecha: menos(HOY, 1), ok: true, etf: 0.75 });
    const texto = describirAguaParaIA(aguaDeParcela(e));
    expect(texto).toContain("(hace 1 día)");
    expect(texto).not.toContain("hace 1 días");
  });
});

describe("lo que lee un agente por la API", () => {
  it("con veredicto: las cifras llevan su unidad en el nombre y el porcentaje viaja", () => {
    const a = aguaDeParcela(entrada());
    const r = aguaParaAgente(7, "La Loma", a, textosDeAgua(a));
    expect(r.hayMedicion).toBe(true);
    expect(r.etRealMmDia).toBe(a.real.ok ? a.real.etReal : null);
    expect(r.demandaEtcMmDia).toBe(a.demanda.ok ? a.demanda.etc : null);
    expect(r.veredicto).toBe(a.real.ok ? a.real.lectura : null);
    expect(r.veredicto).not.toBeNull();
    expect(typeof r.porcentajeDeLaDemanda).toBe("number");
    expect(r.noSeComparaPorque).toBeNull();
    expect(r.balanceDeLaSemana?.incluyeRiegoAplicado).toBe(false);
  });

  it("sin juicio (parcela chica para el pixel térmico): el porcentaje NO viaja y se dice por qué", () => {
    const e = entrada();
    e.termico.margenM = 30;
    const a = aguaDeParcela(e);
    expect(a.real.ok && a.real.pctDemanda).not.toBeNull(); // el cálculo sí lo tiene…
    const r = aguaParaAgente(7, "La Loma", a, textosDeAgua(a));
    expect(r.porcentajeDeLaDemanda).toBeNull(); // …pero no sale
    expect(r.veredicto).toBeNull();
    expect(r.noSeComparaPorque).toContain("No se compara con la demanda");
    expect(r.etRealMmDia).not.toBeNull();
  });

  it("sin medición: ninguna cifra de ET real, nunca un cero, y el motivo en palabras", () => {
    const a = aguaDeParcela(entrada({ termico: { pasadas: [], margenM: null, chica: false } }));
    const r = aguaParaAgente(7, "La Loma", a, textosDeAgua(a));
    expect(r.hayMedicion).toBe(false);
    expect(r.etRealMmDia).toBeNull();
    expect(r.porcentajeDeEt0).toBeNull();
    expect(r.porcentajeDeLaDemanda).toBeNull();
    expect(r.sinMedicionPorque).toContain("Todavía no se ha medido");
    expect(serieParaAgente(a)).toEqual([]);
  });

  it("la serie lleva el porcentaje de la ET0 de cada pasada, de la más vieja a la más nueva", () => {
    const s = serieParaAgente(aguaDeParcela(entrada()));
    expect(s.map((p) => p.porcentajeDeEt0)).toEqual([60, 70, 80]);
    expect(s.map((p) => p.fecha)).toEqual([menos(HOY, 20), menos(HOY, 12), menos(HOY, 4)]);
  });
});

describe("una caída del NDVI sin confirmar se dice, no se esconde", () => {
  const conCaida = entrada({ ndvi: [captura(25, 0.55), captura(15, 0.56), captura(5, 0.38, 95)] });

  it("el bloque da los dos NDVI con su fecha, en vez de ponerle a la última imagen uno que no es el suyo", () => {
    const a = aguaDeParcela(conCaida);
    expect(a.demanda.ok && a.demanda.caidaSinConfirmar).toBe(true);
    expect(a.demanda.ok && a.demanda.ndviUltima).toBe(0.38);
    const t = describirAguaParaIA(a);
    expect(t).toContain("dio 0.38, una caída sin confirmar");
    expect(t).not.toMatch(/NDVI 0\.5\d, imagen del/);
  });

  it("con la poda en la libreta la caída se confirma y manda la última imagen", () => {
    const a = aguaDeParcela({ ...conCaida, podas: [menos(HOY, 10)] });
    expect(a.demanda.ok && a.demanda.caidaSinConfirmar).toBe(false);
    expect(a.demanda.ok && a.demanda.ndvi).toBe(0.38);
  });
});

describe("la nubosidad de la escena completa no es la de la parcela", () => {
  it("no descarta la captura aunque la escena venga nublada", () => {
    expect(ndviDeHoy([{ ...captura(3, 0.5, 30), deEscena: true }], HOY).ok).toBe(true);
    expect(ndviDeHoy([captura(3, 0.5, 30)], HOY).ok).toBe(false);
  });

  it("ni sirve para confirmar una caída, aunque haya poda", () => {
    const r = ndviDeHoy([captura(25, 0.65), captura(15, 0.66), { ...captura(5, 0.4, 95), deEscena: true }], HOY, { podas: [menos(HOY, 10)] });
    expect(r.ok && r.transicion?.confirmada).toBe(false);
    expect(r.ok && r.ndvi).toBeGreaterThan(0.6);
  });
});

describe("el balance contra la demanda máxima no afirma lo que falta", () => {
  it("sin imagen reciente: 'al menos', y sin decir que el resto salió del riego", () => {
    const t = describirAguaParaIA(aguaDeParcela(entrada({ ndvi: [], clima: semana(menos(HOY, 2), [0, 0, 12, 0, 0, 0, 0]) })));
    expect(t).toContain("contra una demanda MÁXIMA de 31.5 mm (la lluvia efectiva cubrió al menos el 30 %)");
    expect(t).not.toContain("menos de la mitad");
  });
});

describe("la revisión de la respuesta, con lo que de verdad escribe el modelo", () => {
  const medida = aguaDeParcela(entrada());
  const vieja = aguaDeParcela(entrada({ termico: { pasadas: [{ fecha: menos(HOY, 25), ok: true, etf: 0.5 }], margenM: 60, chica: false } }));
  const pendiente = aguaDeParcela(entrada({ termico: { pasadas: [], margenM: null, chica: false } }));

  it.each([
    "- **ET real:** sin medición (todavía no se ha medido ninguna pasada de Landsat).",
    "En cuanto a la ET real: todavía no hay medición del satélite.",
    "Sobre el agua. ET real: no disponible.",
    "El consumo real de fertilizante fue menor al planeado (20 kg de 30 kg).",
  ])("sin medición, no es falta: %s", (texto) => {
    expect(revisarCifrasDeAgua(texto, [pendiente])).toEqual([]);
  });

  it("afirmar una ET real sin medición sí lo es", () => {
    expect(revisarCifrasDeAgua("La ET real va por debajo de lo esperado.", [pendiente])).toHaveLength(1);
    expect(revisarCifrasDeAgua("El consumo real de agua es bajo.", [pendiente])).toHaveLength(1);
  });

  it("la lluvia del pronóstico no es una cifra de evapotranspiración", () => {
    expect(revisarCifrasDeAgua("Se esperan 12.0 mm/día de lluvia el jueves.", [medida])).toEqual([]);
  });

  it("las otras formas de escribir la unidad también se revisan", () => {
    for (const t of ["usó 9.99 mm al día", "usó 9.99 mm diarios", "usó 9.99 mm/d"]) expect(revisarCifrasDeAgua(t, [medida])).toHaveLength(1);
  });

  it("un porcentaje contra la demanda que el bloque ocultó (pasada vieja) se marca; el de la ET0 no", () => {
    expect(vieja.real.ok && vieja.real.lectura).toBeNull();
    expect(revisarCifrasDeAgua("Usa apenas el 30 % de la ETc: es muy baja.", [vieja])).toHaveLength(1);
    expect(revisarCifrasDeAgua("La ET real es el 50 % de la ET0.", [vieja])).toEqual([]);
  });
});

describe("quitarTechos: un invernadero dentro de la parcela no se mide", () => {
  const cuadro = (lat: number, lng: number, d: number) => [
    { lat, lng }, { lat, lng: lng + d }, { lat: lat - d, lng: lng + d }, { lat: lat - d, lng },
  ];
  const parcela = cuadro(18.706, -99.205, 0.004);
  const g = rejillaAnclada({ lat: 18.7, lng: -99.2 }, recuadro(parcela), 30);
  const pix = pixelesDeParcela(parcela, g);

  it("quita los pixeles bajo el techo y los pegados a él, y deja los demás", () => {
    const limpio = quitarTechos(pix, g, [cuadro(18.7045, -99.2035, 0.001)]);
    expect(limpio.indices.length).toBeLessThan(pix.indices.length);
    expect(limpio.indices.length).toBeGreaterThanOrEqual(6);
    expect(limpio.margenM).toBe(pix.margenM);
    expect(limpio.indices.every((i) => pix.indices.includes(i))).toBe(true);
    expect(DISTANCIA_A_TECHOS_M).toBe(60);
  });

  it("si el techo cubre casi todo, lo que queda no alcanza y la parcela no se mide", () => {
    expect(esParcelaChica(quitarTechos(pix, g, [cuadro(18.7058, -99.2048, 0.0036)]))).toBe(true);
  });

  it("sin techos, o con uno lejos, no cambia nada", () => {
    expect(quitarTechos(pix, g, [])).toBe(pix);
    expect(quitarTechos(pix, g, [cuadro(18.73, -99.17, 0.001)])).toBe(pix);
  });
});
