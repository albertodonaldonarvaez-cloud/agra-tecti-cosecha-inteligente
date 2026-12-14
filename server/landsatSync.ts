/**
 * Sincronización del agua: el clima con su ET0 y las pasadas térmicas de
 * Landsat, medidas UNA vez y guardadas.
 *
 * Abrir el tablero cien veces no le pide nada a nadie: todo se lee de la base
 * (aguaParcela.ts). Aquí está lo único que sale a la red, y está pensado para
 * gastar lo mínimo:
 *
 *   · Por zona (una celda de ~5 km; las parcelas de una zona comparten las
 *     anclas de la escena), UNA consulta al catálogo cada 12 horas como mucho.
 *     El catálogo no gasta unidades de procesamiento.
 *   · Por pasada NUEVA de Landsat (cada 8 días entre los dos satélites), DOS
 *     imágenes chicas: la ventana ancha de las anclas a 100 m y la de las
 *     parcelas a 30 m. Una pasada ya medida no se vuelve a pedir nunca.
 *   · La primera vez se miden las pasadas de los últimos 60 días, hasta 8 por
 *     vuelta; lo que falte entra en la vuelta siguiente.
 *
 * Va aparte de satelliteAutoSync (Sentinel-2) a propósito: el térmico se mide
 * por lote —todas las parcelas de la zona con la misma imagen— y un tropiezo
 * suyo no debe tocar el vigor, ni al revés.
 *
 * SOLO CAMPO ABIERTO: los invernaderos no se miden (el satélite ve el techo).
 * Se filtran antes de pedir una sola imagen.
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { DIAS_HISTORIA } from "./aguaCalculo";
import { parcelasDeCampoAbierto, type ParcelaDeCampo } from "./aguaParcela";
import { hoyMx, sincronizarClima, estadoDelClima, type ResultadoDeClima } from "./climaEt0";
import { imagenTermica, pasadasDeLandsat } from "./landsatService";
import {
  NUBES_ESCENA_MAX, RES_PARCELA_M, anclasDeEscena, centroDe, esParcelaChica, fraccionDePasada, pixelesDeParcela,
  quitarTechos, recuadro, rejillaAnclada, rejillaDeAnclas, type PixelesDeParcela,
} from "./termico";

const TAG = "[Landsat ET]";
const DIA = 86400000;

/** El catálogo de una zona, a lo sumo cada 12 horas (Landsat pasa cada 8 días) */
export const REVISAR_CADA_MS = 12 * 3600 * 1000;
/** Tras un tropiezo de Copernicus lo medido se queda y se reintenta en media hora */
export const ESPERA_TRAS_FALLA_MS = 30 * 60 * 1000;
/** Tope de pasadas nuevas por vuelta y por zona (costo y tiempo) */
export const PASADAS_POR_VUELTA = 8;

const filas = (res: any): any[] => (res?.[0] ?? res?.rows ?? []) as any[];
const isoMenos = (fecha: string, dias: number) => new Date(Date.parse(fecha + "T00:00:00Z") - dias * DIA).toISOString().slice(0, 10);
const recortar = (s: unknown, n = 250) => String(s ?? "").slice(0, n);

export interface ResultadoDeLandsat {
  /** Zonas revisadas en esta vuelta */
  zonas: number;
  /** Parcelas a campo abierto con polígono */
  parcelas: number;
  /** Pasadas de Landsat que se midieron ahora */
  pasadasNuevas: number;
  /** Imágenes pedidas a Copernicus (anclas + parcelas) */
  imagenes: number;
  /** Lecturas de parcela guardadas, buenas o no */
  lecturas: number;
  errores: string[];
  /** Por qué no se hizo nada, cuando no se hizo nada */
  omitido?: string;
}

/**
 * Mide lo que falte de UNA zona. Nunca lanza: lo que alcanzó a medir se queda
 * guardado y el resto se reintenta después.
 */
