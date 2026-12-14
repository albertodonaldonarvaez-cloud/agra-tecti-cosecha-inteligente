import { useAuth } from "@/_core/hooks/useAuth";
import { GlassCard } from "@/components/GlassCard";
import { InsigniaDeAgua } from "@/components/AguaParcelaCard";
import { trpc } from "@/lib/trpc";
import { ArrowRight, Droplets, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";

const f2 = (v: number) => v.toFixed(2);

/** '3 dic'; '—' si no hay fecha o no se puede leer */
function fecha(f: string | null | undefined): string {
  if (!f) return "—";
  const d = new Date(f + "T12:00:00");
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

/** 'hace 5 días', 'hace 1 día', 'hoy' */
function hace(dias: number | null | undefined): string {
  if (dias == null) return "—";
  if (dias <= 0) return "hoy";
  return dias === 1 ? "hace 1 día" : `hace ${dias} días`;
}

/**
 * El agua de las parcelas en el tablero: lo que pidió el clima y lo que cada
 * parcela usó de verdad según la última pasada despejada de Landsat.
 *
 * Solo campo abierto: los invernaderos los quita el servidor, aquí ni llegan.
 * Las parcelas vienen ya ordenadas (primero las que piden atención) y con su
 * veredicto hecho; la pantalla no calcula ni juzga nada.
 *
 * Hace su propia consulta para no meterle hooks al tablero, y si no hay nada
 * firme que enseñar (carga, falla, no se supo a quién aplica, ninguna parcela
 * con datos) no se dibuja: mejor un hueco que una cifra dudosa.
 */
export function AguaTableroSection() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();

  const { data, isLoading, isError } = trpc.agua.tablero.useQuery(undefined, {
    enabled: !!user,
    staleTime: 30 * 60 * 1000,
  });

  // "Buscar ahora": la única forma de que el tablero le pida algo al satélite,
  // y solo a petición de un administrador
  const sincronizar = trpc.agua.sincronizar.useMutation({
    onSuccess: (r) => {
      utils.agua.tablero.invalidate();
      utils.agua.parcela.invalidate();
      const { clima, landsat } = r;
      const nuevas = landsat.pasadasNuevas;
      if (landsat.errores.length > 0) {
        toast.error(`Landsat tuvo ${landsat.errores.length === 1 ? "un tropiezo" : `${landsat.errores.length} tropiezos`}: ${landsat.errores[0]}`);
      } else if (clima.estado === "error") {
        toast.error(`No se pudo actualizar el clima${clima.detalle ? `: ${clima.detalle}` : ""}`);
      } else if (landsat.omitido) {
        toast.info(`No se buscó en Landsat: ${landsat.omitido}`);
      } else if (clima.estado === "sin-ubicacion") {
        toast.info(`Falta el clima${clima.detalle ? `: ${clima.detalle}` : ""}`);
      } else if (nuevas > 0) {
        toast.success(`Se ${nuevas === 1 ? "midió 1 pasada nueva" : `midieron ${nuevas} pasadas nuevas`} de Landsat`);
      } else if (landsat.lecturas > 0) {
        // Pasadas que la zona ya tenía medidas, pero a alguna parcela le faltaban
        // (parcela nueva, polígono redibujado o reintento tras un tropiezo)
        toast.success(`Se ${landsat.lecturas === 1 ? "guardó 1 lectura" : `guardaron ${landsat.lecturas} lecturas`} de Landsat que faltaban`);
      } else {
        toast.info("Sin pasadas nuevas de Landsat: lo que se ve sigue siendo lo último");
      }
    },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading || isError || !data || !data.disponible) return null;
  if (data.parcelas.length === 0 || !data.parcelas.some((p) => p.agua.hayDatos)) return null;

  const esAdmin = user?.role === "admin";

  return (
    <GlassCard className="p-4 md:p-5" hover={false}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400 to-blue-600 shadow">
            <Droplets className="h-5 w-5 text-white" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base md:text-lg font-semibold text-green-900">Agua de las parcelas</h2>
            <p className="text-xs text-green-600">
              Lo que pidió el clima y lo que cada parcela usó de verdad · solo campo abierto
            </p>
          </div>
        </div>
        {esAdmin && (
          <button
            type="button"
            onClick={() => sincronizar.mutate()}
            disabled={sincronizar.isPending}
            className="flex items-center gap-1.5 rounded-full border border-cyan-200 bg-cyan-50 px-3 py-1 text-xs font-medium text-cyan-700 transition hover:bg-cyan-100 disabled:opacity-50"
            title="Buscar ahora clima y pasadas nuevas de Landsat, sin esperar a la revisión automática"
          >
            {sincronizar.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {sincronizar.isPending ? "Buscando…" : "Buscar ahora"}
          </button>
        )}
      </div>

      {data.clima && (
        <p className="mt-3 text-xs text-gray-700">
          El clima pidió <strong>{f2(data.clima.et0)} mm/día</strong> (ET0 de referencia, semana del{" "}
          {fecha(data.clima.desde)} al {fecha(data.clima.hasta)})
        </p>
      )}

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {data.parcelas.map((p) => {
          const { real } = p.agua;
          return (
            <button
              key={p.parcelId}
              type="button"
              onClick={() => navigate(`/parcel-analysis?parcelId=${p.parcelId}&tab=satellite`)}
              title={`Abrir el análisis satelital de ${p.nombre}`}
              className="flex w-full flex-col items-start gap-1 rounded-2xl border border-green-100 bg-white/60 p-3 text-left transition hover:border-green-300 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500"
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold text-green-900">{p.nombre}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-green-400" aria-hidden="true" />
              </span>

              {real.ok ? (
                <>
                  <span className="text-xl font-bold text-gray-900 tabular-nums">
                    ≈{f2(real.etReal)} <span className="text-xs font-semibold text-gray-500">mm/día</span>
                  </span>
                  <span className="text-xs text-gray-600">
                    {Math.round(real.etf * 100)} % de lo que pidió el clima
                  </span>
                  {/* Sin lectura no hay insignia: el servidor no la comparó con la demanda */}
                  {real.lectura && p.textos.etiqueta && (
                    <InsigniaDeAgua lectura={real.lectura} texto={p.textos.etiqueta} />
                  )}
                  <span className={`text-[11px] ${real.vieja ? "font-medium text-amber-600" : "text-gray-500"}`}>
                    Landsat del {fecha(real.fechaUltima)} · {hace(real.diasUltima)}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-sm font-semibold text-gray-400">sin dato</span>
                  {p.textos.sinDato && <span className="text-[11px] text-gray-500">{p.textos.sinDato}</span>}
                </>
              )}
            </button>
          );
        })}
      </div>
    </GlassCard>
  );
}
