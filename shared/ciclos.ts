/**
 * A qué ciclo de producción pertenece una fecha.
 *
 * El higo se maneja por ciclos: cada uno arranca con la poda y se cierra cuando
 * termina la cosecha. Como el ciclo se define por fechas, la pertenencia de una
 * caja se deduce sola — no hace falta que nadie la capture.
 *
 * Esta regla la aplican varios lados y tiene que ser LA MISMA en todos:
 *   · la migración 0027, que rellena boxes.cycleId en lo ya capturado;
 *   · el alta de cajas desde la báscula, que resuelve el ciclo al vuelo;
 *   · el listado de cajas y el análisis diario, que separan por cosecha.
 * Si se separaran, una caja vieja y una nueva del mismo día podrían acabar en
 * ciclos distintos.
 *
 * Vive en shared/ y no en server/ por eso mismo: la pantalla agrupa cajas en el
 * navegador y tiene que decir exactamente lo mismo que el servidor.
 *
 * Todas las fechas son días de calendario "YYYY-MM-DD" en hora de México, que
 * es como ya se guardan startDate y endDate. Se comparan como texto a propósito:
 * en ese formato el orden alfabético es el orden cronológico, y así no entra en
 * juego ninguna zona horaria.
 */

export interface CicloRango {
  id: number;
  startDate: string; // "YYYY-MM-DD"
  endDate: string | null; // null = el ciclo sigue abierto
}

/**
 * Último día que le pertenece al ciclo.
 *
 * Se usa endDate y NO harvestEndDate: "se acabó la cosecha" no es lo mismo que
 * "se acabó el ciclo". Una caja rezagada, pesada después de marcar el fin de
 * cosecha, debe quedar en su ciclo y no huérfana.
 */
export function finDeCiclo(ciclo: CicloRango, hoy: string): string {
  return ciclo.endDate ?? hoy;
}

/**
 * El ciclo al que pertenece `fecha`, o null si no cae en ninguno.
 *
 * Devolver null es una respuesta legítima: entre el cierre de un ciclo y la poda
 * del siguiente hay semanas sin ciclo, y una fecha futura tampoco pertenece a
 * nada. Es mejor dejarlo en nulo —que se puede ver y corregir— que asignarlo a
 * la fuerza al ciclo más cercano y ensuciar sus cifras en silencio.
 *
 * Si dos ciclos llegaran a traslaparse por un error de captura, gana el de
 * arranque más reciente. No es que sea "lo correcto": es que la respuesta tiene
 * que ser siempre la misma, y no depender del orden en que vengan las filas.
 */
