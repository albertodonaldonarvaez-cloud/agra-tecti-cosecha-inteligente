/**
 * Los nombres de las cortadoras, que dependen del ciclo.
 *
 * El número se reparte de nuevo cada temporada, así que una caja se nombra con
 * el ciclo al que pertenece por su fecha. La regla vive en shared/cortadoras.ts
 * (la misma que usan los reportes del servidor); aquí solo se cargan los datos.
 */
import { useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { cicloDeFecha, type RangoCiclo } from "@shared/ciclos";
import { crearNombrador, etiquetaDeCortadora } from "@shared/cortadoras";

/** El día local de una caja, "YYYY-MM-DD": en UTC la cosecha de la tarde cambiaría de día */
function diaLocal(valor: string | Date): string {
  const d = new Date(valor);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function useNombresDeCortadoras(enabled = true) {
  const { data: globales } = trpc.harvesters.list.useQuery(undefined, { enabled, staleTime: 10 * 60 * 1000 });
  const { data: porCiclo } = trpc.harvesters.nombresPorCiclo.useQuery(undefined, { enabled, staleTime: 10 * 60 * 1000 });
  const { data: rangos } = trpc.cycles.rangos.useQuery(undefined, { enabled, staleTime: 10 * 60 * 1000 });

  return useMemo(() => {
    const nombrador = crearNombrador({ globales: globales ?? [], porCiclo: porCiclo ?? [] });
    const lista: RangoCiclo[] = rangos ?? [];
    const cicloDeHoy = (rangos ?? []).find((r) => r.esElDeHoy)?.id ?? null;

    return {
      nombrador,
      cicloDeHoy,
      /** El ciclo de una caja por su fecha */
      cicloDeCaja: (submissionTime: string | Date) => cicloDeFecha(diaLocal(submissionTime), lista),
      /** El nombre en un ciclo (o null), para armar etiquetas propias */
      enCiclo: (numero: number, cicloId: number | null | undefined) => nombrador.enCiclo(numero, cicloId),
      /** Lo que se muestra de una cortadora en un ciclo: nombre, tipo o número */
      etiqueta: (numero: number, cicloId: number | null | undefined) =>
        etiquetaDeCortadora(numero, nombrador.enCiclo(numero, cicloId)),
      /** Lo que se muestra de la cortadora de una caja, según la fecha de la caja */
      etiquetaDeCaja: (box: { harvesterId: number; submissionTime: string | Date; cycleId?: number | null }) =>
        etiquetaDeCortadora(
          box.harvesterId,
          nombrador.enCiclo(box.harvesterId, box.cycleId ?? cicloDeFecha(diaLocal(box.submissionTime), lista)),
        ),
    };
  }, [globales, porCiclo, rangos]);
}
