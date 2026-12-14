import { Loading } from "@/components/Loading";
import { useAuth } from "@/_core/hooks/useAuth";
import { ProtectedPage } from "@/components/ProtectedPage";
import { GlassCard } from "@/components/GlassCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { APP_LOGO, getLoginUrl } from "@/const";
import { trpc } from "@/lib/trpc";
import { MapPin, Upload, Plus, Edit, Trash2, CheckCircle, XCircle, Map as MapIcon, TentTree, PenLine, Trees } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ParcelMap } from "@/components/ParcelMap";
import { PoligonoEditor, type ZonaDeReferencia } from "@/components/PoligonoEditor";
import { leerArchivoDeParcelas } from "@/lib/kml";
import { leerPoligono } from "@shared/poligonos";

interface Parcel {
  id: number;
  code: string;
  name: string;
  polygon: any;
  isActive: boolean;
  createdAt: Date;
  /** Llega del servidor; las parcelas viejas son todas de campo abierto */
  esInvernadero?: boolean;
}

/** La zona cuyo polígono se está dibujando */
interface ZonaEnDibujo {
  code: string;
  name: string;
  polygon: any;
  esInvernadero: boolean;
}

export default function Parcels() {
  return (
    <ProtectedPage permission="canViewParcels">
      <ParcelsContent />
    </ProtectedPage>
  );
}

