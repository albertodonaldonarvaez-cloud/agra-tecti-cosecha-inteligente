import { useState, useMemo, useCallback, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { ProtectedPage } from "@/components/ProtectedPage";
import { GlassCard } from "@/components/GlassCard";
import { toast } from "sonner";
import {
  BookOpen, Plus, Search, Filter, Calendar, User, Clock, MapPin, Package, Wrench,
  Trash2, Edit3, ChevronDown, ChevronUp, Save, X, Droplets, FlaskConical, Scissors,
  Bug, Sprout, CloudSun, Thermometer, Camera, CheckCircle2, AlertCircle, Pause,
  Leaf, Shield, Warehouse, ArrowDown, Info, UsersRound, Smartphone, Monitor, TentTree,
} from "lucide-react";

// ===== CONSTANTES =====
// Tipos, subtipos y estados viven en config/fieldNotebook.ts (compartidos con el Dashboard)
import { ACTIVITY_TYPES, ACTIVITY_SUBTYPES, STATUS_OPTIONS } from "@/config/fieldNotebook";
import { NavInvernadero } from "@/components/NavInvernadero";

const PRODUCT_TYPES = [
  { value: "fertilizante", label: "Fertilizante" }, { value: "herbicida", label: "Herbicida" },
  { value: "insecticida", label: "Insecticida" }, { value: "fungicida", label: "Fungicida" },
  { value: "acaricida", label: "Acaricida" }, { value: "nematicida", label: "Nematicida" },
  { value: "bioestimulante", label: "Bioestimulante" }, { value: "regulador", label: "Regulador" },
  { value: "coadyuvante", label: "Coadyuvante" }, { value: "enmienda", label: "Enmienda" },
  { value: "sustrato", label: "Sustrato" }, { value: "semilla", label: "Semilla" },
  { value: "nutriente_foliar", label: "Nutriente Foliar" }, { value: "acido_humico", label: "Ácido Húmico" },
  { value: "aminoacido", label: "Aminoácido" }, { value: "microelemento", label: "Microelemento" },
  { value: "agua", label: "Agua" }, { value: "otro", label: "Otro" },
];

const UNITS = [
  { value: "kg", label: "Kilogramos (kg)" }, { value: "g", label: "Gramos (g)" },
  { value: "lt", label: "Litros (lt)" }, { value: "ml", label: "Mililitros (ml)" },
  { value: "ton", label: "Toneladas" }, { value: "oz", label: "Onzas (oz)" },
  { value: "lb", label: "Libras (lb)" }, { value: "gal", label: "Galones (gal)" },
  { value: "bulto", label: "Bultos" },
  { value: "saco", label: "Sacos" }, { value: "unidad", label: "Unidades" },
  { value: "otro", label: "Otro" },
];

const TOOL_TYPES = [
  { value: "tractor", label: "Tractor" }, { value: "aspersora", label: "Aspersora" },
  { value: "bomba", label: "Bomba" }, { value: "desbrozadora", label: "Desbrozadora" },
  { value: "motosierra", label: "Motosierra" }, { value: "tijera_poda", label: "Tijera de Poda" },
  { value: "azadon", label: "Azadón" }, { value: "machete", label: "Machete" },
  { value: "pala", label: "Pala" }, { value: "carretilla", label: "Carretilla" },
  { value: "drone", label: "Drone" }, { value: "medidor", label: "Medidor/Sensor" },
  { value: "sistema_riego", label: "Sistema de Riego" }, { value: "vehiculo", label: "Vehículo" },
  { value: "otro", label: "Otro" },
];

interface ProductForm {
  warehouseProductId?: number;
  productName: string;
  productType: string;
  plannedQuantity: string; // lo que se pensaba aplicar
  quantity: string;        // lo que realmente se aplicó
  unit: string;
  dosisPerHectare: string;
  applicationMethod: string;
  notes: string;
}

interface ToolForm {
  warehouseToolId?: number;
  toolName: string;
  toolType: string;
  notes: string;
}

const emptyProduct: ProductForm = { productName: "", productType: "otro", plannedQuantity: "", quantity: "", unit: "kg", dosisPerHectare: "", applicationMethod: "", notes: "" };
const emptyTool: ToolForm = { toolName: "", toolType: "otro", notes: "" };

// Jornada de trabajo: un día trabajado con sus horas (actividades multi-día)
interface SessionForm {
  workDate: string;
  startTime: string;
  endTime: string;
}

function sessionHours(s: SessionForm): number | null {
  if (!s.startTime || !s.endTime) return null;
  const [sh, sm] = s.startTime.split(":").map(Number);
  const [eh, em] = s.endTime.split(":").map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  return Math.round((mins / 60) * 10) / 10;
}

// ===== COMPONENTE PRINCIPAL =====

/**
 * Campo abierto e invernadero tienen cada uno su libreta, con esta misma
 * pantalla. Qué labor va en cuál lo decide la parcela donde se registró: una
 * labor en la parcela del invernadero es de su libreta, venga de la web, de la
 * app de campo o de Telegram.
 */
type Ambito = "campo" | "invernadero";

export default function FieldNotebook() {
  return (
    <ProtectedPage permission="canViewFieldNotebook">
      <FieldNotebookContent ambito="campo" />
    </ProtectedPage>
  );
}

export function LibretaDeInvernadero() {
  return (
    <ProtectedPage permission="canViewGreenhouse">
      <FieldNotebookContent ambito="invernadero" />
    </ProtectedPage>
  );
}

function FieldNotebookContent({ ambito }: { ambito: Ambito }) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const enInvernadero = ambito === "invernadero";

  // Estado de vista
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [searchTerm, setSearchTerm] = useState("");

  // Filtros
  const [filterType, setFilterType] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterStartDate, setFilterStartDate] = useState("");
  const [filterEndDate, setFilterEndDate] = useState("");
  // Cuenta que registró la actividad. "app" / "web" filtran por origen;
  // un número filtra por esa cuenta en particular.
  const [filterAuthor, setFilterAuthor] = useState("");

  // Formulario
  const [formData, setFormData] = useState({
    activityType: "riego" as string,
    activitySubtype: "",
    description: "",
    activityDate: new Date().toISOString().split("T")[0],
    startTime: "",
    endTime: "",
    durationMinutes: undefined as number | undefined,
    weatherCondition: "",
    temperature: "",
    status: "planificada",
    parcelIds: [] as number[],
    collaboratorIds: [] as number[],
  });
  const [formProducts, setFormProducts] = useState<ProductForm[]>([]);
  const [formTools, setFormTools] = useState<ToolForm[]>([]);
  const [formSessions, setFormSessions] = useState<SessionForm[]>([]);
  const [weatherLoading, setWeatherLoading] = useState(false);

  // Queries
  const { data: activities, isLoading, refetch } = trpc.fieldNotebook.list.useQuery(
    {
      activityType: filterType || undefined,
      status: filterStatus || undefined,
      startDate: filterStartDate || undefined,
      endDate: filterEndDate || undefined,
      createdByUserId: /^\d+$/.test(filterAuthor) ? Number(filterAuthor) : undefined,
      origen: filterAuthor === "app" || filterAuthor === "web" ? filterAuthor : undefined,
      ambito,
    },
    { staleTime: 60_000 }
  );
  const { data: cuentasQueRegistran } = trpc.fieldNotebook.cuentasQueRegistran.useQuery({ ambito }, { staleTime: 120_000 });
  const { data: stats } = trpc.fieldNotebook.stats.useQuery({ ambito }, { staleTime: 120_000 });
  const { data: allParcels } = trpc.parcels.listActive.useQuery(undefined, { staleTime: 300_000 });
  const { data: warehouseProductsList } = trpc.warehouse.listProducts.useQuery({ }, { staleTime: 120_000 });
  const { data: warehouseToolsList } = trpc.warehouse.listTools.useQuery({ status: "disponible" }, { staleTime: 120_000 });
  const { data: currentWeather } = trpc.weather.getCurrent.useQuery(undefined, { staleTime: 300_000, retry: false });
  const { data: collaboratorsList } = trpc.collaborators.list.useQuery(undefined, { staleTime: 120_000 });

  // Colaboradores activos con Telegram vinculado
  const activeCollaborators = useMemo(() => {
    return ((collaboratorsList as any[]) || []).filter((c: any) => c.isActive);
  }, [collaboratorsList]);

  // Mutations
  const createMutation = trpc.fieldNotebook.create.useMutation({
    onSuccess: () => { toast.success("Actividad registrada"); refetch(); resetForm(); },
    onError: (e: any) => toast.error("Error: " + e.message),
  });
  const updateMutation = trpc.fieldNotebook.update.useMutation({
    onSuccess: () => { toast.success("Actividad actualizada"); refetch(); resetForm(); },
    onError: (e: any) => toast.error("Error: " + e.message),
  });
  const deleteMutation = trpc.fieldNotebook.delete.useMutation({
    onSuccess: () => { toast.success("Actividad eliminada"); refetch(); },
    onError: (e: any) => toast.error("Error: " + e.message),
  });
  const addMovementMutation = trpc.warehouse.addMovement.useMutation();

  // Auto-llenar clima cuando se abre el formulario o cambia la fecha
  const weatherForDateQuery = trpc.weather.getForDate.useQuery(
    { date: formData.activityDate },
    { enabled: showForm && !!formData.activityDate, staleTime: 300_000, retry: false }
  );

  useEffect(() => {
    if (!showForm || editingId) return;
    const today = new Date().toISOString().split("T")[0];
    
    if (formData.activityDate === today && currentWeather) {
      // Para hoy: usar clima actual (más preciso)
      const w = currentWeather as any;
      const condition = w.conditionText || w.description || w.weatherDescription || w.condition || "";
      const temp = w.temperature ?? w.temp ?? "";
      setFormData(prev => ({
        ...prev,
        weatherCondition: condition ? String(condition) : prev.weatherCondition,
        temperature: temp !== "" ? `${Math.round(Number(temp))}°C` : prev.temperature,
      }));
    } else if (weatherForDateQuery.data) {
      // Para otra fecha: usar pronóstico/histórico
      const w = weatherForDateQuery.data as any;
      const condition = w.conditionText || w.condition || "";
      const tempMin = w.temperatureMin ?? w.tempMin;
      const tempMax = w.temperatureMax ?? w.tempMax;
      const tempMean = w.temperatureMean ?? w.tempMean;
      setFormData(prev => ({
        ...prev,
        weatherCondition: condition ? String(condition) : prev.weatherCondition,
        temperature: tempMean !== undefined ? `${Math.round(Number(tempMean))}°C (${Math.round(Number(tempMin))}° - ${Math.round(Number(tempMax))}°)` : prev.temperature,
      }));
    }
  }, [showForm, editingId, currentWeather, formData.activityDate, weatherForDateQuery.data]);

  const resetForm = useCallback(() => {
    setShowForm(false);
    setEditingId(null);
    setFormData({
      activityType: "riego", activitySubtype: "", description: "",
      activityDate: new Date().toISOString().split("T")[0], startTime: "", endTime: "",
      durationMinutes: undefined, weatherCondition: "", temperature: "", status: "planificada", parcelIds: [], collaboratorIds: [],
    });
    setFormProducts([]);
    setFormTools([]);
    setFormSessions([]);
  }, []);

  const handleEdit = useCallback((activity: any) => {
    setFormData({
      activityType: activity.activityType, activitySubtype: activity.activitySubtype || "",
      description: activity.description || "",
      activityDate: activity.activityDate instanceof Date ? activity.activityDate.toISOString().split("T")[0] : (typeof activity.activityDate === "string" ? activity.activityDate : String(activity.activityDate || "")), startTime: activity.startTime || "",
      endTime: activity.endTime || "", durationMinutes: activity.durationMinutes || undefined,
      weatherCondition: activity.weatherCondition || "", temperature: activity.temperature || "",
      status: activity.status, parcelIds: activity.parcels?.map((p: any) => p.id) || [],
      collaboratorIds: activity.assignments?.map((a: any) => a.id) || [],
    });
    setFormProducts(
      activity.products?.map((p: any) => ({
        warehouseProductId: p.productId ?? undefined, productName: p.productName, productType: p.productType || "otro",
        plannedQuantity: p.plannedQuantity || "",
        quantity: p.quantity || "", unit: p.unit || "kg", dosisPerHectare: p.dosisPerHectare || "",
        applicationMethod: p.applicationMethod || "", notes: p.notes || "",
      })) || []
    );
    setFormTools(
      activity.tools?.map((t: any) => ({
        warehouseToolId: undefined, toolName: t.toolName, toolType: t.toolType || "otro", notes: t.notes || "",
      })) || []
    );
    setFormSessions(
      activity.workSessions?.map((ws: any) => ({
        workDate: typeof ws.workDate === "string" ? ws.workDate.slice(0, 10) : new Date(ws.workDate).toISOString().slice(0, 10),
        startTime: ws.startTime || "",
        endTime: ws.endTime || "",
      })) || []
    );
    setEditingId(activity.id);
    setShowForm(true);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (!formData.activityDate) { toast.error("Indica la fecha de la actividad"); return; }
    if (formData.collaboratorIds.length === 0) { toast.error("Asigna al menos un colaborador"); return; }
    // Sin invernadero elegido la labor quedaría como "general" y se iría a la
    // libreta de campo: desaparecería de esta pantalla al guardarla
    if (enInvernadero && formData.parcelIds.length === 0) { toast.error("Elige el invernadero donde se hizo la labor"); return; }

    const payload = {
      ...formData,
      products: formProducts
        .filter(p => p.productName.trim())
        // warehouseProductId es el vínculo con el catálogo del almacén
        .map(({ warehouseProductId, ...p }) => ({ ...p, productId: warehouseProductId ?? null })),
      tools: formTools.filter(t => t.toolName.trim()),
      workSessions: formSessions.filter(s => s.workDate),
    };

    if (editingId) {
      updateMutation.mutate({ id: editingId, ...payload });
    } else {
      createMutation.mutate(payload, {
        onSuccess: () => {
          // Descontar stock de productos del almacén
          for (const p of formProducts) {
            if (p.warehouseProductId && p.quantity && Number(p.quantity) > 0) {
              addMovementMutation.mutate({
                productId: p.warehouseProductId, movementType: "salida",
                quantity: Number(p.quantity), reason: `Uso en actividad: ${formData.activityType}`,
                notes: `Libreta de campo - ${formData.activityDate}`,
              });
            }
          }
        },
      });
    }
  }, [formData, formProducts, formTools, editingId, createMutation, updateMutation, addMovementMutation, enInvernadero]);

  // Seleccionar producto del almacén
  const selectWarehouseProduct = useCallback((idx: number, productId: number) => {
    const product = (warehouseProductsList as any[])?.find((p: any) => p.id === productId);
    if (!product) return;
    const updated = [...formProducts];
    updated[idx] = {
      ...updated[idx],
      warehouseProductId: product.id,
      productName: product.name + (product.brand ? ` (${product.brand})` : ""),
      productType: product.category || "otro",
      unit: product.unit || "kg",
    };
    setFormProducts(updated);
  }, [warehouseProductsList, formProducts]);

  // Seleccionar herramienta del almacén
  const selectWarehouseTool = useCallback((idx: number, toolId: number) => {
    const tool = (warehouseToolsList as any[])?.find((t: any) => t.id === toolId);
    if (!tool) return;
    const updated = [...formTools];
    updated[idx] = {
      ...updated[idx],
      warehouseToolId: tool.id,
      toolName: tool.name + (tool.brand ? ` (${tool.brand})` : ""),
      toolType: tool.category || "otro",
    };
    setFormTools(updated);
  }, [warehouseToolsList, formTools]);

  // Filtrar por búsqueda
  const filteredActivities = useMemo(() => {
    if (!activities) return [];
    if (!searchTerm.trim()) return activities;
    const term = searchTerm.toLowerCase();
    return activities.filter((a: any) =>
      a.registradoPor?.nombre?.toLowerCase().includes(term) ||
      a.registradoPor?.correo?.toLowerCase().includes(term) ||
      a.assignments?.some((as: any) => as.name.toLowerCase().includes(term)) ||
      a.description?.toLowerCase().includes(term) ||
      a.activitySubtype?.toLowerCase().includes(term) ||
      a.parcels?.some((p: any) => p.name.toLowerCase().includes(term)) ||
      a.products?.some((p: any) => p.productName.toLowerCase().includes(term))
    );
  }, [activities, searchTerm]);

  // Parcelas con polígono (filtrar las que tienen polígono definido)
  // Cada libreta ofrece solo sus zonas: las parcelas de campo o los invernaderos
  const parcelsWithPolygon = useMemo(() => {
    if (!allParcels) return [];
    return (allParcels as any[]).filter(
      (p: any) => p.polygon && p.polygon.length > 0 && !!p.esInvernadero === enInvernadero
    );
  }, [allParcels, enInvernadero]);

  const nuevaActividad = () => {
    resetForm();
    // Con un solo invernadero no hay nada que elegir
    if (enInvernadero && parcelsWithPolygon.length === 1) {
      setFormData((prev) => ({ ...prev, parcelIds: [parcelsWithPolygon[0].id] }));
    }
    setShowForm(true);
  };

  const getTypeInfo = (type: string) => ACTIVITY_TYPES.find(t => t.value === type) || ACTIVITY_TYPES[7];
  const getStatusInfo = (status: string) => STATUS_OPTIONS.find(s => s.value === status) || STATUS_OPTIONS[2];
  const formatDuration = (mins: number | null | undefined) => {
    if (!mins) return "—";
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  // Productos activos del almacén
  const activeWarehouseProducts = useMemo(() => {
    return ((warehouseProductsList as any[]) || []).filter((p: any) => p.isActive !== false);
  }, [warehouseProductsList]);

  // Herramientas disponibles del almacén
  const activeWarehouseTools = useMemo(() => {
    return ((warehouseToolsList as any[]) || []);
  }, [warehouseToolsList]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 via-emerald-50 to-teal-50 p-4 md:p-6 pb-24">
      <div className="max-w-7xl mx-auto space-y-6">
        {enInvernadero && <NavInvernadero />}

        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-gray-800 flex items-center gap-2">
              {enInvernadero ? <TentTree className="w-7 h-7 text-cyan-600" /> : <BookOpen className="w-7 h-7 text-green-600" />}
              {enInvernadero ? "Libreta de Invernadero" : "Libreta de Campo"}
            </h1>
            <p className="text-sm text-gray-500 mt-1">
              {enInvernadero
                ? "Labores de los invernaderos: riego, nutrición, podas y aplicaciones"
                : "Registro de actividades agrícolas en campo abierto"}
            </p>
          </div>
          <button
            onClick={nuevaActividad}
            className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-xl shadow-lg hover:shadow-xl transition-all text-sm font-semibold"
          >
            <Plus className="w-4 h-4" />
            Nueva Actividad
          </button>
        </div>

        {/* Estadísticas rápidas */}
        {stats && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <GlassCard className="p-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-green-100 flex items-center justify-center"><BookOpen className="w-5 h-5 text-green-600" /></div>
                <div><p className="text-xs text-gray-500">Total</p><p className="text-xl font-bold text-gray-800">{stats.total}</p></div>
              </div>
            </GlassCard>
            <GlassCard className="p-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center"><Calendar className="w-5 h-5 text-blue-600" /></div>
                <div><p className="text-xs text-gray-500">Este Mes</p><p className="text-xl font-bold text-gray-800">{stats.thisMonth}</p></div>
              </div>
            </GlassCard>
            <GlassCard className="p-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center"><FlaskConical className="w-5 h-5 text-amber-600" /></div>
                <div><p className="text-xs text-gray-500">Fertilización</p><p className="text-xl font-bold text-gray-800">{stats.byType?.fertilizacion || 0}</p></div>
              </div>
            </GlassCard>
            <GlassCard className="p-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center"><Scissors className="w-5 h-5 text-purple-600" /></div>
                <div><p className="text-xs text-gray-500">Podas</p><p className="text-xl font-bold text-gray-800">{stats.byType?.poda || 0}</p></div>
              </div>
            </GlassCard>
          </div>
        )}

        {/* Filtros */}
        <GlassCard className="p-4" hover={false}>
          <div className="flex items-center gap-2 mb-3">
            <Filter className="w-4 h-4 text-gray-500" />
            <span className="text-sm font-semibold text-gray-600">Filtros</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input type="text" placeholder="Buscar..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 focus:border-green-400 outline-none" />
            </div>
            <select value={filterType} onChange={(e) => setFilterType(e.target.value)}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
              <option value="">Todos los tipos</option>
              {ACTIVITY_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
              <option value="">Todos los estados</option>
              {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <input type="date" value={filterStartDate} onChange={(e) => setFilterStartDate(e.target.value)}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
            <input type="date" value={filterEndDate} onChange={(e) => setFilterEndDate(e.target.value)}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
            {/* Quién lo registró: las cuentas salen de las actividades mismas,
                así que aquí solo aparece quien de verdad ha capturado algo */}
            <select value={filterAuthor} onChange={(e) => setFilterAuthor(e.target.value)}
              className="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none"
              title="Cuenta que registró la actividad">
              <option value="">Todas las cuentas</option>
              <option value="app">📱 Solo desde la app</option>
              <option value="web">💻 Solo desde la web</option>
              {((cuentasQueRegistran as any[]) || []).map((c: any) => (
                <option key={c.id} value={String(c.id)}>
                  {c.emoji} {c.nombre} ({c.total})
                </option>
              ))}
            </select>
          </div>
        </GlassCard>

        {/* Formulario de nueva actividad / edición */}
        {showForm && (
          <GlassCard className="p-5" hover={false}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                {editingId ? <Edit3 className="w-5 h-5 text-amber-500" /> : <Plus className="w-5 h-5 text-green-500" />}
                {editingId ? "Editar Actividad" : "Nueva Actividad"}
              </h2>
              <button onClick={resetForm} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"><X className="w-5 h-5 text-gray-400" /></button>
            </div>

            <div className="space-y-5">
              {/* Tipo de actividad */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Tipo de Actividad</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {ACTIVITY_TYPES.map(type => {
                    const Icon = type.icon;
                    const selected = formData.activityType === type.value;
                    return (
                      <button key={type.value}
                        onClick={() => setFormData(prev => ({ ...prev, activityType: type.value, activitySubtype: "" }))}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border-2 text-sm font-medium transition-all ${
                          selected ? `${type.color} border-current shadow-md scale-[1.02]` : "bg-white/50 border-gray-200 text-gray-600 hover:border-gray-300"
                        }`}>
                        <Icon className="w-4 h-4" /><span className="truncate">{type.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Subtipo */}
              {ACTIVITY_SUBTYPES[formData.activityType]?.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Subtipo</label>
                  <select value={formData.activitySubtype} onChange={(e) => setFormData(prev => ({ ...prev, activitySubtype: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
                    <option value="">Seleccionar subtipo...</option>
                    {ACTIVITY_SUBTYPES[formData.activityType].map(st => <option key={st} value={st}>{st}</option>)}
                  </select>
                </div>
              )}

              {/* Asignar Colaboradores * */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
                  <UsersRound className="w-3.5 h-3.5 inline mr-1" />
                  Colaborador(es) que realizan la actividad *
                  <span className="text-[10px] text-gray-400 font-normal ml-2">(Se les notificará por Telegram)</span>
                </label>
                {activeCollaborators.length === 0 ? (
                  <p className="text-xs text-amber-600 bg-amber-50 rounded-xl p-3 border border-amber-200">No hay colaboradores activos. Agrégalos desde la página de Equipo de Campo.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {activeCollaborators.map((c: any) => {
                      const selected = formData.collaboratorIds.includes(c.id);
                      return (
                        <button key={c.id}
                          onClick={() => setFormData(prev => ({
                            ...prev,
                            collaboratorIds: selected ? prev.collaboratorIds.filter(id => id !== c.id) : [...prev.collaboratorIds, c.id],
                          }))}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all flex items-center gap-1.5 ${
                            selected ? "bg-blue-100 text-blue-700 border-blue-300 shadow-sm" : "bg-white/50 text-gray-500 border-gray-200 hover:border-gray-300"
                          }`}>
                          <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                            selected ? "bg-blue-500 text-white" : "bg-gray-200 text-gray-600"
                          }`}>{c.name.charAt(0).toUpperCase()}</span>
                          {c.name}
                          {c.role && <span className="text-[10px] opacity-60">({c.role})</span>}
                          {c.telegramChatId && <span className="text-[10px]">📱</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                {formData.collaboratorIds.length > 0 && (
                  <p className="text-[10px] text-blue-500 mt-1.5 flex items-center gap-1">
                    <UsersRound className="w-3 h-3" />
                    {formData.collaboratorIds.length} colaborador{formData.collaboratorIds.length > 1 ? "es" : ""} asignado{formData.collaboratorIds.length > 1 ? "s" : ""}
                  </p>
                )}
              </div>

              {/* Fecha */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Fecha *</label>
                <input type="date" value={formData.activityDate} onChange={(e) => setFormData(prev => ({ ...prev, activityDate: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
              </div>

              {/* Tiempo de ejecución */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Hora Inicio</label>
                  <div className="relative">
                    <Clock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input type="time" value={formData.startTime} onChange={(e) => setFormData(prev => ({ ...prev, startTime: e.target.value }))}
                      className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Hora Fin</label>
                  <div className="relative">
                    <Clock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input type="time" value={formData.endTime} onChange={(e) => setFormData(prev => ({ ...prev, endTime: e.target.value }))}
                      className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Estado</label>
                  <select value={formData.status} onChange={(e) => setFormData(prev => ({ ...prev, status: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
                    {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
              </div>

              {/* Jornadas de trabajo (actividades de varios días) */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                    Jornadas de trabajo {formSessions.length > 0 && `(${formSessions.length} día${formSessions.length > 1 ? "s" : ""})`}
                  </label>
                  <button type="button"
                    onClick={() => {
                      const last = formSessions[formSessions.length - 1];
                      const base = last?.workDate || formData.activityDate;
                      const next = new Date(base + "T12:00:00");
                      next.setDate(next.getDate() + (formSessions.length > 0 ? 1 : 0));
                      const nextStr = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
                      setFormSessions(prev => [...prev, {
                        workDate: nextStr,
                        startTime: last?.startTime || formData.startTime || "",
                        endTime: last?.endTime || formData.endTime || "",
                      }]);
                    }}
                    className="text-xs font-medium text-green-700 bg-green-50 border border-green-200 rounded-full px-3 py-1 hover:bg-green-100 transition">
                    + Agregar día
                  </button>
                </div>
                {formSessions.length === 0 ? (
                  <p className="text-xs text-gray-400">
                    Si la actividad tomó (o tomará) más de un día, agrega cada día con sus horas.
                    Con un solo día basta la hora inicio/fin de arriba.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {formSessions.map((s, idx) => (
                      <div key={idx} className="flex flex-wrap items-center gap-2 bg-white/60 border border-green-100 rounded-xl p-2">
                        <span className="text-xs font-bold text-green-700 w-12">Día {idx + 1}</span>
                        <input type="date" value={s.workDate}
                          onChange={(e) => setFormSessions(prev => prev.map((x, i) => i === idx ? { ...x, workDate: e.target.value } : x))}
                          className="px-2 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                        <input type="time" value={s.startTime}
                          onChange={(e) => setFormSessions(prev => prev.map((x, i) => i === idx ? { ...x, startTime: e.target.value } : x))}
                          className="px-2 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                        <span className="text-xs text-gray-400">a</span>
                        <input type="time" value={s.endTime}
                          onChange={(e) => setFormSessions(prev => prev.map((x, i) => i === idx ? { ...x, endTime: e.target.value } : x))}
                          className="px-2 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                        {sessionHours(s) !== null && (
                          <span className="text-xs font-medium text-green-600">{sessionHours(s)}h</span>
                        )}
                        <button type="button" onClick={() => setFormSessions(prev => prev.filter((_, i) => i !== idx))}
                          className="ml-auto text-red-400 hover:text-red-600 p-1">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                    <p className="text-xs text-green-600 font-medium">
                      Total: {formSessions.reduce((sum, s) => sum + (sessionHours(s) || 0), 0).toFixed(1)} horas trabajadas
                    </p>
                  </div>
                )}
              </div>

              {/* Condiciones climáticas - Auto-llenado */}
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Condiciones Climáticas</label>
                  {weatherForDateQuery.isLoading ? (
                    <span className="text-[10px] bg-amber-50 text-amber-600 px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                      <CloudSun className="w-3 h-3" /> Obteniendo clima...
                    </span>
                  ) : (formData.weatherCondition || formData.temperature) ? (
                    <span className="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <CloudSun className="w-3 h-3" /> Clima real para {formData.activityDate}
                    </span>
                  ) : null}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="relative">
                    <CloudSun className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input type="text" value={formData.weatherCondition} onChange={(e) => setFormData(prev => ({ ...prev, weatherCondition: e.target.value }))}
                      placeholder="Ej: Soleado, Nublado, Lluvioso..."
                      className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                  </div>
                  <div className="relative">
                    <Thermometer className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input type="text" value={formData.temperature} onChange={(e) => setFormData(prev => ({ ...prev, temperature: e.target.value }))}
                      placeholder="Ej: 28°C"
                      className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                  </div>
                </div>
              </div>

              {/* Parcelas afectadas - Solo con polígono */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
                  <MapPin className="w-3.5 h-3.5 inline mr-1" />
                  {enInvernadero ? "Invernadero" : "Parcelas Afectadas"}
                  <span className="text-[10px] text-gray-400 font-normal ml-2">(Solo con polígono definido)</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  {parcelsWithPolygon.length === 0 ? (
                    <p className="text-xs text-gray-400 italic">
                      {enInvernadero
                        ? "No hay invernaderos con polígono. Márcalo en Parcelas."
                        : "No hay parcelas con polígono definido"}
                    </p>
                  ) : (
                    parcelsWithPolygon.map((p: any) => {
                      const selected = formData.parcelIds.includes(p.id);
                      return (
                        <button key={p.id}
                          onClick={() => setFormData(prev => ({
                            ...prev,
                            parcelIds: selected ? prev.parcelIds.filter(id => id !== p.id) : [...prev.parcelIds, p.id],
                          }))}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                            selected ? "bg-green-100 text-green-700 border-green-300 shadow-sm" : "bg-white/50 text-gray-500 border-gray-200 hover:border-gray-300"
                          }`}>
                          {p.name}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Productos - Integración con Almacén */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1">
                    <Package className="w-3.5 h-3.5" /> Productos Utilizados
                  </label>
                  <button onClick={() => setFormProducts(prev => [...prev, { ...emptyProduct }])}
                    className="text-xs text-green-600 hover:text-green-700 font-medium flex items-center gap-1">
                    <Plus className="w-3.5 h-3.5" /> Agregar
                  </button>
                </div>
                {formProducts.map((product, idx) => (
                  <div key={idx} className="bg-white/40 rounded-xl p-3 mb-2 border border-gray-100">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-gray-500">Producto {idx + 1}</span>
                      <div className="flex items-center gap-2">
                        {product.warehouseProductId && (
                          <span className="text-[10px] bg-green-50 text-green-600 px-2 py-0.5 rounded-full flex items-center gap-1">
                            <Warehouse className="w-3 h-3" /> Del almacén
                          </span>
                        )}
                        <button onClick={() => setFormProducts(prev => prev.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Selector de almacén */}
                    {activeWarehouseProducts.length > 0 && (
                      <div className="mb-2">
                        <select
                          value={product.warehouseProductId || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val) selectWarehouseProduct(idx, Number(val));
                          }}
                          className="w-full px-3 py-1.5 text-sm border border-blue-200 rounded-lg bg-blue-50/50 focus:ring-2 focus:ring-blue-300 outline-none">
                          <option value="">Seleccionar del almacén (opcional)...</option>
                          {activeWarehouseProducts.map((wp: any) => (
                            <option key={wp.id} value={wp.id}>
                              {wp.name}{wp.brand ? ` (${wp.brand})` : ""} — Stock: {wp.currentStock} {wp.unit}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                      <input type="text" placeholder="Nombre del producto *" value={product.productName}
                        onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], productName: e.target.value }; setFormProducts(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                      <select value={product.productType}
                        onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], productType: e.target.value }; setFormProducts(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
                        {PRODUCT_TYPES.map(pt => <option key={pt.value} value={pt.value}>{pt.label}</option>)}
                      </select>
                      <div className="flex gap-2">
                        <input type="text" placeholder="Planeada" title="Cantidad planeada" value={product.plannedQuantity}
                          onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], plannedQuantity: e.target.value }; setFormProducts(u); }}
                          className="flex-1 px-3 py-1.5 text-sm border border-blue-200 rounded-lg bg-blue-50/40 focus:ring-2 focus:ring-blue-300 outline-none" />
                        <input type="text" placeholder="Utilizada" title="Cantidad utilizada" value={product.quantity}
                          onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], quantity: e.target.value }; setFormProducts(u); }}
                          className="flex-1 px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                        <select value={product.unit}
                          onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], unit: e.target.value }; setFormProducts(u); }}
                          className="w-24 px-2 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
                          {UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
                        </select>
                      </div>
                      <input type="text" placeholder="Dosis/ha" value={product.dosisPerHectare}
                        onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], dosisPerHectare: e.target.value }; setFormProducts(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                      <input type="text" placeholder="Método de aplicación" value={product.applicationMethod}
                        onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], applicationMethod: e.target.value }; setFormProducts(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                      <input type="text" placeholder="Notas del producto" value={product.notes}
                        onChange={(e) => { const u = [...formProducts]; u[idx] = { ...u[idx], notes: e.target.value }; setFormProducts(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                    </div>
                    {/* Indicador de stock */}
                    {product.warehouseProductId && product.quantity && (
                      <div className="mt-2 text-xs">
                        {(() => {
                          const wp = activeWarehouseProducts.find((p: any) => p.id === product.warehouseProductId);
                          if (!wp) return null;
                          const stock = Number((wp as any).currentStock) || 0;
                          const qty = Number(product.quantity) || 0;
                          const remaining = stock - qty;
                          return (
                            <span className={`flex items-center gap-1 ${remaining < 0 ? "text-red-500" : "text-green-600"}`}>
                              <ArrowDown className="w-3 h-3" />
                              Stock actual: {stock} → Después: {remaining < 0 ? <span className="font-bold">INSUFICIENTE ({remaining})</span> : remaining} {(wp as any).unit}
                            </span>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Herramientas - Integración con Almacén */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1">
                    <Wrench className="w-3.5 h-3.5" /> Herramientas / Equipos
                  </label>
                  <button onClick={() => setFormTools(prev => [...prev, { ...emptyTool }])}
                    className="text-xs text-green-600 hover:text-green-700 font-medium flex items-center gap-1">
                    <Plus className="w-3.5 h-3.5" /> Agregar
                  </button>
                </div>
                {formTools.map((tool, idx) => (
                  <div key={idx} className="bg-white/40 rounded-xl p-3 mb-2 border border-gray-100">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-gray-500">Herramienta {idx + 1}</span>
                      <div className="flex items-center gap-2">
                        {tool.warehouseToolId && (
                          <span className="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full flex items-center gap-1">
                            <Warehouse className="w-3 h-3" /> Del almacén
                          </span>
                        )}
                        <button onClick={() => setFormTools(prev => prev.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Selector de almacén */}
                    {activeWarehouseTools.length > 0 && (
                      <div className="mb-2">
                        <select
                          value={tool.warehouseToolId || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val) selectWarehouseTool(idx, Number(val));
                          }}
                          className="w-full px-3 py-1.5 text-sm border border-blue-200 rounded-lg bg-blue-50/50 focus:ring-2 focus:ring-blue-300 outline-none">
                          <option value="">Seleccionar del almacén (opcional)...</option>
                          {activeWarehouseTools.map((wt: any) => (
                            <option key={wt.id} value={wt.id}>
                              {wt.name}{wt.brand ? ` (${wt.brand})` : ""} — {wt.condition || "Buen estado"}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input type="text" placeholder="Nombre *" value={tool.toolName}
                        onChange={(e) => { const u = [...formTools]; u[idx] = { ...u[idx], toolName: e.target.value }; setFormTools(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                      <select value={tool.toolType}
                        onChange={(e) => { const u = [...formTools]; u[idx] = { ...u[idx], toolType: e.target.value }; setFormTools(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none">
                        {TOOL_TYPES.map(tt => <option key={tt.value} value={tt.value}>{tt.label}</option>)}
                      </select>
                      <input type="text" placeholder="Notas" value={tool.notes}
                        onChange={(e) => { const u = [...formTools]; u[idx] = { ...u[idx], notes: e.target.value }; setFormTools(u); }}
                        className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg bg-white/70 focus:ring-2 focus:ring-green-300 outline-none" />
                    </div>
                  </div>
                ))}
              </div>

              {/* Descripción / observaciones */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Observaciones</label>
                <textarea value={formData.description} onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="Notas adicionales sobre la actividad..." rows={3}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white/70 focus:ring-2 focus:ring-green-300 outline-none resize-none" />
              </div>

              {/* Botones */}
              <div className="flex gap-3 justify-end">
                <button onClick={resetForm} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-xl transition-colors">Cancelar</button>
                <button onClick={handleSubmit} disabled={createMutation.isPending || updateMutation.isPending}
                  className="flex items-center gap-2 px-5 py-2 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-xl shadow-lg hover:shadow-xl transition-all text-sm font-semibold disabled:opacity-50">
                  <Save className="w-4 h-4" />{editingId ? "Actualizar" : "Guardar"}
                </button>
              </div>
            </div>
          </GlassCard>
        )}

        {/* Lista de actividades */}
        {isLoading ? (
          <div className="flex justify-center py-12">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-green-200 border-t-green-600" />
          </div>
        ) : filteredActivities.length === 0 ? (
          <GlassCard className="p-8 text-center" hover={false}>
            <BookOpen className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500 font-medium">No hay actividades registradas</p>
            <p className="text-gray-400 text-sm mt-1">Haz clic en "Nueva Actividad" para comenzar</p>
          </GlassCard>
        ) : (
          <div className="space-y-3">
            {filteredActivities.map((activity: any) => {
              const typeInfo = getTypeInfo(activity.activityType);
              const statusInfo = getStatusInfo(activity.status);
              const TypeIcon = typeInfo.icon;
              const StatusIcon = statusInfo.icon;
              const isExpanded = expandedId === activity.id;

              return (
                <GlassCard key={activity.id} className="overflow-hidden">
                  {/* Fila principal */}
                  <div className="p-4 cursor-pointer" onClick={() => setExpandedId(isExpanded ? null : activity.id)}>
                    <div className="flex items-start gap-3">
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${typeInfo.color}`}>
                        <TypeIcon className="w-5 h-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-gray-800">{typeInfo.label}</span>
                          {activity.activitySubtype && (
                            <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">{activity.activitySubtype}</span>
                          )}
                          <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border ${statusInfo.color}`}>
                            <StatusIcon className="w-3 h-3" />{statusInfo.label}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-xs text-gray-500 flex-wrap">
                          <span className="flex items-center gap-1">
                            <Calendar className="w-3 h-3" />
                            {(() => { const raw = activity.activityDate instanceof Date ? activity.activityDate.toISOString().slice(0, 10) : String(activity.activityDate).slice(0, 10); return new Date(raw + "T12:00:00").toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" }); })()}
                          </span>
                          <SelloDeCuenta activity={activity} esMia={user?.id === activity.createdByUserId} />
                          {activity.assignments?.length > 0 && (
                            <span className="flex items-center gap-1"><UsersRound className="w-3 h-3" />{activity.assignments.map((a: any) => a.name).join(", ")}</span>
                          )}
                          {activity.durationMinutes && (
                            <span className="flex items-center gap-1"><Clock className="w-3 h-3" />{formatDuration(activity.durationMinutes)}</span>
                          )}
                          {activity.parcels?.length > 0 && (
                            <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{activity.parcels.map((p: any) => p.name).join(", ")}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {(isAdmin || (user?.id === activity.createdByUserId)) && (
                          <>
                            <button onClick={(e) => { e.stopPropagation(); handleEdit(activity); }}
                              className="p-1.5 hover:bg-amber-50 rounded-lg transition-colors" title="Editar">
                              <Edit3 className="w-4 h-4 text-amber-500" />
                            </button>
                            {isAdmin && (
                              <button onClick={(e) => { e.stopPropagation(); if (confirm("¿Eliminar esta actividad?")) deleteMutation.mutate({ id: activity.id }); }}
                                className="p-1.5 hover:bg-red-50 rounded-lg transition-colors" title="Eliminar">
                                <Trash2 className="w-4 h-4 text-red-400" />
                              </button>
                            )}
                          </>
                        )}
                        {isExpanded ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                      </div>
                    </div>
                  </div>

                  {/* Detalle expandido */}
                  {isExpanded && (
                    <div className="border-t border-gray-100 bg-white/30 p-4 space-y-4">
                      {activity.description && (
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Observaciones</p>
                          <p className="text-sm text-gray-700">{activity.description}</p>
                        </div>
                      )}

                      {/* Horario y clima */}
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {activity.startTime && (
                          <div className="bg-white/50 rounded-lg p-2.5">
                            <p className="text-[10px] text-gray-400 uppercase">Inicio</p>
                            <p className="text-sm font-semibold text-gray-700">{activity.startTime}</p>
                          </div>
                        )}
                        {activity.endTime && (
                          <div className="bg-white/50 rounded-lg p-2.5">
                            <p className="text-[10px] text-gray-400 uppercase">Fin</p>
                            <p className="text-sm font-semibold text-gray-700">{activity.endTime}</p>
                          </div>
                        )}
                        {activity.weatherCondition && (
                          <div className="bg-white/50 rounded-lg p-2.5">
                            <p className="text-[10px] text-gray-400 uppercase">Clima</p>
                            <p className="text-sm font-semibold text-gray-700">{activity.weatherCondition}</p>
                          </div>
                        )}
                        {activity.temperature && (
                          <div className="bg-white/50 rounded-lg p-2.5">
                            <p className="text-[10px] text-gray-400 uppercase">Temperatura</p>
                            <p className="text-sm font-semibold text-gray-700">{activity.temperature}</p>
                          </div>
                        )}
                      </div>

                      {/* Jornadas de trabajo (multi-día) */}
                      {activity.workSessions?.length > 0 && (
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2 flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" /> Jornadas de trabajo ({activity.workSessions.length} día{activity.workSessions.length > 1 ? "s" : ""})
                          </p>
                          <div className="space-y-1.5">
                            {activity.workSessions.map((ws: any, i: number) => {
                              const dateStr = typeof ws.workDate === "string" ? ws.workDate.slice(0, 10) : new Date(ws.workDate).toISOString().slice(0, 10);
                              const hours = ws.startTime && ws.endTime ? sessionHours({ workDate: dateStr, startTime: ws.startTime, endTime: ws.endTime }) : null;
                              return (
                                <div key={i} className="bg-white/50 rounded-lg px-3 py-2 flex items-center gap-3 text-sm">
                                  <span className="font-semibold text-gray-700">
                                    {new Date(dateStr + "T12:00:00").toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short" })}
                                  </span>
                                  {ws.startTime && ws.endTime ? (
                                    <span className="text-gray-500">{ws.startTime} – {ws.endTime}</span>
                                  ) : (
                                    <span className="text-gray-400">sin horario</span>
                                  )}
                                  {hours !== null && (
                                    <span className="ml-auto text-xs font-medium bg-green-50 text-green-600 px-2 py-0.5 rounded-full">{hours}h</span>
                                  )}
                                </div>
                              );
                            })}
                            <p className="text-xs text-green-600 font-medium">
                              Total: {activity.workSessions.reduce((sum: number, ws: any) => {
                                const h = ws.startTime && ws.endTime ? (sessionHours({ workDate: "", startTime: ws.startTime, endTime: ws.endTime }) || 0) : 0;
                                return sum + h;
                              }, 0).toFixed(1)} horas
                            </p>
                          </div>
                        </div>
                      )}

                      {/* Productos */}
                      {activity.products?.length > 0 && (
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2 flex items-center gap-1">
                            <Package className="w-3.5 h-3.5" /> Productos ({activity.products.length})
                          </p>
                          <div className="space-y-2">
                            {activity.products.map((p: any, i: number) => (
                              <div key={i} className="bg-white/50 rounded-lg p-3 flex items-start gap-3">
                                <div className="w-8 h-8 rounded-lg bg-amber-50 flex items-center justify-center flex-shrink-0">
                                  <Package className="w-4 h-4 text-amber-500" />
                                </div>
                                <div className="flex-1">
                                  <p className="text-sm font-semibold text-gray-800">{p.productName}</p>
                                  <div className="flex flex-wrap gap-2 mt-1">
                                    <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">
                                      {PRODUCT_TYPES.find(pt => pt.value === p.productType)?.label || p.productType}
                                    </span>
                                    {p.plannedQuantity && (
                                      <span className="text-xs bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full">
                                        Planeado: {p.plannedQuantity} {p.unit}
                                      </span>
                                    )}
                                    {p.quantity && (
                                      <span className="text-xs bg-green-50 text-green-700 px-2 py-0.5 rounded-full">
                                        Utilizado: {p.quantity} {p.unit}
                                      </span>
                                    )}
                                    {p.dosisPerHectare && (
                                      <span className="text-xs bg-green-50 text-green-600 px-2 py-0.5 rounded-full">Dosis: {p.dosisPerHectare}/ha</span>
                                    )}
                                    {p.applicationMethod && (
                                      <span className="text-xs bg-purple-50 text-purple-600 px-2 py-0.5 rounded-full">{p.applicationMethod}</span>
                                    )}
                                  </div>
                                  {p.notes && <p className="text-xs text-gray-500 mt-1">{p.notes}</p>}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Herramientas */}
                      {activity.tools?.length > 0 && (
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2 flex items-center gap-1">
                            <Wrench className="w-3.5 h-3.5" /> Herramientas ({activity.tools.length})
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {activity.tools.map((t: any, i: number) => (
                              <div key={i} className="bg-white/50 rounded-lg px-3 py-2 flex items-center gap-2">
                                <Wrench className="w-3.5 h-3.5 text-gray-500" />
                                <span className="text-sm font-medium text-gray-700">{t.toolName}</span>
                                <span className="text-xs text-gray-400">({TOOL_TYPES.find(tt => tt.value === t.toolType)?.label || t.toolType})</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Colaboradores asignados */}
                      {activity.assignments?.length > 0 && (
                        <div>
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2 flex items-center gap-1">
                            <UsersRound className="w-3.5 h-3.5" /> Colaboradores Asignados ({activity.assignments.length})
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {activity.assignments.map((a: any, i: number) => {
                              const statusColor = a.status === "completada" ? "bg-green-50 text-green-700 border-green-200" :
                                a.status === "en_progreso" ? "bg-blue-50 text-blue-700 border-blue-200" :
                                a.status === "cancelada" ? "bg-red-50 text-red-600 border-red-200" :
                                "bg-amber-50 text-amber-700 border-amber-200";
                              return (
                                <div key={i} className={`flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs font-medium ${statusColor}`}>
                                  <span className="w-5 h-5 rounded-full bg-white/60 flex items-center justify-center text-[10px] font-bold">{a.name.charAt(0).toUpperCase()}</span>
                                  {a.name}
                                  <span className="text-[10px] opacity-70 capitalize">({a.status === "en_progreso" ? "en progreso" : a.status})</span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Fotos — se pueden agregar desde archivos locales */}
                      <ActivityPhotos
                        activityId={activity.id}
                        photos={activity.photos || []}
                        onChanged={refetch}
                      />

                      {/* De dónde salió el registro: la cuenta y el aparato */}
                      <div className="pt-2 border-t border-gray-100 flex items-center gap-2 flex-wrap text-xs text-gray-400">
                        {activity.registradoPor ? (
                          <>
                            <span
                              className="flex h-7 w-7 items-center justify-center rounded-full text-sm flex-shrink-0"
                              style={{ backgroundColor: (activity.registradoPor.color || "#16a34a") + "20" }}
                            >
                              {activity.registradoPor.emoji}
                            </span>
                            <span>
                              Registrado por{" "}
                              <span className="font-semibold text-gray-600">{activity.registradoPor.nombre}</span>
                              {activity.registradoPor.correo && (
                                <span className="text-gray-400"> · {activity.registradoPor.correo}</span>
                              )}
                              {" "}
                              {activity.origen === "app" ? "desde la app de campo" : "desde la web"}
                            </span>
                          </>
                        ) : (
                          <span>Registrado {activity.origen === "app" ? "desde la app de campo" : "desde la web"} — sin cuenta guardada</span>
                        )}
                        <span className="text-gray-300">·</span>
                        <span>{new Date(activity.createdAt).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                      </div>
                    </div>
                  )}
                </GlassCard>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * La cuenta que registró la actividad, en la fila principal.
 *
 * Va en la fila de arriba y no solo en el detalle porque lo que se quiere
 * saber de un vistazo, recorriendo la lista, es quién subió qué. El punto
 * verde marca la app de campo: ahí cada quien entra con su cuenta, así que
 * el registro trae nombre y apellido sin que nadie lo escriba.
 */
function SelloDeCuenta({ activity, esMia }: { activity: any; esMia: boolean }) {
  const cuenta = activity.registradoPor;
  const desdeApp = activity.origen === "app";
  const titulo = cuenta
    ? `${cuenta.nombre}${cuenta.correo ? ` · ${cuenta.correo}` : ""} — ${desdeApp ? "desde la app de campo" : "desde la web"}`
    : `${desdeApp ? "Desde la app de campo" : "Desde la web"} — sin cuenta guardada`;

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white/60 px-2 py-0.5"
      title={titulo}
    >
      <span
        className="flex h-4 w-4 items-center justify-center rounded-full text-[10px] leading-none flex-shrink-0"
        style={{ backgroundColor: (cuenta?.color || "#9ca3af") + "20" }}
      >
        {cuenta?.emoji || "👤"}
      </span>
      <span className="font-medium text-gray-600">{cuenta?.nombre || "Sin cuenta"}</span>
      {esMia && <span className="text-green-600">(tú)</span>}
      {desdeApp ? (
        <Smartphone className="w-3 h-3 text-green-600" />
      ) : (
        <Monitor className="w-3 h-3 text-gray-400" />
      )}
    </span>
  );
}

/**
 * Evidencia fotográfica de una actividad.
 *
 * La app móvil solo permite cámara en vivo (la evidencia de campo debe ser del
 * momento). Aquí, en cambio, se pueden adjuntar archivos que ya se tenían en la
 * computadora o el celular, para regularizar actividades cuya foto no se subió.
 */
function ActivityPhotos({
  activityId,
  photos,
  onChanged,
}: {
  activityId: number;
  photos: any[];
  onChanged: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [photoType, setPhotoType] = useState("durante");
  const inputId = `activity-photos-${activityId}`;

  const deletePhotoMutation = trpc.fieldNotebook.deletePhoto.useMutation({
    onSuccess: () => { toast.success("Foto eliminada"); onChanged(); },
    onError: (e: any) => toast.error("No se pudo eliminar: " + e.message),
  });

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;

    // El servidor acepta hasta 10 por envío; avisamos en vez de perder fotos
    const list = Array.from(files);
    if (list.length > 10) {
      toast.error("Máximo 10 fotos por vez; selecciona menos.");
      return;
    }
    const tooBig = list.find(f => f.size > 50 * 1024 * 1024);
    if (tooBig) {
      toast.error(`"${tooBig.name}" pesa más de 50MB`);
      return;
    }

    const formData = new FormData();
    formData.append("activityId", String(activityId));
    formData.append("photoType", photoType);
    for (const file of list) formData.append("photos", file);

    setUploading(true);
    try {
      const res = await fetch("/api/activity-photo", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
      toast.success(`${data.uploaded} foto${data.uploaded === 1 ? "" : "s"} agregada${data.uploaded === 1 ? "" : "s"}`);
      onChanged();
    } catch (e: any) {
      toast.error("No se pudieron subir las fotos: " + e.message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1">
          <Camera className="w-3.5 h-3.5" /> Fotos ({photos.length})
        </p>
        <div className="ml-auto flex items-center gap-2">
          <select
            value={photoType}
            onChange={e => setPhotoType(e.target.value)}
            className="text-xs border border-gray-200 rounded-lg px-2 py-1 bg-white/70"
            disabled={uploading}
          >
            <option value="antes">Antes</option>
            <option value="durante">Durante</option>
            <option value="despues">Después</option>
            <option value="producto">Producto</option>
            <option value="otro">Otro</option>
          </select>
          <input
            id={inputId}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            disabled={uploading}
            onChange={e => { handleFiles(e.target.files); e.target.value = ""; }}
          />
          <label
            htmlFor={inputId}
            className={`text-xs font-semibold px-3 py-1.5 rounded-lg border flex items-center gap-1.5 cursor-pointer transition
              ${uploading
                ? "bg-gray-100 text-gray-400 border-gray-200 cursor-wait"
                : "bg-green-50 text-green-700 border-green-200 hover:bg-green-100"}`}
          >
            <ArrowDown className="w-3.5 h-3.5 rotate-180" />
            {uploading ? "Subiendo..." : "Subir fotos"}
          </label>
        </div>
      </div>

      {photos.length === 0 ? (
        <p className="text-xs text-gray-400">
          Sin evidencia todavía. Puedes subir fotos desde tus archivos para completar el registro.
        </p>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {photos.map((photo: any, i: number) => (
            <div key={photo.id ?? i} className="relative group">
              <a href={photo.photoUrl} target="_blank" rel="noreferrer">
                <img src={photo.photoUrl} alt={photo.caption || `Foto ${i + 1}`}
                  className="w-full h-32 object-cover rounded-xl border border-gray-200" />
              </a>
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent rounded-b-xl p-2">
                <span className="text-xs text-white capitalize">{photo.photoType}</span>
              </div>
              {photo.id && (
                <button
                  onClick={() => {
                    if (confirm("¿Eliminar esta foto?")) deletePhotoMutation.mutate({ id: photo.id });
                  }}
                  className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/50 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition hover:bg-red-500"
                  title="Eliminar foto"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
