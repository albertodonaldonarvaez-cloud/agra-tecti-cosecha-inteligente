import { Loading } from "@/components/Loading";
import { useAuth } from "@/_core/hooks/useAuth";
import { GlassCard } from "@/components/GlassCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getLoginUrl } from "@/const";
import { trpc } from "@/lib/trpc";
import { Settings as SettingsIcon, Upload, RefreshCw, AlertTriangle, FileSpreadsheet, MapPin, Save, Clock, Timer, CheckCircle, XCircle, Zap, Send, MessageCircle, Eye, EyeOff, Plane, Link2, Unlink, Wheat, ClipboardList, Loader2, ImageDown, HardDrive, Mail, AtSign, KeyRound, Copy, Trash2, Terminal, Map as MapIcon } from "lucide-react";
import LocationMapPicker from "@/components/LocationMapPicker";
import { WhatsAppSection } from "@/components/WhatsAppSection";
import { leerArchivoDeParcelas } from "@/lib/kml";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export default function Settings() {
  const { user, loading } = useAuth();
  const [apiUrl, setApiUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [assetId, setAssetId] = useState("");
  const [jsonData, setJsonData] = useState("");
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [downloadPhotos, setDownloadPhotos] = useState(true);
  const [historicalFile, setHistoricalFile] = useState<File | null>(null);
  const [downloadHistoricalPhotos, setDownloadHistoricalPhotos] = useState(false);
  const [syncDate, setSyncDate] = useState("");
  const [locationName, setLocationName] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [timezone, setTimezone] = useState("America/Mexico_City");

  const { data: config } = trpc.apiConfig.get.useQuery(undefined, {
    enabled: !!user && user.role === "admin",
  });

  const { data: locationConfig, refetch: refetchLocation } = trpc.locationConfig.get.useQuery(undefined, {
    enabled: !!user && user.role === "admin",
  });

  const saveConfig = trpc.apiConfig.save.useMutation({
    onSuccess: () => {
      toast.success("Configuración guardada correctamente");
    },
    onError: (error) => {
      toast.error(error.message);
    },
  });

  const saveLocation = trpc.locationConfig.save.useMutation({
    onSuccess: () => {
      toast.success("Configuración de ubicación guardada");
      refetchLocation();
    },
    onError: (error) => {
      toast.error(`Error: ${error.message}`);
    },
  });

  const syncFromKobo = trpc.boxes.sync.useMutation({
    onSuccess: (data: any) => {
      // Sincronización en segundo plano
      if (data.status === 'started') {
        toast.success('🔄 Sincronización iniciada en segundo plano. Los datos se actualizarán automáticamente.', {
          duration: 5000,
        });
        // Refrescar datos después de un tiempo
        setTimeout(() => {
          window.location.reload();
        }, 30000); // Recargar después de 30 segundos
      } else if (data.success) {
        toast.success(`¡Sincronización exitosa! ${data.processedCount} de ${data.totalCount} cajas procesadas`);
        if (data.errors && data.errors.length > 0) {
          console.warn("Errores durante la sincronización:", data.errors);
        }
      } else {
        toast.error(data.message || "Error en la sincronización");
      }
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const uploadExcel = trpc.boxes.uploadExcel.useMutation({
    onSuccess: (data: any) => {
      toast.success(`¡Carga exitosa! ${data.successRows} filas procesadas, ${data.errorRows} errores`);
      setExcelFile(null);
      if (data.errors && data.errors.length > 0) {
        toast.info(`Revisa la página de Errores para más detalles`);
      }
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const uploadHistorical = trpc.boxes.uploadHistorical.useMutation({
    onSuccess: (data: any) => {
      toast.success(`¡Datos históricos cargados! ${data.successRows} nuevos, ${data.skippedRows} omitidos, ${data.errorRows} errores`);
      setHistoricalFile(null);
      if (data.errors && data.errors.length > 0) {
        toast.info(`Revisa la página de Errores para más detalles`);
      }
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const uploadJson = trpc.boxes.uploadJson.useMutation({
    onSuccess: (data: any) => {
      if (data.success) {
        toast.success(`¡Carga exitosa! ${data.processedCount} de ${data.totalCount} cajas procesadas`);
        setJsonData("");
        if (data.errors && data.errors.length > 0) {
          console.warn("Errores durante la carga:", data.errors);
        }
      } else {
        toast.error(data.message || "Error en la carga");
      }
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const clearAllBoxes = trpc.boxes.clearAll.useMutation({
    onSuccess: () => {
      toast.success("Todas las cajas han sido eliminadas. Puedes volver a sincronizar.");
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  useEffect(() => {
    if (!loading && !user) {
      window.location.href = getLoginUrl();
    }
  }, [user, loading]);

  useEffect(() => {
    if (config) {
      setApiUrl(config.apiUrl || "");
      setApiToken(config.apiToken || "");
      setAssetId(config.assetId || "");
    }
  }, [config]);

  useEffect(() => {
    if (locationConfig) {
      setLocationName(locationConfig.locationName);
      setLatitude(locationConfig.latitude);
      setLongitude(locationConfig.longitude);
      setTimezone(locationConfig.timezone);
    }
  }, [locationConfig]);

  if (loading || !user) {
    return <Loading />;
  }

  if (user.role !== "admin") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-green-50 via-white to-emerald-50">
        <GlassCard className="p-8 text-center">
          <h2 className="mb-2 text-2xl font-bold text-green-900">Acceso Denegado</h2>
          <p className="text-green-600">Solo los administradores pueden acceder a esta página</p>
        </GlassCard>
      </div>
    );
  }

  const handleSaveConfig = () => {
    saveConfig.mutate({ apiUrl, apiToken, assetId });
  };

  const handleLocationChange = (lat: string, lng: string) => {
    setLatitude(lat);
    setLongitude(lng);
  };

  const handleSaveLocation = () => {
    if (!locationName || !latitude || !longitude) {
      toast.error("Por favor completa todos los campos");
      return;
    }

    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    
    if (isNaN(lat) || lat < -90 || lat > 90) {
      toast.error("Latitud inválida (debe estar entre -90 y 90)");
      return;
    }
    
    if (isNaN(lng) || lng < -180 || lng > 180) {
      toast.error("Longitud inválida (debe estar entre -180 y 180)");
      return;
    }

    saveLocation.mutate({
      locationName,
      latitude,
      longitude,
      timezone,
    });
  };

  const handleSync = () => {
    if (syncDate) {
      // Sincronizar solo un día específico
      syncFromKobo.mutate({ date: syncDate });
    } else {
      // Sincronizar todo
      syncFromKobo.mutate();
    }
  };

  const handleUploadExcel = async () => {
    if (!excelFile) {
      toast.error("Por favor selecciona un archivo Excel");
      return;
    }
    
    try {
      // Subir archivo al servidor
      const formData = new FormData();
      formData.append("file", excelFile);
      
      const response = await fetch("/api/upload-excel", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      
      if (!response.ok) {
        throw new Error("Error al subir el archivo");
      }
      
      const { filePath, fileName } = await response.json();
      
      // Procesar el archivo subido
      uploadExcel.mutate({ 
        filePath, 
        fileName,
        downloadPhotos 
      });
    } catch (error: any) {
      toast.error(error.message || "Error al subir el archivo");
    }
  };

  const handleUploadHistorical = async () => {
    if (!historicalFile) {
      toast.error("Por favor selecciona un archivo Excel con datos históricos");
      return;
    }
    
    try {
      // Subir archivo al servidor
      const formData = new FormData();
      formData.append("file", historicalFile);
      
      const response = await fetch("/api/upload-historical", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      
      if (!response.ok) {
        throw new Error("Error al subir el archivo");
      }
      
      const { filePath, fileName } = await response.json();
      
      // Procesar el archivo subido
      uploadHistorical.mutate({ 
        filePath, 
        fileName,
        downloadPhotos: downloadHistoricalPhotos 
      });
    } catch (error: any) {
      toast.error(error.message || "Error al subir el archivo");
    }
  };

  const handleUploadJson = () => {
    if (!jsonData.trim()) {
      toast.error("Por favor ingresa datos JSON válidos");
      return;
    }
    try {
      const parsed = JSON.parse(jsonData);
      uploadJson.mutate({ jsonData: parsed });
    } catch (e) {
      toast.error("JSON inválido");
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 via-white to-emerald-50 pb-24 pt-8">
      <div className="container max-w-4xl px-3 md:px-6">
        <div className="mb-6 md:mb-8">
          <h1 className="mb-2 text-2xl md:text-4xl font-bold text-green-900">Configuración</h1>
          <p className="text-xs md:text-base text-green-700">Gestiona la conexión con KoboToolbox y sincroniza datos</p>
        </div>

        <div className="space-y-6">
          {/* Configuración de API */}
          <GlassCard className="p-4 md:p-6">
            <div className="mb-4 flex items-center gap-2">
              <SettingsIcon className="h-5 w-5 md:h-6 md:w-6 text-green-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-green-900">API de KoboToolbox</h2>
            </div>

            <div className="space-y-4">
              <div>
                <Label htmlFor="apiUrl">URL de la API</Label>
                <Input
                  id="apiUrl"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  placeholder="https://kf.kobotoolbox.org"
                />
              </div>

              <div>
                <Label htmlFor="apiToken">Token de API</Label>
                <Input
                  id="apiToken"
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder="Tu token de API"
                />
              </div>

              <div>
                <Label htmlFor="assetId">Asset ID</Label>
                <Input
                  id="assetId"
                  value={assetId}
                  onChange={(e) => setAssetId(e.target.value)}
                  placeholder="ID del formulario"
                />
              </div>

              <Button 
                onClick={handleSaveConfig} 
                disabled={saveConfig.isPending}
                className="w-full"
              >
                {saveConfig.isPending ? "Guardando..." : "Guardar Configuración"}
              </Button>
            </div>
          </GlassCard>

          {/* Carga de Excel */}
          <GlassCard className="p-4 md:p-6">
            <div className="mb-4 flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 md:h-6 md:w-6 text-green-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-green-900">Carga desde Excel</h2>
            </div>

            <p className="mb-4 text-sm text-green-600">
              Carga datos desde un archivo Excel con validación automática y descarga de fotos
            </p>

            <div className="space-y-4">
              <div>
                <Label htmlFor="excelFile">Archivo Excel (.xlsx)</Label>
                <Input
                  id="excelFile"
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={(e) => setExcelFile(e.target.files?.[0] || null)}
                />
              </div>

              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="downloadPhotos"
                  checked={downloadPhotos}
                  onChange={(e) => setDownloadPhotos(e.target.checked)}
                  className="h-4 w-4"
                />
                <Label htmlFor="downloadPhotos" className="text-sm">
                  Descargar fotos desde la API de KoboToolbox
                </Label>
              </div>

              <Button 
                onClick={handleUploadExcel} 
                disabled={uploadExcel.isPending || !excelFile}
                className="w-full"
              >
                {uploadExcel.isPending ? "Procesando..." : "Cargar Excel"}
              </Button>
            </div>
          </GlassCard>

          {/* Carga de Datos Históricos */}
          <GlassCard className="p-4 md:p-6 border-2 border-amber-200 bg-amber-50/30">
            <div className="mb-4 flex items-center gap-2">
              <FileSpreadsheet className="h-6 w-6 text-amber-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-amber-900">Datos Históricos</h2>
            </div>

            <p className="mb-4 text-sm text-amber-700">
              Importa datos anteriores al sistema. Usa la columna <strong>'start'</strong> del Excel para obtener la fecha y hora exacta de cada registro.
            </p>

            <div className="space-y-4">
              <div>
                <Label htmlFor="historicalFile">Archivo Excel con datos históricos (.xlsx)</Label>
                <Input
                  id="historicalFile"
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={(e) => setHistoricalFile(e.target.files?.[0] || null)}
                />
              </div>

              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="downloadHistoricalPhotos"
                  checked={downloadHistoricalPhotos}
                  onChange={(e) => setDownloadHistoricalPhotos(e.target.checked)}
                  className="h-4 w-4"
                />
                <Label htmlFor="downloadHistoricalPhotos" className="text-sm">
                  Descargar fotos (puede ser lento para muchos registros)
                </Label>
              </div>

              <div className="rounded-lg bg-amber-100 p-3 text-sm text-amber-800">
                <strong>⚠️ Importante:</strong> El archivo debe tener una columna <code className="bg-amber-200 px-1 rounded">start</code> con la fecha y hora en formato <code className="bg-amber-200 px-1 rounded">YYYY-MM-DD HH:MM:SS</code>
              </div>

              <Button 
                onClick={handleUploadHistorical} 
                disabled={uploadHistorical.isPending || !historicalFile}
                className="w-full bg-amber-600 hover:bg-amber-700"
              >
                {uploadHistorical.isPending ? "Procesando datos históricos..." : "Importar Datos Históricos"}
              </Button>
            </div>
          </GlassCard>

          {/* Sincronización */}
          <GlassCard className="p-4 md:p-6">
            <div className="mb-4 flex items-center gap-2">
              <RefreshCw className="h-6 w-6 text-green-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-green-900">Sincronización</h2>
            </div>

            <p className="mb-4 text-sm text-green-600">
              Sincroniza los datos más recientes desde KoboToolbox
            </p>

            <div className="mb-4">
              <Label htmlFor="syncDate">Fecha Específica (Opcional)</Label>
              <Input
                id="syncDate"
                type="date"
                value={syncDate}
                onChange={(e) => setSyncDate(e.target.value)}
                placeholder="Dejar vacío para sincronizar todo"
                className="mt-1"
              />
              <p className="mt-1 text-xs text-gray-500">
                {syncDate 
                  ? `Sincronizará solo los datos del ${new Date(syncDate + 'T00:00:00').toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' })}`
                  : "Dejar vacío para sincronizar todos los datos disponibles"}
              </p>
            </div>

            <Button 
              onClick={handleSync} 
              disabled={syncFromKobo.isPending}
              className="w-full"
            >
              {syncFromKobo.isPending ? "Sincronizando..." : syncDate ? "Sincronizar Día Específico" : "Sincronizar Todos los Datos"}
            </Button>
          </GlassCard>

          {/* Sincronización Automática */}
          <AutoSyncSection />

          {/* Fotos de Kobo guardadas en el servidor */}
          <PhotoArchiveSection />

          {/* Correo saliente */}
          <SmtpSection />
          <WeeklyReportSection />

          {/* Notificaciones Telegram */}
          <TelegramSection />

          {/* Resumen de Cosecha por Telegram */}
          <HarvestTelegramSection />

          {/* Notificaciones de Notas de Campo */}
          <FieldNotesTelegramSection />

          {/* WhatsApp: los mismos avisos y un bot sencillo */}
          <WhatsAppSection />

          {/* WebODM */}
          <WebODMSection />

          {/* Copernicus CDSE - Telemetría Satelital */}
          <CopernicusSection />

          {/* IA - Análisis Inteligente */}
          <AIApiSection />

          {/* App Móvil - Distribución del APK */}
          <AppReleaseSection />

          {/* Llaves de API para agentes y scripts */}
          <ApiKeysSection />

          {/* Parcelas desde KML/KMZ */}
          <ParcelasKmzSection />

          {/* Carga Manual */}
          <GlassCard className="p-4 md:p-6">
            <div className="mb-4 flex items-center gap-2">
              <Upload className="h-6 w-6 text-green-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-green-900">Carga Manual de JSON</h2>
            </div>

            <div className="space-y-4">
              <div>
                <Label htmlFor="jsonData">Datos JSON</Label>
                <Textarea
                  id="jsonData"
                  value={jsonData}
                  onChange={(e) => setJsonData(e.target.value)}
                  placeholder='{"results": [...]}'
                  rows={10}
                  className="font-mono text-sm"
                />
              </div>

              <Button 
                onClick={handleUploadJson} 
                disabled={uploadJson.isPending}
                className="w-full"
              >
                {uploadJson.isPending ? "Cargando..." : "Cargar JSON"}
              </Button>
            </div>
          </GlassCard>

          {/* Configuración de Ubicación */}
          <GlassCard className="p-4 md:p-6">
            <div className="mb-4 flex items-center gap-2">
              <MapPin className="h-6 w-6 text-green-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-green-900">Ubicación para Datos Meteorológicos</h2>
            </div>

            <p className="mb-4 text-sm text-green-600">
              Configure la ubicación de su zona para obtener datos de temperatura en Analytics
            </p>

            <div className="space-y-4">
              <div>
                <Label htmlFor="locationName">Nombre de la Ubicación</Label>
                <Input
                  id="locationName"
                  value={locationName}
                  onChange={(e) => setLocationName(e.target.value)}
                  placeholder="Ej: Santa Rosa Treinta"
                />
              </div>

              <LocationMapPicker
                latitude={latitude}
                longitude={longitude}
                onLocationChange={handleLocationChange}
              />

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <Label htmlFor="latitude">Latitud</Label>
                  <Input
                    id="latitude"
                    value={latitude}
                    onChange={(e) => setLatitude(e.target.value)}
                    placeholder="Ej: 18.693"
                    type="number"
                    step="0.000001"
                  />
                </div>

                <div>
                  <Label htmlFor="longitude">Longitud</Label>
                  <Input
                    id="longitude"
                    value={longitude}
                    onChange={(e) => setLongitude(e.target.value)}
                    placeholder="Ej: -99.182"
                    type="number"
                    step="0.000001"
                  />
                </div>
              </div>

              <div>
                <Label htmlFor="timezone">Zona Horaria</Label>
                <select
                  id="timezone"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="America/Mexico_City">América/Ciudad de México (UTC-6)</option>
                  <option value="America/Cancun">América/Cancún (UTC-5)</option>
                  <option value="America/Tijuana">América/Tijuana (UTC-8)</option>
                </select>
              </div>

              <div className="rounded-lg bg-green-50 p-4">
                <h3 className="mb-2 font-semibold text-green-900">🌡️ Fuente de Datos</h3>
                <p className="text-sm text-green-800">
                  Los datos de temperatura se obtienen de <strong>Open-Meteo</strong>, una API gratuita que proporciona datos meteorológicos históricos.
                </p>
                <p className="mt-2 text-xs text-green-700">
                  ⚠️ Se recomienda usar estaciones meteorológicas locales para mejorar la precisión.
                </p>
              </div>

              <Button
                onClick={handleSaveLocation}
                disabled={saveLocation.isPending}
                className="w-full"
              >
                <Save className="mr-2 h-4 w-4" />
                {saveLocation.isPending ? "Guardando..." : "Guardar Ubicación"}
              </Button>
            </div>
          </GlassCard>

          {/* Limpiar Base de Datos */}
          <GlassCard className="p-4 md:p-6 border-2 border-red-200">
            <div className="mb-4 flex items-center gap-2">
              <AlertTriangle className="h-6 w-6 text-red-600" />
              <h2 className="text-lg md:text-2xl font-semibold text-red-900">Zona de Peligro</h2>
            </div>

            <p className="mb-4 text-sm text-red-600">
              <strong>Atención:</strong> Esta acción eliminará todas las cajas de la base de datos. 
              Usa esto solo si necesitas volver a sincronizar desde cero.
            </p>

            <Button 
              onClick={() => {
                if (window.confirm("¿Estás seguro? Esta acción eliminará TODAS las cajas registradas.")) {
                  clearAllBoxes.mutate();
                }
              }} 
              disabled={clearAllBoxes.isPending}
              variant="destructive"
              className="w-full"
            >
              {clearAllBoxes.isPending ? "Eliminando..." : "Limpiar Todas las Cajas"}
            </Button>
          </GlassCard>
        </div>
      </div>
    </div>
  );
}

/**
 * Cargar las parcelas y sus polígonos desde un KML o un KMZ.
 *
 * Esto mismo vive en la pantalla de Parcelas, pero ahí se pierde: es la novena
 * de veinte pastillas de la barra de navegación y se llega rodando. Se subieron
 * las parcelas UNA vez, cuando se dio de alta la finca, y la siguiente vez que
 * hace falta es meses después — cuando ya nadie se acuerda de dónde estaba.
 * Configuración es donde se busca lo que se hace una vez al año.
 */
function ParcelasKmzSection() {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [cargadas, setCargadas] = useState<{ code: string; name: string }[] | null>(null);
  const utils = trpc.useUtils();

  const { data: parcelas } = trpc.parcels.list.useQuery();
  const conPoligono = parcelas?.filter((p: any) => p.polygon).length ?? 0;
  const total = parcelas?.length ?? 0;

  const subir = trpc.parcels.uploadKML.useMutation({
    onSuccess: (data) => {
      toast.success(`${data.parcelsProcessed} parcelas cargadas desde el archivo`);
      setCargadas(data.parcels);
      setArchivo(null);
      // El mapa y los análisis leen los polígonos: sin esto siguen enseñando
      // los de antes hasta que alguien recarga la página.
      utils.parcels.list.invalidate();
      utils.boxes.parcelsWithoutPolygon.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const cargar = async () => {
    if (!archivo) {
      toast.error("Primero escoge un archivo KML o KMZ");
      return;
    }
    try {
      subir.mutate(await leerArchivoDeParcelas(archivo));
    } catch (error: any) {
      toast.error(error?.message ?? "No se pudo leer el archivo");
    }
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-lime-200 bg-lime-50/30">
      <div className="mb-4 flex items-center gap-2">
        <MapIcon className="h-6 w-6 text-lime-700" />
        <h2 className="text-lg md:text-2xl font-semibold text-green-900">Parcelas desde KML / KMZ</h2>
      </div>

      <p className="mb-4 text-sm text-green-700">
        Sube el archivo que exporta Google Earth con los polígonos de tus parcelas. Es lo que
        dibuja el mapa y lo que le permite al sistema saber de qué parcela es cada caja.
      </p>

      {total > 0 && (
        <div className="mb-4 rounded-xl border border-lime-200 bg-white/60 p-3 text-sm">
          <p className="text-green-900">
            <strong>{total}</strong> parcelas registradas, <strong>{conPoligono}</strong> con polígono.
          </p>
          {conPoligono < total && (
            /* Una parcela sin polígono no sale en el mapa ni en el análisis
               satelital, y eso no se nota hasta que alguien la busca. */
            <p className="mt-1 text-amber-700">
              A {total - conPoligono} {total - conPoligono === 1 ? "parcela le falta" : "parcelas les falta"} su
              polígono: no aparecen en el mapa ni en el análisis por parcela.
            </p>
          )}
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Input
          type="file"
          accept=".kml,.kmz"
          onChange={(e) => {
            setArchivo(e.target.files?.[0] || null);
            setCargadas(null);
          }}
          className="flex-1"
        />
        <Button
          onClick={cargar}
          disabled={!archivo || subir.isPending}
          className="bg-lime-700 hover:bg-lime-800 sm:w-40"
        >
          <Upload className="mr-2 h-4 w-4" />
          {subir.isPending ? "Cargando..." : "Cargar"}
        </Button>
      </div>

      {/* Qué le va a pasar a lo que ya está. Es la pregunta que frena a
          cualquiera antes de subir un archivo a un sistema en producción. */}
      <p className="mt-3 text-xs text-green-600">
        Las parcelas se emparejan por su código: las que ya existen se actualizan y las nuevas se
        agregan. <strong>No se borra ninguna</strong>, así que subir un archivo incompleto no te
        quita parcelas — solo deja de actualizar las que no vengan en él.
      </p>

      {cargadas && cargadas.length > 0 && (
        <div className="mt-4 rounded-xl border border-green-200 bg-white/70 p-3">
          <p className="mb-2 text-sm font-medium text-green-900">Parcelas del archivo</p>
          <div className="flex flex-wrap gap-1.5">
            {cargadas.map((p) => (
              <span
                key={p.code}
                className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800"
                title={p.name}
              >
                {p.code}
              </span>
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}

// Componente de Sincronización Automática
function AutoSyncSection() {
  const TIMEZONE = "America/Mexico_City";

  const { data: syncStatus, refetch } = trpc.autoSync.status.useQuery(undefined, {
    refetchInterval: 30000, // Actualizar cada 30 segundos
  });

  const triggerSync = trpc.autoSync.trigger.useMutation({
    onSuccess: (data: any) => {
      if (data.status === "success") {
        toast.success(data.message);
      } else {
        toast.error(data.message);
      }
      refetch();
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const updateHours = trpc.autoSync.updateHours.useMutation({
    onSuccess: () => {
      toast.success("Horarios actualizados correctamente");
      refetch();
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const [hour1, setHour1] = useState(7);
  const [hour2, setHour2] = useState(15);

  useEffect(() => {
    if (syncStatus?.syncHours) {
      const hours = syncStatus.syncHours.map((h: string) => parseInt(h));
      if (hours.length >= 1) setHour1(hours[0]);
      if (hours.length >= 2) setHour2(hours[1]);
    }
  }, [syncStatus]);

  const handleUpdateHours = () => {
    const hours = [hour1, hour2].sort((a, b) => a - b);
    updateHours.mutate({ hours });
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "Nunca";
    const date = new Date(dateStr);
    return date.toLocaleString("es-MX", {
      timeZone: TIMEZONE,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-blue-200 bg-blue-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Timer className="h-6 w-6 text-blue-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-blue-900">Sincronización Automática</h2>
        </div>
        {syncStatus?.isActive && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Activo
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-blue-700">
        La sincronización automática con KoboToolbox se ejecuta en los horarios configurados sin necesidad de intervención manual.
      </p>

      {/* Estado actual */}
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Estado</p>
          <p className="text-sm font-semibold text-green-700">
            {syncStatus?.isRunning ? "⏳ Sincronizando..." : syncStatus?.isActive ? "✅ Activo" : "⏸️ Inactivo"}
          </p>
        </div>
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Última ejecución</p>
          <p className="text-sm font-semibold text-gray-700">
            {formatDate(syncStatus?.lastRun || null)}
          </p>
        </div>
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Próxima ejecución</p>
          <p className="text-sm font-semibold text-blue-700">
            {formatDate(syncStatus?.nextRun || null)}
          </p>
        </div>
      </div>

      {/* Configuración de horarios */}
      <div className="mb-4 space-y-3">
        <Label className="text-blue-800 font-medium">Horarios de sincronización (hora de México)</Label>
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <Label htmlFor="hour1" className="text-xs text-gray-500">Mañana</Label>
            <select
              id="hour1"
              value={hour1}
              onChange={(e) => setHour1(parseInt(e.target.value))}
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              {Array.from({ length: 24 }, (_, i) => (
                <option key={i} value={i}>
                  {String(i).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1">
            <Label htmlFor="hour2" className="text-xs text-gray-500">Tarde</Label>
            <select
              id="hour2"
              value={hour2}
              onChange={(e) => setHour2(parseInt(e.target.value))}
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              {Array.from({ length: 24 }, (_, i) => (
                <option key={i} value={i}>
                  {String(i).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </div>
          <div className="pt-4">
            <Button
              onClick={handleUpdateHours}
              disabled={updateHours.isPending}
              size="sm"
              variant="outline"
              className="border-blue-300 text-blue-700 hover:bg-blue-100"
            >
              <Clock className="mr-1 h-4 w-4" />
              {updateHours.isPending ? "..." : "Guardar"}
            </Button>
          </div>
        </div>
        <p className="text-xs text-gray-400">Zona horaria: America/Mexico_City (CST/CDT)</p>
      </div>

      {/* Botón de sincronización manual */}
      <Button
        onClick={() => triggerSync.mutate()}
        disabled={triggerSync.isPending || syncStatus?.isRunning}
        className="w-full bg-blue-600 hover:bg-blue-700"
      >
        <Zap className="mr-2 h-4 w-4" />
        {triggerSync.isPending || syncStatus?.isRunning
          ? "Sincronizando..."
          : "Ejecutar Sincronización Ahora"}
      </Button>

      {/* Historial de sincronizaciones */}
      {syncStatus?.history && syncStatus.history.length > 0 && (
        <div className="mt-4">
          <Label className="text-blue-800 font-medium">Historial reciente</Label>
          <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-blue-200 bg-white/60">
            {syncStatus.history.map((log: any, i: number) => (
              <div
                key={i}
                className={`flex items-start gap-2 border-b border-blue-100 px-3 py-2 text-xs last:border-0 ${
                  log.status === "success" ? "text-green-700" : "text-red-700"
                }`}
              >
                {log.status === "success" ? (
                  <CheckCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
                ) : (
                  <XCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
                )}
                <div className="flex-1">
                  <p>{log.message}</p>
                  <p className="text-gray-400">
                    {new Date(log.timestamp).toLocaleString("es-MX", {
                      timeZone: TIMEZONE,
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}

// Componente del archivo local de fotos de KoboToolbox
function PhotoArchiveSection() {
  const TIMEZONE = "America/Mexico_City";

  const { data: estado, refetch } = trpc.koboPhotos.status.useQuery(undefined, {
    refetchInterval: 30000,
  });

  const descargar = trpc.koboPhotos.download.useMutation({
    onSuccess: (data: any) => {
      if (data.started) toast.success(data.message);
      else toast.info(data.message);
      refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const total = estado?.total || 0;
  const guardadas = estado?.downloaded || 0;
  const porcentaje = total > 0 ? Math.round((guardadas / total) * 100) : 0;

  const formatBytes = (bytes: number) => {
    if (!bytes) return "0 MB";
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  };

  const formatDate = (value: string | Date | null | undefined) => {
    if (!value) return "Nunca";
    return new Date(value).toLocaleString("es-MX", {
      timeZone: TIMEZONE,
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-purple-200 bg-purple-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ImageDown className="h-6 w-6 text-purple-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-purple-900">Fotos en el Servidor</h2>
        </div>
        {estado?.isRunning ? (
          <span className="flex items-center gap-1 rounded-full bg-purple-100 px-3 py-1 text-xs font-medium text-purple-700">
            <Loader2 className="h-3 w-3 animate-spin" />
            Descargando
          </span>
        ) : estado?.isActive ? (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Activo
          </span>
        ) : null}
      </div>

      <p className="mb-4 text-sm text-purple-700">
        Las fotos de las cajas se descargan de KoboToolbox y quedan guardadas en el servidor, para que
        el histórico siga viéndose aunque Kobo no esté disponible.
      </p>

      {/* Avance */}
      <div className="mb-4">
        <div className="mb-1 flex items-center justify-between text-xs text-gray-600">
          <span>{guardadas.toLocaleString("es-MX")} de {total.toLocaleString("es-MX")} fotos guardadas</span>
          <span className="font-semibold text-purple-700">{porcentaje}%</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-purple-100">
          <div className="h-full rounded-full bg-purple-500 transition-all" style={{ width: `${porcentaje}%` }} />
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Pendientes</p>
          <p className="text-sm font-semibold text-purple-700">{(estado?.pending || 0).toLocaleString("es-MX")}</p>
        </div>
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Con error</p>
          <p className={`text-sm font-semibold ${(estado?.failed || 0) > 0 ? "text-red-600" : "text-gray-700"}`}>
            {(estado?.failed || 0).toLocaleString("es-MX")}
          </p>
        </div>
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Espacio usado</p>
          <p className="text-sm font-semibold text-gray-700">{formatBytes(estado?.sizeBytes || 0)}</p>
        </div>
        <div className="rounded-lg bg-white/60 p-3 text-center">
          <p className="text-xs text-gray-500">Última revisión</p>
          <p className="text-sm font-semibold text-gray-700">{formatDate(estado?.lastRun)}</p>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          onClick={() => descargar.mutate({})}
          disabled={descargar.isPending || estado?.isRunning}
          className="flex-1 bg-purple-600 hover:bg-purple-700"
        >
          <HardDrive className="mr-2 h-4 w-4" />
          {estado?.isRunning ? "Descargando..." : "Descargar fotos pendientes"}
        </Button>
        {(estado?.failed || 0) > 0 && (
          <Button
            onClick={() => descargar.mutate({ retryFailed: true })}
            disabled={descargar.isPending || estado?.isRunning}
            variant="outline"
            className="border-purple-300 text-purple-700 hover:bg-purple-100"
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Reintentar las que fallaron
          </Button>
        )}
      </div>

      {estado?.storageDir && (
        <p className="mt-3 text-xs text-gray-400">Carpeta en el servidor: {estado.storageDir}</p>
      )}

      {estado?.history && estado.history.length > 0 && (
        <div className="mt-4">
          <Label className="text-purple-800 font-medium">Historial reciente</Label>
          <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-purple-200 bg-white/60">
            {estado.history.map((log: any, i: number) => (
              <div key={i} className="border-b border-purple-100 px-3 py-2 text-xs text-gray-700 last:border-0">
                <p>{log.message}</p>
                <p className="text-gray-400">{formatDate(log.timestamp)} · {log.trigger}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}

// Componente del servidor de correo saliente
function SmtpSection() {
  const { data: config, refetch } = trpc.smtp.getConfig.useQuery(undefined, { retry: false });
  const { data: historial } = trpc.smtp.history.useQuery(undefined, { retry: false });

  const [host, setHost] = useState("");
  const [port, setPort] = useState(587);
  const [secure, setSecure] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fromName, setFromName] = useState("Agra Tec-Ti");
  const [fromEmail, setFromEmail] = useState("");
  const [recipients, setRecipients] = useState("");
  const [testTo, setTestTo] = useState("");

  useEffect(() => {
    if (!config) return;
    setHost(config.host || "");
    setPort(config.port || 587);
    setSecure(!!config.secure);
    setUsername(config.username || "");
    setFromName(config.fromName || "Agra Tec-Ti");
    setFromEmail(config.fromEmail || "");
    setRecipients(config.defaultRecipients || "");
  }, [config]);

  const saveConfig = trpc.smtp.saveConfig.useMutation({
    onSuccess: () => {
      toast.success("Configuración de correo guardada");
      setPassword("");
      refetch();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const testMutation = trpc.smtp.test.useMutation({
    onSuccess: (r: any) => {
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
      refetch();
    },
    onError: (e: any) => toast.error(e.message),
  });

  // Pegar aquí la dirección de correo es el error más fácil de cometer: en el
  // panel del proveedor está justo encima del nombre del servidor. El servidor
  // también lo rechaza, pero avisarlo aquí ahorra el viaje y señala el campo.
  const servidorEsUnCorreo = host.includes("@");
  const dominioDelCorreo = host.split("@").pop() || "";

  const handleSave = () => {
    if (!host.trim() || !fromEmail.trim()) {
      toast.error("El servidor y el correo remitente son obligatorios");
      return;
    }
    if (servidorEsUnCorreo) {
      toast.error(`En "Servidor SMTP" va el servidor, no el correo. Prueba con ${dominioDelCorreo}`);
      return;
    }
    if (!config?.hasPassword && username.trim() && !password.trim()) {
      toast.error("Escribe la contraseña de la cuenta de correo");
      return;
    }
    saveConfig.mutate({
      host: host.trim(),
      port: Number(port) || 587,
      secure,
      username: username.trim() || undefined,
      password: password.trim() || undefined,
      fromName: fromName.trim() || undefined,
      fromEmail: fromEmail.trim(),
      defaultRecipients: recipients.trim() || undefined,
      enabled: true,
    });
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-sky-200 bg-sky-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Mail className="h-6 w-6 text-sky-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-sky-900">Correo (SMTP)</h2>
        </div>
        {config?.lastTestOk === true && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <CheckCircle className="h-3 w-3" /> Probado
          </span>
        )}
        {config?.lastTestOk === false && (
          <span className="flex items-center gap-1 rounded-full bg-red-100 px-3 py-1 text-xs font-medium text-red-700">
            <XCircle className="h-3 w-3" /> Falló la última prueba
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-sky-700">
        Cuenta desde la que el sistema envía los reportes. La contraseña se guarda cifrada y no vuelve a
        salir del servidor.
      </p>

      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <Label className="text-sky-800 text-sm font-medium">Servidor SMTP</Label>
            <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="mail.tudominio.com"
              className={`mt-1 bg-white/60 ${servidorEsUnCorreo ? "border-red-400 focus-visible:ring-red-300" : "border-sky-200"}`} />
            {servidorEsUnCorreo ? (
              <p className="mt-1 text-xs text-red-600">
                Eso es una dirección de correo, no un servidor. Aquí va lo que tu proveedor llame
                “Outgoing Server”.{" "}
                <button type="button" onClick={() => setHost(dominioDelCorreo)}
                  className="font-semibold underline underline-offset-2">
                  Usar {dominioDelCorreo}
                </button>
              </p>
            ) : (
              <p className="mt-1 text-xs text-gray-400">
                El que diga tu proveedor como “Outgoing Server”. Sin https:// ni barras.
              </p>
            )}
          </div>
          <div>
            <Label className="text-sky-800 text-sm font-medium">Tipo de conexión</Label>
            {/*
              Antes eran dos campos sueltos —puerto y casilla de cifrado— y se
              podían contradecir. El 465 habla cifrado desde el primer byte y
              el 587 empieza en claro; cruzarlos deja el envío colgado
              esperando un saludo que nunca llega, y eso tuvo el correo de la
              finca sin salir. Ahora se eligen juntos, que es como van.
            */}
            <select
              value={port === 465 || port === 587 ? String(port) : "otro"}
              onChange={(e) => {
                // 2525 es el alternativo más común, y sobre todo NO es 465
                // ni 587: así aparecen los dos campos sueltos de abajo.
                if (e.target.value === "otro") { setPort(2525); setSecure(false); return; }
                const p = Number(e.target.value);
                setPort(p);
                setSecure(p === 465);
              }}
              className="mt-1 w-full rounded-md border border-sky-200 bg-white/60 px-3 py-2 text-sm">
              <option value="465">Puerto 465 · SSL/TLS (lo normal)</option>
              <option value="587">Puerto 587 · STARTTLS</option>
              <option value="otro">Otro puerto…</option>
            </select>
          </div>
        </div>

        {port !== 465 && port !== 587 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-sky-800 text-sm font-medium">Puerto</Label>
              <Input type="number" value={port} onChange={(e) => setPort(Number(e.target.value))}
                className="mt-1 bg-white/60 border-sky-200" />
            </div>
            <label className="flex items-end gap-2 pb-2 text-sm text-sky-800">
              <input type="checkbox" checked={secure} onChange={(e) => setSecure(e.target.checked)}
                className="h-4 w-4 rounded border-sky-300" />
              Conexión cifrada directa (SSL/TLS)
            </label>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label className="text-sky-800 text-sm font-medium">Usuario</Label>
            <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="cuenta@dominio.com"
              className="mt-1 bg-white/60 border-sky-200" />
          </div>
          <div>
            <Label className="text-sky-800 text-sm font-medium">Contraseña</Label>
            <div className="relative mt-1">
              <Input type={showPassword ? "text" : "password"} value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={config?.hasPassword ? "•••••••• (guardada)" : "Contraseña de la cuenta"}
                className="bg-white/60 border-sky-200 pr-10" />
              <button type="button" onClick={() => setShowPassword(!showPassword)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-sky-500 hover:text-sky-700">
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label className="text-sky-800 text-sm font-medium">Nombre del remitente</Label>
            <Input value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Agra Tec-Ti"
              className="mt-1 bg-white/60 border-sky-200" />
          </div>
          <div>
            <Label className="text-sky-800 text-sm font-medium">Correo remitente</Label>
            <Input value={fromEmail} onChange={(e) => setFromEmail(e.target.value)} placeholder="reportes@agra-tecti.com"
              className="mt-1 bg-white/60 border-sky-200" />
          </div>
        </div>

        <div>
          <Label className="text-sky-800 text-sm font-medium">Destinatarios predeterminados</Label>
          <Input value={recipients} onChange={(e) => setRecipients(e.target.value)}
            placeholder="gerencia@empresa.com, agronomo@empresa.com"
            className="mt-1 bg-white/60 border-sky-200" />
          <p className="mt-1 text-xs text-gray-400">
            A quién se manda el reporte cuando no se escribe otro correo. Sepáralos con coma.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button onClick={handleSave} disabled={saveConfig.isPending}
            className="bg-sky-600 hover:bg-sky-700 text-white">
            <Save className="h-4 w-4 mr-1" />
            {saveConfig.isPending ? "Guardando..." : "Guardar configuración"}
          </Button>
          <Button onClick={() => testMutation.mutate({ sendTo: testTo.trim() || undefined })}
            disabled={testMutation.isPending || !config}
            variant="outline" className="border-sky-300 text-sky-700 hover:bg-sky-50">
            <AtSign className="h-4 w-4 mr-1" />
            {testMutation.isPending ? "Probando..." : "Probar conexión"}
          </Button>
          <Input value={testTo} onChange={(e) => setTestTo(e.target.value)}
            placeholder="correo para la prueba (opcional)"
            className="flex-1 min-w-[200px] bg-white/60 border-sky-200" />
        </div>

        {config?.lastTestError && (
          <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
            Último error: {config.lastTestError}
          </p>
        )}
      </div>

      {historial && historial.length > 0 && (
        <div className="mt-4">
          <Label className="text-sky-800 font-medium">Últimos envíos</Label>
          <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-sky-200 bg-white/60">
            {historial.map((m: any) => (
              <div key={m.id} className="flex items-start gap-2 border-b border-sky-100 px-3 py-2 text-xs last:border-0">
                {m.ok ? <CheckCircle className="mt-0.5 h-3 w-3 flex-shrink-0 text-green-600" />
                      : <XCircle className="mt-0.5 h-3 w-3 flex-shrink-0 text-red-600" />}
                <div className="flex-1">
                  <p className="text-gray-700">{m.subject}</p>
                  <p className="text-gray-400">
                    {m.recipients} · {new Date(m.createdAt).toLocaleString("es-MX", { timeZone: "America/Mexico_City", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </p>
                  {m.error && <p className="text-red-500">{m.error}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}

const DIAS_SEMANA = [
  { valor: 1, nombre: "Lunes" },
  { valor: 2, nombre: "Martes" },
  { valor: 3, nombre: "Miércoles" },
  { valor: 4, nombre: "Jueves" },
  { valor: 5, nombre: "Viernes" },
  { valor: 6, nombre: "Sábado" },
  { valor: 7, nombre: "Domingo" },
];

/**
 * Reporte semanal automático.
 *
 * Va aparte de la tarjeta del SMTP a propósito: aquella dice CÓMO se manda el
 * correo, y esta dice QUÉ sale solo y a quién. Encenderlo le manda correo a
 * toda la plantilla, así que el botón de "mandar ahora" pide confirmación y
 * hay una prueba a una sola dirección al lado.
 */
function WeeklyReportSection() {
  const { data: config, refetch } = trpc.smtp.getWeekly.useQuery(undefined, { retry: false });

  const [activo, setActivo] = useState(false);
  const [dia, setDia] = useState(1);
  const [hora, setHora] = useState(7);
  const [aTodos, setATodos] = useState(true);
  const [conCosecha, setConCosecha] = useState(true);
  const [telegram, setTelegram] = useState(false);
  const [pruebaA, setPruebaA] = useState("");

  useEffect(() => {
    if (!config) return;
    setActivo(!!config.activo);
    setDia(config.dia ?? 1);
    setHora(config.hora ?? 7);
    setATodos(config.aTodos !== false);
    setConCosecha(config.conCosecha !== false);
    setTelegram(!!config.telegram);
  }, [config]);

  const guardar = trpc.smtp.saveWeekly.useMutation({
    onSuccess: () => {
      toast.success("Programación del reporte semanal guardada");
      refetch();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const enviar = trpc.smtp.sendWeeklyNow.useMutation({
    onSuccess: (r: any) => {
      if (r.enviado) {
        toast.success(`Reporte enviado a ${r.destinatarios} destinatario(s)`);
      } else {
        toast.error(r.motivo || "No se pudo enviar el reporte");
      }
      refetch();
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (config === null) {
    return (
      <GlassCard className="p-4 md:p-6 border-2 border-slate-200 bg-slate-50/40">
        <div className="flex items-center gap-2 text-slate-600">
          <Clock className="h-5 w-5" />
          <p className="text-sm">
            Configura primero la cuenta de correo aquí arriba y esta sección se activa sola.
          </p>
        </div>
      </GlassCard>
    );
  }

  const enviarDeVerdad = () => {
    const cuantos = config?.cuantosDestinatarios ?? 0;
    const destino = config?.telegram
      ? `${cuantos} destinatario(s) y al grupo de Telegram`
      : `${cuantos} destinatario(s)`;
    if (!window.confirm(`Esto le manda el reporte de la semana pasada a ${destino} ahora mismo. ¿Lo mando?`)) {
      return;
    }
    enviar.mutate({});
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-emerald-200 bg-emerald-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Clock className="h-6 w-6 text-emerald-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-emerald-900">Reporte semanal automático</h2>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-medium ${activo ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>
          {activo ? "Encendido" : "Apagado"}
        </span>
      </div>

      <p className="mb-4 text-sm text-emerald-800">
        Cada semana el sistema manda el reporte de <strong>actividades de campo</strong> de la semana que acaba
        de cerrar (lunes a domingo). Si esa semana hubo cajas, manda además un segundo correo con el{" "}
        <strong>reporte de cosecha</strong>. Los destinatarios van en copia oculta: nadie ve el correo de los demás.
      </p>

      <div className="space-y-3">
        <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-white/60 p-3 text-sm text-emerald-900">
          <input type="checkbox" checked={activo} onChange={(e) => setActivo(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-emerald-300" />
          <span>
            <strong>Mandar el reporte solo cada semana</strong>
            <span className="block text-xs text-emerald-700">
              Mientras esté apagado no sale ningún correo automático; el botón de abajo sigue funcionando.
            </span>
          </span>
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label className="text-emerald-800 text-sm font-medium">Día</Label>
            <select value={dia} onChange={(e) => setDia(Number(e.target.value))}
              className="mt-1 w-full rounded-md border border-emerald-200 bg-white/60 px-3 py-2 text-sm">
              {DIAS_SEMANA.map((d) => <option key={d.valor} value={d.valor}>{d.nombre}</option>)}
            </select>
          </div>
          <div>
            <Label className="text-emerald-800 text-sm font-medium">Hora (hora de México)</Label>
            <select value={hora} onChange={(e) => setHora(Number(e.target.value))}
              className="mt-1 w-full rounded-md border border-emerald-200 bg-white/60 px-3 py-2 text-sm">
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>
              ))}
            </select>
          </div>
        </div>

        <label className="flex items-start gap-2 text-sm text-emerald-900">
          <input type="checkbox" checked={aTodos} onChange={(e) => setATodos(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-emerald-300" />
          <span>
            Mandarlo a <strong>todas las cuentas activas</strong> del sistema
            <span className="block text-xs text-emerald-700">
              Desmárcalo para que solo llegue a los destinatarios predeterminados de la tarjeta de arriba.
              Las cuentas desactivadas nunca lo reciben.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm text-emerald-900">
          <input type="checkbox" checked={conCosecha} onChange={(e) => setConCosecha(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-emerald-300" />
          <span>
            Incluir el correo de <strong>cosecha</strong> cuando la semana tuvo cajas
            <span className="block text-xs text-emerald-700">
              Fuera de temporada no se manda nada: no hay correos en cero.
            </span>
          </span>
        </label>

        <label className={`flex items-start gap-2 text-sm ${config?.telegramDisponible ? "text-emerald-900" : "text-gray-400"}`}>
          <input type="checkbox" checked={telegram} disabled={!config?.telegramDisponible}
            onChange={(e) => setTelegram(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-emerald-300 disabled:opacity-50" />
          <span>
            Publicarlo también en el <strong>grupo de Telegram de cosecha</strong>
            <span className="block text-xs text-emerald-700">
              {config?.telegramDisponible
                ? "Solo el de actividades, en el mismo grupo que ya recibe el resumen diario de cosecha. Ese resumen diario sigue igual."
                : "Primero configura el bot y el chat del resumen de cosecha en la tarjeta de Telegram."}
            </span>
          </span>
        </label>

        <div className="rounded-lg border border-emerald-200 bg-white/60 px-3 py-2 text-xs text-emerald-800">
          Ahora mismo le llegaría a <strong>{config?.cuantosDestinatarios ?? 0}</strong> destinatario(s).
          {config?.proximo && <> Próximo envío: <strong>{config.proximo}</strong>.</>}
          {config?.ultimaSemana && <> Última semana enviada: <strong>{config.ultimaSemana}</strong>.</>}
        </div>

        {config?.ultimoError && (
          <p className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
            El último envío automático falló: {config.ultimoError}
          </p>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          <Button onClick={() => guardar.mutate({ activo, dia, hora, aTodos, conCosecha, telegram })}
            disabled={guardar.isPending}
            className="bg-emerald-600 hover:bg-emerald-700 text-white">
            <Save className="h-4 w-4 mr-1" />
            {guardar.isPending ? "Guardando..." : "Guardar programación"}
          </Button>

          <Button onClick={() => {
              if (!pruebaA.trim().includes("@")) {
                toast.error("Escribe el correo al que quieres la prueba");
                return;
              }
              enviar.mutate({ soloA: pruebaA.trim() });
            }}
            disabled={enviar.isPending}
            variant="outline" className="border-emerald-300 text-emerald-700 hover:bg-emerald-50">
            <AtSign className="h-4 w-4 mr-1" />
            {enviar.isPending ? "Enviando..." : "Mandarme una prueba"}
          </Button>
          <Input value={pruebaA} onChange={(e) => setPruebaA(e.target.value)}
            placeholder="correo para la prueba"
            className="flex-1 min-w-[200px] bg-white/60 border-emerald-200" />
        </div>

        <div className="pt-1">
          <Button onClick={enviarDeVerdad} disabled={enviar.isPending}
            variant="outline" className="border-amber-300 text-amber-700 hover:bg-amber-50">
            <Send className="h-4 w-4 mr-1" />
            Mandar el de esta semana a todos ahora
          </Button>
        </div>
      </div>
    </GlassCard>
  );
}

// Componente de Configuración de Telegram
function TelegramSection() {
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [showToken, setShowToken] = useState(false);

  const { data: telegramConfig, refetch } = trpc.telegram.getConfig.useQuery(undefined, {
    retry: false,
  });

  const saveTelegramConfig = trpc.telegram.saveConfig.useMutation({
    onSuccess: () => {
      toast.success("Configuración de Telegram guardada correctamente");
      refetch();
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  const testTelegram = trpc.telegram.test.useMutation({
    onSuccess: (data: any) => {
      if (data.success) {
        toast.success("Mensaje de prueba enviado correctamente. Revisa tu chat de Telegram.");
      } else {
        toast.error(`Error: ${data.error}`);
      }
    },
    onError: (error: any) => {
      toast.error(error.message);
    },
  });

  useEffect(() => {
    if (telegramConfig) {
      setBotToken(telegramConfig.botToken || "");
      setChatId(telegramConfig.chatId || "");
    }
  }, [telegramConfig]);

  const handleSave = () => {
    if (!botToken.trim() || !chatId.trim()) {
      toast.error("Por favor completa ambos campos");
      return;
    }
    saveTelegramConfig.mutate({ botToken: botToken.trim(), chatId: chatId.trim() });
  };

  const handleTest = () => {
    if (!botToken.trim() || !chatId.trim()) {
      toast.error("Por favor completa ambos campos antes de probar");
      return;
    }
    testTelegram.mutate({ botToken: botToken.trim(), chatId: chatId.trim() });
  };

  const isConfigured = !!(telegramConfig?.botToken && telegramConfig?.chatId);

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-purple-200 bg-purple-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageCircle className="h-6 w-6 text-purple-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-purple-900">Notificaciones Telegram</h2>
        </div>
        {isConfigured && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Configurado
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-purple-700">
        Recibe notificaciones en un grupo o chat de Telegram después de cada sincronización con detalles de errores detectados: códigos duplicados, peso mayor a 15 kg, parcelas sin polígono, etc.
      </p>

      {/* Instrucciones */}
      <div className="mb-4 rounded-lg bg-purple-100/60 p-4 text-sm text-purple-800">
        <p className="font-semibold mb-2">Cómo configurar:</p>
        <ol className="list-decimal list-inside space-y-1">
          <li>Busca <strong>@BotFather</strong> en Telegram y crea un bot con <code className="bg-purple-200 px-1 rounded">/newbot</code></li>
          <li>Copia el <strong>Token</strong> que te da BotFather</li>
          <li>Agrega el bot a tu grupo de Telegram</li>
          <li>Obtén el <strong>Chat ID</strong> del grupo (busca <strong>@getmyid_bot</strong> en Telegram)</li>
          <li>Pega ambos valores aquí y haz clic en "Probar Conexión"</li>
        </ol>
      </div>

      <div className="space-y-4">
        {/* Bot Token */}
        <div>
          <Label htmlFor="telegramToken" className="text-purple-800">Token del Bot</Label>
          <div className="relative">
            <Input
              id="telegramToken"
              type={showToken ? "text" : "password"}
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder="123456789:ABCdefGHIjklMNOpqrsTUVwxyz"
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setShowToken(!showToken)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Chat ID */}
        <div>
          <Label htmlFor="telegramChatId" className="text-purple-800">Chat ID del Grupo</Label>
          <Input
            id="telegramChatId"
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
            placeholder="-1001234567890"
          />
          <p className="mt-1 text-xs text-purple-600">
            Para grupos, el Chat ID suele empezar con <code className="bg-purple-100 px-1 rounded">-100</code>
          </p>
        </div>

        {/* Botones */}
        <div className="flex gap-3">
          <Button
            onClick={handleSave}
            disabled={saveTelegramConfig.isPending}
            className="flex-1 bg-purple-600 hover:bg-purple-700"
          >
            <Save className="mr-2 h-4 w-4" />
            {saveTelegramConfig.isPending ? "Guardando..." : "Guardar"}
          </Button>
          <Button
            onClick={handleTest}
            disabled={testTelegram.isPending || !botToken.trim() || !chatId.trim()}
            variant="outline"
            className="flex-1 border-purple-300 text-purple-700 hover:bg-purple-100"
          >
            <Send className="mr-2 h-4 w-4" />
            {testTelegram.isPending ? "Enviando..." : "Probar Conexión"}
          </Button>
        </div>

        {/* Info de notificaciones */}
        <div className="rounded-lg bg-white/60 p-4 text-sm">
          <p className="font-semibold text-purple-900 mb-2">Las notificaciones incluyen:</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center gap-2 text-gray-700">
              <span className="text-red-500">🔴</span> Códigos de caja duplicados
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span className="text-yellow-500">🟡</span> Cajas con peso mayor a 15 kg
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span className="text-orange-500">🟠</span> Parcelas sin polígono definido
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span className="text-blue-500">📊</span> Resumen de sincronización
            </div>
          </div>
        </div>
      </div>
    </GlassCard>
  );
}


// ============ SECCIÓN RESUMEN COSECHA TELEGRAM ============
function HarvestTelegramSection() {
  const [chatId, setChatId] = useState("");
  const [hour, setHour] = useState(7);
  const [minute, setMinute] = useState(0);
  const [enabled, setEnabled] = useState(false);

  const { data: harvestConfig, refetch } = trpc.telegram.getHarvestConfig.useQuery(undefined, { retry: false });
  const { data: telegramConfig } = trpc.telegram.getConfig.useQuery(undefined, { retry: false });

  const saveConfig = trpc.telegram.saveHarvestConfig.useMutation({
    onSuccess: () => {
      toast.success("Configuración de resumen de cosecha guardada");
      refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const testHarvest = trpc.telegram.testHarvest.useMutation({
    onSuccess: (data: any) => {
      if (data.success) {
        toast.success("Mensaje de prueba enviado. Revisa tu chat de Telegram.");
      } else {
        toast.error(`Error: ${data.error}`);
      }
    },
    onError: (error: any) => toast.error(error.message),
  });

  useEffect(() => {
    if (harvestConfig) {
      setChatId(harvestConfig.chatId || "");
      setHour(harvestConfig.hour ?? 7);
      setMinute(harvestConfig.minute ?? 0);
      setEnabled(harvestConfig.enabled ?? false);
    }
  }, [harvestConfig]);

  const handleSave = () => {
    if (!chatId.trim()) {
      toast.error("Por favor ingresa el Chat ID");
      return;
    }
    saveConfig.mutate({ chatId: chatId.trim(), hour, minute, enabled });
  };

  const handleTest = () => {
    if (!telegramConfig?.botToken) {
      toast.error("Primero configura el Token del Bot en la sección de Telegram arriba");
      return;
    }
    if (!chatId.trim()) {
      toast.error("Por favor ingresa el Chat ID antes de probar");
      return;
    }
    testHarvest.mutate({ botToken: telegramConfig.botToken, chatId: chatId.trim() });
  };

  const botConfigured = !!telegramConfig?.botToken;

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-amber-200 bg-amber-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Wheat className="h-6 w-6 text-amber-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-amber-900">Resumen Diario de Cosecha</h2>
        </div>
        {enabled && chatId && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Activo
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-amber-700">
        Envía automáticamente un resumen de la cosecha del día anterior a un chat de Telegram independiente.
        Incluye total de cajas, kilos por calidad y desglose por parcela. <strong>No se envía al arrancar el servidor.</strong>
      </p>

      {!botConfigured && (
        <div className="mb-4 rounded-lg bg-amber-100/80 p-3 text-sm text-amber-800 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
          Primero configura el Token del Bot en la sección "Notificaciones Telegram" de arriba. Este resumen usa el mismo bot.
        </div>
      )}

      <div className="space-y-4">
        {/* Habilitado */}
        <div className="flex items-center gap-3">
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-amber-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500"></div>
          </label>
          <span className="text-sm font-medium text-amber-800">
            {enabled ? "Envío automático activado" : "Envío automático desactivado"}
          </span>
        </div>

        {/* Chat ID */}
        <div>
          <Label htmlFor="harvestChatId" className="text-amber-800">Chat ID para Resumen de Cosecha</Label>
          <Input
            id="harvestChatId"
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
            placeholder="-1001234567890"
          />
          <p className="mt-1 text-xs text-amber-600">
            Puede ser diferente al Chat ID de sincronización. Ideal para un grupo de usuarios finales.
          </p>
        </div>

        {/* Hora y Minuto */}
        <div>
          <Label className="text-amber-800">Hora de envío (hora de México)</Label>
          <div className="flex items-center gap-2 mt-1">
            <div className="flex items-center gap-1">
              <Clock className="h-4 w-4 text-amber-500" />
              <select
                value={hour}
                onChange={(e) => setHour(Number(e.target.value))}
                className="px-3 py-2 border border-amber-200 rounded-lg bg-white text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                {Array.from({ length: 24 }, (_, i) => (
                  <option key={i} value={i}>{String(i).padStart(2, '0')}</option>
                ))}
              </select>
              <span className="text-amber-700 font-bold">:</span>
              <select
                value={minute}
                onChange={(e) => setMinute(Number(e.target.value))}
                className="px-3 py-2 border border-amber-200 rounded-lg bg-white text-sm focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                {Array.from({ length: 60 }, (_, i) => (
                  <option key={i} value={i}>{String(i).padStart(2, '0')}</option>
                ))}
              </select>
            </div>
            <span className="text-xs text-amber-600">hrs</span>
          </div>
          <p className="mt-1 text-xs text-amber-600">
            El resumen del día anterior se enviará a esta hora todos los días.
          </p>
        </div>

        {/* Botones */}
        <div className="flex gap-3">
          <Button
            onClick={handleSave}
            disabled={saveConfig.isPending}
            className="flex-1 bg-amber-600 hover:bg-amber-700"
          >
            <Save className="mr-2 h-4 w-4" />
            {saveConfig.isPending ? "Guardando..." : "Guardar"}
          </Button>
          <Button
            onClick={handleTest}
            disabled={testHarvest.isPending || !chatId.trim() || !botConfigured}
            variant="outline"
            className="flex-1 border-amber-300 text-amber-700 hover:bg-amber-100"
          >
            <Send className="mr-2 h-4 w-4" />
            {testHarvest.isPending ? "Enviando..." : "Probar Envío"}
          </Button>
        </div>

        {/* Info del mensaje */}
        <div className="rounded-lg bg-white/60 p-4 text-sm">
          <p className="font-semibold text-amber-900 mb-2">El resumen incluye:</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center gap-2 text-gray-700">
              <span>📦</span> Total de cajas del día
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>⚖️</span> Kilos totales cosechados
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>🟢</span> 1ra Calidad (kg y %)
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>🟡</span> 2da Calidad (kg y %)
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>🔴</span> Desperdicio (kg y %)
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>🗺️</span> Desglose por parcela
            </div>
          </div>
        </div>
      </div>
    </GlassCard>
  );
}

// ============ SECCIÓN NOTAS DE CAMPO TELEGRAM ============
function FieldNotesTelegramSection() {
  const [chatId, setChatId] = useState("");
  const [enabled, setEnabled] = useState(false);

  const { data: fieldNotesConfig, refetch } = trpc.telegram.getFieldNotesConfig.useQuery(undefined, { retry: false });
  const { data: telegramConfig } = trpc.telegram.getConfig.useQuery(undefined, { retry: false });

  const saveConfig = trpc.telegram.saveFieldNotesConfig.useMutation({
    onSuccess: () => {
      toast.success("Configuraci\u00f3n de notas de campo guardada");
      refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const testFieldNotes = trpc.telegram.testFieldNotes.useMutation({
    onSuccess: (data: any) => {
      if (data.success) {
        toast.success("Mensaje de prueba enviado. Revisa tu grupo de Telegram.");
      } else {
        toast.error(`Error: ${data.error}`);
      }
    },
    onError: (error: any) => toast.error(error.message),
  });

  useEffect(() => {
    if (fieldNotesConfig) {
      setChatId(fieldNotesConfig.chatId || "");
      setEnabled(fieldNotesConfig.enabled || false);
    }
  }, [fieldNotesConfig]);

  const handleSave = () => {
    if (!chatId.trim()) {
      toast.error("Ingresa el Chat ID del grupo");
      return;
    }
    saveConfig.mutate({ chatId: chatId.trim(), enabled });
  };

  const handleTest = () => {
    if (!telegramConfig?.botToken) {
      toast.error("Primero configura el Token del Bot en la secci\u00f3n de Telegram arriba");
      return;
    }
    if (!chatId.trim()) {
      toast.error("Ingresa el Chat ID antes de probar");
      return;
    }
    testFieldNotes.mutate({ botToken: telegramConfig.botToken, chatId: chatId.trim() });
  };

  const botConfigured = !!telegramConfig?.botToken;

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-green-200 bg-green-50/30">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-6 w-6 text-green-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-green-900">Grupo de Notas de Campo</h2>
        </div>
        {enabled && chatId && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Activo
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-green-700">
        Env\u00eda notificaciones al grupo de Telegram cuando se crean nuevas notas de campo
        o cuando cambia el estado de una nota existente. Incluye fotos, ubicaci\u00f3n y detalles del reporte.
      </p>

      {!botConfigured && (
        <div className="mb-4 rounded-lg bg-green-100/80 p-3 text-sm text-green-800 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
          Primero configura el Token del Bot en la secci\u00f3n "Notificaciones Telegram" de arriba.
        </div>
      )}

      <div className="space-y-4">
        {/* Habilitado */}
        <div className="flex items-center gap-3">
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-green-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-500"></div>
          </label>
          <span className="text-sm font-medium text-green-800">
            {enabled ? "Notificaciones activadas" : "Notificaciones desactivadas"}
          </span>
        </div>

        {/* Chat ID */}
        <div>
          <Label htmlFor="fieldNotesChatId" className="text-green-800">Chat ID del Grupo</Label>
          <Input
            id="fieldNotesChatId"
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
            placeholder="-1001234567890"
          />
          <p className="mt-1 text-xs text-green-600">
            Agrega el bot al grupo, luego usa @userinfobot para obtener el Chat ID del grupo.
            Los IDs de grupo empiezan con -100.
          </p>
        </div>

        {/* Botones */}
        <div className="flex gap-3">
          <Button
            onClick={handleSave}
            disabled={saveConfig.isPending}
            className="flex-1 bg-green-600 hover:bg-green-700"
          >
            <Save className="mr-2 h-4 w-4" />
            {saveConfig.isPending ? "Guardando..." : "Guardar"}
          </Button>
          <Button
            onClick={handleTest}
            disabled={testFieldNotes.isPending || !chatId.trim() || !botConfigured}
            variant="outline"
            className="flex-1 border-green-300 text-green-700 hover:bg-green-100"
          >
            <Send className="mr-2 h-4 w-4" />
            {testFieldNotes.isPending ? "Enviando..." : "Probar Env\u00edo"}
          </Button>
        </div>

        {/* Info */}
        <div className="rounded-lg bg-white/60 p-4 text-sm">
          <p className="font-semibold text-green-900 mb-2">El grupo recibir\u00e1:</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center gap-2 text-gray-700">
              <span>\ud83c\udd95</span> Nuevas notas de campo
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>\ud83d\udcf8</span> Fotos del reporte
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>\ud83d\udd14</span> Cambios de estado
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>\u2705</span> Fotos de resoluci\u00f3n
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>\ud83d\udccd</span> Ubicaci\u00f3n GPS
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <span>\ud83d\udccb</span> Folio y detalles
            </div>
          </div>
        </div>
      </div>
    </GlassCard>
  );
}

// ============ SECCIÓN WebODM ============
function WebODMSection() {
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [mappingParcelId, setMappingParcelId] = useState<number | null>(null);
  const [mappingProjectId, setMappingProjectId] = useState<string>("");

  const utils = trpc.useUtils();

  // Cargar configuración existente
  const { data: config, isLoading: configLoading } = trpc.webodm.getConfig.useQuery();

  // Cargar parcelas y proyectos ODM
  const { data: parcels } = trpc.parcels.list.useQuery();
  const { data: odmProjects, refetch: refetchProjects } = trpc.webodm.getProjects.useQuery(undefined, {
    enabled: !!config?.serverUrl,
    staleTime: 5 * 60 * 1000,
  });
  const { data: odmMappings } = trpc.webodm.getMappings.useQuery();

  // Mutations
  const saveConfigMutation = trpc.webodm.saveConfig.useMutation({
    onSuccess: () => {
      toast.success("Configuración de WebODM guardada");
      utils.webodm.getConfig.invalidate();
      refetchProjects();
    },
    onError: (err) => toast.error(err.message),
  });

  const testMutation = trpc.webodm.testConnection.useMutation({
    onSuccess: (result) => {
      setTestResult(result);
      if (result.success) {
        toast.success(result.message);
        refetchProjects();
      } else {
        toast.error(result.message);
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const saveMappingMutation = trpc.webodm.saveMapping.useMutation({
    onSuccess: () => {
      toast.success("Parcela vinculada exitosamente");
      utils.webodm.getMappings.invalidate();
      setMappingParcelId(null);
      setMappingProjectId("");
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMappingMutation = trpc.webodm.deleteMapping.useMutation({
    onSuccess: () => {
      toast.success("Vínculo eliminado");
      utils.webodm.getMappings.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  // Cargar datos existentes
  useEffect(() => {
    if (config) {
      setServerUrl(config.serverUrl || "");
      setUsername(config.username || "");
    }
  }, [config]);

  const handleSaveConfig = () => {
    if (!serverUrl || !username || !password) {
      toast.error("Completa todos los campos");
      return;
    }
    saveConfigMutation.mutate({ serverUrl, username, password });
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-teal-200 bg-teal-50/30" hover={false}>
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Plane className="h-6 w-6 text-teal-600" />
          <h2 className="text-lg md:text-2xl font-semibold text-teal-900">WebODM</h2>
        </div>
        {config?.hasToken && (
          <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-1 rounded-full">
            <CheckCircle className="h-3 w-3" /> Conectado
          </span>
        )}
      </div>

      <p className="text-sm text-teal-700 mb-4">
        Conecta tu instancia de WebODM para visualizar ortomosaicos, modelos de superficie y análisis de vegetación directamente en el sistema.
      </p>

      {/* Configuración de conexión */}
      <div className="space-y-3 mb-6">
        <div>
          <Label className="text-teal-800 text-sm font-medium">URL del Servidor</Label>
          <Input
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="https://odm.tudominio.com"
            className="mt-1 bg-white/60 border-teal-200"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label className="text-teal-800 text-sm font-medium">Usuario</Label>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              className="mt-1 bg-white/60 border-teal-200"
            />
          </div>
          <div>
            <Label className="text-teal-800 text-sm font-medium">Contraseña</Label>
            <div className="relative mt-1">
              <Input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={config?.hasPassword ? "••••••••" : "Contraseña"}
                className="bg-white/60 border-teal-200 pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-teal-500 hover:text-teal-700"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={handleSaveConfig}
            disabled={saveConfigMutation.isPending}
            className="bg-teal-600 hover:bg-teal-700 text-white"
          >
            <Save className="h-4 w-4 mr-1" />
            {saveConfigMutation.isPending ? "Guardando..." : "Guardar Configuración"}
          </Button>
          <Button
            onClick={() => testMutation.mutate()}
            disabled={testMutation.isPending || !config?.serverUrl}
            variant="outline"
            className="border-teal-300 text-teal-700 hover:bg-teal-50"
          >
            <RefreshCw className={`h-4 w-4 mr-1 ${testMutation.isPending ? "animate-spin" : ""}`} />
            {testMutation.isPending ? "Probando..." : "Probar Conexión"}
          </Button>
        </div>

        {testResult && (
          <div className={`rounded-lg p-3 text-sm flex items-center gap-2 ${
            testResult.success ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"
          }`}>
            {testResult.success ? <CheckCircle className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
            {testResult.message}
          </div>
        )}
      </div>

      {/* Vinculación Parcela <-> Proyecto ODM */}
      {config?.serverUrl && (
        <div className="border-t border-teal-200/50 pt-4">
          <h3 className="text-base font-semibold text-teal-800 mb-3 flex items-center gap-2">
            <Link2 className="h-5 w-5" />
            Vincular Parcelas con Proyectos ODM
          </h3>

          {/* Mappings existentes */}
          {odmMappings && odmMappings.length > 0 && (
            <div className="space-y-2 mb-4">
              {odmMappings.map((m: any) => {
                const parcel = parcels?.find((p: any) => p.id === m.parcelId);
                const project = odmProjects?.find((p: any) => p.id === m.odmProjectId);
                return (
                  <div key={m.id} className="flex items-center justify-between bg-white/50 rounded-xl p-3 border border-teal-100">
                    <div className="flex items-center gap-3 min-w-0">
                      <MapPin className="h-4 w-4 text-teal-500 flex-shrink-0" />
                      <div className="min-w-0">
                        <span className="font-medium text-teal-900 text-sm">{parcel?.name || parcel?.code || `Parcela #${m.parcelId}`}</span>
                        <span className="text-teal-400 mx-2">→</span>
                        <span className="text-teal-700 text-sm">{project?.name || m.odmProjectName || `Proyecto #${m.odmProjectId}`}</span>
                      </div>
                    </div>
                    <button
                      onClick={() => deleteMappingMutation.mutate({ parcelId: m.parcelId })}
                      className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all flex-shrink-0"
                      title="Desvincular"
                    >
                      <Unlink className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Formulario para nuevo vínculo */}
          <div className="flex flex-col sm:flex-row gap-2">
            <select
              value={mappingParcelId || ""}
              onChange={(e) => setMappingParcelId(e.target.value ? parseInt(e.target.value) : null)}
              className="flex-1 px-3 py-2 bg-white/60 border border-teal-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
            >
              <option value="">Seleccionar parcela...</option>
              {parcels?.filter((p: any) => !odmMappings?.some((m: any) => m.parcelId === p.id)).map((p: any) => (
                <option key={p.id} value={p.id}>{p.name || p.code}</option>
              ))}
            </select>
            <select
              value={mappingProjectId}
              onChange={(e) => setMappingProjectId(e.target.value)}
              className="flex-1 px-3 py-2 bg-white/60 border border-teal-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
            >
              <option value="">Seleccionar proyecto ODM...</option>
              {odmProjects?.map((p: any) => (
                <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
              ))}
            </select>
            <Button
              onClick={() => {
                if (!mappingParcelId || !mappingProjectId) {
                  toast.error("Selecciona parcela y proyecto");
                  return;
                }
                const project = odmProjects?.find((p: any) => p.id === parseInt(mappingProjectId));
                saveMappingMutation.mutate({
                  parcelId: mappingParcelId,
                  odmProjectId: parseInt(mappingProjectId),
                  odmProjectName: project?.name,
                });
              }}
              disabled={!mappingParcelId || !mappingProjectId || saveMappingMutation.isPending}
              className="bg-teal-600 hover:bg-teal-700 text-white whitespace-nowrap"
            >
              <Link2 className="h-4 w-4 mr-1" />
              Vincular
            </Button>
          </div>

          {(!odmProjects || odmProjects.length === 0) && config?.serverUrl && (
            <p className="text-xs text-teal-500 mt-2">
              No se encontraron proyectos. Verifica la conexión con WebODM o crea un proyecto primero.
            </p>
          )}
        </div>
      )}
    </GlassCard>
  );
}

// Componente de Copernicus CDSE - Telemetría Satelital
function CopernicusSection() {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);

  const { data: config, refetch } = trpc.copernicus.getConfig.useQuery(undefined, {
    retry: false,
    onError: () => {}, // Silenciar si no es admin
  });

  const saveConfig = trpc.copernicus.saveConfig.useMutation({
    onSuccess: () => {
      toast.success("Credenciales de Copernicus guardadas (secreto encriptado)");
      setClientSecret("");
      refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const testConnection = trpc.copernicus.testConnection.useMutation({
    onSuccess: (data: any) => toast.success(data.message),
    onError: (error: any) => toast.error("Error de conexión: " + error.message),
  });

  const syncParcels = trpc.copernicus.syncAllParcels.useMutation({
    onSuccess: (data: any) => {
      // "sin cambios" no es un fallo: significa que esa parcela no ha tenido
      // pasada nueva del satélite y por eso no se le descargó nada
      const partes = [`${data.updated} con captura nueva`];
      if (data.unchanged > 0) partes.push(`${data.unchanged} sin pasada nueva`);
      if (data.errors > 0) partes.push(`${data.errors} con error`);
      toast.success(`🛰️ Revisión completada: ${partes.join(" · ")}`);
    },
    onError: (error: any) => toast.error("Error en sync: " + error.message),
  });

  useEffect(() => {
    if (config) {
      setClientId(config.clientId || "");
    }
  }, [config]);

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-indigo-200 bg-indigo-50/20">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-100">
            <span className="text-lg">🛰️</span>
          </div>
          <h2 className="text-lg md:text-2xl font-semibold text-indigo-900">API Copernicus (CDSE)</h2>
        </div>
        {config?.hasSecret && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <CheckCircle className="h-3 w-3" />
            Configurado
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-indigo-700">
        Conecta con el ecosistema satelital de Copernicus para obtener datos NDVI e imágenes True Color de Sentinel-2 directamente en cada parcela.
      </p>

      <div className="rounded-lg bg-indigo-50 p-3 mb-4 text-sm text-indigo-800">
        <strong>📋 Cómo obtener credenciales:</strong>
        <ol className="list-decimal list-inside mt-1 space-y-0.5 text-xs text-indigo-700">
          <li>Regístrate en <a href="https://dataspace.copernicus.eu" target="_blank" rel="noopener noreferrer" className="underline font-medium hover:text-indigo-900">dataspace.copernicus.eu</a></li>
          <li>Ve a Dashboard → "Sentinel Hub" → "OAuth clients"</li>
          <li>Crea un nuevo OAuth client</li>
          <li>Copia el Client ID y Client Secret aquí</li>
        </ol>
      </div>

      <div className="space-y-4">
        <div>
          <Label htmlFor="copernicusClientId">Client ID</Label>
          <Input
            id="copernicusClientId"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="sh-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          />
        </div>

        <div>
          <Label htmlFor="copernicusClientSecret">Client Secret</Label>
          <div className="relative">
            <Input
              id="copernicusClientSecret"
              type={showSecret ? "text" : "password"}
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={config?.hasSecret ? "••••••••••• (ya configurado, ingresa nuevo para cambiar)" : "Tu client secret"}
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setShowSecret(!showSecret)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <p className="text-[10px] text-indigo-500 mt-1 flex items-center gap-1">
            🔒 El secreto se encripta con AES-256-GCM antes de almacenarse
          </p>
        </div>

        <div className="flex gap-2">
          <Button
            onClick={() => {
              if (!clientId || !clientSecret) {
                toast.error("Ingresa ambos campos");
                return;
              }
              saveConfig.mutate({ clientId, clientSecret });
            }}
            disabled={saveConfig.isPending || !clientId}
            className="flex-1 bg-indigo-600 hover:bg-indigo-700"
          >
            <Save className="mr-2 h-4 w-4" />
            {saveConfig.isPending ? "Encriptando y guardando..." : "Guardar Credenciales"}
          </Button>

          {config?.hasSecret && (
            <Button
              onClick={() => testConnection.mutate()}
              disabled={testConnection.isPending}
              variant="outline"
              className="border-indigo-300 text-indigo-700 hover:bg-indigo-100"
            >
              <Zap className="mr-1 h-4 w-4" />
              {testConnection.isPending ? "..." : "Probar"}
            </Button>
          )}
        </div>

        {/* Botón de sincronización satelital manual */}
        {config?.hasSecret && (
          <div className="border-t border-indigo-200 pt-3 mt-3">
            <div className="flex items-center justify-between mb-2">
              <div>
                <p className="text-sm font-medium text-indigo-800">📡 Sincronización Satelital</p>
                <p className="text-[10px] text-indigo-500">Descarga datos NDVI, NDRE y NDMI de todas las parcelas y los guarda en cache</p>
              </div>
            </div>
            <Button
              onClick={() => {
                toast.loading("🛰️ Sincronizando datos satelitales... esto puede tardar varios minutos", { id: "sat-sync" });
                syncParcels.mutate(undefined, {
                  onSettled: () => toast.dismiss("sat-sync"),
                });
              }}
              disabled={syncParcels.isPending}
              variant="outline"
              className="w-full border-indigo-300 text-indigo-700 hover:bg-indigo-100"
            >
              {syncParcels.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Sincronizando parcelas...
                </>
              ) : (
                <>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Sincronizar Datos Satelitales Ahora
                </>
              )}
            </Button>
          </div>
        )}
      </div>
    </GlassCard>
  );
}

// Componente de IA - Análisis Inteligente
function AIApiSection() {
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);

  const { data: config, refetch } = trpc.copernicus.getDeepSeekConfig.useQuery(undefined, {
    retry: false,
    onError: () => {},
  });

  const saveConfig = trpc.copernicus.saveDeepSeekConfig.useMutation({
    onSuccess: () => {
      toast.success("API Key de DeepSeek guardada (encriptada)");
      setApiKey("");
      refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-purple-200 bg-purple-50/20">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-purple-100">
            <span className="text-lg">🤖</span>
          </div>
          <h2 className="text-lg md:text-2xl font-semibold text-purple-900">API de Inteligencia Artificial</h2>
        </div>
        {config?.hasKey && (
          <span className="flex items-center gap-1 rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
            <CheckCircle className="h-3 w-3" />
            Configurado
          </span>
        )}
      </div>

      <p className="mb-4 text-sm text-purple-700">
        Conecta una API de IA para obtener análisis agronómicos automatizados basados en los indices espectrales de cada parcela.
      </p>
      {config?.modelo && (
        <p className="mb-4 -mt-2 text-xs text-purple-600">
          Modelo: <span className="font-mono font-medium">{config.modelo}</span>
          {config.respaldo && <> · si falla, respaldo con <span className="font-mono">{config.respaldo}</span></>}
        </p>
      )}

      <div className="rounded-lg bg-purple-50 p-3 mb-4 text-sm text-purple-800">
        <strong>📋 Cómo obtener la API Key:</strong>
        <ol className="list-decimal list-inside mt-1 space-y-0.5 text-xs text-purple-700">
          <li>Regístrate en un proveedor de IA compatible (ej. <a href="https://platform.deepseek.com" target="_blank" rel="noopener noreferrer" className="underline font-medium hover:text-purple-900">DeepSeek</a>)</li>
          <li>Ve a la sección de API Keys en el dashboard del proveedor</li>
          <li>Crea una nueva API Key</li>
          <li>Copia la clave aquí (empieza con sk-)</li>
        </ol>
      </div>

      <div className="space-y-4">
        <div>
          <Label htmlFor="deepseekApiKey">API Key</Label>
          <div className="relative">
            <Input
              id="deepseekApiKey"
              type={showKey ? "text" : "password"}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={config?.hasKey ? "••••••••••• (ya configurada, ingresa nueva para cambiar)" : "sk-xxxxxxxxxxxxxxxxxxxxxxxx"}
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <p className="text-[10px] text-purple-500 mt-1 flex items-center gap-1">
            🔒 La API Key se encripta con AES-256-GCM antes de almacenarse
          </p>
        </div>

        <Button
          onClick={() => {
            if (!apiKey) { toast.error("Ingresa la API Key"); return; }
            saveConfig.mutate({ apiKey });
          }}
          disabled={saveConfig.isPending || !apiKey}
          className="w-full bg-purple-600 hover:bg-purple-700"
        >
          <Save className="mr-2 h-4 w-4" />
          {saveConfig.isPending ? "Encriptando y guardando..." : "Guardar API Key"}
        </Button>
      </div>
    </GlassCard>
  );
}

// Componente de distribución del APK de la app móvil
// Sube versiones nuevas; la app las detecta al arrancar y ofrece actualizarse
function AppReleaseSection() {
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [versionCode, setVersionCode] = useState("");
  const [versionName, setVersionName] = useState("");
  const [releaseNotes, setReleaseNotes] = useState("");
  const [uploading, setUploading] = useState(false);

  const utils = trpc.useUtils();
  const { data: releases } = trpc.appReleases.list.useQuery(undefined, { retry: false });
  const deleteMutation = trpc.appReleases.delete.useMutation({
    onSuccess: () => { toast.success("Versión eliminada"); utils.appReleases.list.invalidate(); },
    onError: (e: any) => toast.error(e.message),
  });

  const handleUpload = async () => {
    if (!apkFile) { toast.error("Selecciona el archivo APK"); return; }
    const code = parseInt(versionCode, 10);
    if (!code || !versionName.trim()) { toast.error("Indica versionCode (número) y versionName (ej. 1.2.0)"); return; }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("apk", apkFile);
      formData.append("versionCode", String(code));
      formData.append("versionName", versionName.trim());
      if (releaseNotes.trim()) formData.append("notes", releaseNotes.trim());

      const res = await fetch("/api/admin/app-release", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);

      toast.success(`APK v${versionName} publicado — los teléfonos lo detectarán al abrir la app`);
      setApkFile(null);
      setVersionCode("");
      setVersionName("");
      setReleaseNotes("");
      utils.appReleases.list.invalidate();
    } catch (e: any) {
      toast.error("Error al subir: " + e.message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <GlassCard className="p-4 md:p-6 border-2 border-emerald-200 bg-emerald-50/20">
      <div className="mb-4 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100">
          <span className="text-lg">📱</span>
        </div>
        <div>
          <h2 className="text-lg md:text-2xl font-semibold text-emerald-900">App Móvil (APK)</h2>
          <p className="text-xs text-emerald-600">
            Sube la versión nueva; la app avisa a los usuarios al abrirla (con internet) y les ofrece descargarla
          </p>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>Archivo APK</Label>
          <Input
            type="file"
            accept=".apk"
            onChange={(e) => {
              const f = e.target.files?.[0] || null;
              setApkFile(f);
              // Sugerir versionName desde el nombre del archivo si trae "v1.2.0"
              const m = f?.name.match(/v?(\d+\.\d+\.\d+)/);
              if (m && !versionName) setVersionName(m[1]);
            }}
          />
          {apkFile && (
            <p className="mt-1 text-xs text-emerald-600">
              {apkFile.name} · {(apkFile.size / (1024 * 1024)).toFixed(1)} MB
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>versionCode</Label>
            <Input type="number" placeholder="3" value={versionCode} onChange={(e) => setVersionCode(e.target.value)} />
            <p className="mt-0.5 text-[10px] text-gray-400">Debe ser MAYOR al de la versión instalada</p>
          </div>
          <div>
            <Label>versionName</Label>
            <Input placeholder="1.2.0" value={versionName} onChange={(e) => setVersionName(e.target.value)} />
          </div>
        </div>
        <div className="md:col-span-2">
          <Label>Notas de la versión (opcional)</Label>
          <Textarea rows={2} placeholder="Qué trae de nuevo esta versión..." value={releaseNotes} onChange={(e) => setReleaseNotes(e.target.value)} />
        </div>
      </div>

      <Button
        onClick={handleUpload}
        disabled={uploading || !apkFile}
        className="mt-3 bg-emerald-600 hover:bg-emerald-700 text-white"
      >
        {uploading ? (
          <><Loader2 className="mr-1 h-4 w-4 animate-spin" /> Subiendo...</>
        ) : (
          <><Upload className="mr-1 h-4 w-4" /> Publicar versión</>
        )}
      </Button>

      {releases && releases.length > 0 && (
        <div className="mt-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-500">Versiones publicadas</p>
          <div className="space-y-1.5">
            {releases.map((r: any) => (
              <div key={r.id} className="flex items-center gap-3 rounded-xl bg-white/60 border border-emerald-100 px-3 py-2 text-sm">
                <span className="font-bold text-emerald-900">v{r.versionName}</span>
                <span className="text-xs text-gray-500">code {r.versionCode}</span>
                {r.fileSize && <span className="text-xs text-gray-400">{(r.fileSize / (1024 * 1024)).toFixed(1)} MB</span>}
                <span className="text-xs text-gray-400">{new Date(r.createdAt).toLocaleDateString("es-MX")}</span>
                <a href="/api/mobile/app-download" className="ml-auto text-xs font-medium text-emerald-700 underline hover:text-emerald-900">Descargar</a>
                <button onClick={() => { if (confirm(`¿Eliminar v${r.versionName}?`)) deleteMutation.mutate({ id: r.id }); }}
                  className="text-red-400 hover:text-red-600 text-xs font-medium">
                  Eliminar
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}

// ═══════════════════════════════════════════════════════════
// Llaves de API para agentes de IA y scripts
// ═══════════════════════════════════════════════════════════
// La API /api/v1 sale a internet, así que cada llave trae sus propios topes.
// El de IA es el que importa: son las llamadas que le cuestan dinero al negocio.
function ApiKeysSection() {
  const { data: llaves, refetch } = trpc.apiKeys.list.useQuery(undefined, { retry: false });
  const { data: usuarios } = trpc.usersAdmin.list.useQuery(undefined, { retry: false });

  const [nombre, setNombre] = useState("");
  // La llave hereda los permisos de este usuario. Por omisión, los de quien la
  // crea; ligarla a una cuenta acotada es lo que limita qué alcanza el agente.
  const [comoUsuario, setComoUsuario] = useState<number | "">("");
  const [alcance, setAlcance] = useState<"lectura" | "lectura_ia">("lectura");
  const [porMinuto, setPorMinuto] = useState(60);
  const [cuotaDiaria, setCuotaDiaria] = useState(5000);
  const [cuotaIa, setCuotaIa] = useState(20);
  const [vigencia, setVigencia] = useState<number | "">("");
  const [creada, setCreada] = useState<{ llave: string; nombre: string } | null>(null);
  const [mostrarFormulario, setMostrarFormulario] = useState(false);

  const crear = trpc.apiKeys.create.useMutation({
    onSuccess: (r: any) => {
      // Es la única vez que la llave completa existe fuera del servidor
      setCreada({ llave: r.llave, nombre });
      setNombre("");
      setMostrarFormulario(false);
      refetch();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const revocar = trpc.apiKeys.revoke.useMutation({
    onSuccess: () => {
      toast.success("Llave revocada. Deja de funcionar de inmediato.");
      refetch();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const copiar = async (texto: string) => {
    try {
      await navigator.clipboard.writeText(texto);
      toast.success("Llave copiada");
    } catch {
      toast.error("No se pudo copiar. Selecciónala y cópiala a mano.");
    }
  };

  const handleCrear = () => {
    if (nombre.trim().length < 3) {
      toast.error("Ponle un nombre que diga para qué es, por ejemplo “Agente de análisis”");
      return;
    }
    crear.mutate({
      name: nombre.trim(),
      scope: alcance,
      userId: comoUsuario === "" ? undefined : Number(comoUsuario),
      rateLimitPerMin: Number(porMinuto) || 60,
      dailyQuota: Number(cuotaDiaria) || 5000,
      dailyAiQuota: Number(cuotaIa) || 0,
      diasDeVigencia: vigencia === "" ? null : Number(vigencia),
    });
  };

  const activas = (llaves || []).filter((k: any) => k.estado === "activa");

  return (
    <GlassCard className="p-4 md:p-6">
      <div className="mb-4 flex items-center gap-2">
        <KeyRound className="h-6 w-6 text-green-600" />
        <h2 className="text-lg md:text-2xl font-semibold text-green-900">Llaves de API</h2>
      </div>

      <p className="mb-4 text-sm text-gray-600">
        Para que un agente de IA o un script consulte los datos sin entrar al sistema. Cada llave
        es de <strong>solo lectura</strong> y se puede revocar sola, sin tocar la cuenta de nadie.
      </p>

      {/* La llave recién creada: se muestra una vez y nunca más */}
      {creada && (
        <div className="mb-4 rounded-lg border-2 border-amber-300 bg-amber-50 p-4">
          <div className="mb-2 flex items-center gap-2 text-amber-900">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <span className="font-semibold">Cópiala ahora: no se vuelve a mostrar</span>
          </div>
          <p className="mb-3 text-sm text-amber-800">
            Esta es la llave de “{creada.nombre}”. En el servidor solo queda guardado su resumen
            cifrado, así que si se pierde hay que crear otra.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <code className="flex-1 overflow-x-auto rounded border border-amber-300 bg-white px-3 py-2 font-mono text-sm text-gray-900">
              {creada.llave}
            </code>
            <Button onClick={() => copiar(creada.llave)} className="bg-amber-600 hover:bg-amber-700">
              <Copy className="mr-2 h-4 w-4" />
              Copiar
            </Button>
            <Button variant="outline" onClick={() => setCreada(null)}>
              Ya la guardé
            </Button>
          </div>
        </div>
      )}

      {/* Listado */}
      {(llaves || []).length === 0 ? (
        <p className="mb-4 rounded-lg bg-gray-50 p-4 text-sm text-gray-500">
          Todavía no hay llaves. Crea una para conectar tu primer agente.
        </p>
      ) : (
        <div className="mb-4 space-y-2">
          {(llaves || []).map((k: any) => (
            <div
              key={k.id}
              className={`rounded-lg border p-3 ${
                k.estado === "activa" ? "border-gray-200 bg-white" : "border-gray-200 bg-gray-50 opacity-70"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-gray-900">{k.name}</span>
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-medium ${
                        k.estado === "activa"
                          ? "bg-green-100 text-green-800"
                          : k.estado === "caducada"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-red-100 text-red-800"
                      }`}
                    >
                      {k.estado}
                    </span>
                    <span className="rounded bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800">
                      {k.scope === "lectura_ia" ? "lectura + IA" : "solo lectura"}
                    </span>
                  </div>
                  <code className="mt-1 block font-mono text-xs text-gray-500">{k.prefijo}</code>
                  {k.actuaComo && (
                    <p className="mt-0.5 text-xs text-gray-500">
                      Actúa como {k.actuaComo.nombre}
                      {k.actuaComo.esAdmin && " (admin: alcanza todo)"}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-gray-500">
                    {k.lastUsedAt
                      ? `Último uso: ${new Date(k.lastUsedAt).toLocaleString("es-MX")}`
                      : "Nunca se ha usado"}
                    {" · "}
                    Hoy: {k.hoy.llamadas} de {k.dailyQuota}
                    {k.scope === "lectura_ia" && ` (IA: ${k.hoy.llamadasIa} de ${k.dailyAiQuota})`}
                    {" · "}
                    7 días: {k.semana.llamadas} llamadas
                    {k.semana.errores > 0 && `, ${k.semana.errores} con error`}
                  </p>
                </div>
                {k.estado === "activa" && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-red-200 text-red-700 hover:bg-red-50"
                    disabled={revocar.isPending}
                    onClick={() => {
                      if (confirm(`¿Revocar la llave “${k.name}”? Lo que la esté usando dejará de funcionar ahora mismo.`)) {
                        revocar.mutate({ id: k.id });
                      }
                    }}
                  >
                    <Trash2 className="mr-1 h-4 w-4" />
                    Revocar
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Alta */}
      {!mostrarFormulario ? (
        <Button onClick={() => setMostrarFormulario(true)} className="bg-green-600 hover:bg-green-700">
          <KeyRound className="mr-2 h-4 w-4" />
          Crear llave
        </Button>
      ) : (
        <div className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4">
          <div>
            <Label htmlFor="llave-nombre">¿Para qué es?</Label>
            <Input
              id="llave-nombre"
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Agente de análisis de cosecha"
            />
            <p className="mt-1 text-xs text-gray-500">
              El nombre es lo único que verás después para saber cuál revocar.
            </p>
          </div>

          <div>
            <Label>Alcance</Label>
            <div className="mt-1 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setAlcance("lectura")}
                className={`rounded-lg border p-3 text-left text-sm transition ${
                  alcance === "lectura" ? "border-green-500 bg-green-50" : "border-gray-200 bg-white"
                }`}
              >
                <span className="block font-medium text-gray-900">Solo lectura</span>
                <span className="text-xs text-gray-500">
                  Todos los datos. No puede pedir resúmenes de IA, así que no gasta.
                </span>
              </button>
              <button
                type="button"
                onClick={() => setAlcance("lectura_ia")}
                className={`rounded-lg border p-3 text-left text-sm transition ${
                  alcance === "lectura_ia" ? "border-green-500 bg-green-50" : "border-gray-200 bg-white"
                }`}
              >
                <span className="block font-medium text-gray-900">Lectura + IA</span>
                <span className="text-xs text-gray-500">
                  Además puede pedir reportes redactados. Cada uno consume cuota de DeepSeek.
                </span>
              </button>
            </div>
          </div>

          <div>
            <Label htmlFor="llave-usuario">Actúa como</Label>
            <select
              id="llave-usuario"
              value={comoUsuario}
              onChange={(e) => setComoUsuario(e.target.value === "" ? "" : Number(e.target.value))}
              className="mt-1 w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm"
            >
              <option value="">Yo (quien crea la llave)</option>
              {(usuarios || []).map((u: any) => (
                <option key={u.id} value={u.id}>
                  {u.name} — {u.email} ({u.role === "admin" ? "admin" : "usuario"})
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-gray-500">
              La llave solo alcanza lo que alcanza este usuario. Si el agente no necesita verlo
              todo, lígala a una cuenta con permisos acotados.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <Label htmlFor="llave-min">Peticiones por minuto</Label>
              <Input
                id="llave-min"
                type="number"
                min={1}
                max={1000}
                value={porMinuto}
                onChange={(e) => setPorMinuto(Number(e.target.value))}
              />
            </div>
            <div>
              <Label htmlFor="llave-dia">Peticiones por día</Label>
              <Input
                id="llave-dia"
                type="number"
                min={1}
                value={cuotaDiaria}
                onChange={(e) => setCuotaDiaria(Number(e.target.value))}
              />
            </div>
            <div>
              <Label htmlFor="llave-ia">Llamadas de IA por día</Label>
              <Input
                id="llave-ia"
                type="number"
                min={0}
                max={1000}
                disabled={alcance !== "lectura_ia"}
                value={cuotaIa}
                onChange={(e) => setCuotaIa(Number(e.target.value))}
              />
            </div>
            <div>
              <Label htmlFor="llave-vig">Vigencia (días)</Label>
              <Input
                id="llave-vig"
                type="number"
                min={1}
                placeholder="Sin caducidad"
                value={vigencia}
                onChange={(e) => setVigencia(e.target.value === "" ? "" : Number(e.target.value))}
              />
            </div>
          </div>

          <p className="text-xs text-gray-500">
            Los topes protegen la operación: sin ellos, un script con un bucle mal cerrado puede
            dejar lenta la base de datos o vaciar la cuota contratada de IA en una tarde.
          </p>

          <div className="flex gap-2">
            <Button onClick={handleCrear} disabled={crear.isPending} className="bg-green-600 hover:bg-green-700">
              {crear.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
              Crear llave
            </Button>
            <Button variant="outline" onClick={() => setMostrarFormulario(false)}>
              Cancelar
            </Button>
          </div>
        </div>
      )}

      {/* Cómo se usa */}
      {activas.length > 0 && (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-900 p-4">
          <div className="mb-2 flex items-center gap-2 text-gray-300">
            <Terminal className="h-4 w-4" />
            <span className="text-xs font-medium uppercase tracking-wide">Cómo se usa</span>
          </div>
          <pre className="overflow-x-auto text-xs leading-relaxed text-gray-200">
{`curl -H "X-API-Key: agt_live_..." \\
  ${typeof window !== "undefined" ? window.location.origin : ""}/api/v1/contexto

# Para saber qué más se puede consultar:
#   /api/v1/catalogo      qué endpoints existen
#   /api/v1/diccionario   unidades y códigos (el peso viene en kilos)`}
          </pre>
        </div>
      )}
    </GlassCard>
  );
}
