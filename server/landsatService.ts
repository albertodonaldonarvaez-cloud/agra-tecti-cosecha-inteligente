/**
 * Landsat 8 y 9 por Copernicus: lo ÚNICO que sale a la red para el térmico.
 *
 * Dos preguntas, con la misma cuenta que ya usa Sentinel-2 (el token es el de
 * copernicusService):
 *   · ¿qué días pasó Landsat sobre este recuadro?  → el catálogo (no gasta
 *     unidades de procesamiento)
 *   · dame la temperatura de brillo y el NDVI de ese día en esta rejilla → un
 *     PNG chico de la Process API
 *
 * El cálculo está en termico.ts y lo que decide cuándo pedir, en landsatSync.ts.
 * Aquí cada petición tiene su límite de 30 s: una colgada no puede dejar
 * trabada la sincronización.
 */
import { getAccessToken } from "./copernicusService";
import { COLECCION_LANDSAT, EVALSCRIPT_TERMICO, decodificar, leerPNG, type Caja, type ImagenTermica, type Rejilla } from "./termico";

const CATALOGO_URL = "https://sh.dataspace.copernicus.eu/api/v1/catalog/1.0.0/search";
const PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process";
const ESPERA_MS = 30000;
const DIA = 86400000;
/** La Process API no entrega imágenes de más de 2500 pixeles por lado */
const LADO_MAX = 2500;

async function pedir(url: string, body: unknown, acepta: string): Promise<Response> {
  const token = await getAccessToken();
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), ESPERA_MS);
  try {
    const r = await fetch(url, {
      method: "POST",
      signal: control.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, Accept: acepta },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`Copernicus ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`);
    return r;
  } catch (e: any) {
    if (e?.name === "AbortError") throw new Error(`Copernicus no respondió en ${ESPERA_MS / 1000} s`);
    throw e;
  } finally {
    clearTimeout(reloj);
  }
}

export interface PasadaDeCatalogo {
  /** 'AAAA-MM-DD' */
  fecha: string;
  /** Nubosidad de la escena completa, % */
  nubes: number;
}

/**
 * Los días con pasada de Landsat sobre el recuadro en los últimos `dias`, del
 * más reciente al más viejo. Dos escenas el mismo día (filas contiguas de la
 * órbita): cuenta la menos nublada.
 */
export async function pasadasDeLandsat(caja: Caja, hoy: string, dias: number): Promise<PasadaDeCatalogo[]> {
  const hasta = `${hoy}T23:59:59Z`;
  const desde = new Date(Date.parse(hoy + "T00:00:00Z") - dias * DIA).toISOString().slice(0, 10) + "T00:00:00Z";
  // El catálogo es STAC: contesta GeoJSON (con 'application/json' a secas devuelve 406)
  const r = await pedir(
    CATALOGO_URL,
    { collections: [COLECCION_LANDSAT], bbox: caja, datetime: `${desde}/${hasta}`, limit: 50 },
    "application/geo+json, application/json",
  );
  const j: any = await r.json();
  const porDia = new Map<string, PasadaDeCatalogo>();
  for (const f of j?.features || []) {
    const fecha = String(f?.properties?.datetime || "").slice(0, 10);
    if (!fecha) continue;
    const crudo = f.properties["eo:cloud_cover"];
    const nubes = crudo != null && Number.isFinite(Number(crudo)) ? Number(crudo) : 0;
    const previa = porDia.get(fecha);
    if (!previa || nubes < previa.nubes) porDia.set(fecha, { fecha, nubes });
  }
  return Array.from(porDia.values()).sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
}

/**
 * La imagen térmica de un día sobre una rejilla: temperatura de superficie y
 * NDVI de cada pixel, con las nubes ya quitadas.
 */
export async function imagenTermica(g: Rejilla, fecha: string): Promise<ImagenTermica> {
  if (g.ancho > LADO_MAX || g.alto > LADO_MAX) {
    throw new Error(`la rejilla térmica es demasiado grande (${g.ancho} × ${g.alto} pixeles)`);
  }
  const r = await pedir(
    PROCESS_URL,
    {
      input: {
        bounds: { bbox: g.bbox, properties: { crs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84" } },
        data: [
          {
            type: COLECCION_LANDSAT,
            dataFilter: { timeRange: { from: `${fecha}T00:00:00Z`, to: `${fecha}T23:59:59Z` }, mosaickingOrder: "leastCC" },
          },
        ],
      },
      // Ancho y alto explícitos, en pixeles: con resx/resy la unidad depende del sistema de coordenadas
      output: { width: g.ancho, height: g.alto, responses: [{ identifier: "default", format: { type: "image/png" } }] },
      evalscript: EVALSCRIPT_TERMICO,
    },
    "image/png",
  );
  const png = leerPNG(Buffer.from(await r.arrayBuffer()));
  if (png.ancho !== g.ancho || png.alto !== g.alto) throw new Error("la imagen térmica no vino del tamaño pedido");
  return decodificar(png);
}