function ParcelsContent() {
  const { user, loading } = useAuth();
  const [showDialog, setShowDialog] = useState(false);
  const [editingParcel, setEditingParcel] = useState<Parcel | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [kmlFile, setKmlFile] = useState<File | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [esInvernadero, setEsInvernadero] = useState(false);
  const [zonaEnDibujo, setZonaEnDibujo] = useState<ZonaEnDibujo | null>(null);
  // Lo último que se dibujó; undefined = todavía no se toca el mapa
  const [anillo, setAnillo] = useState<number[][] | null | undefined>(undefined);

  const { data: parcels, isLoading, refetch } = trpc.parcels.list.useQuery(undefined, {
    enabled: !!user && user.role === "admin",
  });
  const utils = trpc.useUtils();
  // A quién se le mide el agua depende del tipo, del polígono y de si la parcela
  // existe: tras cualquiera de estos cambios el tablero y la tarjeta de agua se
  // vuelven a pedir (un invernadero recién marcado no debe seguir con su ET real)
  const refrescarAgua = () => {
    utils.agua.invalidate();
    utils.parcels.listActive.invalidate();
  };

  const createParcel = trpc.parcels.create.useMutation({
    onSuccess: (_data, vars) => {
      toast.success(vars.esInvernadero ? "Invernadero creado. Ahora marca su polígono." : "Parcela creada correctamente");
      refetch();
      refrescarAgua();
      closeDialog();
      // Sin polígono la zona no cuenta como zona: se pasa directo a marcarlo
      abrirDibujo({ code: vars.code, name: vars.name, polygon: null, esInvernadero: !!vars.esInvernadero });
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const updateParcel = trpc.parcels.update.useMutation({
    onSuccess: () => {
      toast.success("Parcela actualizada correctamente");
      refetch();
      // El tipo cambia qué ciclos le tocan: la pantalla de ciclos debe enterarse
      utils.invernaderos.resumen.invalidate();
      refrescarAgua();
      closeDialog();
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const guardarPoligono = trpc.parcels.setPolygon.useMutation({
    onSuccess: (data, vars) => {
      toast.success(
        vars.anillo
          ? `Polígono guardado (≈ ${data.areaM2.toLocaleString("es-MX")} m²)`
          : "Polígono quitado"
      );
      refetch();
      refrescarAgua();
      setZonaEnDibujo(null);
    },
    onError: (error) => toast.error(error.message),
  });

  // Las demás zonas con polígono, de fondo mientras se dibuja una
  const referencias = useMemo<ZonaDeReferencia[]>(() => {
    if (!parcels || !zonaEnDibujo) return [];
    const zonas: ZonaDeReferencia[] = [];
    for (const p of parcels as Parcel[]) {
      if (p.code === zonaEnDibujo.code) continue;
      const poligono = leerPoligono(p.polygon);
      if (poligono) zonas.push({ code: p.code, name: p.name, esInvernadero: p.esInvernadero, poligono });
    }
    return zonas;
  }, [parcels, zonaEnDibujo]);

  const abrirDibujo = (zona: ZonaEnDibujo) => {
    setAnillo(undefined);
    setZonaEnDibujo(zona);
  };

  const deleteParcel = trpc.parcels.delete.useMutation({
    onSuccess: () => {
      toast.success("Parcela eliminada correctamente");
      refetch();
      refrescarAgua();
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const uploadKml = trpc.parcels.uploadKML.useMutation({
    onSuccess: (data) => {
      toast.success(`${data.parcelsProcessed} parcelas cargadas desde KML/KMZ`);
      refetch();
      refrescarAgua();
      setKmlFile(null);
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  useEffect(() => {
    if (!loading && (!user || user.role !== "admin")) {
      window.location.href = getLoginUrl();
    }
  }, [user, loading]);

  if (loading || !user || user.role !== "admin") {
    return <Loading />;
  }

  const closeDialog = () => {
    setShowDialog(false);
    setEditingParcel(null);
    setCode("");
    setName("");
    setEsInvernadero(false);
  };

  const openCreateDialog = (invernadero = false) => {
    setEditingParcel(null);
    setCode("");
    setName("");
    setEsInvernadero(invernadero);
    setShowDialog(true);
  };

  const openEditDialog = (parcel: Parcel) => {
    setEditingParcel(parcel);
    setCode(parcel.code);
    setName(parcel.name);
    setEsInvernadero(!!parcel.esInvernadero);
    setShowDialog(true);
  };

  const handleSave = () => {
    if (!code || !name) {
      toast.error("Por favor completa todos los campos");
      return;
    }

    if (editingParcel) {
      // Sin polígono en la llamada: el servidor conserva el que ya tiene
      updateParcel.mutate({ code, name, isActive: editingParcel.isActive, esInvernadero });
    } else {
      createParcel.mutate({ code, name, isActive: true, esInvernadero });
    }
  };

  const guardarDibujo = () => {
    if (!zonaEnDibujo || anillo === undefined) return;
    if (anillo === null) {
      if (!zonaEnDibujo.polygon) { setZonaEnDibujo(null); return; }
      if (!confirm(`¿Quitar el polígono de "${zonaEnDibujo.name}"? Sus cajas volverán a salir como "sin polígono".`)) return;
    }
    guardarPoligono.mutate({ code: zonaEnDibujo.code, anillo });
  };

  const invernaderos = (parcels as Parcel[] | undefined)?.filter((p) => p.esInvernadero).length ?? 0;

  const handleDelete = (parcelCode: string) => {
    if (confirm("¿Estás seguro de eliminar esta parcela?")) {
      deleteParcel.mutate({ code: parcelCode });
    }
  };

  const handleKmlUpload = async () => {
    if (!kmlFile) {
      toast.error("Por favor selecciona un archivo KML/KMZ");
      return;
    }
    try {
      uploadKml.mutate(await leerArchivoDeParcelas(kmlFile));
    } catch (error: any) {
      toast.error(error?.message ?? "Error leyendo el archivo");
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 via-white to-emerald-50 pb-24 pt-8">
      <div className="container px-3 md:px-6">
        {/* Header */}
        <div className="mb-6 md:mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3 md:gap-4">
            <img src={APP_LOGO} alt="Agratec" className="h-12 w-12 md:h-16 md:w-16" />
            <div>
              <h1 className="text-2xl md:text-4xl font-bold text-green-900">Gestión de Parcelas</h1>
              <p className="text-xs md:text-base text-green-700">
                {parcels
                  ? `${parcels.length - invernaderos} parcelas${invernaderos > 0 ? ` · ${invernaderos} invernadero${invernaderos === 1 ? "" : "s"}` : ""} registradas`
                  : "Cargando..."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setShowMap(!showMap)} variant="outline" className="border-green-600 text-green-700 hover:bg-green-50 text-xs md:text-sm" size="sm">
              <MapIcon className="mr-1 md:mr-2 h-3.5 w-3.5 md:h-4 md:w-4" />
              {showMap ? "Ocultar Mapa" : "Ver Mapa"}
            </Button>
            <Button onClick={() => openCreateDialog(true)} variant="outline" className="border-cyan-600 text-cyan-700 hover:bg-cyan-50 text-xs md:text-sm" size="sm">
              <TentTree className="mr-1 md:mr-2 h-3.5 w-3.5 md:h-4 md:w-4" />
              Nuevo Invernadero
            </Button>
            <Button onClick={() => openCreateDialog(false)} className="bg-green-600 hover:bg-green-700 text-xs md:text-sm" size="sm">
              <Plus className="mr-1 md:mr-2 h-3.5 w-3.5 md:h-4 md:w-4" />
              Nueva Parcela
            </Button>
          </div>
        </div>

        {/* Sección de carga KML/KMZ */}
        <GlassCard className="mb-4 md:mb-6 p-4 md:p-6">
          <div className="flex items-center gap-3 md:gap-4">
            <MapPin className="h-6 w-6 md:h-8 md:w-8 text-green-600" />
            <div className="flex-1">
              <h3 className="text-lg font-semibold text-green-900">Cargar desde KML/KMZ</h3>
              <p className="text-sm text-green-700">
                Importa múltiples parcelas con sus polígonos desde un archivo KML o KMZ.
                También está en <a href="/settings" className="underline hover:text-green-900">Configuración</a>.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="file"
                accept=".kml,.kmz"
                onChange={(e) => setKmlFile(e.target.files?.[0] || null)}
                className="w-64"
              />
              <Button
                onClick={handleKmlUpload}
                disabled={!kmlFile || uploadKml.isPending}
                className="bg-green-600 hover:bg-green-700"
              >
                <Upload className="mr-2 h-4 w-4" />
                {uploadKml.isPending ? "Cargando..." : "Cargar"}
              </Button>
            </div>
          </div>
        </GlassCard>

        {/* Mapa de parcelas */}
        {showMap && parcels && parcels.length > 0 && (
          <GlassCard className="mb-6 p-6">
            <h3 className="text-lg font-semibold text-green-900 mb-4">Mapa de Parcelas</h3>
            <ParcelMap
              parcels={parcels
                .filter(p => p.polygon)
                .map(p => {
                  try {
                    const polygon = typeof p.polygon === 'string' ? JSON.parse(p.polygon) : p.polygon;
                    return {
                      code: p.code,
                      name: p.name,
                      coordinates: polygon.coordinates || polygon,
                      esInvernadero: !!(p as Parcel).esInvernadero,
                    };
                  } catch (e) {
                    console.error(`Error parsing polygon for ${p.code}:`, e);
                    return null;
                  }
                })
                .filter(p => p !== null) as Array<{code: string; name: string; coordinates: number[][][]; esInvernadero: boolean}>}
              height="600px"
            />
          </GlassCard>
        )}

        {/* Lista de parcelas */}
        {isLoading ? (
          <GlassCard className="p-12 text-center">
            <p className="text-green-600">Cargando parcelas...</p>
          </GlassCard>
        ) : parcels && parcels.length > 0 ? (
          <GlassCard className="overflow-hidden p-6" hover={false}>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b-2 border-green-200">
                    <th className="pb-3 pr-8 text-left text-sm font-semibold text-green-900">Código</th>
                    <th className="pb-3 pr-8 text-left text-sm font-semibold text-green-900">Nombre</th>
                    <th className="pb-3 pr-8 text-center text-sm font-semibold text-green-900">Tipo</th>
                    <th className="pb-3 pr-8 text-center text-sm font-semibold text-green-900">Estado</th>
                    <th className="pb-3 pr-8 text-center text-sm font-semibold text-green-900">Polígono</th>
                    <th className="pb-3 text-center text-sm font-semibold text-green-900">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {parcels.map((parcel) => (
                    <tr
                      key={parcel.id}
                      className="border-b border-green-100 transition-colors hover:bg-green-50/50"
                    >
                      <td className="py-3 pr-8 text-sm font-semibold text-green-900">{parcel.code}</td>
                      <td className="py-3 pr-8 text-sm text-green-900">{parcel.name}</td>
                      <td className="py-3 pr-8 text-center">
                        {(parcel as Parcel).esInvernadero ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-cyan-50 px-2 py-0.5 text-xs font-medium text-cyan-700 ring-1 ring-inset ring-cyan-200">
                            <TentTree className="h-3.5 w-3.5" /> Invernadero
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-green-700">
                            <Trees className="h-3.5 w-3.5" /> Campo
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-8 text-center">
                        {parcel.isActive ? (
                          <span className="inline-flex items-center gap-1 text-sm text-green-600">
                            <CheckCircle className="h-4 w-4" />
                            Activa
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-sm text-gray-500">
                            <XCircle className="h-4 w-4" />
                            Inactiva
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-8 text-center text-sm text-green-700">
                        <button
                          type="button"
                          onClick={() => abrirDibujo({
                            code: parcel.code,
                            name: parcel.name,
                            polygon: parcel.polygon,
                            esInvernadero: !!(parcel as Parcel).esInvernadero,
                          })}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 transition hover:bg-green-100 ${parcel.polygon ? "" : "text-amber-700"}`}
                          title={parcel.polygon ? "Ajustar el polígono en el mapa" : "Marcar el polígono en el mapa"}
                        >
                          <PenLine className="h-3.5 w-3.5" />
                          {parcel.polygon ? "✓ Definido" : "✗ Marcar"}
                        </button>
                      </td>
                      <td className="py-3 text-center">
                        <div className="flex justify-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openEditDialog(parcel)}
                            className="border-green-300 text-green-700 hover:bg-green-50"
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleDelete(parcel.code)}
                            className="border-red-300 text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </GlassCard>
        ) : (
          <GlassCard className="p-12 text-center">
            <MapPin className="mx-auto mb-4 h-16 w-16 text-green-300" />
            <h3 className="mb-2 text-lg font-semibold text-green-900">No hay parcelas registradas</h3>
            <p className="mb-4 text-green-700">
              Crea una parcela manualmente o carga desde un archivo KML/KMZ
            </p>
            <Button onClick={() => openCreateDialog(false)} className="bg-green-600 hover:bg-green-700">
              <Plus className="mr-2 h-4 w-4" />
              Crear Primera Parcela
            </Button>
          </GlassCard>
        )}

        {/* Dialog para crear/editar parcela */}
        <Dialog open={showDialog} onOpenChange={setShowDialog}>
          <DialogContent className="bg-white">
            <DialogHeader>
              <DialogTitle className="text-green-900">
                {editingParcel
                  ? esInvernadero ? "Editar Invernadero" : "Editar Parcela"
                  : esInvernadero ? "Nuevo Invernadero" : "Nueva Parcela"}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              {/* Tipo de zona: decide qué ciclos le tocan y si tiene satélite */}
              <div>
                <Label>Tipo de zona</Label>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {[
                    { valor: false, titulo: "Parcela de campo", detalle: "Ciclo del campo abierto y telemetría satelital", Icono: Trees, activo: "border-green-500 bg-green-50 text-green-900 ring-1 ring-green-400" },
                    { valor: true, titulo: "Invernadero", detalle: "Sus propios ciclos, sin satélite", Icono: TentTree, activo: "border-cyan-500 bg-cyan-50 text-cyan-900 ring-1 ring-cyan-400" },
                  ].map(({ valor, titulo, detalle, Icono, activo }) => (
                    <button
                      key={titulo}
                      type="button"
                      onClick={() => setEsInvernadero(valor)}
                      className={`rounded-xl border p-3 text-left transition ${esInvernadero === valor ? activo : "border-gray-200 text-gray-700 hover:bg-gray-50"}`}
                    >
                      <span className="flex items-center gap-1.5 text-sm font-semibold"><Icono className="h-4 w-4" /> {titulo}</span>
                      <span className="mt-0.5 block text-[11px] text-gray-500">{detalle}</span>
                    </button>
                  ))}
                </div>
                {editingParcel && !!editingParcel.esInvernadero !== esInvernadero && (
                  <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
                    {esInvernadero
                      ? "Sus cajas dejarán de contarse en el ciclo del campo abierto y se contarán en los ciclos de este invernadero. No se borra ningún dato."
                      : "Sus cajas volverán a contarse en el ciclo del campo abierto. Los ciclos que tenía como invernadero se conservan por si se vuelve a marcar."}
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="code">{esInvernadero ? "Código del invernadero" : "Código de Parcela"}</Label>
                <Input
                  id="code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Ej: 232"
                  disabled={!!editingParcel}
                />
              </div>
              <div>
                <Label htmlFor="name">{esInvernadero ? "Nombre del invernadero" : "Nombre de Parcela"}</Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={esInvernadero ? "Ej: INVERNADERO 1" : "Ej: LOS ELOTES"}
                />
                {!editingParcel && (
                  <p className="mt-1 text-xs text-gray-500">
                    Al guardar se abre el mapa para marcar su polígono. El código es el que se escanea en Kobo y en la báscula.
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={closeDialog}>
                  Cancelar
                </Button>
                <Button
                  onClick={handleSave}
                  disabled={createParcel.isPending || updateParcel.isPending}
                  className="bg-green-600 hover:bg-green-700"
                >
                  {createParcel.isPending || updateParcel.isPending ? "Guardando..." : "Guardar"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Marcar el polígono en el mapa */}
        <Dialog open={!!zonaEnDibujo} onOpenChange={(abierto) => { if (!abierto) setZonaEnDibujo(null); }}>
          <DialogContent className="bg-white sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-green-900">
                {zonaEnDibujo?.esInvernadero ? <TentTree className="h-5 w-5 text-cyan-600" /> : <MapPin className="h-5 w-5 text-green-600" />}
                Polígono de {zonaEnDibujo?.name}
                <span className="text-sm font-normal text-gray-500">({zonaEnDibujo?.code})</span>
              </DialogTitle>
            </DialogHeader>
            {zonaEnDibujo && (
              <PoligonoEditor
                key={zonaEnDibujo.code}
                inicial={leerPoligono(zonaEnDibujo.polygon)}
                referencias={referencias}
                esInvernadero={zonaEnDibujo.esInvernadero}
                onCambio={setAnillo}
              />
            )}
            {zonaEnDibujo?.esInvernadero && (
              <p className="rounded-lg bg-cyan-50 p-2 text-xs text-cyan-800">
                El invernadero no usa telemetría satelital; el polígono sirve para que cuente como zona en los mapas, en las cajas y en la libreta.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setZonaEnDibujo(null)}>
                Cancelar
              </Button>
              <Button
                onClick={guardarDibujo}
                disabled={anillo === undefined || guardarPoligono.isPending}
                className="bg-green-600 hover:bg-green-700"
              >
                {guardarPoligono.isPending ? "Guardando..." : anillo === null && zonaEnDibujo?.polygon ? "Quitar polígono" : "Guardar polígono"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
