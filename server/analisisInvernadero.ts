// ============================================================
// Perspectiva de cosecha de un invernadero
//
// Cuánto falta por cosechar no se puede saber con certeza, pero sí se puede
// estimar por varios caminos y decir de cuál salió cada número:
//
//   · Aforo: el conteo de muestra de frutos que quedan por planta × lo que
//     pesa un fruto × las plantas en producción. Es el método de campo de
//     toda la vida y el más confiable si el conteo es reciente.
//   · Ciclo anterior: si a estas alturas del ciclo pasado se llevaba X y hoy
//     se lleva el 10% más, el ciclo cerraría cerca del 10% arriba.
//   · Meta por planta: lo que se espera de cada planta × las plantas.
//   · Ritmo actual: si se mantiene lo que se cosechó las últimas semanas
//     durante las semanas que suele durar la cosecha.
//
// Todo aquí es puro —recibe números y devuelve números— para poder probarlo
// sin base de datos. Juntar los datos lo hace server/invernaderos.ts.
// ============================================================

/** Una semana de cosecha; la semana 0 es la de la primera caja del ciclo */
export interface SemanaDeCosecha {
  semana: number;
  kg: number;
  cajas: number;
}

export interface Aforo {
  fecha: string;
  frutosPorPlanta: number;
  pesoFrutoG: number;
  /** Kilos ya cosechados en el ciclo hasta el día del aforo, inclusive */
  kgHastaAforo: number;
}

export interface DatosDeProyeccion {
  hoy: string;
  /** Primera caja del ciclo; null si todavía no se cosecha */
  inicioCosecha: string | null;
  /** El ciclo ya terminó o su cosecha se dio por finalizada */
  cosechaTerminada: boolean;
  kgCosechados: number;
  semanas: SemanaDeCosecha[];
  semanasAnterior: SemanaDeCosecha[] | null;
  kgTotalAnterior: number | null;
  plantasProductivas: number | null;
  metaKgPorPlanta: number | null;
  /** Duración esperada de la cosecha; si no se capturó, la del ciclo anterior */
  semanasEsperadas: number | null;
  aforo: Aforo | null;
}

export type MetodoDeEstimacion = "aforo" | "ciclo_anterior" | "meta" | "ritmo";

export interface Proyeccion {
  /** Semanas desde la primera caja (0 = la primera semana) */
  semanaActual: number | null;
  /** Promedio de kilos por semana en las últimas semanas completas */
  ritmoReciente: number | null;
  tendencia: "sube" | "baja" | "estable" | null;
  /** Lo que saldría en las próximas 4 semanas al ritmo reciente */
  proximas4Semanas: number | null;
  porAforo: { kgPendientes: number; totalEstimado: number; diasDesdeAforo: number } | null;
  porCicloAnterior: { semana: number; kgActual: number; kgAnterior: number; diferenciaPct: number; totalEstimado: number } | null;
  porMeta: { esperadoKg: number; avancePct: number; faltanteKg: number } | null;
  porRitmo: { semanasRestantes: number; totalEstimado: number } | null;
  /** La estimación más confiable de las que se pudieron hacer */
  estimacion: { totalKg: number; faltanteKg: number; metodo: MetodoDeEstimacion } | null;
}

/** Un aforo más viejo que esto ya no describe lo que hay en las plantas */
export const AFORO_VIGENTE_DIAS = 30;

function diasEntre(desde: string, hasta: string): number {
  return Math.round((new Date(hasta + "T12:00:00").getTime() - new Date(desde + "T12:00:00").getTime()) / 86400000);
}

const redondear = (n: number) => Math.round(n * 10) / 10;

/** Los kilos de cada semana de la 0 a la `hasta` (sin incluirla), con ceros donde no hubo cajas */
function kilosPorSemana(semanas: SemanaDeCosecha[], hasta: number): number[] {
  const kg = new Array(Math.max(0, hasta)).fill(0);
  for (const s of semanas) if (s.semana >= 0 && s.semana < hasta) kg[s.semana] += s.kg;
  return kg;
}

