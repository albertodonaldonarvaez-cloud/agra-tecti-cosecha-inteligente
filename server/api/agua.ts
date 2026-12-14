/**
 * El agua de una parcela tal como la lee un agente por la API.
 *
 * Es el MISMO objeto que pinta el tablero y que se redacta para la IA del
 * sistema (server/aguaCalculo.ts), con dos cuidados propios de esta puerta:
 *
 *   · Los nombres de campo llevan la unidad pegada (etRealMmDia, lluviaMm,
 *     porcentajeDeLaDemanda), como en el resto de /api/v1.
 *   · Lo que no se debe juzgar no viaja. Si la lectura no se compara con la
 *     demanda, `porcentajeDeLaDemanda` llega en null y `noSeComparaPorque`
 *     dice el motivo: un agente con el número a la vista lo juzga igual.
 *
 * Y cada respuesta lleva su `comoUsarlo`: el veredicto ya viene hecho.
 */
import type { AguaDeParcela } from "../aguaCalculo";
import type { TextosDeAgua } from "../aguaParcela";

export const COMO_USAR_EL_AGUA =
  "Las cifras ya vienen calculadas y juzgadas: cítalas tal cual. etRealMmDia es lo que la parcela evapotranspiró según el " +
  "térmico de Landsat (mediana de pasadas despejadas, no un dato diario); demandaEtcMmDia es lo que la higuera pediría bien " +
  "regada. No las sumes ni las cambies una por otra. Si porcentajeDeLaDemanda es null, no se compara: no estimes el porcentaje. " +
  "El balance de lluvia no incluye el riego aplicado. Solo aplica a parcelas a campo abierto; los invernaderos no tienen evapotranspiración.";

export function aguaParaAgente(parcelId: number, nombre: string, a: AguaDeParcela, textos: TextosDeAgua) {
  const real = a.real.ok ? a.real : null;
  const juzgada = !!(real && real.lectura);
  return {
    parcelId,
    nombre,
    fecha: a.hoy,
    hayMedicion: !!real,
    sinMedicionPorque: real ? null : textos.sinDato,
    etRealMmDia: real ? real.etReal : null,
    porcentajeDeEt0: real ? Math.round(real.etf * 100) : null,
    et0MmDia: real ? real.et0 : a.demanda.ok ? a.demanda.et0 : null,
    demandaEtcMmDia: a.demanda.ok ? a.demanda.etc : null,
    kc: a.demanda.ok ? a.demanda.kc : null,
    // 'satelite': del follaje que se ve hoy. 'tabla': sin imagen reciente, es la demanda MÁXIMA, no la de hoy.
    kcFuente: a.demanda.ok ? a.demanda.kcFuente : null,
    semanaDeClima: a.demanda.ok ? { desde: a.demanda.desde, hasta: a.demanda.hasta } : null,
    porcentajeDeLaDemanda: juzgada && real ? real.pctDemanda : null,
    veredicto: real ? real.lectura : null,
    veredictoTexto: textos.etiqueta,
    noSeComparaPorque: real && !juzgada ? textos.sinJuicio : null,
    cortesPorcentaje: real ? real.cortes : null,
    ultimaPasadaFecha: real ? real.fechaUltima : null,
    ultimaPasadaDias: real ? real.diasUltima : null,
    ultimaPasadaEsVieja: real ? real.vieja : null,
    // Las que entraron en la mediana; null sin medición (la lista de 60 días va en `pasadas`)
    pasadasDespejadas: real ? real.n : null,
    confianza: real ? real.confianza : null,
    balanceDeLaSemana: a.balance.ok
      ? {
          desde: a.balance.desde,
          hasta: a.balance.hasta,
          lluviaMm: a.balance.lluviaMm,
          lluviaEfectivaMm: a.balance.lluviaEfectivaMm,
          demandaMm: a.balance.etcMm,
          balanceMm: a.balance.balanceMm,
          lluviaCubrePorcentaje: a.balance.cubrePct,
          superavitDeLluvia: a.balance.superavit,
          sueloPosiblementeSaturado: a.balance.saturado,
          incluyeRiegoAplicado: false,
        }
      : null,
    ultimoRiegoFecha: a.ultimoRiego ? a.ultimoRiego.fecha : null,
    ultimoRiegoDias: a.ultimoRiego ? a.ultimoRiego.dias : null,
    pasadasNubladas60Dias: a.nubladas,
  };
}

/** La serie de pasadas, solo para la consulta de una parcela */
export function serieParaAgente(a: AguaDeParcela) {
  return a.serie.map((p) => ({ fecha: p.fecha, porcentajeDeEt0: Math.round(p.etf * 100), etRealMmDia: p.etRealMm }));
}
