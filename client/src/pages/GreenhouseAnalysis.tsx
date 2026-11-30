/**
 * Análisis de invernadero.
 *
 * Una sola pantalla para contestar tres preguntas sobre cada invernadero:
 *   · ¿Qué hay sembrado? — la ficha: tipo de plantación, macetas o plantas,
 *     variedad, superficie y densidad.
 *   · ¿Cómo va el ciclo? — la cosecha, la calidad y el rendimiento por planta
 *     y por m², contra el ciclo anterior.
 *   · ¿Cuánto falta? — la perspectiva de cosecha, con el método del que sale
 *     cada número (ver server/analisisInvernadero.ts).
 *
 * Abajo, lo que se le ha hecho (libreta), lo pendiente (notas) y, a pedido,
 * la lectura de la IA con todos esos datos.
 */
import { useMemo, useState } from "react";
import { Link } from "wouter";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { ProtectedPage } from "@/components/ProtectedPage";
import { GlassCard } from "@/components/GlassCard";
import { NavInvernadero } from "@/components/NavInvernadero";
import { TextoIA } from "@/components/TextoIA";
import { ACTIVITY_TYPES } from "@/config/fieldNotebook";
import { ESTRUCTURAS, METODOS_DE_ESTIMACION, RIEGOS, TIPOS_DE_PLANTACION, nombreDeOpcion, type Opcion } from "@shared/invernadero";
import { toast } from "sonner";
import {
  TentTree, Sprout, Package, Scale, Ruler, TrendingUp, TrendingDown, Minus, Target, Edit3, Save, X,
  CalendarClock, ClipboardList, BookOpen, Sparkles, Loader2, Users, Apple, Info, ArrowRight,
} from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";

type Analisis = inferRouterOutputs<AppRouter>["invernaderos"]["analisis"];

function hoyMx(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
}

function fecha(d?: string | null, opciones?: Intl.DateTimeFormatOptions): string {
  if (!d) return "—";
  return new Date(d + "T12:00:00").toLocaleDateString("es-MX", opciones ?? { day: "numeric", month: "short", year: "numeric" });
}

function hace(d: string | null): string {
  if (!d) return "sin registro";
  const dias = Math.round((new Date(hoyMx() + "T12:00:00").getTime() - new Date(d + "T12:00:00").getTime()) / 86400000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  return `hace ${dias} días`;
}

const kg = (n: number | null | undefined, decimales = 0) =>
  n === null || n === undefined ? "—" : `${n.toLocaleString("es-MX", { maximumFractionDigits: decimales })} kg`;

const FASES: Record<string, { nombre: string; color: string }> = {
  desarrollo: { nombre: "Desarrollo (sin cosecha aún)", color: "bg-blue-50 text-blue-700 border-blue-200" },
  cosecha: { nombre: "Cosecha activa", color: "bg-green-50 text-green-700 border-green-200" },
  post_cosecha: { nombre: "Post-cosecha", color: "bg-purple-50 text-purple-700 border-purple-200" },
  cerrado: { nombre: "Ciclo cerrado", color: "bg-gray-100 text-gray-600 border-gray-200" },
};

export default function GreenhouseAnalysis() {
  return (
    <ProtectedPage permission="canViewGreenhouse">
      <Contenido />
    </ProtectedPage>
  );
}

function Contenido() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const { data: invernaderos, isLoading: cargandoLista } = trpc.invernaderos.resumen.useQuery(undefined, { staleTime: 60_000 });
  const [elegido, setElegido] = useState<number | null>(null);
  const parcelId = elegido ?? invernaderos?.[0]?.parcelId ?? null;

  const { data: a, isLoading, error } = trpc.invernaderos.analisis.useQuery(
    { parcelId: parcelId ?? 0 },
    { enabled: parcelId !== null, staleTime: 60_000 }
  );

  return (
    <div className="min-h-screen bg-gradient-to-br from-cyan-50 via-white to-emerald-50 p-4 md:p-6 pb-24">
      <div className="mx-auto max-w-6xl space-y-5">
        <NavInvernadero />

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl md:text-3xl font-bold text-gray-800">
              <TentTree className="h-7 w-7 text-cyan-600" /> Análisis de Invernadero
            </h1>
            <p className="mt-1 text-sm text-gray-500">Qué hay sembrado, cómo va el ciclo y cuánta cosecha falta</p>
          </div>
          {(invernaderos?.length ?? 0) > 1 && (
            <div className="flex flex-wrap gap-2">
              {invernaderos!.map((inv) => (
                <button
                  key={inv.parcelId}
                  onClick={() => setElegido(inv.parcelId)}
                  className={`rounded-full border px-3 py-1.5 text-sm font-medium transition ${
                    inv.parcelId === parcelId ? "border-cyan-500 bg-cyan-600 text-white" : "border-cyan-200 bg-white/70 text-cyan-800 hover:bg-cyan-50"
                  }`}
                >
                  {inv.name}
                </button>
              ))}
            </div>
          )}
        </div>

        {cargandoLista && <GlassCard className="p-8 text-center text-cyan-700">Cargando invernaderos…</GlassCard>}

        {!cargandoLista && (invernaderos?.length ?? 0) === 0 && (
          <GlassCard className="p-10 text-center" hover={false}>
            <TentTree className="mx-auto mb-3 h-12 w-12 text-cyan-300" />
            <h2 className="mb-1 text-lg font-bold text-gray-800">Aún no hay invernaderos</h2>
            <p className="text-sm text-gray-500">
              {isAdmin
                ? <>Regístralo en <Link href="/parcels" className="font-medium text-cyan-700 underline">Parcelas → «Nuevo Invernadero»</Link> y marca su polígono.</>
                : "Pide a un administrador que registre el invernadero."}
            </p>
          </GlassCard>
        )}

        {parcelId !== null && isLoading && (
          <GlassCard className="flex items-center justify-center gap-2 p-8 text-cyan-700">
            <Loader2 className="h-5 w-5 animate-spin" /> Armando el análisis…
          </GlassCard>
        )}

        {error && <GlassCard className="p-4 text-sm text-red-600">{error.message}</GlassCard>}

        {a && (
          <>
            <EncabezadoDelCiclo a={a} />
            <Indicadores a={a} />
            <Perspectiva a={a} />
            <CurvaSemanal a={a} />
            <div className="grid gap-5 lg:grid-cols-2">
              <Ficha a={a} isAdmin={isAdmin} />
              <Labores a={a} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Notas a={a} />
              <Cortadoras a={a} />
            </div>
            <LecturaDeLaIA parcelId={a.invernadero.parcelId} />
          </>
        )}
      </div>
    </div>
  );
}