export function resolverCiclo(
  fecha: string,
  ciclos: CicloRango[],
  hoy: string,
): number | null {
  let elegido: CicloRango | null = null;

  for (const ciclo of ciclos) {
    if (fecha < ciclo.startDate) continue;
    if (fecha > finDeCiclo(ciclo, hoy)) continue;

    if (
      !elegido ||
      ciclo.startDate > elegido.startDate ||
      (ciclo.startDate === elegido.startDate && ciclo.id > elegido.id)
    ) {
      elegido = ciclo;
    }
  }

  return elegido?.id ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// El ciclo visto como un rango de fechas
//
// `resolverCiclo` contesta caja por caja, y eso sirve cuando ya se tiene la
// fila. Para FILTRAR —"enséñame las cajas de la cosecha pasada"— hace falta lo
// contrario: el pedazo de calendario que le toca a cada ciclo, para poder
// pedirle a MySQL un rango de fechas que sí use el índice de submissionTime.
//
// Los dos caminos tienen que dar el mismo resultado. Si no, la etiqueta que
// aparece en un renglón diría un ciclo y el filtro lo metería en otro, y no hay
// nada más rápido para perderle la confianza a una pantalla.
// ─────────────────────────────────────────────────────────────────────────────

export interface RangoCiclo {
  id: number;
  /** Primer día del ciclo, "YYYY-MM-DD" */
  desde: string;
  /**
   * Último día que le toca. Si sale ANTES que `desde`, el ciclo no se quedó con
   * ningún día: otro ciclo que arranca igual o después se los llevó todos. Un
   * rango vacío no rompe nada —la consulta simplemente no devuelve cajas— y
   * deja el error de captura a la vista en lugar de repartir las cajas al azar.
   */
  hasta: string;
}

/** Día anterior a una fecha "YYYY-MM-DD", sin que entre en juego ninguna zona horaria. */
export function diaAnterior(fecha: string): string {
  const d = new Date(fecha + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** ¿`b` le gana a `a` cuando las dos fechas caen en los dos ciclos? */
function leGana(a: CicloRango, b: CicloRango): boolean {
  if (b.startDate !== a.startDate) return b.startDate > a.startDate;
  return b.id > a.id;
}

/**
 * El pedazo de calendario que le toca a cada ciclo, ya resuelto el desempate.
 *
 * Con ciclos normales —que no se traslapan— cada rango es tal cual el del ciclo.
 * Cuando dos se encinan, el que arranca después se queda con el traslape
 * completo y al de antes se le recorta el final, que es lo mismo que contesta
 * `resolverCiclo` día por día.
 *
 * La única diferencia a propósito: si un ciclo se traslapara y además terminara
 * ANTES que el otro, `resolverCiclo` le devolvería los días de la cola y aquí
 * ya no, porque el rango se corta de una vez. Eso solo pasa con un ciclo metido
 * dentro de otro, que no es una cosecha sino un error de captura, y ahí importa
 * más que el filtro sea un rango contiguo que rescatar esos días.
 */
export function rangosDeCiclo(ciclos: CicloRango[], hoy: string): RangoCiclo[] {
  return ciclos.map((ciclo) => {
    const fin = finDeCiclo(ciclo, hoy);

    // El primer arranque, de los que le ganan, que caiga dentro de su rango
    let corte: string | null = null;
    for (const otro of ciclos) {
      if (otro === ciclo) continue;
      if (!leGana(ciclo, otro)) continue;
      if (otro.startDate > fin) continue;
      if (!corte || otro.startDate < corte) corte = otro.startDate;
    }

    const hasta = corte && diaAnterior(corte) < fin ? diaAnterior(corte) : fin;
    return { id: ciclo.id, desde: ciclo.startDate, hasta };
  });
}

/**
 * A qué ciclo pertenece una fecha, según los rangos ya resueltos.
 *
 * Es el mismo criterio que `resolverCiclo`, nada más que partiendo de los
 * rangos en vez de los ciclos, para que la etiqueta de un renglón y el filtro
 * de arriba no se puedan contradecir.
 */
export function cicloDeFecha(fecha: string, rangos: RangoCiclo[]): number | null {
  for (const r of rangos) {
    if (r.hasta < r.desde) continue; // rango vacío: no se queda con nada
    if (fecha >= r.desde && fecha <= r.hasta) return r.id;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// El fin de cosecha que se deduce solo
//
// Casi nadie captura a mano cuándo terminó la cosecha: se poda, se arranca el
// ciclo nuevo, y el anterior se queda con el fin de cosecha en blanco. Pero el
// dato existe — es el día de la última caja antes de que arrancara el nuevo —
// y se puede deducir igual que el inicio de cosecha se deduce con la primera.
//
// Aquí solo se decide EN QUÉ PEDAZO DE CALENDARIO buscar esa última caja; la
// búsqueda la hace el servidor contra la tabla de cajas.
// ─────────────────────────────────────────────────────────────────────────────

export interface VentanaDeCosecha {
  /** Desde qué día buscar; null = desde el principio de la historia */
  desde: string | null;
  /** Último día que todavía cuenta, inclusive */
  hasta: string;
}

/**
 * Dónde buscar la última caja de un ciclo que ya terminó.
 *
 * Devuelve null mientras el ciclo siga en curso: la cosecha puede continuar y
 * "la última caja hasta hoy" no es un fin de cosecha, es solo la de ayer.
 */
export function ventanaDeFinDeCosecha(
  cicloId: number,
  rangos: RangoCiclo[],
  hoy: string,
): VentanaDeCosecha | null {
  const r = rangos.find((x) => x.id === cicloId);
  if (!r || r.hasta < r.desde) return null; // rango vacío por un traslape
  if (r.hasta >= hoy) return null;
  return { desde: r.desde, hasta: r.hasta };
}

/**
 * Qué ciclo queda atrás cuando arranca uno nuevo en `fecha`, y dónde buscar su
 * última caja.
 *
 * Es el ciclo más reciente que arrancó antes. Si sigue abierto, el alta del
 * nuevo lo cierra el día anterior (ver cycles.create), así que su cosecha
 * llega hasta ese día; si ya estaba cerrado, hasta su propio fin. Sin ciclos
 * anteriores se busca en toda la historia: la última cosecha antes de la poda
 * sigue siendo un dato útil aunque no tenga ciclo.
 */
export function cicloQueQuedaAtras<T extends CicloRango>(
  fecha: string,
  ciclos: T[],
): { ciclo: T | null; ventana: VentanaDeCosecha } {
  const diaPrevio = diaAnterior(fecha);
  let anterior: T | null = null;
  for (const c of ciclos) {
    if (c.startDate >= fecha) continue;
    if (!anterior || leGana(anterior, c)) anterior = c;
  }

  if (!anterior) return { ciclo: null, ventana: { desde: null, hasta: diaPrevio } };

  const fin = anterior.endDate && anterior.endDate < diaPrevio ? anterior.endDate : diaPrevio;
  return { ciclo: anterior, ventana: { desde: anterior.startDate, hasta: fin } };
}

/**
 * Las fechas de un ciclo que no se pueden contradecir, o null si están bien.
 *
 * Es la misma revisión que hace cycles.update en el campo abierto; aquí vive
 * para que los ciclos de invernadero no tengan su propia versión.
 */
export function revisarFechasDeCiclo(c: {
  startDate: string | null;
  harvestStartDate: string | null;
  harvestEndDate: string | null;
  endDate: string | null;
}): string | null {
  const pares: [string | null, string | null, string][] = [
    [c.startDate, c.endDate, "El fin del ciclo no puede ser anterior a su inicio"],
    [c.startDate, c.harvestStartDate, "El inicio de cosecha no puede ser anterior al inicio del ciclo"],
    [c.harvestStartDate ?? c.startDate, c.harvestEndDate, "El fin de cosecha no puede ser anterior a su inicio"],
  ];
  for (const [desde, hasta, mensaje] of pares) {
    if (desde && hasta && hasta < desde) return mensaje;
  }
  return null;
}
