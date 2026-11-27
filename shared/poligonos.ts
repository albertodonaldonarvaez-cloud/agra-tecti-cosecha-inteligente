/**
 * El polígono de una parcela o invernadero.
 *
 * Se guarda como GeoJSON — `{ type: "Polygon", coordinates: [[[lng, lat], …]] }`
 * — que es lo que ya deja la carga de KML y lo que entienden el mapa, el
 * satélite y la detección de errores de "parcela sin polígono". Hay parcelas
 * viejas guardadas como lista de `{ lat, lng }`; se siguen leyendo.
 *
 * Vive en shared/ porque el polígono se dibuja en el navegador y se valida en
 * el servidor, y los dos lados tienen que estar de acuerdo en qué es un
 * polígono válido: uno que el mapa acepte y el servidor rechace, o al revés,
 * se perdería al guardar sin que nadie se dé cuenta.
 */

export interface PoligonoGeoJson {
  type: "Polygon";
  coordinates: number[][][];
}

/** Un punto [lng, lat] con números de verdad y dentro del planeta */
function esPunto(p: unknown): p is [number, number] {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    Math.abs(p[0] as number) <= 180 &&
    Math.abs(p[1] as number) <= 90
  );
}

/**
 * Valida un anillo de puntos [lng, lat] y lo deja cerrado (el último igual al
 * primero), que es como lo pide GeoJSON.
 *
 * Devuelve null si no alcanza para un polígono: menos de tres esquinas
 * distintas no encierran ninguna superficie, y guardarlo dejaría a la zona
 * "con polígono" sin que en realidad delimite nada.
 */
export function normalizarAnillo(puntos: unknown): number[][] | null {
  if (!Array.isArray(puntos) || !puntos.every(esPunto)) return null;
  const anillo = (puntos as number[][]).map((p) => [Number(p[0]), Number(p[1])]);

  // Esquinas repetidas una tras otra (un doble clic al dibujar) no cuentan
  const limpio = anillo.filter((p, i) => i === 0 || p[0] !== anillo[i - 1][0] || p[1] !== anillo[i - 1][1]);
  if (limpio.length > 1) {
    const [a, z] = [limpio[0], limpio[limpio.length - 1]];
    if (a[0] === z[0] && a[1] === z[1]) limpio.pop();
  }

  const distintos = new Set(limpio.map((p) => `${p[0]},${p[1]}`));
  if (distintos.size < 3) return null;

  return [...limpio, [limpio[0][0], limpio[0][1]]];
}

/** Un polígono listo para guardarse, a partir de su anillo exterior */
export function poligonoDesdeAnillo(puntos: unknown): PoligonoGeoJson | null {
  const anillo = normalizarAnillo(puntos);
  return anillo ? { type: "Polygon", coordinates: [anillo] } : null;
}

/**
 * Lee el polígono guardado, venga en el formato que venga, como GeoJSON.
 * Null si no hay polígono o no se entiende.
 */
export function leerPoligono(guardado: unknown): PoligonoGeoJson | null {
  if (guardado == null || guardado === "") return null;
  let datos: any = guardado;
  if (typeof guardado === "string") {
    try { datos = JSON.parse(guardado); } catch { return null; }
  }

  // Formato viejo: lista de { lat, lng }
  if (Array.isArray(datos)) {
    const anillo = datos.map((p: any) =>
      Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [Number(p?.lng ?? p?.longitude), Number(p?.lat ?? p?.latitude)],
    );
    return poligonoDesdeAnillo(anillo);
  }

  if (datos?.type === "Polygon" && Array.isArray(datos.coordinates)) {
    return poligonoDesdeAnillo(datos.coordinates[0]);
  }
  return null;
}

/**
 * Superficie aproximada en m² del anillo exterior.
 *
 * Proyecta a metros alrededor del centro del polígono y aplica la fórmula del
 * área de Gauss. Para una parcela o un invernadero (cientos de metros) el error
 * es despreciable, y evita traer una librería de geodesia solo para mostrar
 * "≈ 2,400 m²" debajo del mapa.
 */
export function areaEnMetros(poligono: PoligonoGeoJson): number {
  const anillo = poligono.coordinates[0] ?? [];
  if (anillo.length < 4) return 0;
  const R = 6371008.8;
  const lat0 = (anillo.reduce((s, p) => s + p[1], 0) / anillo.length) * (Math.PI / 180);
  const xy = anillo.map((p) => [
    (p[0] * Math.PI) / 180 * R * Math.cos(lat0),
    (p[1] * Math.PI) / 180 * R,
  ]);
  let doble = 0;
  for (let i = 0; i < xy.length - 1; i++) {
    doble += xy[i][0] * xy[i + 1][1] - xy[i + 1][0] * xy[i][1];
  }
  return Math.abs(doble) / 2;
}