export function proyectarCosecha(d: DatosDeProyeccion): Proyeccion {
  const vacia: Proyeccion = {
    semanaActual: null, ritmoReciente: null, tendencia: null, proximas4Semanas: null,
    porAforo: null, porCicloAnterior: null, porMeta: null, porRitmo: null, estimacion: null,
  };

  const semanaActual = d.inicioCosecha ? Math.max(0, Math.floor(diasEntre(d.inicioCosecha, d.hoy) / 7)) : null;
  const p: Proyeccion = { ...vacia, semanaActual };

  // ── Ritmo: solo semanas completas. La semana en curso a medias haría parecer
  // que la cosecha se desplomó cada lunes.
  if (semanaActual !== null && semanaActual > 0) {
    const completas = kilosPorSemana(d.semanas, semanaActual);
    const ultimas = completas.slice(-4);
    p.ritmoReciente = redondear(ultimas.reduce((s, k) => s + k, 0) / ultimas.length);

    if (completas.length >= 4) {
      const recientes = (completas[completas.length - 1] + completas[completas.length - 2]) / 2;
      const previas = (completas[completas.length - 3] + completas[completas.length - 4]) / 2;
      if (previas > 0) {
        const razon = recientes / previas;
        p.tendencia = razon > 1.15 ? "sube" : razon < 0.85 ? "baja" : "estable";
      } else if (recientes > 0) {
        p.tendencia = "sube";
      }
    }
    if (!d.cosechaTerminada) p.proximas4Semanas = redondear(p.ritmoReciente * 4);
  }

  const plantas = d.plantasProductivas && d.plantasProductivas > 0 ? d.plantasProductivas : null;

  // ── Aforo
  if (d.aforo && plantas && d.aforo.frutosPorPlanta >= 0 && d.aforo.pesoFrutoG > 0) {
    const kgPendientes = (plantas * d.aforo.frutosPorPlanta * d.aforo.pesoFrutoG) / 1000;
    p.porAforo = {
      kgPendientes: redondear(kgPendientes),
      totalEstimado: redondear(d.aforo.kgHastaAforo + kgPendientes),
      diasDesdeAforo: diasEntre(d.aforo.fecha, d.hoy),
    };
  }

  // ── Ciclo anterior, a la misma semana de cosecha (solo semanas completas)
  if (semanaActual !== null && semanaActual > 0 && d.semanasAnterior && d.kgTotalAnterior && d.kgTotalAnterior > 0) {
    const kgActual = kilosPorSemana(d.semanas, semanaActual).reduce((s, k) => s + k, 0);
    const kgAnterior = kilosPorSemana(d.semanasAnterior, semanaActual).reduce((s, k) => s + k, 0);
    if (kgAnterior > 0) {
      const razon = kgActual / kgAnterior;
      p.porCicloAnterior = {
        semana: semanaActual,
        kgActual: redondear(kgActual),
        kgAnterior: redondear(kgAnterior),
        diferenciaPct: Math.round((razon - 1) * 100),
        // Lo que ya se cosechó no puede quedar por encima de la estimación
        totalEstimado: redondear(Math.max(d.kgCosechados, d.kgTotalAnterior * razon)),
      };
    }
  }

  // ── Meta por planta
  if (plantas && d.metaKgPorPlanta && d.metaKgPorPlanta > 0) {
    const esperadoKg = plantas * d.metaKgPorPlanta;
    p.porMeta = {
      esperadoKg: redondear(esperadoKg),
      avancePct: Math.round((d.kgCosechados / esperadoKg) * 100),
      faltanteKg: redondear(Math.max(0, esperadoKg - d.kgCosechados)),
    };
  }

  // ── Ritmo sostenido hasta que termine la cosecha
  if (semanaActual !== null && p.ritmoReciente !== null && d.semanasEsperadas && !d.cosechaTerminada) {
    const semanasRestantes = Math.max(0, d.semanasEsperadas - (semanaActual + 1));
    p.porRitmo = {
      semanasRestantes,
      totalEstimado: redondear(d.kgCosechados + p.ritmoReciente * semanasRestantes),
    };
  }

  // ── La más confiable de las disponibles
  const aforoVigente = p.porAforo && p.porAforo.diasDesdeAforo <= AFORO_VIGENTE_DIAS ? p.porAforo : null;
  const elegida: [MetodoDeEstimacion, number] | null = d.cosechaTerminada
    ? null
    : aforoVigente ? ["aforo", aforoVigente.totalEstimado]
    : p.porCicloAnterior ? ["ciclo_anterior", p.porCicloAnterior.totalEstimado]
    : p.porMeta ? ["meta", p.porMeta.esperadoKg]
    : p.porRitmo ? ["ritmo", p.porRitmo.totalEstimado]
    : null;

  if (elegida) {
    const totalKg = Math.max(d.kgCosechados, elegida[1]);
    p.estimacion = { totalKg: redondear(totalKg), faltanteKg: redondear(totalKg - d.kgCosechados), metodo: elegida[0] };
  }

  return p;
}

/** En qué fase va un ciclo de invernadero, para el encabezado */
export function faseDelCiclo(c: {
  endDate: string | null;
  harvestEndDate: string | null;
  kgCosechados: number;
}, hoy: string): "cerrado" | "post_cosecha" | "cosecha" | "desarrollo" {
  if (c.endDate && c.endDate < hoy) return "cerrado";
  if (c.harvestEndDate) return "post_cosecha";
  if (c.kgCosechados > 0) return "cosecha";
  return "desarrollo";
}
