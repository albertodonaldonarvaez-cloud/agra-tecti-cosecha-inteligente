/**
 * El nombre de una cortadora, que depende del ciclo.
 *
 * El número de cortadora se reparte de nuevo cada temporada: la #12 de un
 * ciclo no es la misma persona que la #12 del siguiente. Por eso el nombre se
 * guarda por ciclo (tabla harvesterCycleNames) y una caja se nombra con el
 * ciclo al que pertenece por su fecha.
 *
 * El nombre "general" de siempre (harvesters.customName) se queda como
 * respaldo: un ciclo al que todavía no se le pusieron nombres sigue viendo los
 * de antes, así que nada cambia hasta que alguien los capture.
 *
 * Vive en shared/ porque lo usan las pantallas y los reportes del servidor, y
 * una caja tiene que llamarse igual en los dos lados.
 */

export interface DatosDeNombres {
  globales: Array<{ number: number; customName: string | null }>;
  porCiclo: Array<{ cycleId: number; harvesterNumber: number; name: string }>;
}

/** Las que no son personas: recolecta, segunda y desperdicio */
export const CORTADORAS_ESPECIALES: Record<number, string> = {
  97: "Recolecta (1ra Calidad)",
  98: "Segunda Calidad",
  99: "Desperdicio",
};

export interface Nombrador {
  /** El nombre en ese ciclo: el propio del ciclo o, si no tiene, el general */
  enCiclo(numero: number, cicloId: number | null | undefined): string | null;
  /** Solo el que se le puso en ese ciclo, sin caer al general */
  propioDelCiclo(numero: number, cicloId: number): string | null;
  /**
   * Para un periodo que cruza ciclos: los nombres distintos que tuvo ese número,
   * unidos con " / ". Si en todos se llamó igual, el nombre a secas.
   */
  enCiclos(numero: number, ciclos: Iterable<number | null>): string | null;
}

export function crearNombrador(datos: DatosDeNombres): Nombrador {
  const general = new Map<number, string>();
  for (const h of datos.globales) {
    const nombre = h.customName?.trim();
    if (nombre) general.set(h.number, nombre);
  }
  const porCiclo = new Map<string, string>();
  for (const n of datos.porCiclo) {
    const nombre = n.name?.trim();
    if (nombre) porCiclo.set(`${n.cycleId}:${n.harvesterNumber}`, nombre);
  }

  const propioDelCiclo = (numero: number, cicloId: number) => porCiclo.get(`${cicloId}:${numero}`) ?? null;
  const enCiclo = (numero: number, cicloId: number | null | undefined) =>
    (cicloId != null ? propioDelCiclo(numero, cicloId) : null) ?? general.get(numero) ?? null;

  return {
    enCiclo,
    propioDelCiclo,
    enCiclos(numero, ciclos) {
      const nombres: string[] = [];
      for (const c of Array.from(ciclos)) {
        const n = enCiclo(numero, c);
        if (n && !nombres.includes(n)) nombres.push(n);
      }
      return nombres.length ? nombres.join(" / ") : null;
    },
  };
}

/** Cómo se muestra: el nombre si lo hay, si no el tipo o el número */
export function etiquetaDeCortadora(numero: number, nombre: string | null | undefined): string {
  return nombre || CORTADORAS_ESPECIALES[numero] || `Cortadora #${numero}`;
}