async function sincronizarZona(
  zona: { clave: string; lat: number; lng: number },
  parcelas: ParcelaDeCampo[],
  ahora: number,
  force: boolean,
  res: ResultadoDeLandsat,
): Promise<void> {
  const drizzle = await getDb();
  if (!drizzle) return;
  const hoy = hoyMx(ahora);
  const desde = isoMenos(hoy, DIAS_HISTORIA);

  await drizzle.execute(sql`INSERT IGNORE INTO landsatZonas (zona, lat, lng) VALUES (${zona.clave}, ${zona.lat}, ${zona.lng})`);
  const estado = filas(await drizzle.execute(sql`SELECT revisadoMs, reintentarMs, ultimoError FROM landsatZonas WHERE zona = ${zona.clave}`))[0] ?? {};
  let revisadoMs = Number(estado.revisadoMs || 0);
  if (!force && ahora < Number(estado.reintentarMs || 0)) return;
  res.zonas++;

  try {
    // 1. Qué pasadas hubo (el catálogo), si hace más de 12 h que no se mira
    if (force || ahora - revisadoMs > REVISAR_CADA_MS) {
      const dias = await pasadasDeLandsat(recuadro(parcelas.flatMap((p) => p.poligono)), hoy, DIAS_HISTORIA);
      for (const d of dias) {
        if (d.nubes > NUBES_ESCENA_MAX) continue; // una escena casi toda nublada ni se pide
        await drizzle.execute(sql`
          INSERT INTO landsatEscenas (zona, fecha, nubes) VALUES (${zona.clave}, ${d.fecha}, ${Math.round(d.nubes)})
          ON DUPLICATE KEY UPDATE nubes = VALUES(nubes)
        `);
      }
      await drizzle.execute(sql`UPDATE landsatZonas SET revisadoMs = ${ahora}, reintentarMs = 0, sinServicio = 0, ultimoError = NULL WHERE zona = ${zona.clave}`);
      // El catálogo ya se consultó: si después falla una imagen, el reintento no lo vuelve a pedir
      revisadoMs = ahora;
    }

    // 2. La rejilla fina de la zona y los pixeles de cada parcela (pura geometría, sin red)
    const gFina = rejillaAnclada(zona, recuadro(parcelas.flatMap((p) => p.poligono)), RES_PARCELA_M);
    // Sin los pixeles bajo un invernadero dibujado dentro o al lado: el techo no es huerta
    const pix = new Map<number, PixelesDeParcela>(
      parcelas.map((p) => [p.id, quitarTechos(pixelesDeParcela(p.poligono, gFina), gFina, p.techos ?? [])]),
    );

    const ids = parcelas.map((p) => p.id);
    const yaMedido = filas(
      await drizzle.execute(sql`
        SELECT parcelId, poligono, fecha, motivo FROM landsatPasadas
         WHERE parcelId IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) AND (fecha >= ${desde} OR motivo = 'parcela_chica')
      `),
    );
    const tiene = new Set(yaMedido.map((f) => `${f.parcelId}|${f.poligono}|${String(f.fecha).slice(0, 10)}`));
    const chicaGuardada = new Set(yaMedido.filter((f) => f.motivo === "parcela_chica").map((f) => `${f.parcelId}|${f.poligono}`));

    // Las parcelas más chicas que el pixel térmico se anotan una vez y no se vuelven a medir
    const medibles: ParcelaDeCampo[] = [];
    for (const p of parcelas) {
      const px = pix.get(p.id)!;
      if (!esParcelaChica(px)) {
        medibles.push(p);
        continue;
      }
      if (!chicaGuardada.has(`${p.id}|${p.clave}`)) {
        await guardarPasada(p, hoy, { ok: false, motivo: "parcela_chica", pixeles: px.indices.length, margenM: 0 });
        res.lecturas++;
      }
    }

    // 3. Las pasadas que a alguna parcela le faltan, de la más reciente a la más vieja
    const escenas = filas(
      await drizzle.execute(sql`
        SELECT fecha, medida, ok, tc, th, motivo FROM landsatEscenas
         WHERE zona = ${zona.clave} AND fecha >= ${desde} AND fecha <= ${hoy}
         ORDER BY fecha DESC
      `),
    );
    let hechas = 0;
    for (const e of escenas) {
      if (hechas >= PASADAS_POR_VUELTA) break;
      const fecha = String(e.fecha).slice(0, 10);
      const faltan = medibles.filter((p) => !tiene.has(`${p.id}|${p.clave}|${fecha}`));
      if (!faltan.length) continue;
      hechas++;

      // Las anclas son de la zona: se piden una vez por pasada y sirven para todas sus parcelas
      let anclas: { ok: boolean; tc: number | null; th: number | null; motivo: string | null };
      if (Number(e.medida) === 1) {
        anclas = { ok: Number(e.ok) === 1, tc: e.tc != null ? Number(e.tc) : null, th: e.th != null ? Number(e.th) : null, motivo: e.motivo ?? null };
      } else {
        const a = anclasDeEscena(await imagenTermica(rejillaDeAnclas(zona), fecha));
        res.imagenes++;
        res.pasadasNuevas++;
        anclas = a.ok ? { ok: true, tc: a.tc, th: a.th, motivo: null } : { ok: false, tc: a.tc ?? null, th: a.th ?? null, motivo: a.motivo };
        await drizzle.execute(sql`
          UPDATE landsatEscenas
             SET medida = 1, ok = ${a.ok ? 1 : 0}, tc = ${anclas.tc}, th = ${anclas.th}, despejado = ${a.despejado}, motivo = ${anclas.motivo}
           WHERE zona = ${zona.clave} AND fecha = ${fecha}
        `);
        if (!a.ok) console.log(`${TAG} ${zona.clave} ${fecha}: pasada sin usar (${a.motivo}, ${Math.round(a.despejado * 100)} % despejado)`);
      }

      if (!anclas.ok || anclas.tc == null || anclas.th == null) {
        for (const p of faltan) {
          await guardarPasada(p, fecha, { ok: false, motivo: anclas.motivo || "sin_anclas", margenM: pix.get(p.id)!.margenM });
          res.lecturas++;
        }
        continue;
      }

      const img = await imagenTermica(gFina, fecha);
      res.imagenes++;
      for (const p of faltan) {
        const px = pix.get(p.id)!;
        const f = fraccionDePasada({ tc: anclas.tc, th: anclas.th }, img, px);
        await guardarPasada(
          p,
          fecha,
          f.ok
            ? { ok: true, etf: f.etf, tsK: f.ts, tcK: anclas.tc, thK: anclas.th, pixeles: f.pixeles, margenM: px.margenM }
            : { ok: false, motivo: f.motivo, margenM: px.margenM },
        );
        res.lecturas++;
      }
    }
    // La vuelta terminó bien: un tropiezo anterior de esta zona ya no cuenta
    if (estado.ultimoError != null || Number(estado.reintentarMs || 0) !== 0) {
      await drizzle.execute(sql`UPDATE landsatZonas SET reintentarMs = 0, ultimoError = NULL WHERE zona = ${zona.clave}`);
    }
  } catch (e: any) {
    const mensaje = recortar(e?.message || e);
    // Solo es falta de credenciales si no están o si Copernicus las rechazó (400/401/403).
    // Un 5xx o un 429 del servicio de identidad es un tropiezo: reintento en media hora.
    const sinCredenciales = /no configuradas|autenticaci[oó]n con Copernicus \((?:400|401|403)\)/i.test(mensaje);
    res.errores.push(`${zona.clave}: ${mensaje}`);
    console.warn(`${TAG} zona ${zona.clave}: ${mensaje}`);
    try {
      // Sin credenciales no tiene caso insistir cada media hora: se vuelve a mirar en la revisión normal
      await drizzle.execute(sql`
        UPDATE landsatZonas
           SET reintentarMs = ${sinCredenciales ? 0 : ahora + ESPERA_TRAS_FALLA_MS},
               revisadoMs = ${sinCredenciales ? ahora : revisadoMs},
               sinServicio = ${sinCredenciales ? 1 : 0},
               ultimoError = ${mensaje}
         WHERE zona = ${zona.clave}
      `);
    } catch {
      /* ya se registró en consola */
    }
  }
}

