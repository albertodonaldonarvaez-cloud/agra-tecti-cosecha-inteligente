/**
 * Dibujar y ajustar el polígono de una parcela o invernadero sobre el mapa.
 *
 * Hasta ahora el polígono solo podía llegar por un archivo KML, y una zona sin
 * polígono no cuenta como zona: sus cajas salen como "sin polígono" en los
 * errores y no aparece en los mapas. Un invernadero recién construido no está
 * en ningún KML, así que hacía falta poder marcarlo aquí.
 *
 * - Clic en cada esquina; doble clic (o clic en la primera) para cerrar.
 * - Ya cerrado, los puntos se arrastran para ajustarlo.
 * - La vista satelital deja ver el techo del invernadero; las demás zonas se
 *   ven de fondo para no encimarse con ellas.
 *
 * Lo que entrega es el anillo en [lng, lat]; validarlo y cerrarlo lo hace
 * shared/poligonos.ts, el mismo criterio que aplica el servidor al guardar.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import "../styles/openlayers.css";
import Map from "ol/Map";
import View from "ol/View";
import TileLayer from "ol/layer/Tile";
import OSM from "ol/source/OSM";
import XYZ from "ol/source/XYZ";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import Feature from "ol/Feature";
import Polygon from "ol/geom/Polygon";
import MultiPoint from "ol/geom/MultiPoint";
import Draw from "ol/interaction/Draw";
import Modify from "ol/interaction/Modify";
import { fromLonLat, toLonLat } from "ol/proj";
import { Style, Fill, Stroke, Text, Circle as CircleStyle } from "ol/style";
import { areaEnMetros, poligonoDesdeAnillo, type PoligonoGeoJson } from "@shared/poligonos";
import { Map as MapIcon, Satellite, PenLine, Eraser } from "lucide-react";

export interface ZonaDeReferencia {
  code: string;
  name: string;
  poligono: PoligonoGeoJson;
  esInvernadero?: boolean;
}

interface Props {
  /** El polígono que ya tiene, para ajustarlo; null = dibujar desde cero */
  inicial: PoligonoGeoJson | null;
  /** Las demás zonas, de fondo */
  referencias?: ZonaDeReferencia[];
  esInvernadero?: boolean;
  /** Cada cambio del dibujo: el anillo en [lng, lat], o null si se borró */
  onCambio: (anillo: number[][] | null) => void;
  altura?: string;
}

// Centro de las parcelas, por si no hay ninguna zona con polígono todavía
const CENTRO_POR_OMISION: [number, number] = [-99.18, 18.693];

const COLOR_INVERNADERO = "#0891b2";
const COLOR_PARCELA = "#16a34a";

function estiloDeEdicion(esInvernadero: boolean) {
  const color = esInvernadero ? COLOR_INVERNADERO : COLOR_PARCELA;
  return [
    new Style({
      fill: new Fill({ color: esInvernadero ? "rgba(8,145,178,0.25)" : "rgba(22,163,74,0.25)" }),
      stroke: new Stroke({ color, width: 3 }),
    }),
    // Las esquinas a la vista: es lo que se arrastra para ajustar
    new Style({
      image: new CircleStyle({ radius: 5, fill: new Fill({ color: "#fff" }), stroke: new Stroke({ color, width: 2 }) }),
      geometry: (f) => {
        const g = f.getGeometry();
        return g instanceof Polygon ? new MultiPoint(g.getCoordinates()[0]) : undefined;
      },
    }),
  ];
}

