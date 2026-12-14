import { useMemo } from "react";
import type { ReactNode } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { trpc } from "@/lib/trpc";
import { GlassCard } from "@/components/GlassCard";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine,
} from "recharts";
import { AlertTriangle, CheckCircle2, Clock, Droplets, Loader2, TrendingDown, TrendingUp } from "lucide-react";

// Los tipos salen de lo que contesta el servidor: si allá cambia un campo, aquí deja de compilar
type Respuesta = inferRouterOutputs<AppRouter>["agua"]["parcela"];
type Agua = Extract<Respuesta, { aplica: true }>["agua"];
type Lectura = "bajo" | "acorde" | "alto";

const DIA = 86400000;

const f1 = (v: number) => v.toFixed(1);
const f2 = (v: number) => v.toFixed(2);

/** '3 dic' (o '3 dic 2026'); '—' si no hay fecha o no se puede leer */
function fecha(f: string | null | undefined, conAnio = false): string {
  if (!f) return "—";
  const d = new Date(f + "T12:00:00");
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(
    "es-MX",
    conAnio ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" },
  );
}

/** 'hace 5 días', 'hace 1 día', 'hoy' */
function hace(dias: number | null | undefined): string {
  if (dias == null) return "—";
  if (dias <= 0) return "hoy";
  return dias === 1 ? "hace 1 día" : `hace ${dias} días`;
}

/** Un solo lenguaje visual para el veredicto, en la tarjeta y en el tablero */
const TONOS = {
  bajo: { chip: "bg-amber-100 text-amber-700 border-amber-200", icon: TrendingDown },
  acorde: { chip: "bg-green-100 text-green-700 border-green-200", icon: CheckCircle2 },
  alto: { chip: "bg-cyan-100 text-cyan-700 border-cyan-200", icon: TrendingUp },
} as const;

/**
 * La insignia del veredicto contra la demanda. El texto lo manda el servidor
 * (textos.etiqueta); aquí solo se le pone el color: ámbar si consume menos,
 * verde si va acorde, cian si consume más.
 */