interface LecturaAGuardar {
  ok: boolean;
  etf?: number | null;
  tsK?: number | null;
  tcK?: number | null;
  thK?: number | null;
  pixeles?: number | null;
  margenM?: number | null;
  motivo?: string | null;
}

async function guardarPasada(p: ParcelaDeCampo, fecha: string, l: LecturaAGuardar): Promise<void> {
  const drizzle = await getDb();
  if (!drizzle) return;
  await drizzle.execute(sql`
    INSERT INTO landsatPasadas (parcelId, poligono, fecha, ok, etf, tsK, tcK, thK, pixeles, margenM, motivo)
    VALUES (${p.id}, ${p.clave}, ${fecha}, ${l.ok ? 1 : 0}, ${l.etf ?? null}, ${l.tsK ?? null}, ${l.tcK ?? null}, ${l.thK ?? null},
            ${l.pixeles ?? null}, ${l.margenM ?? null}, ${l.motivo ?? null})
    ON DUPLICATE KEY UPDATE
      ok = VALUES(ok), etf = VALUES(etf), tsK = VALUES(tsK), tcK = VALUES(tcK), thK = VALUES(thK),
      pixeles = VALUES(pixeles), margenM = VALUES(margenM), motivo = VALUES(motivo)
  `);
}

/**
 * Revisa todas las zonas con parcelas a campo abierto y mide las pasadas de
 * Landsat que falten. Una zona a la vez, para no apretar a Copernicus.
 */