// ===== Ciclo =====
function EncabezadoDelCiclo({ a }: { a: Analisis }) {
  const c = a.ciclo;
  if (!c) {
    return (
      <GlassCard className="p-5" hover={false}>
        <p className="text-sm text-gray-600">
          <strong>{a.invernadero.name}</strong> todavía no tiene ciclo. Ábrelo en{" "}
          <Link href="/cycles" className="font-medium text-cyan-700 underline">Ciclos → Invernaderos</Link>{" "}
          para que la cosecha y la perspectiva se calculen por ciclo.
        </p>
      </GlassCard>
    );
  }
  const fase = FASES[c.fase] ?? FASES.desarrollo;
  const ant = a.cicloAnterior;
  return (
    <GlassCard className="p-5" hover={false}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-bold text-gray-800">{a.invernadero.name}</h2>
        <span className="text-sm text-gray-500">· {c.name}</span>
        <span className={`rounded-full border px-3 py-1 text-xs font-medium ${fase.color}`}>{fase.nombre}</span>
        {!a.invernadero.tienePoligono && (
          <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-700 ring-1 ring-amber-200">Sin polígono</span>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Dato etiqueta="Inicio del ciclo" valor={fecha(c.startDate)} detalle={c.diasDesdeInicio !== null ? `hace ${c.diasDesdeInicio} días` : undefined} />
        <Dato
          etiqueta="Primera caja"
          valor={fecha(c.inicioCosecha)}
          detalle={c.diasAPrimeraCosecha !== null
            ? `${c.diasAPrimeraCosecha} días tras el inicio${ant?.diasAPrimeraCosecha != null ? ` (antes: ${ant.diasAPrimeraCosecha})` : ""}`
            : "todavía sin cosecha"}
        />
        <Dato etiqueta="Última caja" valor={fecha(c.ultimaCosecha)} detalle={c.ultimaCosecha ? hace(c.ultimaCosecha) : undefined} />
        <Dato
          etiqueta="Ciclo anterior"
          valor={ant ? kg(ant.kg) : "—"}
          detalle={ant ? `${ant.name}${ant.semanasDeCosecha ? ` · ${ant.semanasDeCosecha} semanas de cosecha` : ""}` : "no hay para comparar"}
        />
      </div>
    </GlassCard>
  );
}

function Dato({ etiqueta, valor, detalle }: { etiqueta: string; valor: string; detalle?: string }) {
  return (
    <div className="rounded-xl bg-white/60 p-3">
      <p className="text-xs text-gray-500">{etiqueta}</p>
      <p className="font-bold text-gray-800">{valor}</p>
      {detalle && <p className="text-[11px] text-gray-500">{detalle}</p>}
    </div>
  );
}

// ===== Indicadores =====
function Indicadores({ a }: { a: Analisis }) {
  const k = a.cosecha;
  const tarjetas = [
    { Icono: Scale, etiqueta: "Cosechado en el ciclo", valor: kg(k.kg), detalle: `${k.cajas.toLocaleString("es-MX")} cajas` },
    { Icono: Sprout, etiqueta: "Por planta", valor: k.kgPorPlanta !== null ? `${k.kgPorPlanta} kg` : "—", detalle: a.cicloAnterior?.kgPorPlanta != null ? `ciclo anterior: ${a.cicloAnterior.kgPorPlanta} kg` : k.kgPorPlanta === null ? "captura las plantas en la ficha" : undefined },
    { Icono: Ruler, etiqueta: "Por m²", valor: k.kgPorM2 !== null ? `${k.kgPorM2} kg` : "—", detalle: k.kgPorM2 === null ? "marca el polígono" : undefined },
    { Icono: Package, etiqueta: "Primera calidad", valor: k.cajas ? `${k.primeraPct}%` : "—", detalle: k.cajas ? `segunda ${k.segundaPct}% · desperdicio ${k.desperdicioPct}%` : undefined },
    { Icono: Scale, etiqueta: "Kilos por caja", valor: k.kgPorCaja !== null ? `${k.kgPorCaja} kg` : "—" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
      {tarjetas.map(({ Icono, etiqueta, valor, detalle }) => (
        <GlassCard key={etiqueta} className="p-4">
          <div className="flex items-center gap-2 text-xs text-gray-500"><Icono className="h-4 w-4 text-cyan-600" /> {etiqueta}</div>
          <p className="mt-1 text-xl font-bold text-gray-800">{valor}</p>
          {detalle && <p className="text-[11px] text-gray-500">{detalle}</p>}
        </GlassCard>
      ))}
    </div>
  );
}

// ===== Perspectiva de cosecha =====
function Perspectiva({ a }: { a: Analisis }) {
  const p = a.proyeccion;
  const [contando, setContando] = useState(false);

  if (!a.ciclo || !p) return null;

  const Tendencia = p.tendencia === "sube" ? TrendingUp : p.tendencia === "baja" ? TrendingDown : Minus;
  const metodos: { clave: string; titulo: string; total: number; detalle: string }[] = [];
  if (p.porAforo) metodos.push({
    clave: "aforo", titulo: "Conteo de frutos (aforo)", total: p.porAforo.totalEstimado,
    detalle: `quedan ≈${kg(p.porAforo.kgPendientes)} en las plantas · contado ${hace(a.ciclo.aforo?.fecha ?? null)}${p.porAforo.diasDesdeAforo > 30 ? " (ya es viejo: conviene contar otra vez)" : ""}`,
  });
  if (p.porCicloAnterior) metodos.push({
    clave: "ciclo_anterior", titulo: "Contra el ciclo anterior", total: p.porCicloAnterior.totalEstimado,
    detalle: `a la semana ${p.porCicloAnterior.semana} llevas ${kg(p.porCicloAnterior.kgActual)} contra ${kg(p.porCicloAnterior.kgAnterior)} (${p.porCicloAnterior.diferenciaPct >= 0 ? "+" : ""}${p.porCicloAnterior.diferenciaPct}%)`,
  });
  if (p.porMeta) metodos.push({
    clave: "meta", titulo: "Meta por planta", total: p.porMeta.esperadoKg,
    detalle: `llevas el ${p.porMeta.avancePct}% de la meta; faltan ${kg(p.porMeta.faltanteKg)}`,
  });
  if (p.porRitmo) metodos.push({
    clave: "ritmo", titulo: "Si se mantiene el ritmo", total: p.porRitmo.totalEstimado,
    detalle: `${p.porRitmo.semanasRestantes} semana(s) más a ${kg(p.ritmoReciente)} por semana`,
  });

  return (
    <GlassCard className="p-5" hover={false}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800">
          <Target className="h-5 w-5 text-cyan-600" /> Perspectiva de cosecha
        </h3>
        <button
          onClick={() => setContando(!contando)}
          className="flex items-center gap-1.5 rounded-full border border-cyan-300 bg-cyan-50 px-3 py-1.5 text-xs font-medium text-cyan-800 hover:bg-cyan-100"
        >
          <Apple className="h-3.5 w-3.5" /> {a.ciclo.aforo ? "Actualizar conteo de frutos" : "Registrar conteo de frutos"}
        </button>
      </div>

      {contando && <FormularioDeAforo a={a} onListo={() => setContando(false)} />}

      <div className="grid gap-4 md:grid-cols-3">
        {/* La estimación elegida */}
        <div className="rounded-2xl bg-gradient-to-br from-cyan-600 to-emerald-600 p-5 text-white md:col-span-1">
          {p.estimacion ? (
            <>
              <p className="text-xs uppercase tracking-wide text-cyan-100">Cosecha estimada del ciclo</p>
              <p className="mt-1 text-3xl font-bold">{kg(p.estimacion.totalKg)}</p>
              <p className="mt-1 text-sm text-cyan-50">Faltan ≈ {kg(p.estimacion.faltanteKg)}</p>
              <p className="mt-3 text-[11px] text-cyan-100">Según {METODOS_DE_ESTIMACION[p.estimacion.metodo]}</p>
            </>
          ) : a.ciclo.fase === "post_cosecha" || a.ciclo.fase === "cerrado" ? (
            <>
              <p className="text-xs uppercase tracking-wide text-cyan-100">Cosecha del ciclo</p>
              <p className="mt-1 text-3xl font-bold">{kg(a.cosecha.kg)}</p>
              <p className="mt-1 text-sm text-cyan-50">La cosecha ya terminó</p>
            </>
          ) : (
            <>
              <p className="text-xs uppercase tracking-wide text-cyan-100">Sin datos para estimar</p>
              <p className="mt-2 text-sm text-cyan-50">
                Captura en la ficha las plantas en producción y la meta por planta, o registra un conteo de frutos.
              </p>
            </>
          )}
        </div>

        {/* Ritmo */}
        <div className="rounded-2xl bg-white/70 p-5">
          <p className="text-xs text-gray-500">Ritmo de las últimas semanas</p>
          <p className="mt-1 flex items-center gap-2 text-2xl font-bold text-gray-800">
            {p.ritmoReciente !== null ? `${kg(p.ritmoReciente)}/sem` : "—"}
            {p.tendencia && <Tendencia className={`h-5 w-5 ${p.tendencia === "sube" ? "text-green-600" : p.tendencia === "baja" ? "text-red-500" : "text-gray-400"}`} />}
          </p>
          <p className="text-xs text-gray-500">
            {p.tendencia ? `Tendencia: ${p.tendencia}` : p.semanaActual === 0 ? "Primera semana de cosecha: aún no hay semanas completas" : "Sin semanas completas de cosecha"}
          </p>
          {p.proximas4Semanas !== null && (
            <p className="mt-3 text-sm text-gray-700">Próximas 4 semanas: <strong>≈ {kg(p.proximas4Semanas)}</strong></p>
          )}
          {p.semanaActual !== null && <p className="mt-1 text-xs text-gray-500">Va en la semana {p.semanaActual + 1} de cosecha</p>}
        </div>

        {/* Los métodos, uno por uno */}
        <div className="rounded-2xl bg-white/70 p-5">
          <p className="mb-2 text-xs text-gray-500">Cada método por separado</p>
          {metodos.length === 0 ? (
            <p className="text-sm text-gray-500">Todavía ninguno tiene datos suficientes.</p>
          ) : (
            <ul className="space-y-2">
              {metodos.map((m) => (
                <li key={m.clave} className={`rounded-lg p-2 text-sm ${p.estimacion?.metodo === m.clave ? "bg-cyan-50 ring-1 ring-cyan-200" : ""}`}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-gray-700">{m.titulo}</span>
                    <span className="font-bold text-gray-800">{kg(m.total)}</span>
                  </div>
                  <p className="text-[11px] text-gray-500">{m.detalle}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <p className="mt-3 flex items-start gap-1.5 text-[11px] text-gray-500">
        <Info className="mt-0.5 h-3 w-3 shrink-0" />
        Son estimaciones. Se elige la más confiable disponible: un conteo de frutos reciente, luego la comparación con el ciclo anterior, la meta y al final el ritmo.
      </p>
    </GlassCard>
  );
}

function FormularioDeAforo({ a, onListo }: { a: Analisis; onListo: () => void }) {
  const utils = trpc.useUtils();
  const actual = a.ciclo?.aforo;
  const [dia, setDia] = useState(hoyMx());
  const [frutos, setFrutos] = useState(actual?.frutosPorPlanta != null ? String(actual.frutosPorPlanta) : "");
  const [peso, setPeso] = useState(actual?.pesoFrutoG != null ? String(actual.pesoFrutoG) : "");
  const guardar = trpc.invernaderos.guardarAforo.useMutation({
    onSuccess: () => {
      toast.success("Conteo guardado");
      utils.invernaderos.analisis.invalidate();
      onListo();
    },
    onError: (e) => toast.error(e.message),
  });

  if (!a.ciclo) return null;
  const n = (s: string) => (s.trim() === "" ? null : Number(s));

  return (
    <div className="mb-4 rounded-2xl border border-cyan-200 bg-cyan-50/50 p-4">
      <p className="mb-3 text-xs text-cyan-900">
        Cuenta los frutos que quedan por cosechar en unas 10 plantas al azar y saca el promedio. Pesa algunos frutos maduros para el peso medio.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-xs text-gray-600">
          Fecha del conteo
          <input type="date" value={dia} onChange={(e) => setDia(e.target.value)} className="mt-1 w-full rounded-xl border border-cyan-200 bg-white px-3 py-2 text-sm" />
        </label>
        <label className="text-xs text-gray-600">
          Frutos por cosechar por planta
          <input type="number" min={0} step="0.1" value={frutos} onChange={(e) => setFrutos(e.target.value)} placeholder="Ej: 25" className="mt-1 w-full rounded-xl border border-cyan-200 bg-white px-3 py-2 text-sm" />
        </label>
        <label className="text-xs text-gray-600">
          Peso medio por fruto (g)
          <input type="number" min={0} step="1" value={peso} onChange={(e) => setPeso(e.target.value)} placeholder="Ej: 55" className="mt-1 w-full rounded-xl border border-cyan-200 bg-white px-3 py-2 text-sm" />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          onClick={() => {
            if (n(frutos) === null || n(peso) === null) { toast.error("Captura los frutos por planta y el peso del fruto"); return; }
            guardar.mutate({ cycleId: a.ciclo!.id, fecha: dia, frutosPorPlanta: n(frutos), pesoFrutoG: n(peso) });
          }}
          disabled={guardar.isPending}
          className="flex items-center gap-1.5 rounded-full bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-700 disabled:opacity-50"
        >
          <Save className="h-4 w-4" /> Guardar conteo
        </button>
        {actual && (
          <button
            onClick={() => guardar.mutate({ cycleId: a.ciclo!.id, fecha: null, frutosPorPlanta: null, pesoFrutoG: null })}
            className="rounded-full border border-gray-300 px-4 py-2 text-sm text-gray-600 hover:bg-gray-50"
          >
            Quitar conteo
          </button>
        )}
        <button onClick={onListo} className="rounded-full px-4 py-2 text-sm text-gray-500 hover:bg-gray-50">Cancelar</button>
      </div>
    </div>
  );
}

// ===== Curva semanal =====
function CurvaSemanal({ a }: { a: Analisis }) {
  const datos = useMemo(() => {
    const largo = Math.max(
      a.curva.length ? Math.max(...a.curva.map((s) => s.semana)) + 1 : 0,
      a.curvaAnterior.length ? Math.max(...a.curvaAnterior.map((s) => s.semana)) + 1 : 0,
    );
    const actual = new Map(a.curva.map((s) => [s.semana, s.kg]));
    const anterior = new Map(a.curvaAnterior.map((s) => [s.semana, s.kg]));
    const ultimaActual = a.curva.length ? Math.max(...a.curva.map((s) => s.semana)) : -1;
    return Array.from({ length: largo }, (_, semana) => ({
      semana: `S${semana + 1}`,
      // Después de la última semana del ciclo actual no hay cero: no ha pasado
      actual: semana <= ultimaActual ? actual.get(semana) ?? 0 : undefined,
      anterior: a.curvaAnterior.length ? anterior.get(semana) ?? 0 : undefined,
    }));
  }, [a]);

  if (datos.length === 0) return null;
  return (
    <GlassCard className="p-5" hover={false}>
      <h3 className="mb-1 text-lg font-bold text-gray-800">Kilos por semana de cosecha</h3>
      <p className="mb-3 text-xs text-gray-500">La semana 1 es la de la primera caja de cada ciclo, para comparar de tú a tú.</p>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={datos} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis dataKey="semana" tick={{ fontSize: 11 }} />
            <YAxis tick={{ fontSize: 11 }} />
            <Tooltip formatter={(v: any) => `${Number(v).toLocaleString("es-MX")} kg`} />
            <Legend />
            <Line type="monotone" dataKey="actual" name={a.ciclo?.name ?? "Ciclo actual"} stroke="#0891b2" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} />
            {a.curvaAnterior.length > 0 && (
              <Line type="monotone" dataKey="anterior" name={a.cicloAnterior?.name ?? "Ciclo anterior"} stroke="#f59e0b" strokeWidth={2} strokeDasharray="5 4" dot={false} />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </GlassCard>
  );
}

// ===== Ficha =====
interface FormularioDeFicha {
  plantingType: string;
  totalTrees: string;
  productiveTrees: string;
  newTrees: string;
  potLiters: string;
  substrate: string;
  structureType: string;
  irrigationType: string;
  cropId: string;
  varietyId: string;
  establishedAt: string;
  targetKgPerPlant: string;
  expectedHarvestWeeks: string;
}

function Ficha({ a, isAdmin }: { a: Analisis; isAdmin: boolean }) {
  const f = a.ficha;
  const utils = trpc.useUtils();
  const [editando, setEditando] = useState(false);
  const { data: cultivos } = trpc.crops.list.useQuery(undefined, { enabled: editando, staleTime: 300_000 });
  const [form, setForm] = useState<FormularioDeFicha | null>(null);

  const guardar = trpc.invernaderos.guardarFicha.useMutation({
    onSuccess: () => {
      toast.success("Ficha guardada");
      setEditando(false);
      utils.invernaderos.analisis.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const texto = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const abrir = () => {
    setForm({
      plantingType: texto(f.plantingType), totalTrees: texto(f.totalTrees), productiveTrees: texto(f.productiveTrees),
      newTrees: texto(f.newTrees), potLiters: texto(f.potLiters), substrate: texto(f.substrate),
      structureType: texto(f.structureType), irrigationType: texto(f.irrigationType), cropId: texto(f.cropId),
      varietyId: texto(f.varietyId), establishedAt: texto(f.establishedAt), targetKgPerPlant: texto(f.targetKgPerPlant),
      expectedHarvestWeeks: texto(f.expectedHarvestWeeks),
    });
    setEditando(true);
  };

  const entero = (s: string) => (s.trim() === "" ? null : Math.round(Number(s)));
  const decimal = (s: string) => (s.trim() === "" ? null : Number(s));
  const enviar = () => {
    if (!form) return;
    guardar.mutate({
      parcelId: a.invernadero.parcelId,
      plantingType: form.plantingType || null,
      totalTrees: entero(form.totalTrees),
      productiveTrees: entero(form.productiveTrees),
      newTrees: entero(form.newTrees),
      potLiters: entero(form.potLiters),
      substrate: form.substrate.trim() || null,
      structureType: form.structureType || null,
      irrigationType: form.irrigationType || null,
      cropId: form.cropId ? Number(form.cropId) : null,
      varietyId: form.varietyId ? Number(form.varietyId) : null,
      establishedAt: form.establishedAt || null,
      targetKgPerPlant: decimal(form.targetKgPerPlant),
      expectedHarvestWeeks: entero(form.expectedHarvestWeeks),
    });
  };

  const variedades = (cultivos as any[] | undefined)?.find((c) => String(c.id) === form?.cropId)?.varieties ?? [];

  return (
    <GlassCard className="p-5" hover={false}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800"><Sprout className="h-5 w-5 text-cyan-600" /> Ficha del invernadero</h3>
        {isAdmin && !editando && (
          <button onClick={abrir} className="flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-cyan-700 hover:bg-cyan-50">
            <Edit3 className="h-3.5 w-3.5" /> Editar
          </button>
        )}
      </div>

      {!editando || !form ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <Fila etiqueta="Tipo de plantación" valor={nombreDeOpcion(TIPOS_DE_PLANTACION, f.plantingType)} />
          <Fila etiqueta="Plantas / macetas" valor={f.totalTrees != null ? `${f.totalTrees.toLocaleString("es-MX")}${f.productiveTrees != null ? ` (${f.productiveTrees.toLocaleString("es-MX")} en producción)` : ""}` : null} />
          <Fila etiqueta="Jóvenes" valor={f.newTrees != null ? f.newTrees.toLocaleString("es-MX") : null} />
          <Fila etiqueta="Maceta" valor={f.potLiters ? `${f.potLiters} L` : null} />
          <Fila etiqueta="Sustrato" valor={f.substrate} />
          <Fila etiqueta="Estructura" valor={nombreDeOpcion(ESTRUCTURAS, f.structureType)} />
          <Fila etiqueta="Riego" valor={nombreDeOpcion(RIEGOS, f.irrigationType)} />
          <Fila etiqueta="Variedad" valor={[f.cropName, f.varietyName].filter(Boolean).join(" · ") || null} />
          <Fila etiqueta="Plantado" valor={f.establishedAt ? fecha(f.establishedAt) : null} />
          <Fila etiqueta="Superficie" valor={f.areaM2 ? `${f.areaM2.toLocaleString("es-MX")} m²` : null} />
          <Fila etiqueta="Densidad" valor={f.plantasPorM2 ? `${f.plantasPorM2} plantas/m²` : null} />
          <Fila etiqueta="Meta por planta" valor={f.targetKgPerPlant ? `${f.targetKgPerPlant} kg por ciclo` : null} />
          <Fila etiqueta="Duración de cosecha" valor={f.expectedHarvestWeeks ? `${f.expectedHarvestWeeks} semanas` : null} />
        </dl>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <Selector etiqueta="Tipo de plantación" opciones={TIPOS_DE_PLANTACION} valor={form.plantingType} onChange={(v) => setForm({ ...form, plantingType: v })} />
            <Campo etiqueta="Maceta (litros)" tipo="number" valor={form.potLiters} onChange={(v) => setForm({ ...form, potLiters: v })} />
            <Campo etiqueta="Plantas o macetas totales" tipo="number" valor={form.totalTrees} onChange={(v) => setForm({ ...form, totalTrees: v })} />
            <Campo etiqueta="En producción" tipo="number" valor={form.productiveTrees} onChange={(v) => setForm({ ...form, productiveTrees: v })} />
            <Campo etiqueta="Jóvenes (aún sin producir)" tipo="number" valor={form.newTrees} onChange={(v) => setForm({ ...form, newTrees: v })} />
            <Campo etiqueta="Sustrato" valor={form.substrate} onChange={(v) => setForm({ ...form, substrate: v })} placeholder="Ej: peat moss + perlita" />
            <Selector etiqueta="Estructura" opciones={ESTRUCTURAS} valor={form.structureType} onChange={(v) => setForm({ ...form, structureType: v })} />
            <Selector etiqueta="Riego" opciones={RIEGOS} valor={form.irrigationType} onChange={(v) => setForm({ ...form, irrigationType: v })} />
            <label className="text-xs text-gray-600">
              Cultivo
              <select value={form.cropId} onChange={(e) => setForm({ ...form, cropId: e.target.value, varietyId: "" })} className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2">
                <option value="">—</option>
                {((cultivos as any[]) ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-gray-600">
              Variedad
              <select value={form.varietyId} onChange={(e) => setForm({ ...form, varietyId: e.target.value })} disabled={!form.cropId} className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 disabled:opacity-50">
                <option value="">—</option>
                {variedades.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
            <Campo etiqueta="Fecha de plantación" tipo="date" valor={form.establishedAt} onChange={(v) => setForm({ ...form, establishedAt: v })} />
            <Campo etiqueta="Meta: kilos por planta por ciclo" tipo="number" valor={form.targetKgPerPlant} onChange={(v) => setForm({ ...form, targetKgPerPlant: v })} placeholder="Ej: 3.5" />
            <Campo etiqueta="Semanas que suele durar la cosecha" tipo="number" valor={form.expectedHarvestWeeks} onChange={(v) => setForm({ ...form, expectedHarvestWeeks: v })} placeholder="Ej: 16" />
          </div>
          <p className="text-[11px] text-gray-500">Las plantas, la variedad y la fecha de plantación son las mismas que se ven en Análisis de Parcela.</p>
          <div className="flex gap-2">
            <button onClick={enviar} disabled={guardar.isPending} className="flex items-center gap-1.5 rounded-full bg-cyan-600 px-4 py-2 font-medium text-white hover:bg-cyan-700 disabled:opacity-50">
              <Save className="h-4 w-4" /> Guardar
            </button>
            <button onClick={() => setEditando(false)} className="flex items-center gap-1.5 rounded-full border border-gray-300 px-4 py-2 text-gray-600 hover:bg-gray-50">
              <X className="h-4 w-4" /> Cancelar
            </button>
          </div>
        </div>
      )}
    </GlassCard>
  );
}

function Fila({ etiqueta, valor }: { etiqueta: string; valor: string | null | undefined }) {
  return (
    <>
      <dt className="text-gray-500">{etiqueta}</dt>
      <dd className={valor ? "font-medium text-gray-800" : "text-gray-400"}>{valor || "sin capturar"}</dd>
    </>
  );
}

function Campo({ etiqueta, valor, onChange, tipo = "text", placeholder }: {
  etiqueta: string; valor: string; onChange: (v: string) => void; tipo?: string; placeholder?: string;
}) {
  return (
    <label className="text-xs text-gray-600">
      {etiqueta}
      <input type={tipo} value={valor} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} min={tipo === "number" ? 0 : undefined} step={tipo === "number" ? "any" : undefined}
        className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2" />
    </label>
  );
}

function Selector({ etiqueta, opciones, valor, onChange }: { etiqueta: string; opciones: Opcion[]; valor: string; onChange: (v: string) => void }) {
  return (
    <label className="text-xs text-gray-600">
      {etiqueta}
      <select value={valor} onChange={(e) => onChange(e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2">
        <option value="">—</option>
        {opciones.map((o) => <option key={o.valor} value={o.valor}>{o.nombre}</option>)}
      </select>
    </label>
  );
}

// ===== Labores =====
function Labores({ a }: { a: Analisis }) {
  const l = a.labores;
  const ultimas = [
    { etiqueta: "Riego", dia: l.ultimoRiego },
    { etiqueta: "Fertilización / nutrición", dia: l.ultimaFertilizacion },
    { etiqueta: "Fitosanitaria / plagas", dia: l.ultimaFitosanitaria },
    { etiqueta: "Poda", dia: l.ultimaPoda },
  ];
  return (
    <GlassCard className="p-5" hover={false}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800"><BookOpen className="h-5 w-5 text-cyan-600" /> Labores del ciclo</h3>
        <Link href="/greenhouse/notebook" className="flex items-center gap-1 text-xs font-medium text-cyan-700 hover:underline">
          Libreta <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <p className="mb-3 text-sm text-gray-600">
        <strong>{l.hechas}</strong> hechas · <strong>{l.pendientes}</strong> planificadas
      </p>
      {Object.keys(l.porTipo).length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {Object.entries(l.porTipo).map(([tipo, n]) => {
            const info = ACTIVITY_TYPES.find((t) => t.value === tipo);
            const Icono = info?.icon ?? BookOpen;
            return (
              <span key={tipo} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${info?.color ?? "bg-gray-50 text-gray-600"}`}>
                <Icono className="h-3 w-3" /> {info?.label ?? tipo} {n}
              </span>
            );
          })}
        </div>
      )}
      <ul className="mb-3 space-y-1 text-sm">
        {ultimas.map(({ etiqueta, dia }) => (
          <li key={etiqueta} className="flex justify-between gap-2">
            <span className="text-gray-500">Último(a) {etiqueta.toLowerCase()}</span>
            <span className={dia ? "font-medium text-gray-800" : "text-gray-400"}>{dia ? `${fecha(dia, { day: "numeric", month: "short" })} · ${hace(dia)}` : "sin registro"}</span>
          </li>
        ))}
      </ul>
      {l.insumos.length > 0 && (
        <>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">Insumos aplicados</p>
          <ul className="space-y-0.5 text-sm">
            {l.insumos.map((i) => (
              <li key={`${i.nombre}${i.unidad}`} className="flex justify-between gap-2">
                <span className="truncate text-gray-700">{i.nombre}</span>
                <span className="text-gray-500">{i.total ? `${Math.round(i.total * 10) / 10} ${i.unidad} · ` : ""}{i.veces} vez/ces</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </GlassCard>
  );
}

// ===== Notas =====
function Notas({ a }: { a: Analisis }) {
  const n = a.notas;
  return (
    <GlassCard className="p-5" hover={false}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800"><ClipboardList className="h-5 w-5 text-cyan-600" /> Notas abiertas</h3>
        <Link href="/greenhouse/notes" className="flex items-center gap-1 text-xs font-medium text-cyan-700 hover:underline">
          Notas <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      {n.abiertas === 0 ? (
        <p className="text-sm text-gray-500">No hay notas abiertas en este invernadero.</p>
      ) : (
        <>
          <p className="mb-2 text-sm text-gray-600">
            <strong>{n.abiertas}</strong> abiertas{n.urgentes > 0 && <> · <strong className="text-red-600">{n.urgentes} de prioridad alta o crítica</strong></>}
          </p>
          <ul className="space-y-2">
            {n.recientes.map((nota) => (
              <li key={nota.id} className="rounded-lg bg-white/60 p-2 text-sm">
                <div className="flex justify-between gap-2 text-[11px] text-gray-500">
                  <span>{nota.folio}</span>
                  <span>{fecha(nota.creada, { day: "numeric", month: "short" })} · {nota.severidad}</span>
                </div>
                <p className="line-clamp-2 text-gray-700">{nota.descripcion}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </GlassCard>
  );
}

// ===== Cortadoras =====
function Cortadoras({ a }: { a: Analisis }) {
  return (
    <GlassCard className="p-5" hover={false}>
      <h3 className="mb-3 flex items-center gap-2 text-lg font-bold text-gray-800"><Users className="h-5 w-5 text-cyan-600" /> Quién cosecha más</h3>
      {a.cortadoras.length === 0 ? (
        <p className="text-sm text-gray-500">Sin cajas de cortadoras en este ciclo.</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {a.cortadoras.map((c, i) => (
            <li key={c.numero} className="flex items-center justify-between gap-2">
              <span className="text-gray-700"><span className="mr-1 text-gray-400">{i + 1}.</span>{c.nombre || `Cortadora #${c.numero}`}</span>
              <span className="text-gray-500">{c.cajas} cajas · <strong className="text-gray-800">{kg(c.kg, 1)}</strong></span>
            </li>
          ))}
        </ul>
      )}
    </GlassCard>
  );
}

// ===== Lectura de la IA =====
function LecturaDeLaIA({ parcelId }: { parcelId: number }) {
  const [respuesta, setRespuesta] = useState<{ texto: string; modelo: string } | null>(null);
  const pedir = trpc.invernaderos.perspectivaIA.useMutation({
    onSuccess: (r) => setRespuesta(r),
    onError: (e) => toast.error(e.message),
  });

  return (
    <GlassCard className="border border-purple-100/60 bg-gradient-to-br from-purple-50/30 to-indigo-50/20 p-5" hover={false}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-lg font-bold text-gray-800"><Sparkles className="h-5 w-5 text-purple-600" /> Lectura de la IA</h3>
        <button
          onClick={() => pedir.mutate({ parcelId, forzar: !!respuesta })}
          disabled={pedir.isPending}
          className="flex items-center gap-1.5 rounded-full bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-700 disabled:opacity-50"
        >
          {pedir.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {pedir.isPending ? "Analizando… (hasta un minuto)" : respuesta ? "Volver a analizar" : "Pedir análisis"}
        </button>
      </div>
      {respuesta ? (
        <>
          <TextoIA texto={respuesta.texto} className="text-sm text-gray-800" />
          <p className="mt-3 flex items-center gap-1 text-[11px] text-gray-400"><CalendarClock className="h-3 w-3" /> {respuesta.modelo}</p>
        </>
      ) : (
        <p className="text-sm text-gray-500">
          La IA lee la ficha, la cosecha, la proyección, las labores y las notas, y redacta cómo va el ciclo y qué atender. Cada análisis es una consulta a DeepSeek.
        </p>
      )}
    </GlassCard>
  );
}