export function InsigniaDeAgua({ lectura, texto }: { lectura: Lectura; texto: string }) {
  const tono = TONOS[lectura];
  const Icono = tono.icon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-xl border px-2 py-0.5 text-left text-[11px] font-semibold leading-snug ${tono.chip}`}>
      <Icono className="h-3 w-3 shrink-0" aria-hidden="true" />
      {texto}
    </span>
  );
}

/** Una de las tres cifras: en teléfono va en renglón, en escritorio en columna */
function Cifra({ titulo, valor, detalle }: { titulo: string; valor: ReactNode; detalle?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 rounded-xl border border-gray-100 bg-white/70 px-3 py-2 sm:block">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">{titulo}</p>
      <div className="text-right sm:text-left">
        <p className="text-base font-bold text-gray-900 tabular-nums">{valor}</p>
        {detalle && <p className="text-[10px] text-gray-500">{detalle}</p>}
      </div>
    </div>
  );
}

function NotaAmbar({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-700">
      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/**
 * Las pasadas despejadas de los últimos dos meses: qué porcentaje de la ET0
 * usó la parcela en cada una. El eje X es el calendario de verdad (no una
 * pasada junto a la otra), así un hueco de nubes se ve como hueco.
 */
function GraficaDePasadas({ serie }: { serie: Agua["serie"] }) {
  const puntos = useMemo(
    () =>
      serie
        .map((p) => ({
          t: new Date(p.fecha + "T12:00:00").getTime(),
          fecha: p.fecha,
          pct: Math.round(p.etf * 100),
          etRealMm: p.etRealMm,
        }))
        .filter((p) => Number.isFinite(p.t)),
    [serie],
  );

  if (puntos.length === 0) return null;

  // Unos días de aire a cada lado: con una sola pasada el punto queda al centro
  const desde = puntos[0].t - 4 * DIA;
  const hasta = puntos[puntos.length - 1].t + 4 * DIA;
  const resumen = puntos.map((p) => `${fecha(p.fecha)}, ${p.pct} %`).join("; ");

  return (
    <div className="mt-3">
      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
        % de lo que pidió el clima, pasada por pasada
      </p>
      <div
        className="h-44"
        role="img"
        aria-label={`Porcentaje de la ET0 que usó la parcela en cada pasada despejada de Landsat: ${resumen}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={puntos} margin={{ top: 14, right: 15, left: -10, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis
              dataKey="t"
              type="number"
              domain={[desde, hasta]}
              ticks={puntos.map((p) => p.t)}
              tick={{ fontSize: 10 }}
              tickFormatter={(t: number) =>
                new Date(t).toLocaleDateString("es-MX", { day: "numeric", month: "short" })
              }
            />
            <YAxis
              domain={[0, 110]}
              ticks={[0, 25, 50, 75, 100]}
              tick={{ fontSize: 10 }}
              tickFormatter={(v: number) => `${v} %`}
            />
            {/* La raya: lo que pidió el clima. La etiqueta va ARRIBA de la raya
                para no tapar una pasada que ande cerca del 100 % */}
            <ReferenceLine
              y={100}
              stroke="#94a3b8"
              strokeDasharray="5 3"
              label={{ value: "100 %", position: "insideBottomRight", fontSize: 10, fill: "#64748b" }}
            />
            <Tooltip
              contentStyle={{ fontSize: 11, borderRadius: 10 }}
              labelFormatter={(t: any) =>
                new Date(Number(t)).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" })
              }
              formatter={(v: any, _nombre: any, item: any) => {
                const mm = item?.payload?.etRealMm;
                return [`${v} %${mm != null ? ` · ≈${f2(Number(mm))} mm/día` : ""}`, "De la ET0"];
              }}
            />
            <Line
              type="linear"
              dataKey="pct"
              name="De la ET0"
              stroke="#0891b2"
              strokeWidth={2}
              dot={{ r: 4, fill: "#0891b2", stroke: "#ffffff", strokeWidth: 1.5 }}
              activeDot={{ r: 6 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/**
 * El agua que la parcela usó de verdad (ET real), medida con el térmico de
 * Landsat, junto a lo que pidió el clima (ET0) y lo que pediría la higuera
 * bien regada (ETc).
 *
 * La pantalla NO calcula ni juzga: el servidor manda la cifra, el veredicto y
 * los textos ya resueltos, y aquí solo se pintan. Por eso un dato que falta se
 * ve como '—' o con su porqué, nunca como un cero, y el porcentaje contra la
 * demanda solo aparece cuando el servidor sí lo comparó.
 *
 * Solo campo abierto: un invernadero (o una parcela sin polígono) contesta que
 * no aplica y la tarjeta no se dibuja.
 */
export function AguaParcelaCard({ parcelId }: { parcelId: number }) {
  const { data, isLoading } = trpc.agua.parcela.useQuery(
    { parcelId },
    { enabled: !!parcelId, staleTime: 30 * 60 * 1000 },
  );

  if (isLoading) {
    return (
      <GlassCard className="p-4" hover={false}>
        <div className="flex h-24 items-center justify-center gap-2">
          <Loader2 className="h-5 w-5 animate-spin text-cyan-500" aria-hidden="true" />
          <span className="text-sm text-gray-500">Leyendo el agua de la parcela...</span>
        </div>
      </GlassCard>
    );
  }

  // Invernadero, sin polígono, o no se pudo saber: aquí no hay nada que decir
  if (!data || !data.aplica) return null;

  const { agua, textos } = data;
  const { real, demanda, balance } = agua;
  const hayGrafica = agua.serie.length > 0;

  const avisosDePasadas = [
    agua.nubladas > 0 ? `${agua.nubladas} pasada${agua.nubladas === 1 ? "" : "s"} nublada${agua.nubladas === 1 ? "" : "s"}` : null,
    agua.sinAnclas > 0 ? `${agua.sinAnclas} sin referencia para comparar` : null,
  ].filter((x): x is string => !!x);

  return (
    <GlassCard className="p-4" hover={false}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-gray-800">
          <Droplets className="h-4 w-4 text-cyan-600" aria-hidden="true" />
          Agua que usó de verdad
        </h3>
        <span className="rounded-full border border-cyan-200 bg-cyan-50 px-2 py-0.5 text-[10px] font-bold text-cyan-700">
          Landsat
        </span>
      </div>

      {real.ok ? (
        <>
          <p className="text-3xl font-bold text-gray-900 tabular-nums">
            ≈{f2(real.etReal)} <span className="text-sm font-semibold text-gray-500">mm/día</span>
          </p>
          <p className="mt-0.5 text-xs text-gray-600">
            usa el <strong>{Math.round(real.etf * 100)} %</strong> de los {f2(real.et0)} mm/día que pidió el clima
            {" "}(media del {fecha(real.desde)} al {fecha(real.hasta)})
          </p>
          <p className="mt-0.5 text-[10px] text-gray-500">
            proporción medida el {fecha(real.fechaUltima, true)} · {hace(real.diasUltima)} ·{" "}
            {real.n === 1 ? "una sola pasada" : `mediana de ${real.n} pasadas`}
          </p>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Cifra
              titulo="ET real"
              valor={`${f2(real.etReal)} mm/día`}
              detalle={`ET0 de la semana: ${f2(real.et0)} mm/día`}
            />
            {/* El porcentaje solo se enseña si el servidor SÍ comparó: con el
                número a la vista se contradice la nota de "no se compara" */}
            <Cifra
              titulo="Contra la demanda"
              valor={real.lectura && real.pctDemanda != null ? `${real.pctDemanda} %` : "—"}
              detalle={real.etc != null ? `demanda (ETc) ${f2(real.etc)} mm/día` : undefined}
            />
            <Cifra
              titulo="Última pasada térmica"
              valor={fecha(real.fechaUltima)}
              detalle={hace(real.diasUltima)}
            />
          </div>

          <div className="mt-3 space-y-1.5">
            {real.lectura && textos.etiqueta ? (
              <>
                <InsigniaDeAgua lectura={real.lectura} texto={textos.etiqueta} />
                <p className="text-xs text-gray-600">
                  {real.lectura === "bajo"
                    ? `Por debajo del ${real.cortes.bajo} % de la demanda: puede ser riego corto, menos follaje del supuesto o suelo seco entre hileras. Confirme con la humedad a 30 cm y con el riego que aplica.`
                    : real.lectura === "alto"
                      ? `Por encima del ${real.cortes.alto} % de la demanda: suele ser suelo mojado por lluvia o riego recientes, o maleza entre hileras.`
                      : `Entre el ${real.cortes.bajo} % y el ${real.cortes.alto} % de la demanda.`}
                </p>
              </>
            ) : (
              textos.sinJuicio && <p className="text-xs text-gray-500">{textos.sinJuicio}</p>
            )}

            {real.vieja && (
              <NotaAmbar>
                La última pasada despejada es de hace {real.diasUltima} días: puede no reflejar lo de esta semana,
                así que no se compara con la demanda.
              </NotaAmbar>
            )}
            {real.confianza === "baja" && (
              <NotaAmbar>
                Parcela chica o angosta para el pixel térmico (100 m): la lectura trae parte de los vecinos y no se
                compara con la demanda.
              </NotaAmbar>
            )}
          </div>
        </>
      ) : real.motivo === "pendiente" ? (
        // Todavía no se mide: no es una alerta, solo falta esperar
        <p className="flex items-start gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-gray-600">
          <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden="true" />
          <span>{textos.sinDato ?? "Todavía no se ha medido ninguna pasada de Landsat sobre esta parcela."}</span>
        </p>
      ) : (
        <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{textos.sinDato ?? "Sin medición de ET real."}</span>
        </p>
      )}

      {/* Con una sola pasada se ve el punto; sin pasadas no se dibuja */}
      {hayGrafica && <GraficaDePasadas serie={agua.serie} />}

      <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
        {demanda.ok && (
          <div>
            <p className="text-xs text-gray-700">
              <strong>Demanda de la higuera (ETc):</strong> {f2(demanda.etc)} mm/día = ET0 {f2(demanda.et0)} × Kc{" "}
              {f2(demanda.kc)}
            </p>
            {demanda.kcFuente === "satelite" && demanda.caidaSinConfirmar && demanda.ndviUltima != null ? (
              <p className="text-[10px] text-amber-600">
                Kc con el NDVI {demanda.ndvi != null ? f2(demanda.ndvi) : "—"} de las imágenes anteriores: la última, del{" "}
                {fecha(demanda.fechaNdvi)}, dio {f2(demanda.ndviUltima)}, una caída que falta confirmar. Si se confirma, la
                demanda baja.
              </p>
            ) : demanda.kcFuente === "satelite" ? (
              <p className="text-[10px] text-gray-500">
                Kc según el follaje que ve el satélite (NDVI {demanda.ndvi != null ? f2(demanda.ndvi) : "—"}, imagen
                del {fecha(demanda.fechaNdvi)})
              </p>
            ) : (
              <p className="text-[10px] text-amber-600">
                Sin imagen reciente del follaje: es la demanda máxima (Kc pleno), no la de hoy.
              </p>
            )}
          </div>
        )}

        {balance.ok && (
          <div>
            <p className="text-xs text-gray-700">
              <strong>
                Semana del {fecha(balance.desde)} al {fecha(balance.hasta)}:
              </strong>{" "}
              lluvia {f1(balance.lluviaMm)} mm (efectiva {f1(balance.lluviaEfectivaMm)} mm) contra una demanda{" "}
              {balance.contraDemandaMaxima ? "máxima " : ""}de {f1(balance.etcMm)} mm
              {balance.cubrePct != null && (
                <> · la lluvia efectiva cubrió {balance.contraDemandaMaxima ? "al menos " : ""}el {balance.cubrePct} %</>
              )}
            </p>
            <p className="text-[10px] text-gray-500">
              {balance.saturado
                ? "Llovió más de lo que pidió el cultivo: el suelo pudo quedar saturado. "
                : balance.superavit
                  ? "La lluvia bruta de la semana pasó la demanda, aunque solo la efectiva cuenta para cubrirla. "
                  : ""}
              No incluye el riego aplicado.
            </p>
          </div>
        )}

        <p className="text-xs text-gray-700">
          {agua.ultimoRiego ? (
            <>
              Último riego en la libreta: <strong>{fecha(agua.ultimoRiego.fecha, true)}</strong> (
              {hace(agua.ultimoRiego.dias)})
            </>
          ) : (
            "Sin riegos registrados en la libreta de esta parcela."
          )}
        </p>
      </div>

      <div className="mt-3 space-y-0.5 text-[10px] text-gray-400">
        <p>
          {hayGrafica && "Cada punto es una pasada despejada de Landsat; la raya es lo que pide el clima. "}
          Lo mide Landsat con su cámara térmica: la hoja que transpira se enfría. Pasa cada 8 días y no ve a través de
          las nubes: es una estimación de las pasadas despejadas, no un dato diario.
        </p>
        {avisosDePasadas.length > 0 && <p>{avisosDePasadas.join(" · ")} en los últimos 60 días</p>}
        <p>Térmico: Landsat 8 y 9 (USGS/NASA), vía Copernicus</p>
      </div>
    </GlassCard>
  );
}