export async function sincronizarLandsat(opts: { force?: boolean; ahora?: number } = {}): Promise<ResultadoDeLandsat> {
  const res: ResultadoDeLandsat = { zonas: 0, parcelas: 0, pasadasNuevas: 0, imagenes: 0, lecturas: 0, errores: [] };
  const ahora = opts.ahora ?? Date.now();
  const parcelas = await parcelasDeCampoAbierto();
  if (!parcelas) return { ...res, omitido: "no se pudo determinar qué parcelas son a campo abierto" };
  res.parcelas = parcelas.length;
  if (!parcelas.length) return { ...res, omitido: "no hay parcelas a campo abierto con polígono" };

  const porZona = new Map<string, { zona: ParcelaDeCampo["zona"]; parcelas: ParcelaDeCampo[] }>();
  for (const p of parcelas) {
    if (!porZona.has(p.zona.clave)) porZona.set(p.zona.clave, { zona: p.zona, parcelas: [] });
    porZona.get(p.zona.clave)!.parcelas.push(p);
  }
  for (const g of Array.from(porZona.values())) {
    try {
      await sincronizarZona(g.zona, g.parcelas, ahora, !!opts.force, res);
    } catch (e: any) {
      // La base no contestó al preparar la zona: se anota y se sigue con la siguiente
      res.errores.push(`${g.zona.clave}: ${recortar(e?.message || e)}`);
    }
  }
  if (res.pasadasNuevas || res.lecturas || res.errores.length) {
    console.log(
      `${TAG} ${res.pasadasNuevas} pasada(s) nueva(s), ${res.imagenes} imagen(es) pedida(s), ${res.lecturas} lectura(s) guardada(s)` +
        ` en ${res.zonas} zona(s)${res.errores.length ? `, ${res.errores.length} tropiezo(s)` : ""}`,
    );
  }
  return res;
}

/* ─────────────────────────── el programador ─────────────────────────── */

