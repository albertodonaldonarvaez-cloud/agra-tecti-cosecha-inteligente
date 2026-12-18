/**
 * Ajustes → WhatsApp (OpenWA).
 *
 * Los mismos avisos de Telegram al grupo de WhatsApp que se elija, cada uno con
 * su interruptor, y el bot que contesta lo básico ("hoy", "reporte", "semana",
 * "ciclo", o una pregunta corta en privado). La llave de OpenWA se escribe aquí
 * una vez y no vuelve a mostrarse.
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckCircle, Eye, EyeOff, Link2, Loader2, MessageCircle, RefreshCw, Save, Send, Wheat } from "lucide-react";
import { GlassCard } from "@/components/GlassCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";

const ESTADOS: Record<string, { texto: string; clase: string }> = {
  ready: { texto: "Conectado", clase: "bg-green-100 text-green-700" },
  qr_ready: { texto: "Falta escanear el QR", clase: "bg-amber-100 text-amber-800" },
  connecting: { texto: "Conectando…", clase: "bg-blue-100 text-blue-700" },
  disconnected: { texto: "Desconectado", clase: "bg-red-100 text-red-700" },
};

function Interruptor(props: { checked: boolean; onChange: (v: boolean) => void; titulo: string; detalle?: string; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-2 text-sm ${props.disabled ? "text-gray-400" : "text-emerald-950"}`}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-emerald-300 disabled:opacity-50"
      />
      <span>
        {props.titulo}
        {props.detalle && <span className="block text-xs text-emerald-700">{props.detalle}</span>}
      </span>
    </label>
  );
}

export function WhatsAppSection() {
  const utils = trpc.useUtils();
  const { data: config, refetch } = trpc.whatsapp.getConfig.useQuery(undefined, { retry: false });
  const conectado = !!(config?.url && config?.tieneLlave);
  const { data: sesiones } = trpc.whatsapp.sesiones.useQuery(undefined, { enabled: conectado, retry: false });
  const { data: estado, refetch: refrescarEstado, isFetching: revisando } = trpc.whatsapp.estado.useQuery(undefined, {
    enabled: conectado && !!config?.sessionId,
    retry: false,
  });
  const listo = estado?.estado === "ready";
  const { data: grupos, refetch: refrescarGrupos, isFetching: buscandoGrupos } = trpc.whatsapp.grupos.useQuery(undefined, {
    enabled: listo,
    retry: false,
  });

  const [url, setUrl] = useState("");
  const [llave, setLlave] = useState("");
  const [verLlave, setVerLlave] = useState(false);
  const [sesion, setSesion] = useState("");
  const [grupo, setGrupo] = useState("");
  const [activo, setActivo] = useState(false);
  const [avisoCosecha, setAvisoCosecha] = useState(true);
  const [hora, setHora] = useState("07:00");
  const [avisoNotas, setAvisoNotas] = useState(true);
  const [avisoSemanal, setAvisoSemanal] = useState(true);
  const [avisoSincronizacion, setAvisoSincronizacion] = useState(false);
  const [responder, setResponder] = useState(true);
  const [numeros, setNumeros] = useState("");

  useEffect(() => {
    if (!config) return;
    setUrl(config.url);
    setSesion(config.sessionId);
    setGrupo(config.grupoId);
    setActivo(config.activo);
    setAvisoCosecha(config.avisoCosecha);
    setHora(`${String(config.horaCosecha).padStart(2, "0")}:${String(config.minutoCosecha).padStart(2, "0")}`);
    setAvisoNotas(config.avisoNotas);
    setAvisoSemanal(config.avisoSemanal);
    setAvisoSincronizacion(config.avisoSincronizacion);
    setResponder(config.responder);
    setNumeros(config.numerosAutorizados);
  }, [config]);

  const guardar = trpc.whatsapp.saveConfig.useMutation({
    onSuccess: () => {
      toast.success("WhatsApp guardado");
      setLlave("");
      refetch();
      utils.whatsapp.sesiones.invalidate();
      utils.whatsapp.estado.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const probar = trpc.whatsapp.probar.useMutation({
    onSuccess: () => toast.success("Mensaje de prueba enviado al grupo"),
    onError: (e) => toast.error(e.message),
  });
  const probarCosecha = trpc.whatsapp.probarCosecha.useMutation({
    onSuccess: () => toast.success("Resumen de cosecha de ayer enviado al grupo"),
    onError: (e) => toast.error(e.message),
  });
  const webhook = trpc.whatsapp.conectarWebhook.useMutation({
    onSuccess: () => {
      toast.success("Listo: el bot ya recibe los mensajes");
      refetch();
    },
    onError: (e) => toast.error(e.message),
  });

  const nombreDelGrupo = useMemo(() => grupos?.grupos.find((g) => g.id === grupo)?.nombre ?? config?.grupoNombre ?? "", [grupos, grupo, config]);
  const urlDelWebhook = `${window.location.origin}/api/webhooks/whatsapp`;

  const handleGuardar = () => {
    const [h, m] = hora.split(":").map(Number);
    guardar.mutate({
      url: url.trim(),
      ...(llave.trim() ? { llave: llave.trim() } : {}),
      sessionId: sesion,
      grupoId: grupo,
      grupoNombre: nombreDelGrupo,
      activo,
      avisoCosecha,
      horaCosecha: Number.isFinite(h) ? h : 7,
      minutoCosecha: Number.isFinite(m) ? m : 0,
      avisoNotas,
      avisoSemanal,
      avisoSincronizacion,
      responder,
      numerosAutorizados: numeros,
    });
  };

  const estadoVisible = estado?.estado ? ESTADOS[estado.estado] ?? { texto: estado.estado, clase: "bg-gray-100 text-gray-700" } : null;

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-emerald-200 bg-emerald-50/30" hover={false}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageCircle className="h-6 w-6 text-emerald-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-emerald-900">WhatsApp (OpenWA)</h2>
        </div>
        {estadoVisible && (
          <span className={`rounded-full px-3 py-1 text-xs font-medium ${estadoVisible.clase}`}>
            {estadoVisible.texto}
            {estado?.numero ? ` · ${estado.numero}` : ""}
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-emerald-800">
        Los mismos avisos de Telegram, también al grupo de WhatsApp. Y un bot sencillo: en el grupo contesta a <strong>hoy</strong>,{" "}
        <strong>reporte</strong>, <strong>semana</strong>, <strong>ciclo</strong> y <strong>ayuda</strong>; en privado, a los números
        de la lista, también una pregunta corta de la cosecha. Telegram sigue igual.
      </p>

      <div className="space-y-4">
        {/* 1. La conexión */}
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <Label htmlFor="waUrl" className="text-emerald-900">Dirección de OpenWA</Label>
            <Input id="waUrl" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://openwa.tu-dominio.com" />
          </div>
          <div>
            <Label htmlFor="waLlave" className="text-emerald-900">Llave (API key)</Label>
            <div className="relative">
              <Input
                id="waLlave"
                type={verLlave ? "text" : "password"}
                value={llave}
                onChange={(e) => setLlave(e.target.value)}
                placeholder={config?.tieneLlave ? "Guardada · escribe otra para cambiarla" : "owa_…"}
                className="pr-10"
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setVerLlave(!verLlave)}
                aria-label={verLlave ? "Ocultar la llave" : "Mostrar la llave"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {verLlave ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* 2. El número y el grupo */}
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <Label htmlFor="waSesion" className="text-emerald-900">Número (sesión de OpenWA)</Label>
            <select
              id="waSesion"
              value={sesion}
              onChange={(e) => setSesion(e.target.value)}
              disabled={!conectado}
              className="w-full rounded-md border border-emerald-200 bg-white px-3 py-2 text-sm disabled:opacity-50"
            >
              <option value="">{conectado ? "Elige la sesión" : "Guarda primero la dirección y la llave"}</option>
              {sesiones?.sesiones.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nombre || s.id}
                  {s.numero ? ` · ${s.numero}` : ""} ({ESTADOS[s.estado]?.texto ?? s.estado})
                </option>
              ))}
            </select>
            {config?.sessionId && estado && !listo && (
              <p className="mt-1 text-xs text-amber-700">
                {estado.estado === "qr_ready"
                  ? "Abre el panel de OpenWA y escanea el QR con el WhatsApp del teléfono de la huerta."
                  : estado.msg || "La sesión no está lista."}{" "}
                <button type="button" onClick={() => refrescarEstado()} className="underline">
                  {revisando ? "Revisando…" : "Volver a revisar"}
                </button>
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="waGrupo" className="text-emerald-900">Grupo de los avisos</Label>
            <div className="flex gap-2">
              <select
                id="waGrupo"
                value={grupo}
                onChange={(e) => setGrupo(e.target.value)}
                disabled={!listo}
                className="w-full rounded-md border border-emerald-200 bg-white px-3 py-2 text-sm disabled:opacity-50"
              >
                <option value="">{listo ? "Elige el grupo" : config?.grupoNombre || "Conecta primero el número"}</option>
                {config?.grupoId && !grupos?.grupos.some((g) => g.id === config.grupoId) && (
                  <option value={config.grupoId}>{config.grupoNombre || config.grupoId}</option>
                )}
                {grupos?.grupos.map((g) => (
                  <option key={g.id} value={g.id}>{g.nombre || g.id}</option>
                ))}
              </select>
              <Button type="button" variant="outline" size="icon" disabled={!listo || buscandoGrupos} onClick={() => refrescarGrupos()} aria-label="Volver a buscar los grupos">
                <RefreshCw className={`h-4 w-4 ${buscandoGrupos ? "animate-spin" : ""}`} />
              </Button>
            </div>
            <p className="mt-1 text-xs text-emerald-700">El número de la huerta tiene que estar dentro del grupo.</p>
          </div>
        </div>

        {/* 3. Qué se manda */}
        <div className="rounded-lg bg-white/60 p-4 space-y-3">
          <Interruptor checked={activo} onChange={setActivo} titulo="WhatsApp encendido" detalle="Apagado, no sale ni se contesta nada por WhatsApp." />
          <div className="flex flex-wrap items-center gap-3">
            <Interruptor checked={avisoCosecha} onChange={setAvisoCosecha} titulo="Resumen diario de cosecha (el de ayer)" disabled={!activo} />
            <Input type="time" value={hora} onChange={(e) => setHora(e.target.value)} disabled={!activo || !avisoCosecha} className="w-32" aria-label="Hora del resumen" />
          </div>
          <Interruptor checked={avisoNotas} onChange={setAvisoNotas} titulo="Notas de campo" detalle="Nota nueva, asignada o con cambio de estado." disabled={!activo} />
          <Interruptor checked={avisoSemanal} onChange={setAvisoSemanal} titulo="Reporte semanal de actividades" detalle="Sale cuando sale el correo semanal." disabled={!activo} />
          <Interruptor checked={avisoSincronizacion} onChange={setAvisoSincronizacion} titulo="Resumen de cada sincronización con Kobo" detalle="Duplicados, cajas pesadas… Sale varias veces al día: mejor para un grupo de administradores." disabled={!activo} />
          <Interruptor checked={responder} onChange={setResponder} titulo="Que el bot conteste" detalle="Hoy, reporte, semana, ciclo y ayuda; en privado, también preguntas cortas." disabled={!activo} />
        </div>

        {/* 4. Quién puede preguntar en privado */}
        <div>
          <Label htmlFor="waNumeros" className="text-emerald-900">Números que pueden preguntarle en privado</Label>
          <Textarea
            id="waNumeros"
            value={numeros}
            onChange={(e) => setNumeros(e.target.value)}
            placeholder={"444 123 4567\n+52 1 444 765 4321"}
            rows={3}
            disabled={!responder}
          />
          <p className="mt-1 text-xs text-emerald-700">Uno por renglón. A cualquier otro número el bot no le contesta. En el grupo contesta a todos.</p>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button onClick={handleGuardar} disabled={guardar.isPending} className="flex-1 bg-emerald-600 hover:bg-emerald-700">
            {guardar.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Guardar
          </Button>
          <Button variant="outline" onClick={() => probar.mutate()} disabled={probar.isPending || !listo || !config?.grupoId} className="flex-1 border-emerald-300 text-emerald-800">
            <Send className="mr-2 h-4 w-4" />
            {probar.isPending ? "Enviando…" : "Mensaje de prueba"}
          </Button>
          <Button variant="outline" onClick={() => probarCosecha.mutate()} disabled={probarCosecha.isPending || !listo || !config?.grupoId} className="flex-1 border-emerald-300 text-emerald-800">
            <Wheat className="mr-2 h-4 w-4" />
            {probarCosecha.isPending ? "Enviando…" : "Mandar el resumen de ayer"}
          </Button>
        </div>

        {/* 5. Para que el bot reciba los mensajes */}
        <div className="rounded-lg border border-emerald-200 bg-white/60 p-4 text-sm">
          <p className="font-semibold text-emerald-900">Para que el bot conteste</p>
          <p className="mt-1 text-emerald-800">
            OpenWA tiene que avisarle a este sistema cuando llega un mensaje. Se conecta una vez (y otra vez si cambias de sesión).
          </p>
          <p className="mt-2 break-all text-xs text-emerald-700">{urlDelWebhook}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button size="sm" variant="outline" onClick={() => webhook.mutate({ url: urlDelWebhook })} disabled={webhook.isPending || !config?.sessionId} className="border-emerald-300 text-emerald-800">
              <Link2 className="mr-2 h-4 w-4" />
              {webhook.isPending ? "Conectando…" : config?.webhookConectado ? "Volver a conectar" : "Conectar respuestas"}
            </Button>
            {config?.webhookConectado && (
              <span className="flex items-center gap-1 text-xs text-green-700">
                <CheckCircle className="h-3.5 w-3.5" /> Conectado
              </span>
            )}
          </div>
        </div>
      </div>
    </GlassCard>
  );
}
