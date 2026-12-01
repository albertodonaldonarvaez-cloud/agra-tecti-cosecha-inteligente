import { Loading } from "@/components/Loading";
import { useAuth } from "@/_core/hooks/useAuth";
import { ProtectedPage } from "@/components/ProtectedPage";
import { GlassCard } from "@/components/GlassCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getLoginUrl } from "@/const";
import { trpc } from "@/lib/trpc";
import { diaEnPalabras } from "@/components/Ciclos";
import { CORTADORAS_ESPECIALES } from "@shared/cortadoras";
import { Scissors, Save, Copy, Filter } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

export default function Harvesters() {
  return (
    <ProtectedPage permission="canViewHarvesters">
      <HarvestersContent />
    </ProtectedPage>
  );
}

/**
 * Los nombres de las cortadoras, por ciclo.
 *
 * El número se reparte de nuevo cada temporada: la #12 de un ciclo no es la
 * misma persona que la del siguiente. Cada ciclo guarda sus propios nombres, y
 * el "nombre general" es el que usa un ciclo que todavía no tiene los suyos
 * (antes de esto era el único que había, así que lo ya capturado ahí sigue).
 */
function HarvestersContent() {
  const { user, loading } = useAuth();
  const esAdmin = !!user && user.role === "admin";
  const utils = trpc.useUtils();

  const { data: harvesters } = trpc.harvesters.list.useQuery(undefined, { enabled: esAdmin });
  const { data: rangos } = trpc.cycles.rangos.useQuery(undefined, { enabled: esAdmin });
  const { data: porCiclo } = trpc.harvesters.nombresPorCiclo.useQuery(undefined, { enabled: esAdmin });

  // "general" o el id del ciclo; null = todavía no se escoge (manda el de hoy)
  const [vista, setVista] = useState<string | null>(null);
  const ciclos = useMemo(() => [...(rangos ?? [])].sort((a, b) => b.desde.localeCompare(a.desde)), [rangos]);
  const cicloDeHoy = ciclos.find((c) => c.esElDeHoy) ?? null;
  const valorVista = vista ?? (cicloDeHoy ? String(cicloDeHoy.id) : "general");
  const cicloId = valorVista === "general" ? null : Number(valorVista);
  const ciclo = ciclos.find((c) => c.id === cicloId) ?? null;
  const cicloAnterior = ciclo ? ciclos[ciclos.findIndex((c) => c.id === ciclo.id) + 1] ?? null : null;

  const { data: uso } = trpc.harvesters.usoEnCiclo.useQuery(
    { cycleId: cicloId ?? 0 },
    { enabled: esAdmin && cicloId !== null }
  );
  const [soloConCajas, setSoloConCajas] = useState(false);

  // Lo que hay escrito en cada casilla, por número
  const [borradores, setBorradores] = useState<Record<number, string>>({});

  const nombreGeneral = (numero: number) => harvesters?.find((h) => h.number === numero)?.customName?.trim() || "";
  const nombrePropio = (numero: number) =>
    cicloId === null ? "" : porCiclo?.find((n) => n.cycleId === cicloId && n.harvesterNumber === numero)?.name ?? "";

  // Al cambiar de vista, las casillas muestran lo guardado en esa vista
  useEffect(() => {
    if (!harvesters) return;
    const valores: Record<number, string> = {};
    for (const h of harvesters) valores[h.number] = cicloId === null ? h.customName || "" : nombrePropio(h.number);
    setBorradores(valores);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [harvesters, porCiclo, cicloId]);

  const guardarGeneral = trpc.harvesters.updateName.useMutation({
    onSuccess: () => { toast.success("Nombre general actualizado"); utils.harvesters.list.invalidate(); },
    onError: (e: any) => toast.error(e.message),
  });
  const guardarEnCiclo = trpc.harvesters.setNombreEnCiclo.useMutation({
    onSuccess: (r) => {
      toast.success(r.quitado ? "Este ciclo vuelve a usar el nombre general" : "Nombre del ciclo actualizado");
      utils.harvesters.nombresPorCiclo.invalidate();
    },
    onError: (e: any) => toast.error(e.message),
  });
  const copiar = trpc.harvesters.copiarNombres.useMutation({
    onSuccess: (r) => {
      toast.success(r.copiados ? `${r.copiados} nombre(s) copiados` : "No había nombres nuevos que copiar");
      utils.harvesters.nombresPorCiclo.invalidate();
    },
    onError: (e: any) => toast.error(e.message),
  });

  useEffect(() => {
    if (!loading && !user) {
      window.location.href = getLoginUrl();
    }
  }, [user, loading]);

  if (loading || !user) {
    return <Loading />;
  }

  if (user.role !== "admin") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-green-50 via-white to-emerald-50">
        <GlassCard className="p-6 md:p-8 text-center">
          <h2 className="mb-2 text-xl md:text-2xl font-bold text-green-900">Acceso Denegado</h2>
          <p className="text-green-600">Solo los administradores pueden acceder a esta página</p>
        </GlassCard>
      </div>
    );
  }

  const handleSave = (numero: number) => {
    const valor = borradores[numero] || "";
    if (cicloId === null) guardarGeneral.mutate({ harvesterId: numero, customName: valor });
    else guardarEnCiclo.mutate({ cycleId: cicloId, harvesterNumber: numero, name: valor });
  };

  const getHarvesterType = (number: number) => {
    if (number in CORTADORAS_ESPECIALES) return CORTADORAS_ESPECIALES[number];
    return "Cortadora";
  };

  const lista = (harvesters ?? []).filter((h) => !soloConCajas || cicloId === null || (uso?.[h.number] ?? 0) > 0);
  const conNombrePropio = cicloId === null ? 0 : (porCiclo ?? []).filter((n) => n.cycleId === cicloId).length;

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 via-white to-emerald-50 pb-24 pt-8">
      <div className="container max-w-4xl px-3 md:px-6">
        <div className="mb-6">
          <h1 className="mb-2 text-2xl md:text-4xl font-bold text-green-900">Configuración de Cortadoras</h1>
          <p className="text-xs md:text-base text-green-700">
            El número de cortadora cambia de persona entre ciclos: cada ciclo lleva sus propios nombres.
          </p>
        </div>

        {/* De qué ciclo son los nombres */}
        <GlassCard className="mb-4 p-4" hover={false}>
          <p className="mb-2 text-sm font-medium text-green-900">Nombres de</p>
          <div className="flex flex-wrap gap-2">
            {ciclos.map((c) => (
              <button
                key={c.id}
                onClick={() => setVista(String(c.id))}
                className={`rounded-2xl border px-3 py-2 text-left text-sm transition ${
                  valorVista === String(c.id) ? "border-green-500 bg-green-50 ring-1 ring-green-400" : "border-green-200/70 bg-white/60 hover:border-green-400"
                }`}
              >
                <span className="flex items-center gap-1.5 font-semibold text-green-900">
                  {c.esElDeHoy && <span className="h-2 w-2 rounded-full bg-emerald-500" />}
                  {c.name}
                </span>
                <span className="text-[11px] text-green-600">
                  {diaEnPalabras(c.desde, { day: "numeric", month: "short" })} a {diaEnPalabras(c.hasta)}
                </span>
              </button>
            ))}
            <button
              onClick={() => setVista("general")}
              className={`rounded-2xl border px-3 py-2 text-left text-sm transition ${
                valorVista === "general" ? "border-gray-500 bg-gray-50 ring-1 ring-gray-400" : "border-gray-200 bg-white/60 hover:border-gray-400"
              }`}
            >
              <span className="font-semibold text-gray-800">Nombre general</span>
              <span className="block text-[11px] text-gray-500">para los ciclos sin nombres propios</span>
            </button>
          </div>

          {ciclo && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-green-100 pt-3">
              <span className="text-xs text-green-700">
                {conNombrePropio > 0
                  ? `${conNombrePropio} cortadora(s) con nombre propio en este ciclo; las demás usan el nombre general.`
                  : "Este ciclo todavía usa los nombres generales."}
              </span>
              <div className="ml-auto flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSoloConCajas(!soloConCajas)}
                  className={soloConCajas ? "border-green-500 bg-green-50 text-green-800" : ""}
                >
                  <Filter className="mr-1 h-3.5 w-3.5" /> Solo las que cosecharon
                </Button>
                {cicloAnterior && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={copiar.isPending}
                    onClick={() => {
                      if (confirm(`¿Copiar a "${ciclo.name}" los nombres de "${cicloAnterior.name}"? Solo se llenan los números que aquí no tienen nombre propio.`)) {
                        copiar.mutate({ desdeCicloId: cicloAnterior.id, haciaCicloId: ciclo.id });
                      }
                    }}
                  >
                    <Copy className="mr-1 h-3.5 w-3.5" /> Copiar de {cicloAnterior.name}
                  </Button>
                )}
              </div>
            </div>
          )}
        </GlassCard>

        {lista.length > 0 ? (
          <div className="space-y-3">
            {lista.map((harvester) => {
              const general = nombreGeneral(harvester.number);
              const propio = nombrePropio(harvester.number);
              const cajas = cicloId !== null ? uso?.[harvester.number] ?? 0 : null;
              return (
                <GlassCard key={harvester.id} className="p-4">
                  <div className="flex items-center gap-4">
                    <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-green-100">
                      <Scissors className="h-5 w-5 text-green-600" />
                    </div>

                    <div className="flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-green-900">#{harvester.number}</span>
                        <span className="text-sm text-green-600">- {getHarvesterType(harvester.number)}</span>
                        {cajas !== null && (
                          <span className={`text-xs ${cajas > 0 ? "text-green-700" : "text-gray-400"}`}>
                            · {cajas > 0 ? `${cajas.toLocaleString("es-MX")} cajas en este ciclo` : "sin cajas en este ciclo"}
                          </span>
                        )}
                        {cicloId !== null && !propio && general && (
                          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-500">usa el general: {general}</span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <Label htmlFor={`name-${harvester.number}`} className="sr-only">
                          Nombre
                        </Label>
                        <Input
                          id={`name-${harvester.number}`}
                          value={borradores[harvester.number] || ""}
                          onChange={(e) => setBorradores((prev) => ({ ...prev, [harvester.number]: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === "Enter") handleSave(harvester.number); }}
                          placeholder={cicloId === null ? "Nombre general (opcional)" : general ? `Nombre en este ciclo (si no, ${general})` : "Nombre en este ciclo"}
                          className="flex-1"
                        />
                        <Button
                          onClick={() => handleSave(harvester.number)}
                          disabled={guardarGeneral.isPending || guardarEnCiclo.isPending}
                          size="sm"
                          title={cicloId !== null && !(borradores[harvester.number] || "").trim() ? "Guardar en blanco vuelve al nombre general" : "Guardar"}
                        >
                          <Save className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </GlassCard>
              );
            })}
          </div>
        ) : (
          <GlassCard className="p-12 text-center">
            <Scissors className="mx-auto mb-4 h-16 w-16 text-green-300" />
            <h3 className="mb-2 text-xl font-semibold text-green-900">
              {harvesters?.length ? "Ninguna cortadora cosechó en este ciclo" : "No hay cortadoras registradas"}
            </h3>
            <p className="text-green-600">Las cortadoras aparecerán aquí cuando se sincronicen datos</p>
          </GlassCard>
        )}
      </div>
    </div>
  );
}