export function PoligonoEditor({ inicial, referencias = [], esInvernadero = false, onCambio, altura = "420px" }: Props) {
  const contenedor = useRef<HTMLDivElement>(null);
  const mapa = useRef<Map | null>(null);
  const fuente = useRef<VectorSource | null>(null);
  const dibujo = useRef<Draw | null>(null);
  const capaSatelite = useRef<TileLayer<XYZ> | null>(null);
  const capaCalles = useRef<TileLayer<OSM> | null>(null);
  // El callback cambia en cada render del padre; el mapa vive una sola vez
  const avisar = useRef(onCambio);
  avisar.current = onCambio;

  const [anillo, setAnillo] = useState<number[][] | null>(inicial?.coordinates[0] ?? null);
  const [dibujando, setDibujando] = useState(!inicial);
  const [vista, setVista] = useState<"satelite" | "mapa">("satelite");

  const reportar = (feature: Feature | null) => {
    const g = feature?.getGeometry() as Polygon | undefined;
    const puntos = g ? g.getCoordinates()[0].map((c) => toLonLat(c)) : null;
    setAnillo(puntos);
    avisar.current(puntos);
  };

  const empezarDibujo = () => {
    const m = mapa.current;
    const f = fuente.current;
    if (!m || !f) return;
    if (dibujo.current) m.removeInteraction(dibujo.current);
    f.clear();
    reportar(null);

    // stopClick: el doble clic que cierra el polígono no debe además hacer zoom
    const d = new Draw({ source: f, type: "Polygon", style: estiloDeEdicion(esInvernadero), stopClick: true });
    // El feature llega aquí antes de entrar a la fuente: se lee del evento
    d.on("drawend", (e) => {
      m.removeInteraction(d);
      dibujo.current = null;
      setDibujando(false);
      reportar(e.feature);
    });
    m.addInteraction(d);
    dibujo.current = d;
    setDibujando(true);
  };

  const borrar = () => {
    const m = mapa.current;
    if (m && dibujo.current) m.removeInteraction(dibujo.current);
    dibujo.current = null;
    fuente.current?.clear();
    setDibujando(false);
    reportar(null);
  };

  useEffect(() => {
    if (!contenedor.current) return;

    const satelite = new TileLayer({
      source: new XYZ({
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        maxZoom: 19,
        crossOrigin: "anonymous",
        attributions: "Imágenes © Esri",
      }),
    });
    const calles = new TileLayer({ source: new OSM(), visible: false });
    capaSatelite.current = satelite;
    capaCalles.current = calles;

    // Las demás zonas, tenues y con su nombre
    const fondo = new VectorSource({
      features: referencias.map((z) => {
        const f = new Feature({
          geometry: new Polygon(z.poligono.coordinates.map((r) => r.map((c) => fromLonLat(c)))),
        });
        f.setStyle(
          new Style({
            fill: new Fill({ color: "rgba(255,255,255,0.12)" }),
            stroke: new Stroke({
              color: z.esInvernadero ? "rgba(8,145,178,0.9)" : "rgba(255,255,255,0.85)",
              width: 1.5,
              lineDash: z.esInvernadero ? [6, 4] : undefined,
            }),
            text: new Text({
              text: z.name,
              font: "600 11px sans-serif",
              fill: new Fill({ color: "#fff" }),
              stroke: new Stroke({ color: "rgba(0,0,0,0.7)", width: 3 }),
            }),
          }),
        );
        return f;
      }),
    });

    const edicion = new VectorSource();
    fuente.current = edicion;
    if (inicial) {
      edicion.addFeature(
        new Feature({ geometry: new Polygon(inicial.coordinates.map((r) => r.map((c) => fromLonLat(c)))) }),
      );
    }

    const m = new Map({
      target: contenedor.current,
      layers: [
        satelite,
        calles,
        new VectorLayer({ source: fondo }),
        new VectorLayer({ source: edicion, style: estiloDeEdicion(esInvernadero) }),
      ],
      view: new View({ center: fromLonLat(CENTRO_POR_OMISION), zoom: 15, maxZoom: 21 }),
    });
    mapa.current = m;

    // Encuadre: el polígono propio, o si no hay, las demás zonas
    const encuadre = !edicion.isEmpty() ? edicion.getExtent() : !fondo.isEmpty() ? fondo.getExtent() : null;
    if (encuadre) m.getView().fit(encuadre, { padding: [40, 40, 40, 40], maxZoom: 19 });

    const ajuste = new Modify({ source: edicion });
    ajuste.on("modifyend", () => reportar(edicion.getFeatures()[0] ?? null));
    m.addInteraction(ajuste);

    if (!inicial) empezarDibujo();

    // El diálogo se abre con animación: sin esto el mapa queda del tamaño viejo
    const t = setTimeout(() => m.updateSize(), 150);
    return () => {
      clearTimeout(t);
      m.setTarget(undefined);
      mapa.current = null;
    };
    // Se monta una vez por zona: el padre le pone `key` con el código
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    capaSatelite.current?.setVisible(vista === "satelite");
    capaCalles.current?.setVisible(vista === "mapa");
  }, [vista]);

  const resumen = useMemo(() => {
    const p = anillo ? poligonoDesdeAnillo(anillo) : null;
    if (!p) return null;
    const m2 = areaEnMetros(p);
    return {
      esquinas: p.coordinates[0].length - 1,
      area: m2 >= 10_000
        ? `${(m2 / 10_000).toLocaleString("es-MX", { maximumFractionDigits: 2 })} ha`
        : `${Math.round(m2).toLocaleString("es-MX")} m²`,
    };
  }, [anillo]);

  const boton = "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-gray-200 bg-white p-0.5">
          <button
            type="button"
            onClick={() => setVista("satelite")}
            className={`${boton} ${vista === "satelite" ? "bg-green-600 text-white" : "text-gray-600 hover:bg-gray-50"}`}
          >
            <Satellite className="h-3.5 w-3.5" /> Satélite
          </button>
          <button
            type="button"
            onClick={() => setVista("mapa")}
            className={`${boton} ${vista === "mapa" ? "bg-green-600 text-white" : "text-gray-600 hover:bg-gray-50"}`}
          >
            <MapIcon className="h-3.5 w-3.5" /> Mapa
          </button>
        </div>
        <button type="button" onClick={empezarDibujo} className={`${boton} border border-green-300 text-green-700 hover:bg-green-50`}>
          <PenLine className="h-3.5 w-3.5" /> {anillo ? "Dibujar de nuevo" : "Dibujar"}
        </button>
        {anillo && (
          <button type="button" onClick={borrar} className={`${boton} border border-red-200 text-red-600 hover:bg-red-50`}>
            <Eraser className="h-3.5 w-3.5" /> Borrar
          </button>
        )}
        <span className="ml-auto text-xs text-gray-500">
          {resumen ? `${resumen.esquinas} esquinas · ≈ ${resumen.area}` : "Sin polígono"}
        </span>
      </div>

      <div
        ref={contenedor}
        className="w-full overflow-hidden rounded-xl border border-gray-200 bg-gray-100"
        style={{ height: altura }}
      />

      <p className="text-xs text-gray-500">
        {dibujando
          ? "Haz clic en cada esquina. Doble clic (o clic en la primera esquina) para cerrar el polígono."
          : anillo
            ? "Arrastra cualquier esquina para ajustarla; clic sobre una orilla agrega una esquina nueva."
            : "Usa «Dibujar» para marcar el contorno."}
      </p>
    </div>
  );
}