let intervalo: ReturnType<typeof setInterval> | null = null;
let arranque: ReturnType<typeof setTimeout> | null = null;
let corriendo = false;
let ultimaVuelta: { cuando: number; clima: ResultadoDeClima; landsat: ResultadoDeLandsat } | null = null;

/** Una vuelta completa: primero el clima (barato), luego Landsat */
export async function correrAguaSync(opts: { force?: boolean } = {}): Promise<{ clima: ResultadoDeClima; landsat: ResultadoDeLandsat } | null> {
  if (corriendo) return null;
  corriendo = true;
  try {
    // Sin ubicación configurada, el clima se pide en el centro de las parcelas
    const parcelas = await parcelasDeCampoAbierto();
    const respaldo = parcelas && parcelas.length ? centroDe(parcelas.flatMap((p) => p.poligono)) : null;
    let clima: ResultadoDeClima;
    if (parcelas && !parcelas.length) {
      clima = { estado: "al-dia", dias: 0, detalle: "sin parcelas a campo abierto" };
    } else {
      clima = await sincronizarClima({ force: opts.force, respaldo }).catch((e: any) => ({ estado: "error" as const, dias: 0, detalle: recortar(e?.message || e) }));
    }
    const landsat = await sincronizarLandsat({ force: opts.force }).catch(
      (e: any): ResultadoDeLandsat => ({ zonas: 0, parcelas: 0, pasadasNuevas: 0, imagenes: 0, lecturas: 0, errores: [recortar(e?.message || e)] }),
    );
    ultimaVuelta = { cuando: Date.now(), clima, landsat };
    return { clima, landsat };
  } finally {
    corriendo = false;
  }
}

/**
 * Revisa a los 4 minutos de arrancar y luego cada hora. Revisar no es
 * descargar: cada parte trae su propia compuerta (el clima cada 6 h, el
 * catálogo de Landsat cada 12 h) y casi todas las vueltas no piden nada.
 */
export function startAguaAutoSync(): void {
  if (intervalo) return;
  console.log(`🛰️ ${TAG} Sincronización de agua iniciada (clima cada 6 h, catálogo de Landsat cada 12 h; solo campo abierto)`);
  const vuelta = () => {
    correrAguaSync().catch((e) => console.error(`${TAG} Error en la sincronización:`, e));
  };
  arranque = setTimeout(vuelta, 4 * 60 * 1000);
  intervalo = setInterval(vuelta, 60 * 60 * 1000);
}

export function stopAguaAutoSync(): void {
  if (arranque) clearTimeout(arranque);
  if (intervalo) clearInterval(intervalo);
  arranque = null;
  intervalo = null;
}

/** El estado de la sincronización, para mostrarlo en pantalla */
export async function estadoDeAguaSync() {
  const drizzle = await getDb();
  let zonas: { zona: string; revisado: string | null; sinServicio: boolean; ultimoError: string | null }[] = [];
  let ultimaPasada: string | null = null;
  if (drizzle) {
    try {
      zonas = filas(await drizzle.execute(sql`SELECT zona, revisadoMs, sinServicio, ultimoError FROM landsatZonas`)).map((z) => ({
        zona: String(z.zona),
        revisado: Number(z.revisadoMs) > 0 ? new Date(Number(z.revisadoMs)).toISOString() : null,
        sinServicio: Number(z.sinServicio) === 1,
        ultimoError: z.ultimoError ?? null,
      }));
      ultimaPasada = filas(await drizzle.execute(sql`SELECT MAX(fecha) AS ultima FROM landsatPasadas WHERE ok = 1`))[0]?.ultima ?? null;
    } catch {
      /* las tablas todavía no existen */
    }
  }
  return {
    corriendo,
    activo: !!intervalo,
    ultimaVuelta: ultimaVuelta ? new Date(ultimaVuelta.cuando).toISOString() : null,
    clima: estadoDelClima(),
    landsat: ultimaVuelta?.landsat ?? null,
    zonas,
    ultimaPasada,
  };
}
