import { z } from "zod";
import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure, protectedProcedure, adminProcedure } from "./_core/trpcNew";
import { COOKIE_NAME } from "./_core/authContext";
import { loginUser, registerUser, hashPassword, comparePassword } from "./auth";
import * as db from "./db";
import * as dbExt from "./db_extended";
import * as webodm from "./webodmService";
import { getDb } from "./db";
import { users, boxes, harvesters, parcels, parcelDetails, parcelAiAnalysis, crops, cropVarieties, productionCycles, fieldActivities, fieldActivityParcels, fieldActivityProducts, fieldActivityTools, fieldActivityPhotos, fieldActivityWorkSessions, warehouseSuppliers, warehouseProducts, warehouseTools, warehouseProductMovements, warehouseToolAssignments, fieldNotes, fieldNotePhotos, telegramLinkCodes, collaborators, collaboratorRoles, collaboratorLinkCodes, fieldActivityAssignments, labelPrintHistory, weeklySummaries, appReleases, userActivityLogs, ACTIVITY_ACTIONS, PRODUCT_UNITS } from "../drizzle/schema";
import { eq, desc, asc, and, or, gte, lte, inArray, notInArray, isNull, isNotNull, sql } from "drizzle-orm";
import { autoriaDe, cuentasPorId } from "./autoriaLibreta";
import { cicloQueQuedaAtras, rangosDeCiclo, ventanaDeFinDeCosecha } from "../shared/ciclos";

// Fecha local de México "YYYY-MM-DD" (el negocio opera en America/Mexico_City)
function todayMx(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
}

// Alcance de los ciclos del campo abierto: sus cifras no cuentan las cajas de
// los invernaderos, que llevan sus propios ciclos (ver server/invernaderos.ts)
const CAMPO = { soloCampo: true } as const;

/**
 * Qué notas son de un ámbito, por la parcela donde se levantaron.
 * false = ninguna (se pidieron las de invernadero y no hay invernaderos);
 * null = todas (se pidieron las de campo y no hay invernaderos).
 */
async function condicionDeAmbitoDeNotas(ambito: "campo" | "invernadero"): Promise<any | null | false> {
  const { idsDeInvernaderos } = await import("./invernaderos");
  const ids = Array.from(await idsDeInvernaderos());
  if (ids.length === 0) return ambito === "invernadero" ? false : null;
  return ambito === "invernadero"
    ? inArray(fieldNotes.parcelId, ids)
    : or(isNull(fieldNotes.parcelId), notInArray(fieldNotes.parcelId, ids));
}

// Suma días a una fecha "YYYY-MM-DD" sin desfases de zona horaria
function addDaysStr(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T12:00:00");
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Suma los minutos trabajados de una lista de jornadas (día + HH:MM inicio/fin)
function sumSessionMinutes(sessions: { startTime?: string | null; endTime?: string | null }[]): number {
  let total = 0;
  for (const ws of sessions) {
    if (!ws.startTime || !ws.endTime) continue;
    const [sh, sm] = ws.startTime.split(":").map(Number);
    const [eh, em] = ws.endTime.split(":").map(Number);
    if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) continue;
    let dur = (eh * 60 + em) - (sh * 60 + sm);
    if (dur < 0) dur += 24 * 60;
    total += dur;
  }
  return total;
}

/**
 * Da de alta un puesto en el catálogo si es nuevo.
 * Así la opción "Otro" de la app (o de la web) queda registrada en el servidor
 * y aparece en el catálogo del resto de los dispositivos.
 */
async function registerCollaboratorRole(drizzle: any, role?: string | null): Promise<void> {
  const name = role?.trim();
  if (!name) return;
  try {
    await drizzle.insert(collaboratorRoles)
      .values({ name: name.slice(0, 128) })
      .onDuplicateKeyUpdate({ set: { isActive: true } });
  } catch (e) {
    console.error("[Roles] No se pudo registrar el puesto:", (e as any)?.message);
  }
}

export const appRouter = router({
  auth: router({
    login: publicProcedure
      .input(z.object({ email: z.string().email(), password: z.string() }))
      .mutation(async ({ input, ctx }) => {
        const { user, token } = await loginUser(input.email, input.password);
        
        // Establecer cookie (30 días para sesiones móviles de larga duración)
        ctx.res.cookie(COOKIE_NAME, token, {
          httpOnly: true,
          secure: false, // Cambiar a true si usas HTTPS
          sameSite: "lax",
          maxAge: 30 * 24 * 60 * 60 * 1000, // 30 días
        });
        
        return { success: true, user: { id: user.id, email: user.email, name: user.name, role: user.role } };
      }),

    // Login para app móvil: retorna token en body (para Bearer auth)
    loginMobile: publicProcedure
      .input(z.object({ email: z.string().email(), password: z.string() }))
      .mutation(async ({ input }) => {
        const { user, token, refreshToken } = await loginUser(input.email, input.password);
        return {
          success: true,
          token,
          refreshToken,
          user: { id: user.id, email: user.email, name: user.name, role: user.role },
        };
      }),

    // Renovar la sesión de la app sin volver a pedir contraseña.
    // La app lo llama sola cuando el token de acceso caduca.
    refreshMobile: publicProcedure
      .input(z.object({ refreshToken: z.string().min(10) }))
      .mutation(async ({ input }) => {
        const { refreshSession } = await import("./auth");
        const result = await refreshSession(input.refreshToken);
        if (!result) {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "La sesión expiró definitivamente, vuelve a iniciar sesión",
          });
        }
        return {
          success: true,
          token: result.token,
          refreshToken: result.refreshToken,
          user: {
            id: result.user.id,
            email: result.user.email,
            name: result.user.name,
            role: result.user.role,
          },
        };
      }),
    
    me: publicProcedure.query(({ ctx }) => ctx.user),
    
    logout: publicProcedure.mutation(({ ctx }) => {
      ctx.res.clearCookie(COOKIE_NAME);
      return { success: true };
    }),
  }),

  apiConfig: router({
    get: protectedProcedure.query(async () => {
      const config = await db.getApiConfig();
      return config || null;
    }),

    save: adminProcedure
      .input(
        z.object({
          apiUrl: z.string(),
          apiToken: z.string(),
          assetId: z.string(),
        })
      )
      .mutation(async ({ input }) => {
        await db.upsertApiConfig(input);
        return { success: true };
      }),
  }),

  // ===== Copernicus CDSE (Telemetría Satelital) =====
  copernicus: router({
    getConfig: adminProcedure.query(async () => {
      const config = await db.getApiConfig();
      if (!config) return { clientId: "", hasSecret: false };
      return {
        clientId: (config as any).copernicusClientId || "",
        hasSecret: !!(config as any).copernicusClientSecret,
      };
    }),

    saveConfig: adminProcedure
      .input(z.object({
        clientId: z.string().min(1),
        clientSecret: z.string().min(1),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
        const { encryptSecret } = await import("./encryption");
        const encryptedSecret = encryptSecret(input.clientSecret);
        await drizzle.execute(
          sql`UPDATE apiConfig SET copernicusClientId = ${input.clientId}, copernicusClientSecret = ${encryptedSecret}`
        );
        return { success: true };
      }),

    testConnection: protectedProcedure.mutation(async () => {
      const { getAccessToken } = await import("./copernicusService");
      await getAccessToken();
      return { success: true, message: "Conexión exitosa con Copernicus CDSE" };
    }),

    // DeepSeek AI config
    getDeepSeekConfig: adminProcedure.query(async () => {
      const config = await db.getApiConfig();
      const { MODELO_IA, MODELO_RESPALDO } = await import("./deepseek");
      // El modelo va a la vista para que se sepa con qué se redactan los análisis
      return { hasKey: !!(config as any)?.deepseekApiKey, modelo: MODELO_IA, respaldo: MODELO_RESPALDO };
    }),

    saveDeepSeekConfig: adminProcedure
      .input(z.object({ apiKey: z.string().min(1) }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { encryptSecret } = await import("./encryption");
        const encrypted = encryptSecret(input.apiKey);
        await drizzle.execute(sql`UPDATE apiConfig SET deepseekApiKey = ${encrypted}`);
        return { success: true };
      }),

    // Helper: parsear polígono de parcela a GeoJSON
    _parsePolygon: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const [parcel] = await drizzle.select({ polygon: parcels.polygon }).from(parcels).where(eq(parcels.id, input.parcelId));
        if (!parcel?.polygon) throw new TRPCError({ code: "BAD_REQUEST", message: "La parcela no tiene polígono definido" });
        const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon) : parcel.polygon;
        if (Array.isArray(polyData)) {
          const ring = polyData.map((p: any) => [p.lng || p.longitude || p[1], p.lat || p.latitude || p[0]]);
          if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push([...ring[0]]);
          return { type: "Polygon", coordinates: [ring] };
        } else if (polyData.type === "Polygon") {
          return polyData;
        }
        throw new TRPCError({ code: "BAD_REQUEST", message: "Formato de polígono no reconocido" });
      }),

    /**
     * Histórico de índice espectral (NDVI, NDRE, NDMI).
     * Retorna serie de tiempo con mean/min/max/stDev.
     * Si no se especifica fromDate, usa la fecha de la primera cosecha de la parcela.
     */
    getIndexStats: protectedProcedure
      .input(z.object({
        parcelId: z.number(),
        indexType: z.enum(["NDVI", "NDRE", "NDMI"]).default("NDVI"),
        fromDate: z.string().optional(),
        toDate: z.string().optional(),
        /** true = ignorar lo guardado y volver a pedírselo al satélite */
        refresh: z.boolean().optional(),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

        // 1. Lo guardado manda.
        //    De esto se encarga la revisión diaria (satelliteAutoSync): abrir la
        //    pantalla NO debe consultar al satélite. Solo se descarga aquí si
        //    todavía no hay nada guardado, o si el usuario pidió refrescar.
        //    OJO: drizzle.execute devuelve [filas, columnas]; leerlo mal era lo
        //    que hacía que el cache nunca sirviera y cada visita bajara todo.
        if (!input.refresh) {
          try {
            const res: any = await drizzle.execute(
              sql`SELECT data, fromDate, toDate, fetchedAt FROM parcelSatelliteCache WHERE parcelId = ${input.parcelId} AND dataType = 'stats' AND indexType = ${input.indexType} AND mapDate IS NULL ORDER BY fetchedAt DESC LIMIT 1`
            );
            const row = ((res?.[0] ?? res?.rows ?? []) as any[])[0];
            if (row?.data) {
              const age = row.fetchedAt ? Date.now() - new Date(row.fetchedAt).getTime() : 0;
              console.log(`[Copernicus] Serie ${input.indexType} parcela ${input.parcelId} desde el servidor (${Math.round(age / 3600000)}h)`);
              return {
                data: typeof row.data === "string" ? JSON.parse(row.data) : row.data,
                fromDate: row.fromDate instanceof Date ? row.fromDate.toISOString().split("T")[0] : row.fromDate,
                toDate: row.toDate instanceof Date ? row.toDate.toISOString().split("T")[0] : row.toDate,
                indexType: input.indexType,
                cached: true,
                ageHours: Math.round(age / 3600000),
              };
            }
          } catch (e) { console.log("[Copernicus] No se pudo leer la serie guardada:", e); }
        }

        // 2. Primera vez (o refresco pedido a mano) -> llamar API
        const [parcel] = await drizzle.select({ polygon: parcels.polygon, code: parcels.code }).from(parcels).where(eq(parcels.id, input.parcelId));
        if (!parcel?.polygon) throw new TRPCError({ code: "BAD_REQUEST", message: "La parcela no tiene polígono definido" });

        let geoPolygon: any;
        try {
          const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon) : parcel.polygon;
          if (Array.isArray(polyData)) {
            const ring = polyData.map((p: any) => [p.lng || p.longitude || p[1], p.lat || p.latitude || p[0]]);
            if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push([...ring[0]]);
            geoPolygon = { type: "Polygon", coordinates: [ring] };
          } else if (polyData.type === "Polygon") {
            geoPolygon = polyData;
          } else {
            throw new Error("Formato no reconocido");
          }
        } catch (e) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Error al parsear el polígono" });
        }

        const to = input.toDate || new Date().toISOString().split("T")[0];

        let from = input.fromDate;
        if (!from && parcel.code) {
          try {
            const [firstBox] = await drizzle
              .select({ submissionTime: boxes.submissionTime })
              .from(boxes)
              .where(eq(boxes.parcelCode, parcel.code))
              .orderBy(boxes.submissionTime)
              .limit(1);
            if (firstBox?.submissionTime) {
              from = new Date(firstBox.submissionTime).toISOString().split("T")[0];
            }
          } catch (e) {
            console.log("[Copernicus] No se pudo obtener primera fecha de cosecha:", e);
          }
        }
        if (!from) {
          from = new Date(Date.now() - 180 * 86400000).toISOString().split("T")[0];
        }

        const { getIndexHistory } = await import("./copernicusService");
        const data = await getIndexHistory(geoPolygon, from, to, input.indexType as any);

        // 3. Guardar en cache
        try {
          await drizzle.execute(
            sql`INSERT INTO parcelSatelliteCache (parcelId, dataType, indexType, mapDate, data, fromDate, toDate, fetchedAt) VALUES (${input.parcelId}, 'stats', ${input.indexType}, NULL, ${JSON.stringify(data)}, ${from}, ${to}, NOW()) ON DUPLICATE KEY UPDATE data = VALUES(data), fromDate = VALUES(fromDate), toDate = VALUES(toDate), fetchedAt = NOW()`
          );
          console.log(`[Copernicus] Cache SAVED stats ${input.indexType} parcela ${input.parcelId}`);
        } catch (e) { console.log("[Copernicus] Cache save error:", e); }

        return { data, fromDate: from, toDate: to, indexType: input.indexType, cached: false };
      }),

    // Backward compat: getNDVI → getIndexStats with NDVI
    getNDVI: protectedProcedure
      .input(z.object({
        parcelId: z.number(),
        fromDate: z.string().optional(),
        toDate: z.string().optional(),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const [parcel] = await drizzle.select({ polygon: parcels.polygon }).from(parcels).where(eq(parcels.id, input.parcelId));
        if (!parcel?.polygon) throw new TRPCError({ code: "BAD_REQUEST", message: "La parcela no tiene polígono definido" });
        let geoPolygon: any;
        try {
          const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon) : parcel.polygon;
          if (Array.isArray(polyData)) {
            const ring = polyData.map((p: any) => [p.lng || p.longitude || p[1], p.lat || p.latitude || p[0]]);
            if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push([...ring[0]]);
            geoPolygon = { type: "Polygon", coordinates: [ring] };
          } else if (polyData.type === "Polygon") { geoPolygon = polyData; }
          else { throw new Error("Formato no reconocido"); }
        } catch { throw new TRPCError({ code: "BAD_REQUEST", message: "Error al parsear el polígono" }); }
        const to = input.toDate || new Date().toISOString().split("T")[0];
        const from = input.fromDate || new Date(Date.now() - 180 * 86400000).toISOString().split("T")[0];
        const { getNDVIHistory } = await import("./copernicusService");
        const data = await getNDVIHistory(geoPolygon, from, to);
        return { data, fromDate: from, toDate: to };
      }),

    /**
     * Imagen True Color (RGB natural) de Sentinel-2.
     */
    getTrueColor: protectedProcedure
      .input(z.object({
        parcelId: z.number(),
        date: z.string().optional(),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const [parcel] = await drizzle.select({ polygon: parcels.polygon }).from(parcels).where(eq(parcels.id, input.parcelId));
        if (!parcel?.polygon) throw new TRPCError({ code: "BAD_REQUEST", message: "La parcela no tiene polígono definido" });
        let geoPolygon: any;
        try {
          const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon) : parcel.polygon;
          if (Array.isArray(polyData)) {
            const ring = polyData.map((p: any) => [p.lng || p.longitude || p[1], p.lat || p.latitude || p[0]]);
            if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push([...ring[0]]);
            geoPolygon = { type: "Polygon", coordinates: [ring] };
          } else if (polyData.type === "Polygon") { geoPolygon = polyData; }
          else { throw new Error("Formato no reconocido"); }
        } catch { throw new TRPCError({ code: "BAD_REQUEST", message: "Error al parsear el polígono" }); }
        const { getTrueColorImage } = await import("./copernicusService");
        const buffer = await getTrueColorImage(geoPolygon, input.date);
        if (!buffer) return { image: null, message: "Sin imagen satelital disponible" };
        return { image: `data:image/png;base64,${buffer.toString("base64")}`, message: null };
      }),

    /**
     * Mapa coloreado de un índice espectral (NDVI/NDRE/NDMI).
     * PNG con ColorMapVisualizer, dataMask=0→transparente.
     */
    getIndexMap: protectedProcedure
      .input(z.object({
        parcelId: z.number(),
        indexType: z.enum(["NDVI", "NDRE", "NDMI"]).default("NDVI"),
        date: z.string().optional(),
        /** true = ignorar lo guardado y volver a pedírselo al satélite */
        refresh: z.boolean().optional(),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

        const mapDateKey = input.date || "latest";

        // 1. Lo guardado manda (lo refresca la revisión diaria).
        //    Igual que en la serie: drizzle.execute devuelve [filas, columnas],
        //    y leerlo mal hacía que el mapa se volviera a bajar en cada visita.
        if (!input.refresh) {
          try {
            const res: any = await drizzle.execute(
              sql`SELECT c.data, c.fetchedAt, c.captureDate, c.clearPct, c.cycleId, cy.name AS cycleName
                    FROM parcelSatelliteCache c
                    LEFT JOIN productionCycles cy ON cy.id = c.cycleId
                   WHERE c.parcelId = ${input.parcelId} AND c.dataType = 'map'
                     AND c.indexType = ${input.indexType} AND c.mapDate = ${mapDateKey}
                   ORDER BY c.fetchedAt DESC LIMIT 1`
            );
            const row = ((res?.[0] ?? res?.rows ?? []) as any[])[0];
            if (row?.data) {
              const age = row.fetchedAt ? Date.now() - new Date(row.fetchedAt).getTime() : 0;
              console.log(`[Copernicus] Mapa ${input.indexType} parcela ${input.parcelId} desde el servidor (${Math.round(age / 3600000)}h)`);
              return {
                image: row.data,
                message: null,
                cached: true,
                captureDate: row.captureDate instanceof Date
                  ? row.captureDate.toISOString().split("T")[0]
                  : (row.captureDate ?? null),
                clearPct: row.clearPct ?? null,
                cycleName: row.cycleName ?? null,
                ageHours: Math.round(age / 3600000),
              };
            }
          } catch (e) { console.log("[Copernicus] No se pudo leer el mapa guardado:", e); }
        }

        // 2. Primera vez (o refresco pedido a mano) -> llamar API
        const [parcel] = await drizzle.select({ polygon: parcels.polygon }).from(parcels).where(eq(parcels.id, input.parcelId));
        if (!parcel?.polygon) throw new TRPCError({ code: "BAD_REQUEST", message: "La parcela no tiene polígono definido" });
        let geoPolygon: any;
        try {
          const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon) : parcel.polygon;
          if (Array.isArray(polyData)) {
            const ring = polyData.map((p: any) => [p.lng || p.longitude || p[1], p.lat || p.latitude || p[0]]);
            if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push([...ring[0]]);
            geoPolygon = { type: "Polygon", coordinates: [ring] };
          } else if (polyData.type === "Polygon") { geoPolygon = polyData; }
          else { throw new Error("Formato no reconocido"); }
        } catch { throw new TRPCError({ code: "BAD_REQUEST", message: "Error al parsear el polígono" }); }
        // Sin fecha pedida a mano: se trae la última pasada en que la parcela
        // se vio despejada. Con fecha explícita se respeta lo que pidió el usuario.
        const { getIndexMapImage } = await import("./copernicusService");
        const { getClearPassesCached, resolveCycleForDate } = await import("./satelliteAutoSync");
        let buffer: Buffer | null;
        let captureDate: string | null;
        let clearPct: number | null;
        if (input.date) {
          buffer = await getIndexMapImage(geoPolygon, input.indexType as any, input.date);
          captureDate = input.date;
          clearPct = null;
        } else {
          // La lista de pasadas sale del cache local mientras siga vigente:
          // así abrir la vista satelital varias veces no consulta al satélite
          const passes = await getClearPassesCached(input.parcelId, geoPolygon);
          const pass = passes.find(p => p.clearPct >= 85)
            ?? passes.reduce<{ date: string; clearPct: number } | null>(
              (mejor, p) => (!mejor || p.clearPct > mejor.clearPct ? p : mejor), null);
          if (pass) {
            buffer = await getIndexMapImage(geoPolygon, input.indexType as any, pass.date, true);
            captureDate = pass.date;
            clearPct = pass.clearPct;
          } else {
            buffer = null;
            captureDate = null;
            clearPct = null;
          }
          // Sin pasada utilizable: mosaico de respaldo, sin fecha (no se inventa)
          if (!buffer) {
            buffer = await getIndexMapImage(geoPolygon, input.indexType as any);
            captureDate = null;
            clearPct = null;
          }
        }
        if (!buffer) return { image: null, message: `Sin mapa ${input.indexType} disponible` };
        const imageB64 = `data:image/png;base64,${buffer.toString("base64")}`;

        const cycle = captureDate ? await resolveCycleForDate(captureDate) : null;

        // 3. Guardar en cache
        try {
          await drizzle.execute(
            sql`INSERT INTO parcelSatelliteCache (parcelId, dataType, indexType, mapDate, captureDate, clearPct, cycleId, data, fetchedAt) VALUES (${input.parcelId}, 'map', ${input.indexType}, ${mapDateKey}, ${captureDate}, ${clearPct}, ${cycle?.id ?? null}, ${imageB64}, NOW()) ON DUPLICATE KEY UPDATE data = VALUES(data), captureDate = VALUES(captureDate), clearPct = VALUES(clearPct), cycleId = VALUES(cycleId), fetchedAt = NOW()`
          );
          console.log(`[Copernicus] Cache SAVED map ${input.indexType} parcela ${input.parcelId}`);
        } catch (e) { console.log("[Copernicus] Cache save error:", e); }

        return {
          image: imageB64, message: null, cached: false,
          captureDate, clearPct, cycleName: cycle?.name ?? null,
        };
      }),

    // Backward compat: getNDVIMap
    getNDVIMap: protectedProcedure
      .input(z.object({ parcelId: z.number(), date: z.string().optional() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const [parcel] = await drizzle.select({ polygon: parcels.polygon }).from(parcels).where(eq(parcels.id, input.parcelId));
        if (!parcel?.polygon) throw new TRPCError({ code: "BAD_REQUEST", message: "La parcela no tiene polígono" });
        let geoPolygon: any;
        try {
          const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon) : parcel.polygon;
          if (Array.isArray(polyData)) {
            const ring = polyData.map((p: any) => [p.lng || p.longitude || p[1], p.lat || p.latitude || p[0]]);
            if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push([...ring[0]]);
            geoPolygon = { type: "Polygon", coordinates: [ring] };
          } else if (polyData.type === "Polygon") { geoPolygon = polyData; }
          else { throw new Error("Formato no reconocido"); }
        } catch { throw new TRPCError({ code: "BAD_REQUEST", message: "Error al parsear el polígono" }); }
        const { getNDVIMapImage } = await import("./copernicusService");
        const buffer = await getNDVIMapImage(geoPolygon, input.date);
        if (!buffer) return { image: null, message: "Sin mapa NDVI disponible" };
        return { image: `data:image/png;base64,${buffer.toString("base64")}`, message: null };
      }),

    // Analisis IA con cache en BD
    getAIAnalysis: protectedProcedure
      .input(z.object({
        parcelId: z.number(),
        parcelName: z.string(),
        ndviData: z.array(z.any()).optional(),
        ndreData: z.array(z.any()).optional(),
        ndmiData: z.array(z.any()).optional(),
        fromDate: z.string().optional(),
        toDate: z.string().optional(),
        forceRefresh: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        // Toda la lógica vive en parcelAnalysisService: así el botón de la
        // pantalla y la revisión diaria automática usan exactamente el mismo
        // contexto (satélite por zonas + libreta de campo + notas + cosecha).
        const { generateParcelAnalysis } = await import("./parcelAnalysisService");
        try {
          const result = await generateParcelAnalysis(input.parcelId, input.parcelName, {
            force: input.forceRefresh,
            ndviData: input.ndviData,
            ndreData: input.ndreData,
            ndmiData: input.ndmiData,
            fromDate: input.fromDate,
            toDate: input.toDate,
          });
          if (!result) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "No se ha configurado la API Key de IA en Configuraciones",
            });
          }
          return result;
        } catch (err: any) {
          if (err?.code) throw err;
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: err?.message || "Error generando el análisis" });
        }
      }),

    /**
     * Historial satelital de la parcela: una entrada por captura, con su ciclo.
     * Alimenta la línea de tiempo de Telemetría Satelital.
     */
    getVigorHistory: protectedProcedure
      .input(z.object({ parcelId: z.number(), limit: z.number().max(60).default(30) }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

        const rows: any = await drizzle.execute(sql`
          SELECT h.captureDate, h.cycleId, h.clearPct, h.ndviMean, h.ndviMin, h.ndviMax,
                 h.distributionJson, h.zonesJson, c.name AS cycleName
            FROM parcelSatelliteHistory h
            LEFT JOIN productionCycles c ON c.id = h.cycleId
           WHERE h.parcelId = ${input.parcelId}
           ORDER BY h.captureDate DESC
           LIMIT ${input.limit}
        `);
        const list = ((rows as any)?.[0] ?? (rows as any)?.rows ?? []) as any[];
        return list.map((r) => ({
          captureDate: String(r.captureDate),
          cycleId: r.cycleId ?? null,
          cycleName: r.cycleName ?? null,
          clearPct: r.clearPct ?? null,
          ndviMean: r.ndviMean != null ? Number(r.ndviMean) : null,
          ndviMin: r.ndviMin != null ? Number(r.ndviMin) : null,
          ndviMax: r.ndviMax != null ? Number(r.ndviMax) : null,
          distribution: r.distributionJson ? JSON.parse(r.distributionJson) : null,
          zones: r.zonesJson ? JSON.parse(r.zonesJson) : null,
        }));
      }),

    /**
     * TODO lo satelital guardado de una parcela, en una sola consulta.
     *
     * No toca Copernicus: la descarga la hace la revisión diaria. Sustituye a
     * las seis consultas que hacía la pestaña satelital (mapa y serie de NDVI,
     * NDRE y NDMI), así que abre al instante y no gasta llamadas a la API.
     */
    getTelemetry: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        const { getStoredTelemetry } = await import("./parcelTelemetry");
        return getStoredTelemetry(input.parcelId);
      }),

    /**
     * La misma telemetría partida por ciclo de producción, con la cosecha y las
     * labores de cada uno, y las series alineadas por día del ciclo para poder
     * poner un ciclo encima del otro.
     */
    getCycleTelemetry: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        const { getCycleTelemetry } = await import("./parcelTelemetry");
        return getCycleTelemetry(input.parcelId);
      }),

    /** Refrescar AHORA una sola parcela (botón de la pantalla) */
    refreshParcel: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .mutation(async ({ input }) => {
        // Un invernadero no tiene telemetría: el techo no deja ver el cultivo
        // y la consulta solo gastaría cuota de Sentinel
        const { idsDeInvernaderos } = await import("./invernaderos");
        if ((await idsDeInvernaderos()).has(input.parcelId)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Los invernaderos no tienen telemetría satelital" });
        }
        const { syncOneParcel } = await import("./satelliteAutoSync");
        return syncOneParcel(input.parcelId, { force: true });
      }),

    // Sincronización semanal de datos satelitales para todas las parcelas.
    // La lógica vive en satelliteAutoSync para que la compartan el botón de
    // Configuración y el refresco automático de los lunes.
    syncAllParcels: adminProcedure
      // force = volver a descargar aunque la pasada sea la misma que ya está
      // guardada. Sin él solo se baja lo que de verdad es nuevo.
      .input(z.object({ force: z.boolean().optional() }).optional())
      .mutation(async ({ input }) => {
        const { runSatelliteSync } = await import("./satelliteAutoSync");
        return runSatelliteSync({ force: input?.force });
      }),

    // Estado del refresco automático (para mostrarlo en Configuración)
    syncStatus: protectedProcedure.query(async () => {
      const { getSatelliteSyncStatus } = await import("./satelliteAutoSync");
      return getSatelliteSyncStatus();
    }),
  }),

  // WhatsApp por OpenWA: los mismos avisos de Telegram al grupo de WhatsApp y
  // un bot sencillo que contesta cómo va la cosecha. Solo administradores: aquí
  // se guarda la llave del gateway (cifrada; nunca vuelve a la pantalla).
  whatsapp: router({
    getConfig: adminProcedure.query(async () => {
      const { leerConfig } = await import("./whatsapp");
      return leerConfig();
    }),

    saveConfig: adminProcedure
      .input(z.object({
        url: z.string().max(255).optional(),
        llave: z.string().max(300).optional(),
        sessionId: z.string().max(80).optional(),
        grupoId: z.string().max(100).optional(),
        grupoNombre: z.string().max(255).optional(),
        activo: z.boolean().optional(),
        avisoCosecha: z.boolean().optional(),
        horaCosecha: z.number().int().min(0).max(23).optional(),
        minutoCosecha: z.number().int().min(0).max(59).optional(),
        avisoNotas: z.boolean().optional(),
        avisoSemanal: z.boolean().optional(),
        avisoSincronizacion: z.boolean().optional(),
        responder: z.boolean().optional(),
        numerosAutorizados: z.string().max(4000).optional(),
      }))
      .mutation(async ({ input }) => {
        const { guardarConfig } = await import("./whatsapp");
        const r = await guardarConfig(input);
        if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg || "No se pudo guardar" });
        return { ok: true };
      }),

    sesiones: adminProcedure.query(async () => {
      const { sesiones } = await import("./whatsapp");
      return sesiones();
    }),

    estado: adminProcedure.query(async () => {
      const { estado } = await import("./whatsapp");
      return estado();
    }),

    grupos: adminProcedure.query(async () => {
      const { grupos } = await import("./whatsapp");
      return grupos();
    }),

    /** Un mensaje de prueba al grupo elegido */
    probar: adminProcedure.mutation(async () => {
      const { leerConfig, enviarTexto } = await import("./whatsapp");
      const c = await leerConfig();
      if (!c.grupoId) throw new TRPCError({ code: "BAD_REQUEST", message: "Elige primero el grupo de WhatsApp" });
      const r = await enviarTexto(
        c.grupoId,
        "✅ *Agra Tec-Ti · Cosecha*\nA este grupo llegarán los avisos de la cosecha. Escriban *ayuda* para ver lo que puedo contestar.",
        "prueba",
      );
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg || "No salió el mensaje" });
      return { ok: true };
    }),

    /** El resumen de cosecha de ayer, ahora, al grupo */
    probarCosecha: adminProcedure.mutation(async () => {
      const { enviarResumenDeCosecha } = await import("./whatsappAvisos");
      const r = await enviarResumenDeCosecha();
      if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg || "No salió el resumen" });
      return { ok: true };
    }),

    /** Que OpenWA avise aquí de los mensajes que llegan (para que el bot conteste) */
    conectarWebhook: adminProcedure
      .input(z.object({ url: z.string().max(255) }))
      .mutation(async ({ input }) => {
        const { conectarWebhook } = await import("./whatsapp");
        const r = await conectarWebhook(input.url);
        if (!r.ok) throw new TRPCError({ code: "BAD_REQUEST", message: r.msg || "No se pudo conectar" });
        return { ok: true };
      }),
  }),

  // Agua y evapotranspiración: lo que pide el clima (ET0), la demanda de la
  // higuera (ETc) y lo que la parcela usó de verdad (ET real, con el térmico
  // de Landsat). SOLO campo abierto: los invernaderos se quitan en el servidor,
  // no en la pantalla. Todo se lee de la base; aquí nadie llama al satélite
  // salvo `sincronizar`.
  agua: router({
    /** Todas las parcelas a campo abierto, para el tablero */
    tablero: protectedProcedure.query(async () => {
      const { aguaDelTablero } = await import("./aguaParcela");
      return aguaDelTablero();
    }),

    /** Una parcela con su serie de pasadas. Un invernadero contesta que no aplica. */
    parcela: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        const { aguaDeUnaParcela } = await import("./aguaParcela");
        return aguaDeUnaParcela(input.parcelId);
      }),

    /** Cuándo se revisó el clima y Landsat por última vez. Solo admin: lleva los mensajes de error tal cual. */
    estado: adminProcedure.query(async () => {
      const { estadoDeAguaSync } = await import("./landsatSync");
      return estadoDeAguaSync();
    }),

    /** Buscar AHORA clima y pasadas nuevas de Landsat, sin esperar a la revisión automática */
    sincronizar: adminProcedure.mutation(async () => {
      const { correrAguaSync } = await import("./landsatSync");
      const r = await correrAguaSync({ force: true });
      if (!r) throw new TRPCError({ code: "CONFLICT", message: "Ya hay una sincronización de agua en curso" });
      return r;
    }),
  }),

  // Sincronización automática
  autoSync: router({
    status: adminProcedure.query(async () => {
      const { getAutoSyncStatus } = await import("./autoSync");
      return getAutoSyncStatus();
    }),

    trigger: adminProcedure.mutation(async () => {
      const { triggerManualSync } = await import("./autoSync");
      return await triggerManualSync();
    }),

    updateHours: adminProcedure
      .input(z.object({ hours: z.array(z.number().min(0).max(23)) }))
      .mutation(async ({ input }) => {
        const { updateSyncHours, startAutoSync } = await import("./autoSync");
        updateSyncHours(input.hours);
        // Reiniciar el scheduler con los nuevos horarios
        startAutoSync(input.hours);
        return { success: true, hours: input.hours };
      }),
  }),

  // ============ CORREO SALIENTE (SMTP) ============
  smtp: router({
    getConfig: adminProcedure.query(async () => {
      const { getSmtpConfigPublic } = await import("./mailer");
      return await getSmtpConfigPublic();
    }),

    saveConfig: adminProcedure
      .input(z.object({
        host: z.string().min(1),
        port: z.number().int().min(1).max(65535),
        secure: z.boolean(),
        username: z.string().optional(),
        // Vacío = conservar la contraseña que ya estaba guardada
        password: z.string().optional(),
        fromName: z.string().optional(),
        fromEmail: z.string().email(),
        defaultRecipients: z.string().optional(),
        enabled: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        const { saveSmtpConfig } = await import("./mailer");
        return await saveSmtpConfig(input);
      }),

    test: adminProcedure
      .input(z.object({ sendTo: z.string().optional() }).optional())
      .mutation(async ({ input }) => {
        const { testSmtp } = await import("./mailer");
        return await testSmtp(input?.sendTo);
      }),

    history: adminProcedure.query(async () => {
      const { getRecentEmails } = await import("./mailer");
      return await getRecentEmails(15);
    }),

    // ── Reporte semanal automático ──────────────────────────
    getWeekly: adminProcedure.query(async () => {
      const { leerConfigSemanal, proximoEnvio, destinatariosSemanales } = await import("./reporteSemanal");
      const config = await leerConfigSemanal();
      if (!config) return null;
      return {
        ...config,
        proximo: config.activo ? proximoEnvio(config) : null,
        cuantosDestinatarios: (await destinatariosSemanales(config.aTodos)).length,
      };
    }),

    saveWeekly: adminProcedure
      .input(z.object({
        activo: z.boolean(),
        dia: z.number().int().min(1).max(7),
        hora: z.number().int().min(0).max(23),
        aTodos: z.boolean(),
        conCosecha: z.boolean(),
        telegram: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        const { guardarConfigSemanal } = await import("./reporteSemanal");
        return await guardarConfigSemanal(input);
      }),

    /**
     * Manda el reporte ahora mismo. Sin `soloA` sale de verdad a todo mundo,
     * así que la pantalla lo pide dos veces; con `soloA` es una prueba a una
     * sola dirección y no cuenta como el envío de la semana.
     */
    sendWeeklyNow: adminProcedure
      .input(z.object({ soloA: z.string().optional() }).optional())
      .mutation(async ({ input, ctx }) => {
        const { enviarReporteSemanal } = await import("./reporteSemanal");
        return await enviarReporteSemanal({
          forzar: true,
          usuarioId: ctx.user?.id ?? null,
          soloA: input?.soloA?.trim() || undefined,
        });
      }),
  }),

  // Archivo local de las fotos de KoboToolbox
  koboPhotos: router({
    status: adminProcedure.query(async () => {
      const { getPhotoArchiveStatus } = await import("./koboPhotoStore");
      return await getPhotoArchiveStatus();
    }),

    // Dispara una ronda de descarga sin bloquear la respuesta: bajar miles de
    // fotos puede tardar minutos y la peticion se caeria por timeout.
    download: adminProcedure
      .input(z.object({ retryFailed: z.boolean().optional() }).optional())
      .mutation(async ({ input }) => {
        const { queuePhotoBackfill, runPhotoBackfill, getPhotoArchiveStatus } =
          await import("./koboPhotoStore");
        const estado = await getPhotoArchiveStatus();

        if (estado.isRunning) {
          return { started: false, message: "Ya hay una descarga de fotos en curso" };
        }

        if (input?.retryFailed) {
          setImmediate(() => {
            runPhotoBackfill({ trigger: "reintento manual", retryFailed: true }).catch(console.error);
          });
        } else {
          queuePhotoBackfill("manual");
        }

        return {
          started: true,
          message: `Descarga iniciada en segundo plano (${estado.pending} foto(s) pendientes)`,
        };
      }),
  }),

  // ============ Llaves de API para agentes y scripts ============
  // Solo administradores: una llave da acceso de lectura a todo /api/v1, que
  // sale a internet. La llave completa se devuelve UNA vez, al crearla.
  apiKeys: router({
    list: adminProcedure.query(async () => {
      const { listarLlaves } = await import("./apiKeys");
      return listarLlaves();
    }),

    usage: adminProcedure
      .input(z.object({ id: z.number(), dias: z.number().min(1).max(90).default(30) }))
      .query(async ({ input }) => {
        const { consumoDeLlave } = await import("./apiKeys");
        return consumoDeLlave(input.id, input.dias);
      }),

    create: adminProcedure
      .input(z.object({
        name: z.string().min(3).max(128),
        scope: z.enum(["lectura", "lectura_ia"]).default("lectura"),
        // La llave actua en nombre de un usuario y hereda sus permisos.
        // Si no se dice cual, actua como quien la crea.
        userId: z.number().optional(),
        rateLimitPerMin: z.number().min(1).max(1000).default(60),
        dailyQuota: z.number().min(1).max(1000000).default(5000),
        dailyAiQuota: z.number().min(0).max(1000).default(20),
        diasDeVigencia: z.number().min(1).max(3650).nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { crearLlave } = await import("./apiKeys");
        const expiresAt = input.diasDeVigencia
          ? new Date(Date.now() + input.diasDeVigencia * 24 * 60 * 60 * 1000)
          : null;

        const { id, plain, prefix } = await crearLlave({
          name: input.name,
          scope: input.scope,
          userId: input.userId ?? ctx.user.id,
          createdByUserId: ctx.user.id,
          rateLimitPerMin: input.rateLimitPerMin,
          dailyQuota: input.dailyQuota,
          dailyAiQuota: input.dailyAiQuota,
          expiresAt,
        });

        // Es la unica vez que `llave` sale del servidor: no se guarda en claro
        return {
          id,
          prefijo: prefix,
          llave: plain,
          aviso: "Copiala ahora: no se puede volver a mostrar. Si se pierde, hay que crear otra.",
        };
      }),

    revoke: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const { revocarLlave } = await import("./apiKeys");
        await revocarLlave(input.id);
        return { success: true };
      }),
  }),

  // Telegram
  telegram: router({
    getConfig: adminProcedure.query(async () => {
      const config = await db.getApiConfig();
      if (!config) return { botToken: "", chatId: "" };
      return {
        botToken: (config as any).telegramBotToken || "",
        chatId: (config as any).telegramChatId || "",
      };
    }),

    saveConfig: adminProcedure
      .input(z.object({ botToken: z.string(), chatId: z.string() }))
      .mutation(async ({ input }) => {
        const { sql } = await import("drizzle-orm");
        const database = await db.getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB not available" });
        await database.execute(
          sql`UPDATE apiConfig SET telegramBotToken = ${input.botToken}, telegramChatId = ${input.chatId}`
        );
        return { success: true };
      }),

    test: adminProcedure
      .input(z.object({ botToken: z.string(), chatId: z.string() }))
      .mutation(async ({ input }) => {
        const { sendTestMessage } = await import("./telegramBot");
        return await sendTestMessage(input.botToken, input.chatId);
      }),

    // Configuración del resumen diario de cosecha
    getHarvestConfig: adminProcedure.query(async () => {
      const config = await db.getApiConfig();
      if (!config) return { chatId: "", hour: 7, minute: 0, enabled: false };
      return {
        chatId: (config as any).telegramHarvestChatId || "",
        hour: (config as any).telegramHarvestHour ?? 7,
        minute: (config as any).telegramHarvestMinute ?? 0,
        enabled: Boolean((config as any).telegramHarvestEnabled),
      };
    }),

    saveHarvestConfig: adminProcedure
      .input(z.object({
        chatId: z.string(),
        hour: z.number().min(0).max(23),
        minute: z.number().min(0).max(59),
        enabled: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        const { sql } = await import("drizzle-orm");
        const database = await db.getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB not available" });
        await database.execute(
          sql`UPDATE apiConfig SET telegramHarvestChatId = ${input.chatId}, telegramHarvestHour = ${input.hour}, telegramHarvestMinute = ${input.minute}, telegramHarvestEnabled = ${input.enabled ? 1 : 0}`
        );
        return { success: true };
      }),

    testHarvest: adminProcedure
      .input(z.object({ botToken: z.string(), chatId: z.string() }))
      .mutation(async ({ input }) => {
        const { sendHarvestTestMessage } = await import("./harvestNotifier");
        return await sendHarvestTestMessage(input.botToken, input.chatId);
      }),

    // Configuración del grupo de notificaciones de notas de campo
    getFieldNotesConfig: adminProcedure.query(async () => {
      const config = await db.getApiConfig();
      if (!config) return { chatId: "", enabled: false };
      return {
        chatId: config.telegramFieldNotesChatId || "",
        enabled: Boolean(config.telegramFieldNotesEnabled),
      };
    }),

    saveFieldNotesConfig: adminProcedure
      .input(z.object({
        chatId: z.string(),
        enabled: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        const { sql } = await import("drizzle-orm");
        const database = await db.getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB not available" });
        await database.execute(
          sql`UPDATE apiConfig SET telegramFieldNotesChatId = ${input.chatId}, telegramFieldNotesEnabled = ${input.enabled ? 1 : 0}`
        );
        return { success: true };
      }),

    testFieldNotes: adminProcedure
      .input(z.object({ botToken: z.string(), chatId: z.string() }))
      .mutation(async ({ input }) => {
        try {
          const response = await fetch(`https://api.telegram.org/bot${input.botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: input.chatId,
              text: "\u2705 <b>Prueba de Notas de Campo</b>\n\nEste grupo recibirá notificaciones de nuevas notas de campo y actualizaciones de estado.",
              parse_mode: "HTML",
            }),
          });
          const data = await response.json();
          if (data.ok) return { success: true };
          return { success: false, error: data.description || "Error desconocido" };
        } catch (error: any) {
          return { success: false, error: error.message };
        }
      }),
  }),

  boxes: router({
    list: protectedProcedure.query(async () => {
      return await db.getAllBoxes();
    }),

    // Estadísticas agregadas para Dashboard (no descarga todas las cajas)
    // startDate/endDate opcionales para acotar a un ciclo de producción
    // soloCampo: lo pide el Dashboard cuando se ve un ciclo del campo
    // abierto, para que sus cifras no sumen la cosecha de los invernaderos.
    // Sin él, todo se cuenta como siempre.
    dashboardStats: protectedProcedure
      .input(z.object({ startDate: z.string().optional(), endDate: z.string().optional(), soloCampo: z.boolean().optional() }).optional())
      .query(async ({ input }) => {
        return await db.getDashboardStats(input?.startDate, input?.endDate, input?.soloCampo ? CAMPO : undefined);
      }),

    // Datos diarios agregados para gráfica de evolución
    dailyChartData: protectedProcedure
      .input(z.object({
        month: z.string().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        soloCampo: z.boolean().optional(),
      }).optional())
      .query(async ({ input }) => {
        return await db.getDailyChartData(input?.month, input?.startDate, input?.endDate, input?.soloCampo ? CAMPO : undefined);
      }),

    // Meses disponibles con datos de cosecha
    availableMonths: protectedProcedure
      .input(z.object({ startDate: z.string().optional(), endDate: z.string().optional(), soloCampo: z.boolean().optional() }).optional())
      .query(async ({ input }) => {
        return await db.getAvailableMonths(input?.startDate, input?.endDate, input?.soloCampo ? CAMPO : undefined);
      }),

    // Datos de cosecha agrupados por día (para correlación clima-cosecha)
    harvestByDay: protectedProcedure.query(async () => {
      return await db.getHarvestByDay();
    }),

    // Fecha de inicio de cosecha
    harvestStartDate: protectedProcedure.query(async () => {
      return await db.getHarvestStartDate();
    }),

    // Últimas cajas con fotos (para carrusel)
    recentWithPhotos: protectedProcedure
      .input(z.object({ limit: z.number().min(1).max(20).default(5) }).optional())
      .query(async ({ input }) => {
        return await db.getRecentBoxesWithPhotos(input?.limit);
      }),

    // Endpoint paginado para carga rápida
    listPaginated: protectedProcedure
      .input(z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(10).max(100).default(50),
        filterDate: z.string().optional(),
        filterParcel: z.string().optional(),
        filterHarvester: z.number().optional(),
        // Id del ciclo como texto, o "sin" para las cajas cuya fecha no cae en
        // ningún ciclo. Va como texto porque "sin" no es un id.
        filterCycle: z.string().optional(),
        search: z.string().optional(),
      }))
      .query(async ({ input }) => {
        return await db.getBoxesPaginated(input);
      }),

    // Opciones de filtro (carga rápida)
    filterOptions: protectedProcedure.query(async () => {
      return await db.getBoxFilterOptions();
    }),

    // Obtener códigos de caja duplicados
    duplicateCodes: protectedProcedure.query(async () => {
      return await db.getDuplicateBoxCodes();
    }),

    // Obtener parcelas sin polígono
    parcelsWithoutPolygon: protectedProcedure.query(async () => {
      return await db.getParcelsWithoutPolygon();
    }),

    // Obtener parcelas con polígono (para selector)
    parcelsWithPolygon: protectedProcedure.query(async () => {
      return await db.getParcelsWithPolygon();
    }),

    // Endpoint para editor de cajas con filtros de errores
    listForEditor: adminProcedure
      .input(z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(10).max(100).default(50),
        search: z.string().optional(),
        filterError: z.enum(['all', 'duplicates', 'no_polygon', 'overweight']).optional(),
        sortBy: z.enum(['boxCode', 'parcelCode', 'parcelName', 'harvesterId', 'weight', 'submissionTime']).optional(),
        sortOrder: z.enum(['asc', 'desc']).optional(),
      }))
      .query(async ({ input }) => {
        // Obtener listas de errores
        const duplicateCodes = await db.getDuplicateBoxCodes();
        const parcelsWithoutPolygon = await db.getParcelsWithoutPolygon();
        
        const result = await db.getBoxesForEditor({
          ...input,
          duplicateCodes,
          parcelsWithoutPolygon,
        });
        
        return {
          ...result,
          duplicateCodes,
          parcelsWithoutPolygon,
        };
      }),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        return await db.getBoxById(input.id);
      }),

    sync: adminProcedure
      .input(z.object({ date: z.string().optional() }).optional())
      .mutation(async ({ input }) => {
        const { syncFromKoboAPI } = await import("./koboSync");
        const config = await db.getApiConfig();
        
        if (!config || !config.apiUrl || !config.apiToken || !config.assetId) {
          throw new TRPCError({ 
            code: "BAD_REQUEST", 
            message: "Configuración de API incompleta. Por favor configura la API primero." 
          });
        }

        // Ejecutar sincronización en segundo plano (no esperar)
        setImmediate(async () => {
          try {
            console.log('🔄 Iniciando sincronización en segundo plano...');
            const result = await syncFromKoboAPI(
              config.apiUrl, 
              config.apiToken, 
              config.assetId,
              input?.date
            );
            await db.updateLastSync();
            console.log('✅ Sincronización completada:', result);
            
            // Enviar notificación por Telegram
            try {
              const { sendSyncNotification } = await import("./telegramBot");
              await sendSyncNotification({
                trigger: "manual",
                processedCount: result.processedCount,
                totalCount: result.totalCount,
                errors: result.errors || [],
                autoResolveResult: result.autoResolveResult || null,
              });
            } catch (telegramError) {
              console.error("Error al enviar notificación Telegram:", telegramError);
            }
          } catch (error) {
            console.error('❌ Error en sincronización:', error);
            
            // Notificar error por Telegram
            try {
              const { sendSyncNotification } = await import("./telegramBot");
              await sendSyncNotification({
                trigger: "manual",
                processedCount: 0,
                totalCount: 0,
                errors: [`Error de sincronización: ${(error as any).message || error}`],
              });
            } catch (telegramError) {
              console.error("Error al enviar notificación Telegram:", telegramError);
            }
          }
        });
        
        // Devolver inmediatamente
        return { 
          message: "Sincronización iniciada en segundo plano",
          status: "started"
        };
      }),

    uploadExcel: adminProcedure
      .input(z.object({ 
        filePath: z.string(),
        fileName: z.string(),
        downloadPhotos: z.boolean().optional().default(true)
      }))
      .mutation(async ({ input, ctx }) => {
        const { processExcelFile } = await import("./excelProcessor");
        const config = await db.getApiConfig();
        
        if (!config || !config.apiUrl || !config.apiToken || !config.assetId) {
          throw new TRPCError({ 
            code: "BAD_REQUEST", 
            message: "Configuración de API incompleta. Por favor configura la API primero." 
          });
        }

        const result = await processExcelFile(
          input.filePath,
          input.fileName,
          ctx.user.id,
          config,
          input.downloadPhotos
        );
        
        return result;
      }),

    // Endpoint para importar datos históricos con hora exacta desde columna 'start'
    uploadHistorical: adminProcedure
      .input(z.object({ 
        filePath: z.string(),
        fileName: z.string(),
        downloadPhotos: z.boolean().optional().default(false)
      }))
      .mutation(async ({ input, ctx }) => {
        const { processHistoricalExcelFile } = await import("./historicalDataSync");
        const config = await db.getApiConfig();
        
        const result = await processHistoricalExcelFile(
          input.filePath,
          input.fileName,
          ctx.user.id,
          config || { apiUrl: '', apiToken: '', assetId: '' },
          input.downloadPhotos
        );
        
        return result;
      }),

    uploadJson: adminProcedure
      .input(z.object({ jsonData: z.any() }))
      .mutation(async ({ input }) => {
        const { processKoboData } = await import("./koboSync");
        const result = await processKoboData(input.jsonData);
        await db.updateLastSync();
        return result;
      }),

    clearAll: adminProcedure
      .mutation(async () => {
        await db.clearAllBoxes();
        return { success: true, message: "Todas las cajas han sido eliminadas" };
      }),

    update: adminProcedure
      .input(z.object({
        id: z.number(),
        boxCode: z.string(),
        harvesterId: z.number(),
        parcelCode: z.string(),
        parcelName: z.string(),
        weight: z.number(),
        submissionTime: z.string(),
      }))
      .mutation(async ({ input }) => {
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
        
        // Obtener la caja actual para guardar el código original si aún no se ha editado
        const currentBox = await database.select().from(boxes).where(eq(boxes.id, input.id)).limit(1);
        const originalCode = currentBox[0]?.originalBoxCode || currentBox[0]?.boxCode || null;
        
        await database.update(boxes)
          .set({
            boxCode: input.boxCode,
            harvesterId: input.harvesterId,
            parcelCode: input.parcelCode,
            parcelName: input.parcelName,
            weight: input.weight,
            submissionTime: new Date(input.submissionTime),
            manuallyEdited: true,
            editedAt: new Date(),
            originalBoxCode: originalCode,
            updatedAt: new Date(),
          })
          .where(eq(boxes.id, input.id));

        // Si se le cambió la fecha, puede haber cambiado de ciclo
        const { sincronizarCiclosDeCajas } = await import("./ciclosDeCajas");
        await sincronizarCiclosDeCajas().catch((e) => console.error("[CiclosDeCajas] tras editar caja:", e?.message));

        return { success: true };
      }),

    // Actualizar parcela en lote
    updateParcelBatch: adminProcedure
      .input(z.object({
        boxIds: z.array(z.number()),
        parcelCode: z.string(),
        parcelName: z.string(),
      }))
      .mutation(async ({ input }) => {
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
        
        const { inArray } = await import("drizzle-orm");
        
        await database.update(boxes)
          .set({
            parcelCode: input.parcelCode,
            parcelName: input.parcelName,
            manuallyEdited: true,
            editedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(inArray(boxes.id, input.boxIds));
        
        return { success: true, updated: input.boxIds.length };
      }),

    // Actualizar cortadora en lote
    updateHarvesterBatch: adminProcedure
      .input(z.object({
        boxIds: z.array(z.number()),
        harvesterId: z.number(),
      }))
      .mutation(async ({ input }) => {
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
        
        const { inArray } = await import("drizzle-orm");
        
        await database.update(boxes)
          .set({
            harvesterId: input.harvesterId,
            manuallyEdited: true,
            editedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(inArray(boxes.id, input.boxIds));
        
        return { success: true, updated: input.boxIds.length };
      }),

    // Eliminar cajas en lote
    deleteBatch: adminProcedure
      .input(z.object({
        boxIds: z.array(z.number()),
      }))
      .mutation(async ({ input }) => {
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
        
        const { inArray } = await import("drizzle-orm");
        
        await database.delete(boxes).where(inArray(boxes.id, input.boxIds));
        
        return { success: true, deleted: input.boxIds.length };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
        
        await database.delete(boxes).where(eq(boxes.id, input.id));
        return { success: true };
      }),

    // Archivar una caja (en lugar de eliminar)
    archive: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.archiveBox(input.id);
        return { success: true };
      }),

    // Archivar múltiples cajas
    archiveBatch: adminProcedure
      .input(z.object({
        boxIds: z.array(z.number()),
      }))
      .mutation(async ({ input }) => {
        const result = await db.archiveBoxesBatch(input.boxIds);
        return { success: true, archived: result.archived };
      }),

    // Restaurar una caja archivada
    restore: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.restoreBox(input.id);
        return { success: true };
      }),

    // Obtener cajas archivadas
    listArchived: adminProcedure
      .input(z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(10).max(100).default(50),
        search: z.string().optional(),
      }))
      .query(async ({ input }) => {
        return await db.getArchivedBoxes(input);
      }),

    // Actualizar código de caja
    updateCode: adminProcedure
      .input(z.object({
        id: z.number(),
        boxCode: z.string(),
      }))
      .mutation(async ({ input }) => {
        await db.updateBoxCode(input.id, input.boxCode);
        return { success: true };
      }),

    // Auto-resolver duplicados
    autoResolveDuplicates: adminProcedure
      .mutation(async () => {
        const result = await db.autoResolveDuplicates();
        return result;
      }),

    // Restaurar múltiples cajas archivadas
    restoreBatch: adminProcedure
      .input(z.object({
        boxIds: z.array(z.number()),
      }))
      .mutation(async ({ input }) => {
        const database = await getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });
        
        const { inArray } = await import("drizzle-orm");
        
        await database.update(boxes).set({
          archived: false,
          archivedAt: null,
          updatedAt: new Date(),
        }).where(inArray(boxes.id, input.boxIds));
        
        return { success: true, restored: input.boxIds.length };
      }),
  }),

  parcels: router({
    // Cada parcela dice si es invernadero. Es un campo agregado: lo demás
    // llega exactamente igual que antes.
    list: protectedProcedure.query(async () => {
      const { idsDeInvernaderos } = await import("./invernaderos");
      const [lista, invernaderos] = await Promise.all([dbExt.getAllParcels(), idsDeInvernaderos()]);
      return lista.map((p) => ({ ...p, esInvernadero: invernaderos.has(p.id) }));
    }),

    listActive: protectedProcedure.query(async () => {
      const { idsDeInvernaderos } = await import("./invernaderos");
      const [lista, invernaderos] = await Promise.all([dbExt.getActiveParcels(), idsDeInvernaderos()]);
      return lista.map((p) => ({ ...p, esInvernadero: invernaderos.has(p.id) }));
    }),

    getByCode: protectedProcedure
      .input(z.object({ code: z.string() }))
      .query(async ({ input }) => {
        return await dbExt.getParcelByCode(input.code);
      }),

    create: adminProcedure
      .input(z.object({
        code: z.string(),
        name: z.string(),
        polygon: z.string().optional(),
        isActive: z.boolean().optional().default(true),
        esInvernadero: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        await dbExt.upsertParcel({
          code: input.code,
          name: input.name,
          // Sin polígono no se manda la columna: si el código ya existía, el
          // polígono que tenía se conserva en vez de borrarse
          polygon: input.polygon || undefined,
          isActive: input.isActive,
        });
        if (input.esInvernadero !== undefined) {
          const parcela = await dbExt.getParcelByCode(input.code);
          const { marcarInvernadero } = await import("./invernaderos");
          if (parcela) await marcarInvernadero(parcela.id, input.esInvernadero, ctx.user?.id);
        }
        return { success: true };
      }),

    update: adminProcedure
      .input(z.object({
        code: z.string(),
        name: z.string(),
        // undefined = no tocarlo. Antes el formulario mandaba solo nombre y
        // estado, y el `|| null` de aquí borraba el polígono cargado por KML
        // cada vez que alguien le corregía el nombre a una parcela.
        polygon: z.string().nullable().optional(),
        isActive: z.boolean().optional(),
        esInvernadero: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        await dbExt.upsertParcel({
          code: input.code,
          name: input.name,
          polygon: input.polygon === undefined ? undefined : input.polygon || null,
          isActive: input.isActive ?? true,
        });
        if (input.esInvernadero !== undefined) {
          const parcela = await dbExt.getParcelByCode(input.code);
          const { marcarInvernadero } = await import("./invernaderos");
          if (parcela) await marcarInvernadero(parcela.id, input.esInvernadero, ctx.user?.id);
        }
        return { success: true };
      }),

    /**
     * Guarda el polígono dibujado en el mapa (o lo quita con null).
     *
     * Se valida aquí con la misma regla que usa el dibujo: un anillo de al
     * menos tres esquinas distintas, cerrado, en GeoJSON. Es lo que hace que
     * la parcela o el invernadero cuente como zona: deja de salir como "sin
     * polígono" en los errores de cajas y aparece en los mapas.
     */
    setPolygon: adminProcedure
      .input(z.object({
        code: z.string(),
        anillo: z.array(z.array(z.number()).min(2).max(3)).max(2000).nullable(),
      }))
      .mutation(async ({ input }) => {
        const parcela = await dbExt.getParcelByCode(input.code);
        if (!parcela) throw new TRPCError({ code: "NOT_FOUND", message: "Parcela no encontrada" });
        if (input.anillo === null) {
          await dbExt.updateParcelPolygon(input.code, null);
          return { success: true, areaM2: 0 };
        }
        const { poligonoDesdeAnillo, areaEnMetros } = await import("../shared/poligonos");
        const poligono = poligonoDesdeAnillo(input.anillo);
        if (!poligono) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "El polígono necesita al menos tres esquinas distintas" });
        }
        await dbExt.updateParcelPolygon(input.code, JSON.stringify(poligono));
        return { success: true, areaM2: Math.round(areaEnMetros(poligono)) };
      }),

    toggleActive: adminProcedure
      .input(z.object({
        code: z.string(),
        isActive: z.boolean(),
      }))
      .mutation(async ({ input }) => {
        await dbExt.toggleParcelActive(input.code, input.isActive);
        return { success: true };
      }),

    delete: adminProcedure
      .input(z.object({ code: z.string() }))
      .mutation(async ({ input }) => {
        const parcela = await dbExt.getParcelByCode(input.code);
        await dbExt.deleteParcel(input.code);
        if (parcela) {
          const { olvidarInvernadero } = await import("./invernaderos");
          await olvidarInvernadero(parcela.id);
        }
        return { success: true };
      }),

    deactivateWithoutPolygon: adminProcedure.mutation(async () => {
      const allParcels = await dbExt.getAllParcels();
      let count = 0;
      for (const p of allParcels) {
        let hasPolygon = false;
        if (p.polygon) {
          try {
            const poly = typeof p.polygon === 'string' ? JSON.parse(p.polygon) : p.polygon;
            hasPolygon = poly.coordinates && poly.coordinates[0] && poly.coordinates[0].length >= 3;
          } catch { hasPolygon = false; }
        }
        if (!hasPolygon && p.isActive) {
          await dbExt.toggleParcelActive(p.code, false);
          count++;
        }
      }
      return { success: true, deactivated: count };
    }),

    uploadKML: adminProcedure
      .input(z.object({
        fileContent: z.string(),
        fileType: z.enum(['kml', 'kmz']),
      }))
      .mutation(async ({ input }) => {
        const { parseKML, parseKMZ } = await import("./kmlParser");
        
        let polygons;
        if (input.fileType === 'kml') {
          polygons = await parseKML(input.fileContent);
        } else {
          const buffer = Buffer.from(input.fileContent, 'base64');
          polygons = await parseKMZ(buffer);
        }

        // Insertar o actualizar parcelas con polígonos en formato GeoJSON
        for (const poly of polygons) {
          await dbExt.upsertParcel({
            code: poly.code,
            name: poly.name,
            polygon: JSON.stringify({
              type: 'Polygon',
              coordinates: poly.coordinates
            }),
            isActive: true,
          });
        }

        return { 
          success: true, 
          parcelsProcessed: polygons.length,
          parcels: polygons.map(p => ({ code: p.code, name: p.name }))
        };
      }),
  }),

  uploadErrors: router({
    listByBatch: adminProcedure
      .input(z.object({ batchId: z.string() }))
      .query(async ({ input }) => {
        return await dbExt.getUploadErrorsByBatch(input.batchId);
      }),

    listAll: adminProcedure
      .input(z.object({ limit: z.number().optional().default(100) }))
      .query(async ({ input }) => {
        return await dbExt.getAllUploadErrors(input.limit);
      }),

    listUnresolved: adminProcedure.query(async () => {
      return await dbExt.getUnresolvedErrors();
    }),

    markResolved: adminProcedure
      .input(z.object({ errorId: z.number() }))
      .mutation(async ({ input }) => {
        await dbExt.markErrorAsResolved(input.errorId);
        return { success: true };
      }),

    delete: adminProcedure
      .input(z.object({ errorId: z.number() }))
      .mutation(async ({ input }) => {
        await dbExt.deleteUploadError(input.errorId);
        return { success: true };
      }),

    correctAndSave: adminProcedure
      .input(z.object({
        errorId: z.number(),
        boxCode: z.string(),
        parcelCode: z.string(),
        harvesterId: z.number(),
        weightKg: z.number(),
        photoUrl: z.string().optional(),
        latitude: z.number().optional(),
        longitude: z.number().optional(),
        collectedAt: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        console.log('\u2699\ufe0f Corrigiendo error ID:', input.errorId);
        console.log('\ud83d\udce6 Datos de la caja:', input);
        
        const database = await getDb();
        if (!database) {
          console.error('\u274c Base de datos no disponible');
          throw new Error('Base de datos no disponible');
        }

        try {
          // Verificar que la caja no exista ya
          const existingBox = await database.select().from(boxes).where(eq(boxes.boxCode, input.boxCode)).limit(1);
          if (existingBox.length > 0) {
            console.error('\u26a0\ufe0f Caja duplicada:', input.boxCode);
            throw new Error(`La caja ${input.boxCode} ya existe en la base de datos`);
          }

          // Verificar o crear la parcela
          let parcel = await database.select().from(parcels).where(eq(parcels.code, input.parcelCode)).limit(1);
          if (parcel.length === 0) {
            console.log('\ud83c\udf3f Creando nueva parcela:', input.parcelCode);
            await database.insert(parcels).values({
              code: input.parcelCode,
              name: input.parcelCode,
              polygon: null,
              isActive: true,
            });
          } else {
            console.log('\u2713 Parcela ya existe:', input.parcelCode);
          }

          // Verificar o crear la cortadora
          let harvester = await database.select().from(harvesters).where(eq(harvesters.id, input.harvesterId)).limit(1);
          if (harvester.length === 0) {
            console.log('\ud83d\udc69\u200d\ud83c\udf3e Creando nueva cortadora:', input.harvesterId);
            await database.insert(harvesters).values({
              id: input.harvesterId,
              number: input.harvesterId,
              customName: `Cortadora ${input.harvesterId}`,
            });
          } else {
            console.log('\u2713 Cortadora ya existe:', input.harvesterId);
          }

          // Obtener el nombre de la parcela
          const parcelData = await database.select().from(parcels).where(eq(parcels.code, input.parcelCode)).limit(1);
          const parcelName = parcelData.length > 0 ? parcelData[0].name : input.parcelCode;

          // Insertar la caja corregida
          console.log('\ud83d\udce6 Insertando caja en la base de datos...');
          await database.insert(boxes).values({
            boxCode: input.boxCode,
            parcelCode: input.parcelCode,
            parcelName: parcelName,
            harvesterId: input.harvesterId,
            weight: input.weightKg,
            photoUrl: input.photoUrl || null,
            latitude: input.latitude || null,
            longitude: input.longitude || null,
            collectedAt: input.collectedAt ? new Date(input.collectedAt) : new Date(),
          });
          console.log('\u2705 Caja insertada exitosamente:', input.boxCode);

          // Marcar el error como resuelto
          console.log('\u2705 Marcando error como resuelto...');
          await dbExt.markErrorAsResolved(input.errorId);
          console.log('\u2705 Error resuelto exitosamente');

          return { success: true, boxCode: input.boxCode };
        } catch (error) {
          console.error('\u274c Error al corregir y guardar:', error);
          throw error;
        }
      }),

    clearResolved: adminProcedure.mutation(async () => {
      await dbExt.clearResolvedErrors();
      return { success: true };
    }),

    clearAll: adminProcedure.mutation(async () => {
      await dbExt.clearAllErrors();
      return { success: true };
    }),

    getStatsByBatch: adminProcedure
      .input(z.object({ batchId: z.string() }))
      .query(async ({ input }) => {
        return await dbExt.getErrorStatsByBatch(input.batchId);
      }),
  }),

  uploadBatches: router({
    list: adminProcedure
      .input(z.object({ limit: z.number().optional().default(50) }))
      .query(async ({ input }) => {
        return await dbExt.getAllUploadBatches(input.limit);
      }),

    getById: adminProcedure
      .input(z.object({ batchId: z.string() }))
      .query(async ({ input }) => {
        return await dbExt.getUploadBatchById(input.batchId);
      }),

    delete: adminProcedure
      .input(z.object({ batchId: z.string() }))
      .mutation(async ({ input }) => {
        await dbExt.deleteUploadBatch(input.batchId);
        return { success: true };
      }),
  }),

  harvesters: router({
    list: protectedProcedure.query(async () => {
      return await db.getAllHarvesters();
    }),

    updateName: adminProcedure
      .input(z.object({ harvesterId: z.number(), customName: z.string() }))
      .mutation(async ({ input }) => {
        await db.upsertHarvester({ number: input.harvesterId, customName: input.customName });
        return { success: true };
      }),

    // ── Nombres por ciclo (ver shared/cortadoras.ts) ──
    // El número se reparte de nuevo cada temporada: cada ciclo puede llamar
    // distinto a la misma cortadora. updateName de arriba sigue siendo el
    // nombre general, el que usa un ciclo que no tenga los suyos.
    nombresPorCiclo: protectedProcedure.query(async () => {
      const { nombresPorCiclo } = await import("./cortadoras");
      return await nombresPorCiclo();
    }),

    usoEnCiclo: protectedProcedure
      .input(z.object({ cycleId: z.number() }))
      .query(async ({ input }) => {
        const { usoEnCiclo } = await import("./cortadoras");
        return await usoEnCiclo(input.cycleId);
      }),

    setNombreEnCiclo: adminProcedure
      .input(z.object({ cycleId: z.number(), harvesterNumber: z.number().int(), name: z.string().max(255) }))
      .mutation(async ({ input }) => {
        const { guardarNombreEnCiclo } = await import("./cortadoras");
        return await guardarNombreEnCiclo(input.cycleId, input.harvesterNumber, input.name);
      }),

    copiarNombres: adminProcedure
      .input(z.object({ desdeCicloId: z.number(), haciaCicloId: z.number() }))
      .mutation(async ({ input }) => {
        const { copiarNombres } = await import("./cortadoras");
        return await copiarNombres(input.desdeCicloId, input.haciaCicloId);
      }),
  }),

  usersAdmin: router({
    list: adminProcedure.query(async () => {
      return await db.getAllUsers();
    }),

    updateRole: adminProcedure
      .input(z.object({ userId: z.number(), role: z.enum(["user", "admin"]) }))
      .mutation(async ({ input }) => {
        await db.updateUserRole(input.userId, input.role);
        return { success: true };
      }),

    updatePermissions: adminProcedure
      .input(z.object({
        userId: z.number(),
        // Permisos dinámicos - acepta cualquier campo canView*
        permissions: z.record(z.string(), z.boolean()),
      }))
      .mutation(async ({ input }) => {
        // Qué es un permiso lo decide el esquema, no un prefijo escrito aquí:
        // con "canView" se caía canWeighBoxes, que no es una pantalla sino la
        // facultad de escribir cajas desde la báscula.
        const validPermissions: Record<string, boolean> = {};
        for (const [key, value] of Object.entries(input.permissions)) {
          if (db.esCampoDePermiso(key)) {
            validPermissions[key] = value;
          }
        }
        await db.updateUserPermissions(input.userId, validPermissions);
        return { success: true };
      }),

    create: adminProcedure
      .input(
        z.object({
          name: z.string(),
          email: z.string().email(),
          password: z.string().min(6),
          role: z.enum(["user", "admin"]).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const hashedPassword = await hashPassword(input.password);
        await db.createManualUser({
          name: input.name,
          email: input.email,
          password: hashedPassword,
          role: input.role,
        });
        return { success: true };
      }),

    delete: adminProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // No permitir que el admin se elimine a sí mismo
        if (ctx.user && ctx.user.id === input.userId) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "No puedes eliminarte a ti mismo" });
        }
        await db.deleteUser(input.userId);
        return { success: true };
      }),

    changePassword: adminProcedure
      .input(z.object({
        userId: z.number(),
        newPassword: z.string().min(6),
      }))
      .mutation(async ({ input }) => {
        const hashedPassword = await hashPassword(input.newPassword);
        await db.changeUserPassword(input.userId, hashedPassword);
        return { success: true };
      }),

    // Logs de actividad
    activityLogs: adminProcedure
      .input(z.object({ userId: z.number().optional(), limit: z.number().optional() }))
      .query(async ({ input }) => {
        if (input.userId) {
          return await db.getUserActivityLogs(input.userId, input.limit || 100);
        }
        return await db.getAllActivityLogs(input.limit || 200);
      }),

    activitySummary: adminProcedure.query(async () => {
      return await db.getUserActivitySummary();
    }),

    userTopPages: adminProcedure
      .input(z.object({ userId: z.number() }))
      .query(async ({ input }) => {
        return await db.getUserTopPages(input.userId);
      }),

    // Qué se está haciendo desde la app de campo y cuánto se comprimen las fotos
    appUsage: adminProcedure
      .input(z.object({ days: z.number().min(1).max(365).optional() }).optional())
      .query(async ({ input }) => {
        return await db.getAppUsageSummary(input?.days ?? 30);
      }),
  }),

  // Perfil de usuario (accesible por el propio usuario)
  profile: router({
    get: protectedProcedure.query(async ({ ctx }) => {
      if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
      const user = await db.getUserById(ctx.user.id);
      if (!user) throw new TRPCError({ code: "NOT_FOUND" });
      return {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        bio: user.bio || "",
        phone: user.phone || "",
        avatarColor: user.avatarColor || "#16a34a",
        avatarEmoji: user.avatarEmoji || "🌿",
        createdAt: user.createdAt,
        lastSignedIn: user.lastSignedIn,
      };
    }),

    update: protectedProcedure
      .input(z.object({
        name: z.string().min(1).optional(),
        bio: z.string().max(255).optional(),
        phone: z.string().max(32).optional(),
        avatarColor: z.string().optional(),
        avatarEmoji: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
        await db.updateUserProfile(ctx.user.id, input);
        return { success: true };
      }),

    changePassword: protectedProcedure
      .input(z.object({
        currentPassword: z.string(),
        newPassword: z.string().min(6),
      }))
      .mutation(async ({ input, ctx }) => {
        if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
        const user = await db.getUserById(ctx.user.id);
        if (!user) throw new TRPCError({ code: "NOT_FOUND" });
        
        const isValid = await comparePassword(input.currentPassword, user.password);
        if (!isValid) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "La contrase\u00f1a actual es incorrecta" });
        }
        
        const hashedPassword = await hashPassword(input.newPassword);
        await db.changeUserPassword(ctx.user.id, hashedPassword);
        return { success: true };
      }),

    // Log de actividad (el usuario registra su propia actividad)
    logActivity: protectedProcedure
      .input(z.object({
        action: z.enum(["login", "logout", "page_view", "page_leave"]),
        page: z.string().optional(),
        pageName: z.string().optional(),
        sessionId: z.string().optional(),
        durationSeconds: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        if (!ctx.user) return { success: false };
        await db.logUserActivity({
          userId: ctx.user.id,
          action: input.action,
          page: input.page,
          pageName: input.pageName,
          sessionId: input.sessionId,
          durationSeconds: input.durationSeconds,
        });
        return { success: true };
      }),

    myActivity: protectedProcedure
      .input(z.object({ limit: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        if (!ctx.user) return [];
        return await db.getUserActivityLogs(ctx.user.id, input.limit || 50);
      }),
  }),

  locationConfig: router({
    get: protectedProcedure.query(async () => {
      return await dbExt.getLocationConfig();
    }),

    save: adminProcedure
      .input(z.object({
        locationName: z.string(),
        latitude: z.string(),
        longitude: z.string(),
        timezone: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        await dbExt.upsertLocationConfig(input);
        return { success: true };
      }),
  }),

  weather: router({
    // Obtener clima para una fecha específica (histórico, actual o pronóstico)
    getForDate: protectedProcedure
      .input(z.object({ date: z.string() }))
      .query(async ({ input }) => {
        const { getWeatherForDate, getCurrentWeather } = await import("./weatherService");
        const locationConfig = await dbExt.getLocationConfig();
        if (!locationConfig) throw new Error("Configuración de ubicación no encontrada.");
        
        const today = new Date().toISOString().split("T")[0];
        
        // Si es hoy, usar getCurrentWeather para datos en tiempo real
        if (input.date === today) {
          const current = await getCurrentWeather(locationConfig.latitude, locationConfig.longitude, locationConfig.timezone);
          if (current) {
            return {
              date: today,
              conditionText: current.conditionText,
              temperature: Math.round(current.temperature),
              humidity: current.humidity,
              windSpeed: current.windSpeed,
              precipitation: current.precipitation,
              isRealtime: true,
            };
          }
        }
        
        // Para otras fechas, usar getWeatherForDate (histórico o pronóstico)
        const weather = await getWeatherForDate(locationConfig.latitude, locationConfig.longitude, input.date, locationConfig.timezone);
        if (weather) {
          return {
            date: weather.date,
            conditionText: `Temp: ${weather.temperatureMin.toFixed(0)}°C - ${weather.temperatureMax.toFixed(0)}°C`,
            temperature: Math.round(weather.temperatureMean),
            temperatureMax: weather.temperatureMax,
            temperatureMin: weather.temperatureMin,
            isRealtime: false,
          };
        }
        return null;
      }),

    getForDateRange: protectedProcedure
      .input(z.object({
        startDate: z.string(),
        endDate: z.string(),
      }))
      .query(async ({ input }) => {
        const { getWeatherData } = await import("./weatherService");
        const locationConfig = await dbExt.getLocationConfig();
        
        if (!locationConfig) {
          throw new Error("Configuración de ubicación no encontrada. Configure la ubicación en Ajustes.");
        }
        
        const weatherData = await getWeatherData(
          locationConfig.latitude,
          locationConfig.longitude,
          input.startDate,
          input.endDate,
          locationConfig.timezone
        );
        
        return weatherData;
      }),
    
    getForecast: protectedProcedure
      .query(async () => {
        const { getWeatherForecast } = await import("./weatherService");
        const locationConfig = await dbExt.getLocationConfig();
        
        if (!locationConfig) {
          throw new Error("Configuración de ubicación no encontrada. Configure la ubicación en Ajustes.");
        }
        
        const forecastData = await getWeatherForecast(
          locationConfig.latitude,
          locationConfig.longitude,
          2, // próximos 2 días
          locationConfig.timezone
        );
        
        return forecastData;
      }),
    
    getCurrent: protectedProcedure
      .query(async () => {
        const { getCurrentWeather } = await import("./weatherService");
        const locationConfig = await dbExt.getLocationConfig();
        
        if (!locationConfig) {
          throw new Error("Configuración de ubicación no encontrada. Configure la ubicación en Ajustes.");
        }
        
        const currentWeather = await getCurrentWeather(
          locationConfig.latitude,
          locationConfig.longitude,
          locationConfig.timezone
        );
        
        return currentWeather;
      }),
    
    getExtendedForecast: protectedProcedure
      .input(z.object({
        days: z.number().min(1).max(16).default(7),
      }).optional())
      .query(async ({ input }) => {
        const { getExtendedForecast } = await import("./weatherService");
        const locationConfig = await dbExt.getLocationConfig();
        
        if (!locationConfig) {
          throw new Error("Configuración de ubicación no encontrada. Configure la ubicación en Ajustes.");
        }
        
        const forecast = await getExtendedForecast(
          locationConfig.latitude,
          locationConfig.longitude,
          input?.days || 7,
          locationConfig.timezone
        );
        
        return forecast;
      }),
    
    /**
     * Clima aplicado a la planeación de labores: qué clima hubo en cada labor
     * ya hecha, qué clima habrá en las planeadas, y en qué momento del ciclo
     * estamos (para poner la cosecha al frente cuando es temporada).
     */
    planner: protectedProcedure
      .input(z.object({
        pastDays: z.number().min(1).max(365).optional(),
        aheadDays: z.number().min(1).max(16).optional(),
      }).optional())
      .query(async ({ input }) => {
        const { getWeatherPlanner } = await import("./weatherPlanner");
        return getWeatherPlanner(input?.pastDays ?? 30, input?.aheadDays ?? 7);
      }),

    getHistoricalDetailed: protectedProcedure
      .input(z.object({
        startDate: z.string(),
        endDate: z.string(),
      }))
      .query(async ({ input }) => {
        const { getHistoricalWeatherDetailed } = await import("./weatherService");
        const locationConfig = await dbExt.getLocationConfig();
        
        if (!locationConfig) {
          throw new Error("Configuración de ubicación no encontrada. Configure la ubicación en Ajustes.");
        }
        
        const historical = await getHistoricalWeatherDetailed(
          locationConfig.latitude,
          locationConfig.longitude,
          input.startDate,
          input.endDate,
          locationConfig.timezone
        );
        
        return historical;
      }),
  }),

  analytics: router({
    getAvailableDates: protectedProcedure
      .query(async () => {
        const dates = await db.getAvailableDates();
        return dates;
      }),
    
    getStats: protectedProcedure
      .input(
        z
          .object({
            startDate: z.string().optional(),
            endDate: z.string().optional(),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const boxes = await db.getBoxesWithFilters(input?.startDate, input?.endDate);
        
        if (boxes.length === 0) {
          return null;
        }

        const total = boxes.length;
        // Convertir peso de gramos a kilogramos
        const totalWeight = boxes.reduce((sum, box) => sum + box.weight, 0) / 1000;
        
        const firstQuality = boxes.filter(b => b.harvesterId !== 98 && b.harvesterId !== 99).length;
        const secondQuality = boxes.filter(b => b.harvesterId === 98).length;
        const waste = boxes.filter(b => b.harvesterId === 99).length;
        
        // Calcular peso de primera calidad en kg
        const firstQualityWeight = boxes
          .filter(b => b.harvesterId !== 98 && b.harvesterId !== 99)
          .reduce((sum, box) => sum + box.weight, 0) / 1000;
        
        const firstQualityPercent = ((firstQuality / total) * 100).toFixed(1);
        const secondQualityPercent = ((secondQuality / total) * 100).toFixed(1);
        const wastePercent = ((waste / total) * 100).toFixed(1);

        // Estadísticas por parcela
        const parcelMap = new Map();
        boxes.forEach(box => {
          if (!parcelMap.has(box.parcelCode)) {
            parcelMap.set(box.parcelCode, {
              parcelCode: box.parcelCode,
              parcelName: box.parcelName,
              parcelId: null as number | null,
              total: 0,
              weight: 0,
              firstQuality: 0,
              secondQuality: 0,
              waste: 0,
              firstQualityWeight: 0,
              secondQualityWeight: 0,
              wasteWeight: 0,
              productiveHectares: null as number | null,
              productiveTrees: null as number | null,
            });
          }
          const parcel = parcelMap.get(box.parcelCode);
          parcel.total++;
          parcel.weight += box.weight;
          if (box.harvesterId === 98) {
            parcel.secondQuality++;
            parcel.secondQualityWeight += box.weight;
          } else if (box.harvesterId === 99) {
            parcel.waste++;
            parcel.wasteWeight += box.weight;
          } else {
            parcel.firstQuality++;
            parcel.firstQualityWeight += box.weight;
          }
        });

        // Enriquecer con datos de parcela (id, hectáreas, árboles)
        const database = await db.getDb();
        if (database) {
          const allParcels = await database.select().from(parcels);
          const allDetails = await database.select().from(parcelDetails);
          for (const [code, stats] of parcelMap) {
            const p = allParcels.find((pp: any) => pp.code === code);
            if (p) {
              stats.parcelId = p.id;
              const det = allDetails.find((d: any) => d.parcelId === p.id);
              if (det) {
                stats.productiveHectares = det.productiveHectares ? parseFloat(det.productiveHectares) : null;
                stats.productiveTrees = det.productiveTrees ?? null;
              }
            }
          }
        }

        // Estadísticas por cortadora
        const harvesterMap = new Map();
        boxes.forEach(box => {
          if (!harvesterMap.has(box.harvesterId)) {
            harvesterMap.set(box.harvesterId, {
              harvesterId: box.harvesterId,
              total: 0,
              weight: 0,
            });
          }
          const harvester = harvesterMap.get(box.harvesterId);
          harvester.total++;
          harvester.weight += box.weight;
        });
        
        // Nombres de cortadoras según el ciclo de cada caja: el número se
        // reparte de nuevo cada temporada (ver shared/cortadoras.ts)
        const { cargarNombrador, diaLocal } = await import("./cortadoras");
        const { nombrador, cicloDeDia } = await cargarNombrador();
        const ciclosDeCadaUna = new Map<number, Set<number | null>>();
        for (const box of boxes) {
          const ciclos = ciclosDeCadaUna.get(box.harvesterId) ?? new Set<number | null>();
          ciclos.add(cicloDeDia(diaLocal(box.submissionTime)));
          ciclosDeCadaUna.set(box.harvesterId, ciclos);
        }
        const harvesterStats = Array.from(harvesterMap.values()).map(stat => ({
          ...stat,
          harvesterName: nombrador.enCiclos(stat.harvesterId, ciclosDeCadaUna.get(stat.harvesterId) ?? [null]),
        }));

        // Estadísticas por hora del día (zona horaria de México UTC-6)
        const hourlyMap = new Map();
        boxes.forEach(box => {
          // Convertir a zona horaria de México (America/Mexico_City)
          const date = new Date(box.submissionTime);
          const mexicoTime = new Date(date.toLocaleString('en-US', { timeZone: 'America/Mexico_City' }));
          const hour = mexicoTime.getHours();
          
          if (!hourlyMap.has(hour)) {
            hourlyMap.set(hour, {
              hour,
              totalBoxes: 0,
              totalWeight: 0,
            });
          }
          const hourData = hourlyMap.get(hour);
          hourData.totalBoxes++;
          hourData.totalWeight += box.weight;
        });
        
        // Ordenar por hora y convertir a array
        const hourlyStats = Array.from(hourlyMap.values()).sort((a, b) => a.hour - b.hour);

        return {
          total,
          totalWeight,
          firstQuality,
          firstQualityWeight,
          secondQuality,
          waste,
          firstQualityPercent,
          secondQualityPercent,
          wastePercent,
          parcelStats: Array.from(parcelMap.values()),
          harvesterStats,
          hourlyStats,
        };
      }),
  }),

  system: router({
    notifyOwner: protectedProcedure
      .input(z.object({ title: z.string(), content: z.string() }))
      .mutation(async () => {
        // Placeholder para notificaciones
        return { success: true };
      }),
  }),

  // ============ WebODM ============
  webodm: router({
    getConfig: adminProcedure.query(async () => {
      const config = await webodm.getWebodmConfig();
      if (!config) return null;
      return { id: config.id, serverUrl: config.serverUrl, username: config.username, hasPassword: !!config.password, hasToken: !!config.token };
    }),

    saveConfig: adminProcedure
      .input(z.object({ serverUrl: z.string().url(), username: z.string().min(1), password: z.string().min(1) }))
      .mutation(async ({ input }) => {
        await webodm.saveWebodmConfig(input);
        return { success: true };
      }),

    testConnection: adminProcedure.mutation(async () => {
      return webodm.testWebodmConnection();
    }),

    getProjects: protectedProcedure.query(async () => {
      return webodm.getOdmProjects();
    }),

    getProjectTasks: protectedProcedure
      .input(z.object({ projectId: z.number() }))
      .query(async ({ input }) => {
        return webodm.getOdmProjectTasks(input.projectId);
      }),

    getTaskTileUrls: protectedProcedure
      .input(z.object({ projectId: z.number(), taskUuid: z.string(), availableAssets: z.array(z.string()) }))
      .query(async ({ input }) => {
        return webodm.getOdmTaskTileUrls(input.projectId, input.taskUuid, input.availableAssets);
      }),

    getTileUrl: protectedProcedure
      .input(z.object({ projectId: z.number(), taskUuid: z.string(), type: z.enum(["orthophoto", "dsm", "dtm"]).default("orthophoto") }))
      .query(async ({ input }) => {
        const url = await webodm.getOdmTileUrl(input.projectId, input.taskUuid, input.type);
        return { url };
      }),

    // Mapeo parcela <-> proyecto ODM
    getMappings: protectedProcedure.query(async () => {
      return webodm.getParcelOdmMappings();
    }),

    getMapping: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        return webodm.getParcelOdmMapping(input.parcelId);
      }),

    saveMapping: adminProcedure
      .input(z.object({ parcelId: z.number(), odmProjectId: z.number(), odmProjectName: z.string().optional() }))
      .mutation(async ({ input }) => {
        await webodm.saveParcelOdmMapping(input.parcelId, input.odmProjectId, input.odmProjectName);
        return { success: true };
      }),

    deleteMapping: adminProcedure
      .input(z.object({ parcelId: z.number() }))
      .mutation(async ({ input }) => {
        await webodm.deleteParcelOdmMapping(input.parcelId);
        return { success: true };
      }),
  }),

  // ============ Detalles de Parcela & Análisis ============
  parcelAnalysis: router({
    getDetails: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        return webodm.getParcelDetails(input.parcelId);
      }),

    getAllDetails: protectedProcedure.query(async () => {
      return webodm.getAllParcelDetails();
    }),

    saveDetails: adminProcedure
      .input(z.object({
        parcelId: z.number(),
        totalHectares: z.string().nullable().optional(),
        productiveHectares: z.string().nullable().optional(),
        treeDensityPerHectare: z.string().nullable().optional(),
        totalTrees: z.number().nullable().optional(),
        productiveTrees: z.number().nullable().optional(),
        newTrees: z.number().nullable().optional(),
        cropId: z.number().nullable().optional(),
        varietyId: z.number().nullable().optional(),
        establishedAt: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const { parcelId, ...data } = input;
        await webodm.saveParcelDetails(parcelId, data);
        return { success: true };
      }),

    // Notas de parcela
    getNotes: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        return webodm.getParcelNotes(input.parcelId);
      }),

    addNote: protectedProcedure
      .input(z.object({ parcelId: z.number(), content: z.string().min(1) }))
      .mutation(async ({ input, ctx }) => {
        if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
        return webodm.addParcelNote(input.parcelId, ctx.user.id, input.content);
      }),

    deleteNote: protectedProcedure
      .input(z.object({ noteId: z.number() }))
      .mutation(async ({ input }) => {
        return webodm.deleteParcelNote(input.noteId);
      }),

    getHarvestStats: protectedProcedure
      .input(z.object({ parcelCode: z.string() }))
      .query(async ({ input }) => {
        return webodm.getParcelHarvestStats(input.parcelCode);
      }),

    getDailyHarvest: protectedProcedure
      .input(z.object({ parcelCode: z.string() }))
      .query(async ({ input }) => {
        return webodm.getParcelDailyHarvest(input.parcelCode);
      }),
  }),

  // CRUD de Cultivos y Variedades
  crops: router({
    list: protectedProcedure.query(async () => {
      return webodm.getAllCrops();
    }),

    create: adminProcedure
      .input(z.object({ name: z.string().min(1), description: z.string().nullable().optional() }))
      .mutation(async ({ input }) => {
        return webodm.createCrop(input);
      }),

    update: adminProcedure
      .input(z.object({ id: z.number(), name: z.string().min(1).optional(), description: z.string().nullable().optional(), isActive: z.boolean().optional() }))
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        return webodm.updateCrop(id, data);
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        return webodm.deleteCrop(input.id);
      }),

    createVariety: adminProcedure
      .input(z.object({ cropId: z.number(), name: z.string().min(1), description: z.string().nullable().optional() }))
      .mutation(async ({ input }) => {
        return webodm.createVariety(input);
      }),

    updateVariety: adminProcedure
      .input(z.object({ id: z.number(), name: z.string().min(1).optional(), description: z.string().nullable().optional(), isActive: z.boolean().optional() }))
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        return webodm.updateVariety(id, data);
      }),

    deleteVariety: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        return webodm.deleteVariety(input.id);
      }),
  }),

  // ===== CICLOS DE PRODUCCIÓN =====
  // El higo se maneja por ciclos que inician con la poda/dormancia y terminan
  // después de la cosecha. La pertenencia de cajas/actividades se resuelve por
  // rango de fechas (sin FKs en boxes), así los datos históricos no se tocan.
  cycles: router({
    /**
     * Los ciclos con el pedazo de calendario que le toca a cada uno.
     *
     * Es lo más barato que hay aquí: no toca la tabla de cajas. Existe para las
     * pantallas que agrupan cajas en el navegador y necesitan saber a qué
     * cosecha pertenece cada fecha — `overview` haría el trabajo, pero corre
     * las estadísticas completas de cada ciclo para devolver cuatro fechas.
     */
    rangos: protectedProcedure.query(async () => {
      return await db.getCiclosDeCajas();
    }),

    // Vista integral: todos los ciclos con sus estadísticas de cosecha,
    // el ciclo activo, si su cosecha ya inició y la última poda registrada
    overview: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      const allCycles = await drizzle
        .select()
        .from(productionCycles)
        .orderBy(desc(productionCycles.startDate), desc(productionCycles.id));

      const today = todayMx();
      // El pedazo de calendario de cada ciclo, ya resuelto el traslape: es de
      // donde sale hasta qué día buscar su última caja
      const rangos = rangosDeCiclo(allCycles, today);

      const cycles = await Promise.all(
        allCycles.map(async (c) => {
          // La cosecha del ciclo son las cajas entre su inicio y su cierre
          // (fin de cosecha si existe; si no, fin de ciclo; si sigue abierto, hasta hoy)
          const rangeEnd = c.harvestEndDate ?? c.endDate ?? undefined;
          const stats = await db.getDashboardStats(c.startDate, rangeEnd, CAMPO);

          // Fin de cosecha: el capturado a mano o, en un ciclo que ya terminó,
          // el día de la última caja antes de que arrancara el siguiente. Un
          // ciclo en curso no tiene fin detectado: su cosecha puede seguir.
          let harvestEndDetected: string | null = c.harvestEndDate ?? null;
          if (!harvestEndDetected) {
            const ventana = ventanaDeFinDeCosecha(c.id, rangos, today);
            if (ventana) harvestEndDetected = await db.ultimoDiaConCosecha(ventana, CAMPO);
          }

          return {
            ...c,
            stats,
            // Inicio de cosecha: manual si se capturó, si no la primera caja del ciclo
            harvestStartDetected: c.harvestStartDate ?? stats?.firstDate ?? null,
            harvestEndDetected,
            isActive: !c.endDate || c.endDate >= today,
          };
        })
      );

      const activeCycle = cycles.find((c) => c.isActive) ?? null;
      // La cosecha "roba la atención" cuando el ciclo activo ya tiene cajas
      // y todavía no se marca la finalización de cosecha
      const harvestActive = !!(
        activeCycle &&
        !activeCycle.harvestEndDate &&
        activeCycle.stats &&
        activeCycle.stats.total > 0
      );

      // Detección del arranque de ciclo: última poda realizada en la libreta
      // (las planificadas o canceladas no cuentan como inicio real)
      const lastPoda = await drizzle
        .select({
          activityDate: fieldActivities.activityDate,
          activitySubtype: fieldActivities.activitySubtype,
        })
        .from(fieldActivities)
        .where(and(
          eq(fieldActivities.activityType, "poda"),
          inArray(fieldActivities.status, ["completada", "en_progreso"]),
        ))
        .orderBy(desc(fieldActivities.activityDate))
        .limit(1);

      // activityDate puede ser Date (drizzle date mode) — normalizar a "YYYY-MM-DD"
      const rawPodaDate = lastPoda[0]?.activityDate;
      const lastPodaDate = !rawPodaDate
        ? null
        : typeof rawPodaDate === "string"
          ? (rawPodaDate as string).slice(0, 10)
          : new Date(rawPodaDate as any).toISOString().slice(0, 10);

      return {
        cycles,
        activeCycleId: activeCycle?.id ?? null,
        harvestActive,
        lastPodaDate,
        lastPodaSubtype: lastPoda[0]?.activitySubtype ?? null,
      };
    }),

    /**
     * Comparativo entre ciclos para el análisis de datos.
     *
     * La gracia está en alinear la producción por SEMANA DESDE EL INICIO DE
     * COSECHA de cada ciclo: comparar por fecha de calendario no sirve porque
     * cada ciclo arranca su poda —y por lo tanto su cosecha— en momentos
     * distintos. Así se puede ver "voy adelantado o atrasado contra el ciclo
     * pasado a estas alturas" desde la primera caja del ciclo nuevo.
     */
    comparison: protectedProcedure
      .input(z.object({
        cycleIds: z.array(z.number()).max(5).optional(),
        limit: z.number().min(2).max(5).default(3),
      }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const today = todayMx();

        const allCycles = await drizzle
          .select()
          .from(productionCycles)
          .orderBy(desc(productionCycles.startDate), desc(productionCycles.id));

        const selected = input?.cycleIds?.length
          ? allCycles.filter((c) => input.cycleIds!.includes(c.id))
          : allCycles.slice(0, input?.limit ?? 3);

        const toDateStr = (v: unknown): string =>
          typeof v === "string" ? v.slice(0, 10) : new Date(v as any).toISOString().slice(0, 10);

        const cycles = await Promise.all(
          selected.map(async (c) => {
            // Fin del rango: fin de cosecha, fin de ciclo, o hoy si sigue abierto
            const rangeEnd = c.harvestEndDate ?? c.endDate ?? today;
            const stats = await db.getDashboardStats(c.startDate, c.harvestEndDate ?? c.endDate ?? undefined, CAMPO);

            // Inicio de cosecha: el capturado a mano o la primera caja del ciclo
            const harvestStart = c.harvestStartDate
              ?? (stats?.firstDate ? toDateStr(stats.firstDate) : null);

            // Curva alineada: semana 0 = primera semana de cosecha del ciclo
            let curve: { week: number; boxes: number; kg: number; firstQualityKg: number }[] = [];
            // Misma idea que la curva semanal, pero por mes de cosecha: es la
            // unidad en la que el productor piensa la temporada
            let monthCurve: { month: number; boxes: number; kg: number; firstQualityKg: number }[] = [];
            let byParcel: { parcelCode: string; boxes: number; kg: number }[] = [];
            if (harvestStart) {
              const rows: any = await drizzle.execute(sql`
                SELECT FLOOR(DATEDIFF(DATE(submissionTime), ${harvestStart}) / 7) AS week,
                       COUNT(*) AS boxes,
                       SUM(weight) AS grams,
                       SUM(CASE WHEN harvesterId NOT IN (98, 99) THEN weight ELSE 0 END) AS firstGrams
                  FROM boxes
                 WHERE archived = 0
                   AND parcelCode NOT IN (SELECT p.code FROM greenhouses g JOIN parcels p ON p.id = g.parcelId)
                   AND DATE(submissionTime) >= ${harvestStart}
                   AND DATE(submissionTime) <= ${rangeEnd}
                 GROUP BY week
                 ORDER BY week
              `);
              const list = ((rows as any)?.[0] ?? (rows as any)?.rows ?? []) as any[];
              curve = list
                .filter((r) => Number(r.week) >= 0)
                .map((r) => ({
                  week: Number(r.week),
                  boxes: Number(r.boxes),
                  kg: Math.round(Number(r.grams || 0) / 1000 * 10) / 10,
                  firstQualityKg: Math.round(Number(r.firstGrams || 0) / 1000 * 10) / 10,
                }));

              // PERIOD_DIFF compara meses DE CALENDARIO: el mes 0 es aquel en que
              // arrancó la cosecha y el 1 el siguiente. Así cuadra con las
              // tarjetas mensuales, que también son meses de calendario;
              // TIMESTAMPDIFF contaría meses cumplidos desde el día exacto de
              // arranque y las ventanas no coincidirían.
              const monthRows: any = await drizzle.execute(sql`
                SELECT PERIOD_DIFF(DATE_FORMAT(DATE(submissionTime), '%Y%m'),
                                   DATE_FORMAT(${harvestStart}, '%Y%m')) AS month,
                       COUNT(*) AS boxes,
                       SUM(weight) AS grams,
                       SUM(CASE WHEN harvesterId NOT IN (98, 99) THEN weight ELSE 0 END) AS firstGrams
                  FROM boxes
                 WHERE archived = 0
                   AND parcelCode NOT IN (SELECT p.code FROM greenhouses g JOIN parcels p ON p.id = g.parcelId)
                   AND DATE(submissionTime) >= ${harvestStart}
                   AND DATE(submissionTime) <= ${rangeEnd}
                 GROUP BY month
                 ORDER BY month
              `);
              const mList = ((monthRows as any)?.[0] ?? (monthRows as any)?.rows ?? []) as any[];
              monthCurve = mList
                .filter((r) => Number(r.month) >= 0)
                .map((r) => ({
                  month: Number(r.month),
                  boxes: Number(r.boxes),
                  kg: Math.round(Number(r.grams || 0) / 1000 * 10) / 10,
                  firstQualityKg: Math.round(Number(r.firstGrams || 0) / 1000 * 10) / 10,
                }));

              const parcelRows: any = await drizzle.execute(sql`
                SELECT parcelCode, COUNT(*) AS boxes, SUM(weight) AS grams
                  FROM boxes
                 WHERE archived = 0
                   AND parcelCode NOT IN (SELECT p.code FROM greenhouses g JOIN parcels p ON p.id = g.parcelId)
                   AND parcelCode IS NOT NULL AND parcelCode <> ''
                   AND DATE(submissionTime) >= ${c.startDate}
                   AND DATE(submissionTime) <= ${rangeEnd}
                 GROUP BY parcelCode
                 ORDER BY grams DESC
              `);
              const pList = ((parcelRows as any)?.[0] ?? (parcelRows as any)?.rows ?? []) as any[];
              byParcel = pList.map((r) => ({
                parcelCode: String(r.parcelCode),
                boxes: Number(r.boxes),
                kg: Math.round(Number(r.grams || 0) / 1000 * 10) / 10,
              }));
            }

            // Labores del ciclo: dan contexto a las diferencias de producción
            const actRows = await drizzle
              .select({ type: fieldActivities.activityType, count: sql<number>`COUNT(*)` })
              .from(fieldActivities)
              .where(and(
                gte(fieldActivities.activityDate, c.startDate as any),
                lte(fieldActivities.activityDate, rangeEnd as any),
                eq(fieldActivities.status, "completada"),
              ))
              .groupBy(fieldActivities.activityType);
            const activities: Record<string, number> = {};
            for (const r of actRows) activities[r.type] = Number(r.count);

            const isActive = !c.endDate || c.endDate >= today;
            const daysToHarvest = harvestStart
              ? Math.round((new Date(harvestStart + "T12:00:00").getTime() - new Date(c.startDate + "T12:00:00").getTime()) / 86400000)
              : null;
            // Semanas de cosecha corridas: hasta dónde se puede comparar de tú a tú
            const harvestWeeks = curve.length > 0 ? Math.max(...curve.map((p) => p.week)) + 1 : 0;

            return {
              id: c.id,
              name: c.name,
              startDate: c.startDate,
              harvestStart,
              harvestEndDate: c.harvestEndDate,
              endDate: c.endDate,
              isActive,
              daysToHarvest,
              harvestWeeks,
              totalBoxes: stats?.total ?? 0,
              totalKg: stats ? Math.round(stats.totalWeight * 10) / 10 : 0,
              firstQualityPercent: stats?.firstQualityPercent ?? 0,
              avgKgPerBox: stats && stats.total > 0
                ? Math.round(stats.totalWeight / stats.total * 100) / 100
                : 0,
              curve,
              monthCurve,
              byParcel,
              activities,
            };
          })
        );

        // Del más reciente al más antiguo: el ciclo actual va primero
        cycles.sort((a, b) => b.startDate.localeCompare(a.startDate));
        return { cycles };
      }),

    /**
     * El último día que se cosechó antes de que arranque un ciclo en `fecha`.
     *
     * Lo usa el formulario de ciclo nuevo para decir, antes de guardar, cómo
     * quedaría cerrada la cosecha anterior: qué ciclo se cierra, cuándo fue su
     * última caja y cuántos días van sin cosecha hasta la poda.
     */
    ultimaCosechaAntesDe: protectedProcedure
      .input(z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) return null;
        const ciclos = await drizzle
          .select({ id: productionCycles.id, name: productionCycles.name, startDate: productionCycles.startDate, endDate: productionCycles.endDate })
          .from(productionCycles);
        const { ciclo, ventana } = cicloQueQuedaAtras(input.fecha, ciclos);
        const dia = await db.ultimoDiaConCosecha(ventana, CAMPO);
        return {
          dia,
          diasSinCosecha: dia
            ? Math.round((new Date(input.fecha + "T12:00:00").getTime() - new Date(dia + "T12:00:00").getTime()) / 86400000)
            : null,
          ciclo: ciclo ? { id: ciclo.id, name: ciclo.name, startDate: ciclo.startDate } : null,
          // El ciclo anterior sigue abierto: al guardar se cerrará este día
          cierre: ciclo && !ciclo.endDate ? addDaysStr(input.fecha, -1) : null,
        };
      }),

    create: adminProcedure
      .input(z.object({
        name: z.string().min(1).max(255),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        notes: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");

        // La última cosecha del ciclo que queda atrás, para decirla al guardar.
        // No se escribe en su fin de cosecha: se sigue deduciendo de las cajas
        // en cada consulta, así una caja rezagada que se sincronice después
        // también cuenta (y si alguien lo captura a mano, manda lo capturado).
        const todos = await drizzle
          .select({ id: productionCycles.id, name: productionCycles.name, startDate: productionCycles.startDate, endDate: productionCycles.endDate })
          .from(productionCycles);
        const atras = cicloQueQuedaAtras(input.startDate, todos);
        const ultimaCosecha = await db.ultimoDiaConCosecha(atras.ventana, CAMPO);

        // Cerrar automáticamente los ciclos que sigan abiertos:
        // terminan el día anterior al inicio del nuevo
        const open = await drizzle
          .select()
          .from(productionCycles)
          .where(isNull(productionCycles.endDate));

        // Un ciclo nuevo no puede iniciar antes (o el mismo día) que un ciclo abierto:
        // generaría rangos solapados y un "ciclo actual" ambiguo
        const conflicting = open.find((c) => c.startDate >= input.startDate);
        if (conflicting) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `El ciclo abierto "${conflicting.name}" inicia el ${conflicting.startDate}. El nuevo ciclo debe iniciar después; edita o elimina el anterior primero.`,
          });
        }

        const dayBefore = addDaysStr(input.startDate, -1);
        for (const c of open) {
          // Solo se fija el fin de ciclo; el fin de cosecha se deduce de las
          // cajas al consultar (ver overview) o se captura a mano
          await drizzle
            .update(productionCycles)
            .set({ endDate: dayBefore })
            .where(eq(productionCycles.id, c.id));
        }

        const result = await drizzle.insert(productionCycles).values({
          name: input.name,
          startDate: input.startDate,
          notes: input.notes || null,
          createdByUserId: ctx.user!.id,
        });

        // Las cajas desde el arranque del ciclo nuevo dejan de ser del anterior:
        // su numeración empieza de cero y solo la fecha dice de cuál son.
        const { ponerAlDiaCiclosDeCajas } = await import("./ciclosDeCajas");
        await ponerAlDiaCiclosDeCajas("ciclo nuevo");

        return {
          success: true,
          id: Number((result as any)[0].insertId),
          closedPrevious: open.length,
          ultimaCosecha: ultimaCosecha
            ? { dia: ultimaCosecha, ciclo: atras.ciclo?.name ?? null }
            : null,
        };
      }),

    update: adminProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).max(255).optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        harvestStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        harvestEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        notes: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const { id, ...data } = input;
        const updateData: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined) updateData[key] = value;
        }
        if (Object.keys(updateData).length === 0) return { success: true };

        // Validación cruzada de fechas sobre el estado resultante
        const [current] = await drizzle.select().from(productionCycles)
          .where(eq(productionCycles.id, id)).limit(1);
        if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Ciclo no encontrado" });
        const merged = { ...current, ...updateData } as typeof current;
        const checks: [string | null, string | null, string][] = [
          [merged.startDate, merged.endDate, "El fin del ciclo no puede ser anterior a su inicio"],
          [merged.startDate, merged.harvestStartDate, "El inicio de cosecha no puede ser anterior al inicio del ciclo"],
          [merged.harvestStartDate ?? merged.startDate, merged.harvestEndDate, "El fin de cosecha no puede ser anterior a su inicio"],
        ];
        for (const [from, to, message] of checks) {
          if (from && to && to < from) {
            throw new TRPCError({ code: "BAD_REQUEST", message });
          }
        }

        await drizzle.update(productionCycles).set(updateData).where(eq(productionCycles.id, id));

        // Cambiar las fechas de un ciclo cambia de qué ciclo es cada caja
        if (updateData.startDate !== undefined || updateData.endDate !== undefined) {
          const { ponerAlDiaCiclosDeCajas } = await import("./ciclosDeCajas");
          await ponerAlDiaCiclosDeCajas("fechas de ciclo");
        }
        return { success: true };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        await drizzle.delete(productionCycles).where(eq(productionCycles.id, input.id));
        const { ponerAlDiaCiclosDeCajas } = await import("./ciclosDeCajas");
        await ponerAlDiaCiclosDeCajas("ciclo borrado");
        return { success: true };
      }),
  }),

  // ===== INVERNADEROS =====
  // Parcelas marcadas como invernadero, con sus propios ciclos. Toda la lógica
  // vive en server/invernaderos.ts; aquí solo se traducen sus errores.
  invernaderos: router({
    resumen: protectedProcedure.query(async () => {
      const { resumenDeInvernaderos } = await import("./invernaderos");
      return await resumenDeInvernaderos();
    }),

    ultimaCosechaAntesDe: protectedProcedure
      .input(z.object({ parcelId: z.number(), fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
      .query(async ({ input }) => {
        const { ultimaCosechaAntesDe } = await import("./invernaderos");
        try {
          return await ultimaCosechaAntesDe(input.parcelId, input.fecha);
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "No se pudo consultar" });
        }
      }),

    crearCiclo: adminProcedure
      .input(z.object({
        parcelId: z.number(),
        name: z.string().min(1).max(255),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        notes: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { crearCiclo } = await import("./invernaderos");
        try {
          return await crearCiclo(input, ctx.user!.id);
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "No se pudo crear el ciclo" });
        }
      }),

    editarCiclo: adminProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).max(255).optional(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        harvestStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        harvestEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        notes: z.string().nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const { editarCiclo } = await import("./invernaderos");
        try {
          return await editarCiclo(input);
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "No se pudo actualizar el ciclo" });
        }
      }),

    borrarCiclo: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const { borrarCiclo } = await import("./invernaderos");
        return await borrarCiclo(input.id);
      }),

    // Ficha, cosecha, perspectiva, labores y notas de un invernadero
    analisis: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        const { analisisDeInvernadero } = await import("./invernaderos");
        try {
          return await analisisDeInvernadero(input.parcelId);
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "No se pudo armar el análisis" });
        }
      }),

    guardarFicha: adminProcedure
      .input(z.object({
        parcelId: z.number(),
        plantingType: z.string().max(32).nullable().optional(),
        potLiters: z.number().int().min(0).max(10000).nullable().optional(),
        substrate: z.string().max(128).nullable().optional(),
        structureType: z.string().max(64).nullable().optional(),
        irrigationType: z.string().max(64).nullable().optional(),
        targetKgPerPlant: z.number().min(0).max(1000).nullable().optional(),
        expectedHarvestWeeks: z.number().int().min(0).max(104).nullable().optional(),
        totalTrees: z.number().int().min(0).nullable().optional(),
        productiveTrees: z.number().int().min(0).nullable().optional(),
        newTrees: z.number().int().min(0).nullable().optional(),
        cropId: z.number().nullable().optional(),
        varietyId: z.number().nullable().optional(),
        establishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      }))
      .mutation(async ({ input }) => {
        const { guardarFicha } = await import("./invernaderos");
        const { parcelId, targetKgPerPlant, ...resto } = input;
        try {
          return await guardarFicha(parcelId, {
            ...resto,
            targetKgPerPlant: targetKgPerPlant === undefined ? undefined : targetKgPerPlant === null ? null : String(targetKgPerPlant),
          });
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "No se pudo guardar la ficha" });
        }
      }),

    // El conteo de frutos de muestra (aforo) del ciclo. Lo puede capturar
    // quien tenga acceso al invernadero: es trabajo de campo, no de admin.
    guardarAforo: protectedProcedure
      .input(z.object({
        cycleId: z.number(),
        fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
        frutosPorPlanta: z.number().min(0).max(10000).nullable(),
        pesoFrutoG: z.number().min(0).max(5000).nullable(),
      }))
      .mutation(async ({ input, ctx }) => {
        if (ctx.user?.role !== "admin" && !(ctx.user as any)?.canViewGreenhouse) {
          throw new TRPCError({ code: "FORBIDDEN", message: "No tienes acceso a los invernaderos" });
        }
        const { guardarAforo } = await import("./invernaderos");
        try {
          return await guardarAforo(input);
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "No se pudo guardar el conteo" });
        }
      }),

    // La perspectiva redactada por la IA. Es a pedido: cuesta una consulta
    perspectivaIA: protectedProcedure
      .input(z.object({ parcelId: z.number(), forzar: z.boolean().optional() }))
      .mutation(async ({ input, ctx }) => {
        if (ctx.user?.role !== "admin" && !(ctx.user as any)?.canViewGreenhouse) {
          throw new TRPCError({ code: "FORBIDDEN", message: "No tienes acceso a los invernaderos" });
        }
        const { perspectivaConIA } = await import("./invernaderos");
        try {
          return await perspectivaConIA(input.parcelId, { forzar: input.forzar });
        } catch (e: any) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e?.message || "La IA no respondió" });
        }
      }),
  }),

  // ===== RESUMEN SEMANAL CON IA =====
  // Panorama general de la semana pasada: actividades + clima + satelital + etapa del ciclo
  weeklySummary: router({
    // Último resumen generado (para el Dashboard)
    latest: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      const [row] = await drizzle.select().from(weeklySummaries)
        .orderBy(desc(weeklySummaries.weekStart), desc(weeklySummaries.id))
        .limit(1);
      return row ?? null;
    }),

    // Historial (para revisar semanas anteriores)
    list: protectedProcedure
      .input(z.object({ limit: z.number().min(1).max(26).default(8) }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        return drizzle.select().from(weeklySummaries)
          .orderBy(desc(weeklySummaries.weekStart), desc(weeklySummaries.id))
          .limit(input?.limit ?? 8);
      }),

    // Generar/regenerar manualmente (admin)
    generate: adminProcedure
      .input(z.object({ force: z.boolean().default(false) }).optional())
      .mutation(async ({ input }) => {
        // Distinguir "falta la key" de "falló la IA/red" para no confundir al admin
        let hasKey = false;
        try {
          const { getGlobalSetting } = await import("./globalSettings");
          hasKey = !!(await getGlobalSetting("deepseekApiKey"));
        } catch { /* sin key */ }
        if (!hasKey) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Falta la API key de DeepSeek. Configúrala en Ajustes → IA.",
          });
        }

        const { generateWeeklySummary, getLastSummaryError } = await import("./weeklySummaryService");
        const result = await generateWeeklySummary({ force: input?.force ?? false });
        if (!result) {
          const detail = getLastSummaryError();
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: detail
              ? `${detail.replace(/[.\s]+$/, "")}. Intenta de nuevo en unos minutos.`
              : "No se pudo generar el resumen (falla temporal de la IA o de red). Intenta de nuevo en unos minutos.",
          });
        }
        return result;
      }),
  }),

  // ===== VERSIONES DE LA APP MÓVIL =====
  appReleases: router({
    list: adminProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      return drizzle.select().from(appReleases)
        .orderBy(desc(appReleases.versionCode), desc(appReleases.id))
        .limit(20);
    }),

    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const [row] = await drizzle.select().from(appReleases).where(eq(appReleases.id, input.id)).limit(1);
        if (row) {
          try {
            const fs = await import("fs");
            if (fs.existsSync(row.filePath)) fs.unlinkSync(row.filePath);
          } catch (e) { console.error("[AppRelease] No se pudo borrar el archivo:", e); }
          await drizzle.delete(appReleases).where(eq(appReleases.id, input.id));
        }
        return { success: true };
      }),
  }),

  // Sincronización semanal de vuelos ODM
  odmSync: router({
    status: protectedProcedure.query(async () => {
      const { getOdmSyncStatus } = await import("./odmAutoSync");
      return getOdmSyncStatus();
    }),
    triggerManual: adminProcedure.mutation(async () => {
      const { triggerManualOdmSync } = await import("./odmAutoSync");
      const result = await triggerManualOdmSync();
      return result || { totalProjects: 0, totalTasks: 0, newTasks: [], completedTasks: [], processingTasks: [], failedTasks: [], parcelSummary: [] };
    }),
   }),

  // ===== LIBRETA DE CAMPO =====
  fieldNotebook: router({
    // Listar actividades con filtros
    list: protectedProcedure
      .input(z.object({
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        activityType: z.string().optional(),
        parcelId: z.number().optional(),
        status: z.string().optional(),
        // Cuenta que registró la actividad, y si se capturó desde la app o la web
        createdByUserId: z.number().optional(),
        origen: z.enum(["app", "web"]).optional(),
        // campo = la libreta de campo (sin las labores de invernadero);
        // invernadero = solo las de invernadero. Sin él, todas, como antes.
        ambito: z.enum(["campo", "invernadero"]).optional(),
      }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const filters: any[] = [];
        if (input?.activityType) filters.push(eq(fieldActivities.activityType, input.activityType as any));
        if (input?.status) filters.push(eq(fieldActivities.status, input.status as any));
        if (input?.startDate) filters.push(gte(fieldActivities.activityDate, input.startDate));
        if (input?.endDate) filters.push(lte(fieldActivities.activityDate, input.endDate));
        if (input?.createdByUserId) filters.push(eq(fieldActivities.createdByUserId, input.createdByUserId));
        // El clientUuid solo lo genera la app; la web lo deja en null
        if (input?.origen === "app") filters.push(isNotNull(fieldActivities.clientUuid));
        if (input?.origen === "web") filters.push(isNull(fieldActivities.clientUuid));

        let query = drizzle.select().from(fieldActivities).orderBy(desc(fieldActivities.activityDate), desc(fieldActivities.id));
        if (filters.length > 0) {
          query = query.where(and(...filters)) as any;
        }
        let activities = await query;

        // Se filtra ANTES de enriquecer: cada actividad cuesta seis consultas
        // más y no tiene caso pagarlas por las del otro ámbito
        if (input?.ambito) {
          const { actividadesPorAmbito, actividadEnAmbito } = await import("./invernaderos");
          const porAmbito = await actividadesPorAmbito();
          activities = activities.filter((a: any) => actividadEnAmbito(a.id, input.ambito!, porAmbito));
        }

        // Las cuentas que registraron, en una sola consulta para todas las filas
        const cuentas = await cuentasPorId(drizzle, activities.map((a: any) => a.createdByUserId));

        // Enriquecer con parcelas, productos, herramientas, fotos, asignaciones y jornadas
        const enriched = await Promise.all(activities.map(async (act) => {
          const [actParcels, actProducts, actTools, actPhotos, actAssignments, actSessions] = await Promise.all([
            drizzle.select().from(fieldActivityParcels).where(eq(fieldActivityParcels.activityId, act.id)),
            drizzle.select().from(fieldActivityProducts).where(eq(fieldActivityProducts.activityId, act.id)),
            drizzle.select().from(fieldActivityTools).where(eq(fieldActivityTools.activityId, act.id)),
            drizzle.select().from(fieldActivityPhotos).where(eq(fieldActivityPhotos.activityId, act.id)),
            drizzle.select().from(fieldActivityAssignments).where(eq(fieldActivityAssignments.activityId, act.id)),
            drizzle.select().from(fieldActivityWorkSessions).where(eq(fieldActivityWorkSessions.activityId, act.id)).orderBy(asc(fieldActivityWorkSessions.workDate)),
          ]);

          // Obtener nombres de parcelas
          let parcelNames: { id: number; name: string }[] = [];
          if (actParcels.length > 0) {
            const parcelIds = actParcels.map(p => p.parcelId);
            const parcelRows = await drizzle.select({ id: parcels.id, name: parcels.name }).from(parcels).where(inArray(parcels.id, parcelIds));
            parcelNames = parcelRows;
          }

          // Obtener nombres de colaboradores asignados
          let assignedCollaborators: { id: number; name: string; status: string }[] = [];
          if (actAssignments.length > 0) {
            const collabIds = actAssignments.map(a => a.collaboratorId);
            const collabRows = await drizzle.select({ id: collaborators.id, name: collaborators.name }).from(collaborators).where(inArray(collaborators.id, collabIds));
            assignedCollaborators = actAssignments.map(a => {
              const c = collabRows.find(cr => cr.id === a.collaboratorId);
              return { id: a.collaboratorId, name: c?.name || "Desconocido", status: a.status };
            });
          }

          return {
            ...act,
            ...autoriaDe(act, cuentas),
            parcels: parcelNames,
            products: actProducts,
            tools: actTools,
            photos: actPhotos,
            assignments: assignedCollaborators,
            workSessions: actSessions,
          };
        }));

        // Filtrar por parcelId si se especificó
        if (input?.parcelId) {
          return enriched.filter(a => a.parcels.some(p => p.id === input.parcelId));
        }
        return enriched;
      }),

    // Obtener una actividad por ID
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const [activity] = await drizzle.select().from(fieldActivities).where(eq(fieldActivities.id, input.id));
        if (!activity) throw new TRPCError({ code: "NOT_FOUND", message: "Actividad no encontrada" });

        const [actParcels, actProducts, actTools, actPhotos] = await Promise.all([
          drizzle.select().from(fieldActivityParcels).where(eq(fieldActivityParcels.activityId, activity.id)),
          drizzle.select().from(fieldActivityProducts).where(eq(fieldActivityProducts.activityId, activity.id)),
          drizzle.select().from(fieldActivityTools).where(eq(fieldActivityTools.activityId, activity.id)),
          drizzle.select().from(fieldActivityPhotos).where(eq(fieldActivityPhotos.activityId, activity.id)),
        ]);

        let parcelNames: { id: number; name: string }[] = [];
        if (actParcels.length > 0) {
          const parcelIds = actParcels.map(p => p.parcelId);
          const parcelRows = await drizzle.select({ id: parcels.id, name: parcels.name }).from(parcels).where(inArray(parcels.id, parcelIds));
          parcelNames = parcelRows;
        }

        const cuentas = await cuentasPorId(drizzle, [activity.createdByUserId]);

        return { ...activity, ...autoriaDe(activity, cuentas), parcels: parcelNames, products: actProducts, tools: actTools, photos: actPhotos };
      }),

    // Cuentas que han registrado actividades, para el filtro de la pantalla.
    // Sale de las actividades y no de la lista de usuarios: así lo puede ver
    // quien no es admin, y no aparecen cuentas que nunca capturaron nada.
    cuentasQueRegistran: protectedProcedure
      .input(z.object({ ambito: z.enum(["campo", "invernadero"]).optional() }).optional())
      .query(async ({ input }) => {
      const drizzle = await getDb();
      if (!drizzle) return [];

      let conteos: { userId: number | null; total: number; desdeApp: number }[];
      if (input?.ambito) {
        // Con ámbito se cuenta aquí: la regla de qué labor es de invernadero
        // vive en invernaderos.ts y no tiene caso repetirla en SQL
        const { actividadesPorAmbito, actividadEnAmbito } = await import("./invernaderos");
        const porAmbito = await actividadesPorAmbito();
        const filas = await drizzle
          .select({ id: fieldActivities.id, userId: fieldActivities.createdByUserId, clientUuid: fieldActivities.clientUuid })
          .from(fieldActivities);
        const porCuenta = new Map<number | null, { userId: number | null; total: number; desdeApp: number }>();
        for (const f of filas) {
          if (!actividadEnAmbito(f.id, input.ambito, porAmbito)) continue;
          const c = porCuenta.get(f.userId) ?? { userId: f.userId, total: 0, desdeApp: 0 };
          c.total++;
          if (f.clientUuid) c.desdeApp++;
          porCuenta.set(f.userId, c);
        }
        conteos = Array.from(porCuenta.values());
      } else {
        conteos = await drizzle
          .select({
            userId: fieldActivities.createdByUserId,
            total: sql<number>`COUNT(*)`,
            desdeApp: sql<number>`SUM(CASE WHEN ${fieldActivities.clientUuid} IS NOT NULL THEN 1 ELSE 0 END)`,
          })
          .from(fieldActivities)
          .groupBy(fieldActivities.createdByUserId);
      }

      const cuentas = await cuentasPorId(drizzle, conteos.map((c: any) => c.userId));

      return conteos
        .map((c: any) => {
          const cuenta = cuentas.get(Number(c.userId));
          if (!cuenta) return null;
          return { ...cuenta, total: Number(c.total) || 0, desdeApp: Number(c.desdeApp) || 0 };
        })
        .filter((c: any): c is NonNullable<typeof c> => c !== null)
        .sort((a, b) => b.total - a.total);
    }),

    // Crear nueva actividad
    create: protectedProcedure
      .input(z.object({
        activityType: z.string(),
        activitySubtype: z.string().optional(),
        description: z.string().optional(),
        performedBy: z.string().optional(),
        activityDate: z.string(),
        startTime: z.string().optional(),
        endTime: z.string().optional(),
        durationMinutes: z.number().optional(),
        weatherCondition: z.string().optional(),
        temperature: z.string().optional(),
        status: z.string().optional(),
        parcelIds: z.array(z.number()).optional(),
        products: z.array(z.object({
          productId: z.number().nullable().optional(), // producto del almacén
          productName: z.string(),
          productType: z.string().optional(),
          plannedQuantity: z.string().optional(), // cantidad planeada
          quantity: z.string().optional(),        // cantidad utilizada
          unit: z.string().optional(),
          dosisPerHectare: z.string().optional(),
          applicationMethod: z.string().optional(),
          notes: z.string().optional(),
        })).optional(),
        tools: z.array(z.object({
          toolName: z.string(),
          toolType: z.string().optional(),
          notes: z.string().optional(),
        })).optional(),
        collaboratorIds: z.array(z.number()).optional(),
        // Jornadas de trabajo: un registro por día con sus horas
        // (actividades de varios días)
        workSessions: z.array(z.object({
          workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          startTime: z.string().optional(),
          endTime: z.string().optional(),
          notes: z.string().max(512).optional(),
        })).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const userId = (ctx as any).user?.id || 0;

        // Calcular duración si no se proporcionó
        let duration = input.durationMinutes;
        if (!duration && input.startTime && input.endTime) {
          const [sh, sm] = input.startTime.split(":").map(Number);
          const [eh, em] = input.endTime.split(":").map(Number);
          duration = (eh * 60 + em) - (sh * 60 + sm);
          if (duration < 0) duration += 24 * 60;
        }
        // Con jornadas de varios días, la duración total es la suma de las jornadas
        if (input.workSessions && input.workSessions.length > 0) {
          duration = sumSessionMinutes(input.workSessions) || duration;
        }

        const [result] = await drizzle.insert(fieldActivities).values({
          activityType: input.activityType as any,
          activitySubtype: input.activitySubtype || null,
          description: input.description || null,
          performedBy: input.performedBy || "",
          activityDate: input.activityDate,
          startTime: input.startTime || null,
          endTime: input.endTime || null,
          durationMinutes: duration || null,
          weatherCondition: input.weatherCondition || null,
          temperature: input.temperature || null,
          status: (input.status as any) || "planificada",
          createdByUserId: userId,
        });

        const activityId = result.insertId;

        // Insertar parcelas
        if (input.parcelIds && input.parcelIds.length > 0) {
          await drizzle.insert(fieldActivityParcels).values(
            input.parcelIds.map(pid => ({ activityId, parcelId: pid }))
          );
        }

        // Insertar productos
        if (input.products && input.products.length > 0) {
          await drizzle.insert(fieldActivityProducts).values(
            input.products.map(p => ({
              activityId,
              productId: p.productId ?? null,
              productName: p.productName,
              productType: (p.productType as any) || "otro",
              plannedQuantity: p.plannedQuantity || null,
              quantity: p.quantity || null,
              unit: (p.unit as any) || "kg",
              dosisPerHectare: p.dosisPerHectare || null,
              applicationMethod: p.applicationMethod || null,
              notes: p.notes || null,
            }))
          );
        }

        // Insertar herramientas
        if (input.tools && input.tools.length > 0) {
          await drizzle.insert(fieldActivityTools).values(
            input.tools.map(t => ({
              activityId,
              toolName: t.toolName,
              toolType: (t.toolType as any) || "otro",
              notes: t.notes || null,
            }))
          );
        }

        // Insertar jornadas de trabajo
        if (input.workSessions && input.workSessions.length > 0) {
          await drizzle.insert(fieldActivityWorkSessions).values(
            input.workSessions.map(ws => ({
              activityId,
              workDate: ws.workDate,
              startTime: ws.startTime || null,
              endTime: ws.endTime || null,
              notes: ws.notes || null,
            }))
          );
        }

        // Insertar asignaciones de colaboradores
        if (input.collaboratorIds && input.collaboratorIds.length > 0) {
          await drizzle.insert(fieldActivityAssignments).values(
            input.collaboratorIds.map(cid => ({
              activityId,
              collaboratorId: cid,
              status: "pendiente" as const,
              assignedByUserId: userId,
            }))
          );
          // Notificar a cada colaborador por Telegram
          try {
            const { notifyCollaboratorNewTask } = await import("./telegramCollaboratorBot");
            for (const cid of input.collaboratorIds) {
              notifyCollaboratorNewTask(cid, activityId).catch(e => console.error("Error notificando colaborador:", e));
            }
          } catch (e) { console.error("Error importando telegramCollaboratorBot:", e); }
        }

        return { id: activityId, success: true };
      }),

    // Actualizar actividad
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        activityType: z.string().optional(),
        activitySubtype: z.string().optional(),
        description: z.string().optional(),
        performedBy: z.string().optional(),
        activityDate: z.string().optional(),
        startTime: z.string().optional(),
        endTime: z.string().optional(),
        durationMinutes: z.number().optional(),
        weatherCondition: z.string().optional(),
        temperature: z.string().optional(),
        status: z.string().optional(),
        parcelIds: z.array(z.number()).optional(),
        products: z.array(z.object({
          productId: z.number().nullable().optional(), // producto del almacén
          productName: z.string(),
          productType: z.string().optional(),
          plannedQuantity: z.string().optional(), // cantidad planeada
          quantity: z.string().optional(),        // cantidad utilizada
          unit: z.string().optional(),
          dosisPerHectare: z.string().optional(),
          applicationMethod: z.string().optional(),
          notes: z.string().optional(),
        })).optional(),
        tools: z.array(z.object({
          toolName: z.string(),
          toolType: z.string().optional(),
          notes: z.string().optional(),
        })).optional(),
        collaboratorIds: z.array(z.number()).optional(),
        workSessions: z.array(z.object({
          workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          startTime: z.string().optional(),
          endTime: z.string().optional(),
          notes: z.string().max(512).optional(),
        })).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const updateData: any = {};
        if (input.activityType) updateData.activityType = input.activityType;
        if (input.activitySubtype !== undefined) updateData.activitySubtype = input.activitySubtype || null;
        if (input.description !== undefined) updateData.description = input.description || null;
        if (input.performedBy) updateData.performedBy = input.performedBy;
        if (input.activityDate) updateData.activityDate = input.activityDate;
        if (input.startTime !== undefined) updateData.startTime = input.startTime || null;
        if (input.endTime !== undefined) updateData.endTime = input.endTime || null;
        if (input.durationMinutes !== undefined) updateData.durationMinutes = input.durationMinutes;
        if (input.weatherCondition !== undefined) updateData.weatherCondition = input.weatherCondition || null;
        if (input.temperature !== undefined) updateData.temperature = input.temperature || null;
        if (input.status) updateData.status = input.status;

        // Calcular duración
        if (input.startTime && input.endTime) {
          const [sh, sm] = input.startTime.split(":").map(Number);
          const [eh, em] = input.endTime.split(":").map(Number);
          let dur = (eh * 60 + em) - (sh * 60 + sm);
          if (dur < 0) dur += 24 * 60;
          updateData.durationMinutes = dur;
        }
        if (input.workSessions && input.workSessions.length > 0) {
          updateData.durationMinutes = sumSessionMinutes(input.workSessions) || updateData.durationMinutes;
        }

        await drizzle.update(fieldActivities).set(updateData).where(eq(fieldActivities.id, input.id));

        // Reemplazar jornadas de trabajo
        if (input.workSessions !== undefined) {
          await drizzle.delete(fieldActivityWorkSessions).where(eq(fieldActivityWorkSessions.activityId, input.id));
          if (input.workSessions.length > 0) {
            await drizzle.insert(fieldActivityWorkSessions).values(
              input.workSessions.map(ws => ({
                activityId: input.id,
                workDate: ws.workDate,
                startTime: ws.startTime || null,
                endTime: ws.endTime || null,
                notes: ws.notes || null,
              }))
            );
          }
        }

        // Reemplazar parcelas
        if (input.parcelIds !== undefined) {
          await drizzle.delete(fieldActivityParcels).where(eq(fieldActivityParcels.activityId, input.id));
          if (input.parcelIds.length > 0) {
            await drizzle.insert(fieldActivityParcels).values(
              input.parcelIds.map(pid => ({ activityId: input.id, parcelId: pid }))
            );
          }
        }

        // Reemplazar productos
        if (input.products !== undefined) {
          await drizzle.delete(fieldActivityProducts).where(eq(fieldActivityProducts.activityId, input.id));
          if (input.products.length > 0) {
            await drizzle.insert(fieldActivityProducts).values(
              input.products.map(p => ({
                activityId: input.id,
                productId: p.productId ?? null,
                productName: p.productName,
                productType: (p.productType as any) || "otro",
                plannedQuantity: p.plannedQuantity || null,
                quantity: p.quantity || null,
                unit: (p.unit as any) || "kg",
                dosisPerHectare: p.dosisPerHectare || null,
                applicationMethod: p.applicationMethod || null,
                notes: p.notes || null,
              }))
            );
          }
        }

        // Reemplazar herramientas
        if (input.tools !== undefined) {
          await drizzle.delete(fieldActivityTools).where(eq(fieldActivityTools.activityId, input.id));
          if (input.tools.length > 0) {
            await drizzle.insert(fieldActivityTools).values(
              input.tools.map(t => ({
                activityId: input.id,
                toolName: t.toolName,
                toolType: (t.toolType as any) || "otro",
                notes: t.notes || null,
              }))
            );
          }
        }

        // Reemplazar asignaciones de colaboradores
        if (input.collaboratorIds !== undefined) {
          // Obtener asignaciones existentes que no estén completadas
          const existingAssignments = await drizzle.select().from(fieldActivityAssignments).where(eq(fieldActivityAssignments.activityId, input.id));
          const existingCollabIds = existingAssignments.map(a => a.collaboratorId);
          const newCollabIds = input.collaboratorIds;
          // Eliminar asignaciones que ya no están (solo pendientes/en_progreso)
          const toRemove = existingAssignments.filter(a => !newCollabIds.includes(a.collaboratorId) && (a.status === "pendiente" || a.status === "en_progreso"));
          for (const a of toRemove) {
            await drizzle.delete(fieldActivityAssignments).where(eq(fieldActivityAssignments.id, a.id));
          }
          // Agregar nuevas asignaciones
          const toAdd = newCollabIds.filter(cid => !existingCollabIds.includes(cid));
          if (toAdd.length > 0) {
            const userId = (ctx as any).user?.id || 0;
            await drizzle.insert(fieldActivityAssignments).values(
              toAdd.map(cid => ({
                activityId: input.id,
                collaboratorId: cid,
                status: "pendiente" as const,
                assignedByUserId: userId,
              }))
            );
            // Notificar nuevos colaboradores
            try {
              const { notifyCollaboratorNewTask } = await import("./telegramCollaboratorBot");
              for (const cid of toAdd) {
                notifyCollaboratorNewTask(cid, input.id).catch(e => console.error("Error notificando colaborador:", e));
              }
            } catch (e) { console.error("Error importando telegramCollaboratorBot:", e); }
          }
        }

        return { success: true };
      }),

    // Eliminar actividad
    delete: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        // Eliminar relaciones primero
        await Promise.all([
          drizzle.delete(fieldActivityParcels).where(eq(fieldActivityParcels.activityId, input.id)),
          drizzle.delete(fieldActivityProducts).where(eq(fieldActivityProducts.activityId, input.id)),
          drizzle.delete(fieldActivityTools).where(eq(fieldActivityTools.activityId, input.id)),
          drizzle.delete(fieldActivityPhotos).where(eq(fieldActivityPhotos.activityId, input.id)),
          drizzle.delete(fieldActivityAssignments).where(eq(fieldActivityAssignments.activityId, input.id)),
          drizzle.delete(fieldActivityWorkSessions).where(eq(fieldActivityWorkSessions.activityId, input.id)),
        ]);
        await drizzle.delete(fieldActivities).where(eq(fieldActivities.id, input.id));
        return { success: true };
      }),

    // Agregar foto a una actividad
    addPhoto: protectedProcedure
      .input(z.object({
        activityId: z.number(),
        photoUrl: z.string(),
        photoType: z.string().optional(),
        caption: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        await drizzle.insert(fieldActivityPhotos).values({
          activityId: input.activityId,
          photoUrl: input.photoUrl,
          photoType: (input.photoType as any) || "durante",
          caption: input.caption || null,
          uploadedByUserId: userId,
        });
        return { success: true };
      }),

    // Eliminar foto
    deletePhoto: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.delete(fieldActivityPhotos).where(eq(fieldActivityPhotos.id, input.id));
        return { success: true };
      }),

    // Estadísticas rápidas
    stats: protectedProcedure
      .input(z.object({ ambito: z.enum(["campo", "invernadero"]).optional() }).optional())
      .query(async ({ input }) => {
      const drizzle = await getDb();

      // Con ámbito, los mismos tres números contados solo sobre sus labores
      if (input?.ambito) {
        if (!drizzle) return { total: 0, thisMonth: 0, byType: {} as Record<string, number> };
        const { actividadesPorAmbito, actividadEnAmbito } = await import("./invernaderos");
        const porAmbito = await actividadesPorAmbito();
        const filas = (await drizzle
          .select({ id: fieldActivities.id, type: fieldActivities.activityType, date: fieldActivities.activityDate })
          .from(fieldActivities))
          .filter((f) => actividadEnAmbito(f.id, input.ambito!, porAmbito));
        const inicioDeMes = todayMx().slice(0, 8) + "01";
        const byType: Record<string, number> = {};
        let thisMonth = 0;
        for (const f of filas) {
          byType[f.type] = (byType[f.type] ?? 0) + 1;
          const crudo = f.date as unknown;
          const dia = crudo instanceof Date ? crudo.toISOString().slice(0, 10) : String(crudo).slice(0, 10);
          if (dia >= inicioDeMes) thisMonth++;
        }
        return { total: filas.length, thisMonth, byType };
      }

      const [totalResult] = await drizzle.select({ count: sql<number>`COUNT(*)` }).from(fieldActivities);
      const [thisMonthResult] = await drizzle.select({ count: sql<number>`COUNT(*)` }).from(fieldActivities)
        .where(gte(fieldActivities.activityDate, sql`DATE_FORMAT(NOW(), '%Y-%m-01')`));

      // Contar por tipo
      const byType = await drizzle.select({
        type: fieldActivities.activityType,
        count: sql<number>`COUNT(*)`,
      }).from(fieldActivities).groupBy(fieldActivities.activityType);

      return {
        total: totalResult?.count || 0,
        thisMonth: thisMonthResult?.count || 0,
        byType: byType.reduce((acc, r) => { acc[r.type] = r.count; return acc; }, {} as Record<string, number>),
      };
    }),

    // Resumen ligero para el Dashboard: actividades por realizar y realizadas,
    // con nombres de parcela en una sola query (sin el enriquecido pesado de list)
    dashboard: protectedProcedure
      .input(z.object({
        startDate: z.string().optional(), // acotar conteos/recientes a un ciclo
        pendingLimit: z.number().min(1).max(50).default(15),
        recentLimit: z.number().min(1).max(50).default(10),
      }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const pendingLimit = input?.pendingLimit ?? 15;
        const recentLimit = input?.recentLimit ?? 10;

        // Por realizar: planificadas o en progreso, las más próximas primero
        const pending = await drizzle
          .select()
          .from(fieldActivities)
          .where(inArray(fieldActivities.status, ["planificada", "en_progreso"]))
          .orderBy(asc(fieldActivities.activityDate), asc(fieldActivities.id))
          .limit(pendingLimit);

        // Realizadas recientemente (dentro del ciclo si se indica)
        const doneFilters: any[] = [eq(fieldActivities.status, "completada")];
        if (input?.startDate) doneFilters.push(gte(fieldActivities.activityDate, input.startDate as any));
        const recent = await drizzle
          .select()
          .from(fieldActivities)
          .where(and(...doneFilters))
          .orderBy(desc(fieldActivities.activityDate), desc(fieldActivities.id))
          .limit(recentLimit);

        // Nombres de parcelas de todas las actividades en una sola query
        const ids = [...pending, ...recent].map((a) => a.id);
        const parcelsByActivity: Record<number, string[]> = {};
        if (ids.length > 0) {
          const links = await drizzle
            .select({ activityId: fieldActivityParcels.activityId, name: parcels.name })
            .from(fieldActivityParcels)
            .leftJoin(parcels, eq(fieldActivityParcels.parcelId, parcels.id))
            .where(inArray(fieldActivityParcels.activityId, ids));
          for (const l of links) {
            if (!parcelsByActivity[l.activityId]) parcelsByActivity[l.activityId] = [];
            if (l.name) parcelsByActivity[l.activityId].push(l.name);
          }
        }

        // Conteos por estado. Las pendientes se cuentan SIN filtro de fecha
        // (igual que la lista "Por realizar": el backlog no caduca con el ciclo);
        // solo las completadas se acotan al ciclo indicado.
        const countRows = await drizzle
          .select({ status: fieldActivities.status, count: sql<number>`COUNT(*)` })
          .from(fieldActivities)
          .groupBy(fieldActivities.status);

        const counts: Record<string, number> = { planificada: 0, en_progreso: 0, completada: 0, cancelada: 0 };
        for (const r of countRows) counts[r.status] = Number(r.count);

        if (input?.startDate) {
          const [doneRow] = await drizzle
            .select({ count: sql<number>`COUNT(*)` })
            .from(fieldActivities)
            .where(and(
              eq(fieldActivities.status, "completada"),
              gte(fieldActivities.activityDate, input.startDate as any),
            ));
          counts.completada = Number(doneRow?.count ?? 0);
        }

        const attach = (a: typeof pending[number]) => ({ ...a, parcelNames: parcelsByActivity[a.id] ?? [] });
        return {
          pending: pending.map(attach),
          recent: recent.map(attach),
          counts,
        };
      }),

    // Parcelas con actividad reciente o planificada, con su mapa satelital
    // cacheado (NDVI) y resumen de lo que se está haciendo — para el Dashboard
    parcelsWithActivity: protectedProcedure
      .input(z.object({
        recentDays: z.number().min(1).max(60).default(14),
        maxParcels: z.number().min(1).max(12).default(6),
      }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const recentDays = input?.recentDays ?? 14;
        const maxParcels = input?.maxParcels ?? 6;
        const since = addDaysStr(todayMx(), -recentDays);

        // Actividades relevantes: recientes o aún pendientes
        const acts = await drizzle.select().from(fieldActivities)
          .where(sql`(${fieldActivities.activityDate} >= ${since} OR ${fieldActivities.status} IN ('planificada', 'en_progreso'))`)
          .orderBy(desc(fieldActivities.activityDate), desc(fieldActivities.id))
          .limit(100);
        if (acts.length === 0) return [];

        const actIds = acts.map(a => a.id);
        const links = await drizzle
          .select({ activityId: fieldActivityParcels.activityId, parcelId: fieldActivityParcels.parcelId })
          .from(fieldActivityParcels)
          .where(inArray(fieldActivityParcels.activityId, actIds));
        if (links.length === 0) return [];

        // Agrupar actividades por parcela (ordenadas: más recientes primero)
        const actsByParcel: Record<number, typeof acts> = {};
        const actById = new Map(acts.map(a => [a.id, a]));
        for (const l of links) {
          const act = actById.get(l.activityId);
          if (!act) continue;
          if (!actsByParcel[l.parcelId]) actsByParcel[l.parcelId] = [];
          actsByParcel[l.parcelId].push(act);
        }
        const dateKey = (a: typeof acts[number]) =>
          typeof a.activityDate === "string" ? a.activityDate : new Date(a.activityDate as any).toISOString().slice(0, 10);
        for (const pid of Object.keys(actsByParcel)) {
          actsByParcel[Number(pid)].sort((a, b) =>
            dateKey(b).localeCompare(dateKey(a)) || b.id - a.id
          );
        }

        // Ordenar parcelas por actividad más reciente y limitar
        const parcelIds = Object.keys(actsByParcel).map(Number)
          .sort((a, b) => {
            const lastA = actsByParcel[a][0]?.id ?? 0;
            const lastB = actsByParcel[b][0]?.id ?? 0;
            return lastB - lastA;
          })
          .slice(0, maxParcels);

        const parcelRows = await drizzle
          .select({ id: parcels.id, code: parcels.code, name: parcels.name, polygon: parcels.polygon })
          .from(parcels)
          .where(inArray(parcels.id, parcelIds));

        const result = [];
        for (const pid of parcelIds) {
          const parcel = parcelRows.find(p => p.id === pid);
          if (!parcel) continue;

          // ¿Hay mapa NDVI cacheado? La imagen se sirve aparte por
          // /api/parcel-ndvi-map/:parcelId (no se inyecta base64 en el payload)
          let hasNdviMap = false;
          let ndviMapDate: string | null = null;   // fecha REAL de la pasada
          let ndviFetchedAt: string | null = null; // cuándo se descargó la imagen
          let ndviClearPct: number | null = null;
          let ndviCycleName: string | null = null;
          try {
            // Solo la ranura 'latest', que es la que refresca el sync automático.
            // Antes se tomaba la fila más reciente sin importar la ranura, así
            // que una consulta manual de una fecha vieja en Análisis de Parcela
            // secuestraba la tarjeta y dejaba una foto de meses atrás.
            const rows: any = await drizzle.execute(sql`
              SELECT sc.mapDate, sc.captureDate, sc.clearPct, sc.fetchedAt, c.name AS cycleName
                FROM parcelSatelliteCache sc
                LEFT JOIN productionCycles c ON c.id = sc.cycleId
               WHERE sc.parcelId = ${pid} AND sc.dataType = 'map'
                 AND sc.indexType = 'NDVI' AND sc.mapDate = 'latest'
               ORDER BY sc.fetchedAt DESC LIMIT 1
            `);
            const row = (rows as any)?.[0]?.[0] ?? (rows as any)?.rows?.[0];
            if (row) {
              hasNdviMap = true;
              // captureDate es la fecha REAL de la pasada del satélite.
              // mapDate es solo la clave del cache ('latest' o la fecha pedida
              // a mano); se usa de respaldo para las imágenes guardadas antes.
              const capture = String(row.captureDate ?? "");
              const rawDate = /^\d{4}-\d{2}-\d{2}/.test(capture) ? capture : String(row.mapDate ?? "");
              ndviMapDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : null;
              ndviClearPct = row.clearPct != null ? Number(row.clearPct) : null;
              ndviCycleName = row.cycleName ?? null;
              // Respaldo honesto: si no se conoce la fecha de la pasada, al
              // menos se dice cuándo se bajó la imagen (nunca se inventa)
              if (row.fetchedAt) {
                ndviFetchedAt = row.fetchedAt instanceof Date
                  ? row.fetchedAt.toISOString().slice(0, 10)
                  : String(row.fetchedAt).slice(0, 10);
              }
            }
          } catch { /* sin cache */ }

          // Si la imagen no trae fecha de pasada, se busca en el historial la
          // captura más reciente de esa parcela (viene del mismo refresco)
          if (hasNdviMap && !ndviMapDate) {
            try {
              const hist: any = await drizzle.execute(
                sql`SELECT captureDate FROM parcelSatelliteHistory WHERE parcelId = ${pid} ORDER BY captureDate DESC LIMIT 1`
              );
              const h = (hist as any)?.[0]?.[0] ?? (hist as any)?.rows?.[0];
              if (h?.captureDate) ndviMapDate = String(h.captureDate).slice(0, 10);
            } catch { /* sin historial */ }
          }

          const parcelActs = actsByParcel[pid];
          result.push({
            parcelId: pid,
            code: parcel.code,
            name: parcel.name,
            // El polígono permite dibujar el contorno real de la parcela
            // encima de la imagen satelital (que cubre su rectángulo)
            polygon: parcel.polygon,
            hasNdviMap,
            ndviMapDate,
            ndviFetchedAt,
            ndviClearPct,
            ndviCycleName,
            pendingCount: parcelActs.filter(a => a.status === "planificada" || a.status === "en_progreso").length,
            doneCount: parcelActs.filter(a => a.status === "completada").length,
            activities: parcelActs.slice(0, 5).map(a => ({
              id: a.id,
              activityType: a.activityType,
              activitySubtype: a.activitySubtype,
              description: a.description,
              activityDate: typeof a.activityDate === "string"
                ? a.activityDate
                : new Date(a.activityDate as any).toISOString().slice(0, 10),
              status: a.status,
              performedBy: a.performedBy,
            })),
          });
        }
        return result;
      }),
  }),

  // ===== ALMACENES =====
  warehouse: router({
    // --- PRODUCTOS ---
    listProducts: protectedProcedure
      .input(z.object({ category: z.string().optional(), search: z.string().optional(), lowStock: z.boolean().optional() }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        let query = drizzle.select().from(warehouseProducts).orderBy(desc(warehouseProducts.updatedAt));
        const results = await query;
        let filtered = results;
        if (input?.category) filtered = filtered.filter(p => p.category === input.category);
        if (input?.search) { const s = input.search.toLowerCase(); filtered = filtered.filter(p => p.name.toLowerCase().includes(s) || (p.brand || '').toLowerCase().includes(s)); }
        if (input?.lowStock) filtered = filtered.filter(p => p.currentStock !== null && p.minimumStock !== null && Number(p.currentStock) <= Number(p.minimumStock));
        return filtered;
      }),

    getProduct: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const [product] = await drizzle.select().from(warehouseProducts).where(eq(warehouseProducts.id, input.id));
        if (!product) throw new TRPCError({ code: 'NOT_FOUND', message: 'Producto no encontrado' });
        const movements = await drizzle.select().from(warehouseProductMovements).where(eq(warehouseProductMovements.productId, input.id)).orderBy(desc(warehouseProductMovements.createdAt)).limit(50);
        return { ...product, movements };
      }),

    createProduct: protectedProcedure
      .input(z.object({
        name: z.string(), category: z.string(), brand: z.string().optional(), activeIngredient: z.string().optional(),
        concentration: z.string().optional(), presentation: z.string().optional(),
        unit: z.string(), currentStock: z.number().optional(), minimumStock: z.number().optional(),
        costPerUnit: z.number().optional(), supplierId: z.number().optional(), supplier: z.string().optional(), supplierContact: z.string().optional(),
        lotNumber: z.string().optional(), photoUrl: z.string().optional(),
        photoBase64: z.string().optional(),
        storageLocation: z.string().optional(), expirationDate: z.string().optional(),
        safetyDataSheet: z.string().optional(), description: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        let finalPhotoUrl = input.photoUrl || null;
        // Si se envió foto en base64, guardarla localmente
        if (input.photoBase64) {
          const fs = await import("fs");
          const path = await import("path");
          const dir = `/app/photos/warehouse/products`;
          fs.mkdirSync(dir, { recursive: true });
          const fileName = `product-${Date.now()}.jpg`;
          const filePath = path.join(dir, fileName);
          const buffer = Buffer.from(input.photoBase64, "base64");
          fs.writeFileSync(filePath, buffer);
          finalPhotoUrl = `/app/photos/warehouse/products/${fileName}`;
        }
        const result = await drizzle.insert(warehouseProducts).values({
          name: input.name, category: input.category as any, brand: input.brand || null,
          activeIngredient: input.activeIngredient || null, concentration: input.concentration || null,
          presentation: input.presentation || null, unit: input.unit as any,
          currentStock: String(input.currentStock ?? 0), minimumStock: String(input.minimumStock ?? 0),
          costPerUnit: input.costPerUnit ? String(input.costPerUnit) : null,
          supplierId: input.supplierId ?? null,
          supplier: input.supplier || null, supplierContact: input.supplierContact || null,
          lotNumber: input.lotNumber || null, photoUrl: finalPhotoUrl,
          storageLocation: input.storageLocation || null, description: input.description || null,
          expirationDate: input.expirationDate || null,
          safetyDataSheet: input.safetyDataSheet || null, isActive: true,
          createdByUserId: 0,
        });
        return { id: result.insertId };
      }),

    updateProduct: protectedProcedure
      .input(z.object({
        id: z.number(), name: z.string().optional(), category: z.string().optional(),
        brand: z.string().optional(), activeIngredient: z.string().optional(),
        concentration: z.string().optional(), presentation: z.string().optional(),
        unit: z.string().optional(), minimumStock: z.number().optional(),
        costPerUnit: z.number().optional(), supplierId: z.number().optional(),
        supplier: z.string().optional(), supplierContact: z.string().optional(), lotNumber: z.string().optional(),
        photoUrl: z.string().optional(), photoBase64: z.string().optional(),
        description: z.string().optional(),
        storageLocation: z.string().optional(), expirationDate: z.string().optional(),
        safetyDataSheet: z.string().optional(), isActive: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        const { id, photoBase64, ...data } = input;
        const updateData: any = {};
        if (data.name !== undefined) updateData.name = data.name;
        if (data.category !== undefined) updateData.category = data.category;
        if (data.brand !== undefined) updateData.brand = data.brand || null;
        if (data.activeIngredient !== undefined) updateData.activeIngredient = data.activeIngredient || null;
        if (data.unit !== undefined) updateData.unit = data.unit;
        if (data.minimumStock !== undefined) updateData.minimumStock = String(data.minimumStock);
        if (data.costPerUnit !== undefined) updateData.costPerUnit = data.costPerUnit ? String(data.costPerUnit) : null;
        if (data.supplierId !== undefined) updateData.supplierId = data.supplierId ?? null;
        if (data.supplier !== undefined) updateData.supplier = data.supplier || null;
        if (data.supplierContact !== undefined) updateData.supplierContact = data.supplierContact || null;
        if (data.lotNumber !== undefined) updateData.lotNumber = data.lotNumber || null;
        if (photoBase64) {
          const fs = await import("fs");
          const path = await import("path");
          const dir = `/app/photos/warehouse/products`;
          fs.mkdirSync(dir, { recursive: true });
          const fileName = `product-${id}-${Date.now()}.jpg`;
          const filePath = path.join(dir, fileName);
          const buffer = Buffer.from(photoBase64, "base64");
          fs.writeFileSync(filePath, buffer);
          updateData.photoUrl = `/app/photos/warehouse/products/${fileName}`;
        } else if (data.photoUrl !== undefined) {
          updateData.photoUrl = data.photoUrl || null;
        }
        if (data.description !== undefined) updateData.description = data.description || null;
        if (data.storageLocation !== undefined) updateData.storageLocation = data.storageLocation || null;
        if (data.expirationDate !== undefined) updateData.expirationDate = data.expirationDate || null;
        if (data.safetyDataSheet !== undefined) updateData.safetyDataSheet = data.safetyDataSheet || null;
        if (data.isActive !== undefined) updateData.isActive = data.isActive;
        updateData.updatedAt = new Date();
        await drizzle.update(warehouseProducts).set(updateData).where(eq(warehouseProducts.id, id));
        return { success: true };
      }),

    deleteProduct: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.delete(warehouseProductMovements).where(eq(warehouseProductMovements.productId, input.id));
        await drizzle.delete(warehouseProducts).where(eq(warehouseProducts.id, input.id));
        return { success: true };
      }),

    // Movimiento de inventario (entrada/salida/ajuste)
    addMovement: protectedProcedure
      .input(z.object({
        productId: z.number(), movementType: z.string(), quantity: z.number(),
        reason: z.string().optional(), relatedActivityId: z.number().optional(),

      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        // Obtener stock actual
        const [product] = await drizzle.select().from(warehouseProducts).where(eq(warehouseProducts.id, input.productId));
        if (!product) throw new TRPCError({ code: 'NOT_FOUND', message: 'Producto no encontrado' });
        const currentStock = Number(product.currentStock) || 0;
        let newStock = currentStock;
        if (input.movementType === 'entrada') newStock = currentStock + input.quantity;
        else if (input.movementType === 'salida') newStock = Math.max(0, currentStock - input.quantity);
        else if (input.movementType === 'ajuste') newStock = input.quantity;
        else if (input.movementType === 'devolucion') newStock = currentStock + input.quantity;
        // Registrar movimiento
        await drizzle.insert(warehouseProductMovements).values({
          productId: input.productId, movementType: input.movementType as any,
          quantity: String(input.quantity), previousStock: String(currentStock), newStock: String(newStock),
          reason: input.reason || null, relatedActivityId: input.relatedActivityId || null,
          performedByUserId: userId,
        });
        // Actualizar stock
        await drizzle.update(warehouseProducts).set({ currentStock: String(newStock), updatedAt: new Date() }).where(eq(warehouseProducts.id, input.productId));
        return { success: true, newStock };
      }),

    // --- HERRAMIENTAS ---
    listTools: protectedProcedure
      .input(z.object({ category: z.string().optional(), search: z.string().optional(), status: z.string().optional() }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        let results = await drizzle.select().from(warehouseTools).orderBy(desc(warehouseTools.updatedAt));
        if (input?.category) results = results.filter(t => t.category === input.category);
        if (input?.search) { const s = input.search.toLowerCase(); results = results.filter(t => t.name.toLowerCase().includes(s) || (t.brand || '').toLowerCase().includes(s)); }
        if (input?.status) results = results.filter(t => t.status === input.status);
        return results;
      }),

    createTool: protectedProcedure
      .input(z.object({
        name: z.string(), category: z.string(), brand: z.string().optional(), model: z.string().optional(),
        serialNumber: z.string().optional(), description: z.string().optional(),
        status: z.string().optional(), conditionState: z.string().optional(),
        acquisitionDate: z.string().optional(), acquisitionCost: z.number().optional(),
        currentValue: z.number().optional(), storageLocation: z.string().optional(),
        photoUrl: z.string().optional(), quantity: z.number().optional(),
        lastMaintenanceDate: z.string().optional(), nextMaintenanceDate: z.string().optional(),
        maintenanceNotes: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        const result = await drizzle.insert(warehouseTools).values({
          name: input.name, category: input.category as any, brand: input.brand || null,
          model: input.model || null, serialNumber: input.serialNumber || null,
          description: input.description || null,
          status: (input.status as any) || 'disponible', conditionState: (input.conditionState as any) || 'bueno',
          acquisitionDate: input.acquisitionDate || null,
          acquisitionCost: input.acquisitionCost ? String(input.acquisitionCost) : null,
          currentValue: input.currentValue ? String(input.currentValue) : null,
          storageLocation: input.storageLocation || null, photoUrl: input.photoUrl || null,
          quantity: input.quantity ?? 1,
          lastMaintenanceDate: input.lastMaintenanceDate || null,
          nextMaintenanceDate: input.nextMaintenanceDate || null,
          maintenanceNotes: input.maintenanceNotes || null, isActive: true,
          createdByUserId: 0,
        });
        return { id: result.insertId };
      }),

    updateTool: protectedProcedure
      .input(z.object({
        id: z.number(), name: z.string().optional(), category: z.string().optional(),
        brand: z.string().optional(), model: z.string().optional(), serialNumber: z.string().optional(),
        description: z.string().optional(), status: z.string().optional(), conditionState: z.string().optional(),
        storageLocation: z.string().optional(), photoUrl: z.string().optional(),
        quantity: z.number().optional(), maintenanceNotes: z.string().optional(),
        lastMaintenanceDate: z.string().optional(), nextMaintenanceDate: z.string().optional(),
        isActive: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        const { id, ...data } = input;
        const updateData: any = { updatedAt: new Date() };
        Object.entries(data).forEach(([key, val]) => {
          if (val !== undefined) updateData[key] = val === '' ? null : val;
        });
        await drizzle.update(warehouseTools).set(updateData).where(eq(warehouseTools.id, id));
        return { success: true };
      }),

    deleteTool: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.delete(warehouseToolAssignments).where(eq(warehouseToolAssignments.toolId, input.id));
        await drizzle.delete(warehouseTools).where(eq(warehouseTools.id, input.id));
        return { success: true };
      }),

    // Asignar herramienta a actividad
    assignTool: protectedProcedure
      .input(z.object({
        toolId: z.number(), relatedActivityId: z.number().optional(),
        assignedTo: z.string().optional(), notes: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        await drizzle.insert(warehouseToolAssignments).values({
          toolId: input.toolId, assignmentType: 'asignacion',
          relatedActivityId: input.relatedActivityId || null,
          assignedTo: input.assignedTo || null, performedByUserId: userId,
          notes: input.notes || null,
        });
        await drizzle.update(warehouseTools).set({ status: 'en_uso', assignedTo: input.assignedTo || null, updatedAt: new Date() }).where(eq(warehouseTools.id, input.toolId));
        return { success: true };
      }),

    returnTool: protectedProcedure
      .input(z.object({ toolId: z.number(), conditionState: z.string().optional(), notes: z.string().optional() }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        // Registrar devolución
        await drizzle.insert(warehouseToolAssignments).values({
          toolId: input.toolId, assignmentType: 'devolucion',
          performedByUserId: userId, notes: input.notes || null,
        });
        const updateData: any = { status: 'disponible', assignedTo: null, updatedAt: new Date() };
        if (input.conditionState) updateData.conditionState = input.conditionState;
        await drizzle.update(warehouseTools).set(updateData).where(eq(warehouseTools.id, input.toolId));
        return { success: true };
      }),

    // --- PROVEEDORES ---
    listSuppliers: protectedProcedure
      .input(z.object({ category: z.string().optional(), search: z.string().optional(), activeOnly: z.boolean().optional() }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        let results = await drizzle.select().from(warehouseSuppliers).orderBy(desc(warehouseSuppliers.updatedAt));
        if (input?.activeOnly !== false) results = results.filter(s => s.isActive);
        if (input?.category) results = results.filter(s => s.category === input.category);
        if (input?.search) {
          const s = input.search.toLowerCase();
          results = results.filter(sup => sup.companyName.toLowerCase().includes(s) || (sup.contactName || '').toLowerCase().includes(s) || (sup.productsOffered || '').toLowerCase().includes(s));
        }
        return results;
      }),

    getSupplier: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const [supplier] = await drizzle.select().from(warehouseSuppliers).where(eq(warehouseSuppliers.id, input.id));
        if (!supplier) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proveedor no encontrado' });
        // Obtener productos vinculados a este proveedor
        const products = await drizzle.select().from(warehouseProducts).where(eq(warehouseProducts.supplierId, input.id));
        return { ...supplier, products };
      }),

    createSupplier: protectedProcedure
      .input(z.object({
        companyName: z.string(), contactName: z.string().optional(),
        phone: z.string().optional(), phone2: z.string().optional(),
        email: z.string().optional(), website: z.string().optional(),
        rfc: z.string().optional(), address: z.string().optional(),
        city: z.string().optional(), state: z.string().optional(),
        postalCode: z.string().optional(), category: z.string().optional(),
        productsOffered: z.string().optional(), paymentTerms: z.string().optional(),
        bankAccount: z.string().optional(), notes: z.string().optional(),
        rating: z.number().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        const result = await drizzle.insert(warehouseSuppliers).values({
          companyName: input.companyName, contactName: input.contactName || null,
          phone: input.phone || null, phone2: input.phone2 || null,
          email: input.email || null, website: input.website || null,
          rfc: input.rfc || null, address: input.address || null,
          city: input.city || null, state: input.state || null,
          postalCode: input.postalCode || null,
          category: (input.category as any) || 'otro',
          productsOffered: input.productsOffered || null,
          paymentTerms: input.paymentTerms || null,
          bankAccount: input.bankAccount || null,
          notes: input.notes || null, rating: input.rating ?? null,
          isActive: true,
        });
        return { id: result.insertId };
      }),

    updateSupplier: protectedProcedure
      .input(z.object({
        id: z.number(), companyName: z.string().optional(), contactName: z.string().optional(),
        phone: z.string().optional(), phone2: z.string().optional(),
        email: z.string().optional(), website: z.string().optional(),
        rfc: z.string().optional(), address: z.string().optional(),
        city: z.string().optional(), state: z.string().optional(),
        postalCode: z.string().optional(), category: z.string().optional(),
        productsOffered: z.string().optional(), paymentTerms: z.string().optional(),
        bankAccount: z.string().optional(), notes: z.string().optional(),
        rating: z.number().optional(), isActive: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        const { id, ...data } = input;
        const updateData: any = { updatedAt: new Date() };
        Object.entries(data).forEach(([key, val]) => {
          if (val !== undefined) updateData[key] = val === '' ? null : val;
        });
        await drizzle.update(warehouseSuppliers).set(updateData).where(eq(warehouseSuppliers.id, id));
        return { success: true };
      }),

    deleteSupplier: adminProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        // Desvincula productos de este proveedor
        await drizzle.update(warehouseProducts).set({ supplierId: null }).where(eq(warehouseProducts.supplierId, input.id));
        await drizzle.delete(warehouseSuppliers).where(eq(warehouseSuppliers.id, input.id));
        return { success: true };
      }),

    // Resumen de inventario
    summary: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      const products = await drizzle.select().from(warehouseProducts).where(eq(warehouseProducts.isActive, true));
      const tools = await drizzle.select().from(warehouseTools).where(eq(warehouseTools.isActive, true));
      const lowStockProducts = products.filter(p => p.currentStock !== null && p.minimumStock !== null && Number(p.currentStock) <= Number(p.minimumStock));
      const expiringProducts = products.filter(p => {
        if (!p.expirationDate) return false;
        const exp = new Date(p.expirationDate);
        const in30 = new Date(); in30.setDate(in30.getDate() + 30);
        return exp <= in30;
      });
      return {
        totalProducts: products.length, totalTools: tools.length,
        lowStockCount: lowStockProducts.length, lowStockProducts: lowStockProducts.map(p => ({ id: p.id, name: p.name, currentStock: p.currentStock, minimumStock: p.minimumStock, unit: p.unit })),
        expiringCount: expiringProducts.length, expiringProducts: expiringProducts.map(p => ({ id: p.id, name: p.name, expirationDate: p.expirationDate })),
        toolsByStatus: { disponible: tools.filter(t => t.status === 'disponible').length, en_uso: tools.filter(t => t.status === 'en_uso').length, mantenimiento: tools.filter(t => t.status === 'mantenimiento').length, dañado: tools.filter(t => t.status === 'dañado').length, baja: tools.filter(t => t.status === 'baja').length },
        totalInventoryValue: products.reduce((sum, p) => sum + (Number(p.costPerUnit) || 0) * (Number(p.currentStock) || 0), 0),
      };
    }),
  }),

  // ============ NOTAS DE CAMPO ============
  fieldNotes: router({
    list: protectedProcedure
      .input(z.object({
        status: z.string().optional(),
        category: z.string().optional(),
        severity: z.string().optional(),
        parcelId: z.number().optional(),
        // campo = notas de campo (sin las del invernadero); invernadero = solo
        // las del invernadero. Una nota sin parcela es de campo, como siempre.
        ambito: z.enum(["campo", "invernadero"]).optional(),
      }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        let conditions: any[] = [];
        if (input?.status) conditions.push(eq(fieldNotes.status, input.status as any));
        if (input?.category) conditions.push(eq(fieldNotes.category, input.category as any));
        if (input?.severity) conditions.push(eq(fieldNotes.severity, input.severity as any));
        if (input?.parcelId) conditions.push(eq(fieldNotes.parcelId, input.parcelId));
        if (input?.ambito) {
          const condicion = await condicionDeAmbitoDeNotas(input.ambito);
          if (condicion === false) return [];
          if (condicion) conditions.push(condicion);
        }

        // JOIN con users para obtener el nombre del reportero
        const baseQuery = drizzle
          .select({
            id: fieldNotes.id,
            folio: fieldNotes.folio,
            description: fieldNotes.description,
            category: fieldNotes.category,
            severity: fieldNotes.severity,
            status: fieldNotes.status,
            syncSource: fieldNotes.syncSource,
            parcelId: fieldNotes.parcelId,
            latitude: fieldNotes.latitude,
            longitude: fieldNotes.longitude,
            resolvedLatitude: fieldNotes.resolvedLatitude,
            resolvedLongitude: fieldNotes.resolvedLongitude,
            reportedByUserId: fieldNotes.reportedByUserId,
            reportedByName: users.name,
            resolutionNotes: fieldNotes.resolutionNotes,
            resolvedAt: fieldNotes.resolvedAt,
            createdAt: fieldNotes.createdAt,
            updatedAt: fieldNotes.updatedAt,
            assignedToCollaboratorId: fieldNotes.assignedToCollaboratorId,
          })
          .from(fieldNotes)
          .leftJoin(users, eq(fieldNotes.reportedByUserId, users.id))
          .orderBy(desc(fieldNotes.createdAt));

        const notes = conditions.length > 0
          ? await baseQuery.where(and(...conditions))
          : await baseQuery;

        // Cargar TODAS las fotos en una sola query (en vez de N+1)
        const noteIds = notes.map(n => n.id);
        let allPhotos: any[] = [];
        if (noteIds.length > 0) {
          allPhotos = await drizzle.select().from(fieldNotePhotos)
            .where(inArray(fieldNotePhotos.fieldNoteId, noteIds));
        }

        // Agrupar fotos por noteId
        const photosByNoteId = new Map<number, any[]>();
        for (const photo of allPhotos) {
          const list = photosByNoteId.get(photo.fieldNoteId) || [];
          list.push(photo);
          photosByNoteId.set(photo.fieldNoteId, list);
        }

        return notes.map(n => ({
          ...n,
          photos: photosByNoteId.get(n.id) || [],
        }));
      }),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const [note] = await drizzle.select().from(fieldNotes).where(eq(fieldNotes.id, input.id));
        if (!note) throw new TRPCError({ code: "NOT_FOUND", message: "Nota no encontrada" });
        const photos = await drizzle.select().from(fieldNotePhotos).where(eq(fieldNotePhotos.fieldNoteId, input.id));
        return { ...note, photos };
      }),

    create: protectedProcedure
      .input(z.object({
        description: z.string().min(1),
        category: z.string(),
        severity: z.string().optional(),
        parcelId: z.number().optional(),
        latitude: z.number().optional(),
        longitude: z.number().optional(),
        photoBase64: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        // Generar folio auto-incremental: NC-000001, NC-000002, etc.
        const [lastNote] = await drizzle.select({ folio: fieldNotes.folio }).from(fieldNotes).orderBy(desc(fieldNotes.id)).limit(1);
        let nextNum = 1;
        if (lastNote?.folio) {
          const match = lastNote.folio.match(/NC-(\d+)/);
          if (match) nextNum = parseInt(match[1], 10) + 1;
        }
        const folio = `NC-${String(nextNum).padStart(6, "0")}`;
        const userId = (ctx as any).user?.id || 0;

        const [result] = await drizzle.insert(fieldNotes).values({
          folio,
          description: input.description,
          category: input.category as any,
          severity: (input.severity || "media") as any,
          parcelId: input.parcelId || null,
          latitude: input.latitude ? String(input.latitude) : null,
          longitude: input.longitude ? String(input.longitude) : null,
          reportedByUserId: userId,
        });

        // Guardar foto del reporte si se proporcionó
        let savedPhotoPath: string | undefined;
        if (input.photoBase64) {
          const fs = await import("fs");
          const path = await import("path");
          const dir = `/app/photos/field-notes/${folio}`;
          fs.mkdirSync(dir, { recursive: true });
          const fileName = `reporte-${Date.now()}.jpg`;
          const filePath = path.join(dir, fileName);
          const buffer = Buffer.from(input.photoBase64, "base64");
          fs.writeFileSync(filePath, buffer);
          savedPhotoPath = filePath;
          const photoUrl = `/app/photos/field-notes/${folio}/${fileName}`;
          await drizzle.insert(fieldNotePhotos).values({
            fieldNoteId: result.insertId,
            photoPath: photoUrl,
            caption: "Foto del reporte",
            stage: "reporte" as any,
            uploadedByUserId: userId,
          });
        }

        // Notificar al grupo de Telegram
        try {
          const { notifyGroupNewNoteFromWeb } = await import("./telegramFieldNotesBot");
          let parcelName: string | undefined;
          if (input.parcelId) {
            const [parcel] = await drizzle.select({ name: parcels.name }).from(parcels).where(eq(parcels.id, input.parcelId));
            parcelName = parcel?.name || undefined;
          }
          const userName = (ctx as any).user?.name || "Usuario";
          await notifyGroupNewNoteFromWeb(
            result.insertId,
            folio,
            input.description,
            input.category,
            input.severity || "media",
            parcelName,
            userName,
            savedPhotoPath,
          );
        } catch (telegramError) {
          console.error("[FieldNotes] Error al notificar grupo Telegram:", telegramError);
        }

        return { id: result.insertId, folio };
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        description: z.string().optional(),
        category: z.string().optional(),
        severity: z.string().optional(),
        parcelId: z.number().nullable().optional(),
        assignedToCollaboratorId: z.number().nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const { id, ...data } = input;
        await drizzle.update(fieldNotes).set(data as any).where(eq(fieldNotes.id, id));
        
        // Notificar por Telegram si se asignó a alguien
        if (input.assignedToCollaboratorId) {
          try {
            const [note] = await drizzle.select().from(fieldNotes).where(eq(fieldNotes.id, id));
            const [collab] = await drizzle.select().from(collaborators).where(eq(collaborators.id, input.assignedToCollaboratorId));
            if (note && collab) {
              let parcelName: string | undefined;
              if (note.parcelId) {
                const [parcel] = await drizzle.select({ name: parcels.name }).from(parcels).where(eq(parcels.id, note.parcelId));
                parcelName = parcel?.name || undefined;
              }
              const userName = (ctx as any).user?.name || "Usuario";
              const { notifyAssignment } = await import("./telegramFieldNotesBot");
              await notifyAssignment(id, note.folio, note.description, note.category, note.severity, collab.name, userName, parcelName);
            }
          } catch (err) {
            console.error("[FieldNotes] Error notificando asignación por Telegram:", err);
          }
        }
        return { success: true };
      }),

    updateStatus: protectedProcedure
      .input(z.object({
        id: z.number(),
        status: z.string(),
        resolutionNotes: z.string().optional(),
        photoBase64: z.string().optional(),
        latitude: z.number().optional(),
        longitude: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        const updateData: any = { status: input.status };

        if (input.status === "resuelta" || input.status === "descartada") {
          updateData.resolvedByUserId = userId;
          updateData.resolvedAt = new Date();
          if (input.resolutionNotes) updateData.resolutionNotes = input.resolutionNotes;
          if (input.latitude) updateData.resolvedLatitude = String(input.latitude);
          if (input.longitude) updateData.resolvedLongitude = String(input.longitude);
        }

        await drizzle.update(fieldNotes).set(updateData).where(eq(fieldNotes.id, input.id));

        // Notificar cambio de estado por Telegram
        try {
          const [note] = await drizzle.select({ folio: fieldNotes.folio }).from(fieldNotes).where(eq(fieldNotes.id, input.id));
          const userName = (ctx as any).user?.name || "Usuario";
          const { notifyStatusChange } = await import("./telegramFieldNotesBot");
          await notifyStatusChange(input.id, note?.folio || `N-${input.id}`, input.status, userName, input.resolutionNotes);
        } catch (err) {
          console.error("[FieldNotes] Error notificando cambio de estado por Telegram:", err);
        }

        // Guardar foto de la etapa si se proporcionó
        if (input.photoBase64) {
          const fs = await import("fs");
          const path = await import("path");
          const [note] = await drizzle.select({ folio: fieldNotes.folio }).from(fieldNotes).where(eq(fieldNotes.id, input.id));
          const folioStr = note?.folio || `note-${input.id}`;
          const stage = (input.status === "resuelta" || input.status === "descartada") ? "resolucion" : "revision";
          const dir = `/app/photos/field-notes/${folioStr}`;
          fs.mkdirSync(dir, { recursive: true });
          const fileName = `${stage}-${Date.now()}.jpg`;
          const filePath = path.join(dir, fileName);
          const buffer = Buffer.from(input.photoBase64, "base64");
          fs.writeFileSync(filePath, buffer);
          const photoUrl = `/app/photos/field-notes/${folioStr}/${fileName}`;
          await drizzle.insert(fieldNotePhotos).values({
            fieldNoteId: input.id,
            photoPath: photoUrl,
            caption: stage === "resolucion" ? "Foto de resolución" : "Foto de revisión",
            stage: stage as any,
            uploadedByUserId: userId,
          });
        }

        // Enviar notificación por Telegram al usuario que reportó
        try {
          const { notifyNoteStatusChange } = await import("./telegramFieldNotesBot");
          const resolverName = (ctx as any).user?.name || "Sistema";
          await notifyNoteStatusChange(input.id, input.status, resolverName);
        } catch (telegramError) {
          console.error("[FieldNotes] Error al enviar notificación Telegram:", telegramError);
        }

        return { success: true };
      }),

    addComment: protectedProcedure
      .input(z.object({
        id: z.number(),
        comment: z.string().min(1),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        // Append comment to existing resolutionNotes with timestamp
        const [note] = await drizzle.select({ resolutionNotes: fieldNotes.resolutionNotes }).from(fieldNotes).where(eq(fieldNotes.id, input.id));
        const userName = (ctx as any).user?.name || "Usuario";
        const timestamp = new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
        const newComment = `[${timestamp}] ${userName}: ${input.comment}`;
        const existingNotes = note?.resolutionNotes || "";
        const updatedNotes = existingNotes ? `${existingNotes}\n${newComment}` : newComment;
        await drizzle.update(fieldNotes).set({ resolutionNotes: updatedNotes }).where(eq(fieldNotes.id, input.id));
        return { success: true, comment: newComment };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.delete(fieldNotePhotos).where(eq(fieldNotePhotos.fieldNoteId, input.id));
        await drizzle.delete(fieldNotes).where(eq(fieldNotes.id, input.id));
        return { success: true };
      }),

    addPhoto: protectedProcedure
      .input(z.object({
        fieldNoteId: z.number(),
        photoBase64: z.string(),
        stage: z.enum(["reporte", "revision", "resolucion"]).optional(),
        caption: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        const [note] = await drizzle.select({ folio: fieldNotes.folio }).from(fieldNotes).where(eq(fieldNotes.id, input.fieldNoteId));
        const folioStr = note?.folio || `note-${input.fieldNoteId}`;
        const stage = input.stage || "reporte";
        const fs = await import("fs");
        const pathMod = await import("path");
        const dir = `/app/photos/field-notes/${folioStr}`;
        fs.mkdirSync(dir, { recursive: true });
        const fileName = `${stage}-${Date.now()}.jpg`;
        const filePath = pathMod.join(dir, fileName);
        const buffer = Buffer.from(input.photoBase64, "base64");
        fs.writeFileSync(filePath, buffer);
        const photoUrl = `/app/photos/field-notes/${folioStr}/${fileName}`;
        const [result] = await drizzle.insert(fieldNotePhotos).values({
          fieldNoteId: input.fieldNoteId,
          photoPath: photoUrl,
          caption: input.caption || null,
          stage: stage as any,
          uploadedByUserId: userId,
        });
        return { id: result.insertId, url: photoUrl };
      }),

    deletePhoto: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.delete(fieldNotePhotos).where(eq(fieldNotePhotos.id, input.id));
        return { success: true };
      }),

    getPhotos: protectedProcedure
      .input(z.object({ fieldNoteId: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        return drizzle.select().from(fieldNotePhotos).where(eq(fieldNotePhotos.fieldNoteId, input.fieldNoteId));
      }),

    summary: protectedProcedure
      .input(z.object({ ambito: z.enum(["campo", "invernadero"]).optional() }).optional())
      .query(async ({ input }) => {
      const drizzle = await getDb();
      let allNotes: (typeof fieldNotes.$inferSelect)[] = [];
      if (!drizzle) return { total: 0, open: 0, inReview: 0, inProgress: 0, resolved: 0, critical: 0 };
      const condicion = input?.ambito ? await condicionDeAmbitoDeNotas(input.ambito) : undefined;
      if (condicion !== false) {
        allNotes = condicion
          ? await drizzle.select().from(fieldNotes).where(condicion)
          : await drizzle.select().from(fieldNotes);
      }
      const open = allNotes.filter(n => n.status === "abierta").length;
      const inReview = allNotes.filter(n => n.status === "en_revision").length;
      const inProgress = allNotes.filter(n => n.status === "en_progreso").length;
      const resolved = allNotes.filter(n => n.status === "resuelta").length;
      const critical = allNotes.filter(n => n.severity === "critica" && n.status !== "resuelta" && n.status !== "descartada").length;
      return { total: allNotes.length, open, inReview, inProgress, resolved, critical };
    }),
  }),

  // ============================================================
  // Telegram Linking
  // ============================================================
  telegramLink: router({
    // Obtener estado de vinculación del usuario actual
    getStatus: protectedProcedure.query(async ({ ctx }) => {
      const drizzle = await getDb();
      const userId = (ctx as any).user?.id;
      if (!userId) return { linked: false };
      const [user] = await drizzle.select({
        telegramChatId: users.telegramChatId,
        telegramUsername: users.telegramUsername,
        telegramLinkedAt: users.telegramLinkedAt,
      }).from(users).where(eq(users.id, userId));
      if (!user?.telegramChatId) return { linked: false };
      return {
        linked: true,
        username: user.telegramUsername,
        linkedAt: user.telegramLinkedAt,
      };
    }),

    // Generar código de vinculación temporal
    // Si se pasa userId, genera código para ese usuario (admin)
    // Si no, genera para el usuario actual
    generateCode: protectedProcedure
      .input(z.object({ userId: z.number().optional() }).optional())
      .mutation(async ({ ctx, input }) => {
        const drizzle = await getDb();
        const currentUserId = (ctx as any).user?.id;
        if (!currentUserId) throw new Error("No autenticado");

        // Si se pasa userId, verificar que el usuario actual sea admin
        let targetUserId = currentUserId;
        if (input?.userId && input.userId !== currentUserId) {
          const [currentUser] = await drizzle.select({ role: users.role }).from(users).where(eq(users.id, currentUserId));
          if (currentUser?.role !== "admin") throw new Error("Solo administradores pueden vincular otros usuarios");
          targetUserId = input.userId;
        }

        // Generar código aleatorio de 6 caracteres
        const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let code = "";
        for (let i = 0; i < 6; i++) {
          code += chars.charAt(Math.floor(Math.random() * chars.length));
        }

        // Expira en 10 minutos
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        // Invalidar códigos anteriores del usuario
        await drizzle.update(telegramLinkCodes)
          .set({ used: true })
          .where(eq(telegramLinkCodes.userId, targetUserId));

        // Crear nuevo código
        await drizzle.insert(telegramLinkCodes).values({
          userId: targetUserId,
          code,
          expiresAt,
        });

        return { code, expiresAt: expiresAt.toISOString() };
      }),

    // Desvincular Telegram
    // Si se pasa userId, desvincula ese usuario (admin)
    unlink: protectedProcedure
      .input(z.object({ userId: z.number().optional() }).optional())
      .mutation(async ({ ctx, input }) => {
        const drizzle = await getDb();
        const currentUserId = (ctx as any).user?.id;
        if (!currentUserId) throw new Error("No autenticado");

        let targetUserId = currentUserId;
        if (input?.userId && input.userId !== currentUserId) {
          const [currentUser] = await drizzle.select({ role: users.role }).from(users).where(eq(users.id, currentUserId));
          if (currentUser?.role !== "admin") throw new Error("Solo administradores pueden desvincular otros usuarios");
          targetUserId = input.userId;
        }

        await drizzle.update(users).set({
          telegramChatId: null,
          telegramUsername: null,
          telegramLinkedAt: null,
        }).where(eq(users.id, targetUserId));
        return { success: true };
      }),
  }),

  // ============ COLABORADORES ============
  collaborators: router({
    // Listar todos los colaboradores
    list: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      const result = await drizzle.select().from(collaborators).orderBy(desc(collaborators.createdAt));
      return result;
    }),

    // Catálogo de puestos (mismo que consume la app; la opción "Otro" lo alimenta)
    listRoles: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      const rows = await drizzle
        .select({ id: collaboratorRoles.id, name: collaboratorRoles.name })
        .from(collaboratorRoles)
        .where(eq(collaboratorRoles.isActive, true))
        .orderBy(asc(collaboratorRoles.name));
      return rows;
    }),

    // Crear colaborador
    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        phone: z.string().optional(),
        role: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id;
        if (!userId) throw new TRPCError({ code: "UNAUTHORIZED" });
        const [result] = await drizzle.insert(collaborators).values({
          name: input.name,
          phone: input.phone || null,
          role: input.role || null,
          createdByUserId: userId,
        });
        await registerCollaboratorRole(drizzle, input.role);
        return { success: true, id: result.insertId };
      }),

    // Actualizar colaborador
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1),
        phone: z.string().optional(),
        role: z.string().optional(),
        isActive: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        const updateData: any = { name: input.name };
        if (input.phone !== undefined) updateData.phone = input.phone || null;
        if (input.role !== undefined) updateData.role = input.role || null;
        if (input.isActive !== undefined) updateData.isActive = input.isActive;
        await drizzle.update(collaborators).set(updateData).where(eq(collaborators.id, input.id));
        await registerCollaboratorRole(drizzle, input.role);
        return { success: true };
      }),

    // Eliminar (desactivar) colaborador
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.update(collaborators).set({ isActive: false }).where(eq(collaborators.id, input.id));
        return { success: true };
      }),

    // Generar código de vinculación de Telegram
    generateLinkCode: protectedProcedure
      .input(z.object({ collaboratorId: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        // Generar código de 6 dígitos
        const code = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutos
        // Invalidar códigos anteriores no usados
        await drizzle.update(collaboratorLinkCodes)
          .set({ used: true })
          .where(and(
            eq(collaboratorLinkCodes.collaboratorId, input.collaboratorId),
            eq(collaboratorLinkCodes.used, false),
          ));
        await drizzle.insert(collaboratorLinkCodes).values({
          collaboratorId: input.collaboratorId,
          code,
          expiresAt,
        });
        return { code, expiresAt: expiresAt.toISOString() };
      }),

    // Desvincular Telegram de un colaborador
    unlinkTelegram: protectedProcedure
      .input(z.object({ collaboratorId: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.update(collaborators).set({
          telegramChatId: null,
          telegramUsername: null,
          telegramLinkedAt: null,
        }).where(eq(collaborators.id, input.collaboratorId));
        return { success: true };
      }),

    // Obtener asignaciones de un colaborador
    getAssignments: protectedProcedure
      .input(z.object({ collaboratorId: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const assignments = await drizzle.select()
          .from(fieldActivityAssignments)
          .where(eq(fieldActivityAssignments.collaboratorId, input.collaboratorId))
          .orderBy(desc(fieldActivityAssignments.createdAt));
        // Enriquecer con datos de la actividad
        const enriched = [];
        for (const a of assignments) {
          const [activity] = await drizzle.select().from(fieldActivities).where(eq(fieldActivities.id, a.activityId));
          const actParcels = await drizzle.select().from(fieldActivityParcels).where(eq(fieldActivityParcels.activityId, a.activityId));
          const parcelIds = actParcels.map(p => p.parcelId);
          let parcelNames: string[] = [];
          if (parcelIds.length > 0) {
            const parcelRows = await drizzle.select({ name: parcels.name }).from(parcels).where(inArray(parcels.id, parcelIds));
            parcelNames = parcelRows.map(p => p.name);
          }
          enriched.push({ ...a, activity: activity || null, parcelNames });
        }
        return enriched;
      }),

    // Asignar tarea a colaborador
    assignTask: protectedProcedure
      .input(z.object({
        activityId: z.number(),
        collaboratorId: z.number(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id;
        if (!userId) throw new TRPCError({ code: "UNAUTHORIZED" });
        // Verificar que no exista ya la asignación
        const existing = await drizzle.select().from(fieldActivityAssignments)
          .where(and(
            eq(fieldActivityAssignments.activityId, input.activityId),
            eq(fieldActivityAssignments.collaboratorId, input.collaboratorId),
          ));
        if (existing.length > 0) throw new TRPCError({ code: "CONFLICT", message: "Ya existe esta asignación" });
        const [result] = await drizzle.insert(fieldActivityAssignments).values({
          activityId: input.activityId,
          collaboratorId: input.collaboratorId,
          assignedByUserId: userId,
        });
        // Notificar al colaborador por Telegram si está vinculado
        try {
          const { notifyCollaboratorNewTask } = await import("./telegramCollaboratorBot");
          await notifyCollaboratorNewTask(input.collaboratorId, input.activityId);
        } catch (err) {
          console.error("[Collaborators] Error notificando por Telegram:", err);
        }
        return { success: true, id: result.insertId };
      }),

    // Desasignar tarea
    unassignTask: protectedProcedure
      .input(z.object({ assignmentId: z.number() }))
      .mutation(async ({ input }) => {
        const drizzle = await getDb();
        await drizzle.delete(fieldActivityAssignments).where(eq(fieldActivityAssignments.id, input.assignmentId));
        return { success: true };
      }),

    // Obtener asignaciones de una actividad
    getActivityAssignments: protectedProcedure
      .input(z.object({ activityId: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        const assignments = await drizzle.select()
          .from(fieldActivityAssignments)
          .where(eq(fieldActivityAssignments.activityId, input.activityId));
        const enriched = [];
        for (const a of assignments) {
          const [collab] = await drizzle.select().from(collaborators).where(eq(collaborators.id, a.collaboratorId));
          enriched.push({ ...a, collaborator: collab || null });
        }
        return enriched;
      }),
  }),

  // ============ SINCRONIZACIÓN OFFLINE (App Móvil) ============
  offlineSync: router({
    // Sincronizar notas de campo desde la app móvil
    // IDEMPOTENTE: usa folio (UUID) como clave única
    syncFieldNotes: protectedProcedure
      .input(z.object({
        notes: z.array(z.object({
          folio: z.string().uuid(),
          description: z.string().min(1),
          category: z.enum([
            "arboles_mal_plantados", "plaga_enfermedad", "riego_drenaje",
            "dano_mecanico", "maleza", "fertilizacion", "suelo",
            "infraestructura", "fauna", "otro"
          ]),
          severity: z.enum(["baja", "media", "alta", "critica"]).optional(),
          // Estado de seguimiento: una nota puede nacer o cerrarse en el campo
          status: z.enum(["abierta", "en_revision", "en_progreso", "resuelta", "descartada"]).optional(),
          resolutionNotes: z.string().max(2000).optional(),
          parcelId: z.number().optional(),
          latitude: z.number().optional(),
          longitude: z.number().optional(),
          createdAtLocal: z.string().optional(), // ISO timestamp del dispositivo
        })),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        const userId = (ctx as any).user?.id || 0;
        const results: { folio: string; status: "created" | "updated" | "error"; error?: string }[] = [];

        for (const note of input.notes) {
          try {
            // Verificar si la nota ya existe ANTES del upsert para saber si es nueva
            const [existingBefore] = await drizzle.select({ id: fieldNotes.id })
              .from(fieldNotes)
              .where(eq(fieldNotes.folio, note.folio))
              .limit(1);
            const isNew = !existingBefore;

            // Si la nota nace ya cerrada desde el campo, se registra quién y cuándo
            const closing = note.status === "resuelta" || note.status === "descartada";

            await drizzle.insert(fieldNotes).values({
              folio: note.folio,
              description: note.description,
              category: note.category as any,
              severity: (note.severity || "media") as any,
              status: (note.status || "abierta") as any,
              resolutionNotes: note.resolutionNotes || null,
              syncSource: "mobile" as any,
              parcelId: note.parcelId || null,
              latitude: note.latitude ? String(note.latitude) : null,
              longitude: note.longitude ? String(note.longitude) : null,
              reportedByUserId: userId,
              resolvedByUserId: closing ? userId : null,
              resolvedAt: closing ? new Date() : null,
            }).onDuplicateKeyUpdate({
              set: {
                description: note.description,
                category: note.category as any,
                severity: (note.severity || "media") as any,
                parcelId: note.parcelId || null,
                latitude: note.latitude ? String(note.latitude) : null,
                longitude: note.longitude ? String(note.longitude) : null,
              },
            });

            results.push({ folio: note.folio, status: isNew ? "created" : "updated" });
          } catch (error: any) {
            console.error(`[OfflineSync] Error syncing folio ${note.folio}:`, error.message);
            results.push({ folio: note.folio, status: "error", error: error.message });
          }
        }

        // Notificar al grupo de Telegram sobre nuevas notas
        try {
          const { notifyGroupNewNoteFromWeb } = await import("./telegramFieldNotesBot");
          const userName = (ctx as any).user?.name || "App Móvil";
          for (const note of input.notes) {
            const result = results.find(r => r.folio === note.folio);
            if (result?.status === "created") {
              let parcelName: string | undefined;
              if (note.parcelId) {
                const [parcel] = await drizzle.select({ name: parcels.name })
                  .from(parcels).where(eq(parcels.id, note.parcelId));
                parcelName = parcel?.name || undefined;
              }
              const [dbNote] = await drizzle.select({ id: fieldNotes.id })
                .from(fieldNotes).where(eq(fieldNotes.folio, note.folio));
              if (dbNote) {
                await notifyGroupNewNoteFromWeb(
                  dbNote.id, note.folio, note.description,
                  note.category, note.severity || "media",
                  parcelName, userName, undefined,
                );
              }
            }
          }
        } catch (telegramError) {
          console.error("[OfflineSync] Error notificando Telegram:", telegramError);
        }

        return { success: true, results, syncedCount: results.filter(r => r.status !== "error").length };
      }),

    // Obtener notas actualizadas desde el servidor (sync bidireccional)
    getUpdatedNotes: protectedProcedure
      .input(z.object({
        since: z.string().optional(), // ISO timestamp
        limit: z.number().max(100).default(50),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        let conditions: any[] = [];
        if (input.since) {
          conditions.push(gte(fieldNotes.updatedAt, new Date(input.since)));
        }
        const notes = conditions.length > 0
          ? await drizzle.select().from(fieldNotes).where(and(...conditions)).orderBy(desc(fieldNotes.updatedAt)).limit(input.limit)
          : await drizzle.select().from(fieldNotes).orderBy(desc(fieldNotes.updatedAt)).limit(input.limit);
        return notes;
      }),

    /**
     * Notas de campo para la app (seguimiento y cierre desde el teléfono).
     *
     * Devuelve las notas recientes con su estado y, aparte, TODOS los folios
     * vivos. Con esa lista el teléfono sabe cuáles se borraron en la web y las
     * quita de su copia local (la lista de folios pesa muy poco).
     */
    getFieldNotes: protectedProcedure
      .input(z.object({ limit: z.number().max(500).default(200) }).optional())
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const limit = input?.limit ?? 200;

        const notes = await drizzle
          .select({
            id: fieldNotes.id,
            folio: fieldNotes.folio,
            description: fieldNotes.description,
            category: fieldNotes.category,
            severity: fieldNotes.severity,
            status: fieldNotes.status,
            parcelId: fieldNotes.parcelId,
            resolutionNotes: fieldNotes.resolutionNotes,
            createdAt: fieldNotes.createdAt,
            updatedAt: fieldNotes.updatedAt,
          })
          .from(fieldNotes)
          .orderBy(desc(fieldNotes.createdAt), desc(fieldNotes.id))
          .limit(limit);

        // Todos los folios vivos: el teléfono borra lo que ya no esté aquí
        const folioRows = await drizzle.select({ folio: fieldNotes.folio }).from(fieldNotes);

        return {
          notes: notes.map((n) => ({
            ...n,
            createdAt: n.createdAt instanceof Date ? n.createdAt.toISOString() : String(n.createdAt),
            updatedAt: n.updatedAt instanceof Date ? n.updatedAt.toISOString() : String(n.updatedAt),
          })),
          allFolios: folioRows.map((r) => r.folio),
        };
      }),

    /**
     * Cambiar el estado de una nota desde la app (darle seguimiento y cerrarla).
     * Se identifica por folio, que es la clave que conoce el teléfono.
     */
    updateNoteStatus: protectedProcedure
      .input(z.object({
        folio: z.string().min(1).max(64),
        status: z.enum(["abierta", "en_revision", "en_progreso", "resuelta", "descartada"]),
        resolutionNotes: z.string().max(2000).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const userId = (ctx as any).user?.id || 0;

        const [note] = await drizzle.select({ id: fieldNotes.id })
          .from(fieldNotes)
          .where(eq(fieldNotes.folio, input.folio))
          .limit(1);
        // La nota ya no existe en el servidor: se le avisa al teléfono para
        // que la quite en vez de reintentar para siempre
        if (!note) return { success: true, status: "deleted" as const };

        const updateData: Record<string, unknown> = { status: input.status };
        if (input.status === "resuelta" || input.status === "descartada") {
          updateData.resolvedByUserId = userId;
          updateData.resolvedAt = new Date();
          if (input.resolutionNotes) updateData.resolutionNotes = input.resolutionNotes;
        } else if (input.resolutionNotes) {
          updateData.resolutionNotes = input.resolutionNotes;
        }

        await drizzle.update(fieldNotes).set(updateData).where(eq(fieldNotes.id, note.id));

        // Mismo aviso por Telegram que cuando se cierra desde la web
        try {
          const userName = (ctx as any).user?.name || "App Móvil";
          const { notifyStatusChange } = await import("./telegramFieldNotesBot");
          await notifyStatusChange(note.id, input.folio, input.status, userName, input.resolutionNotes);
        } catch (err) {
          console.error("[OfflineSync] Error notificando cambio de estado:", err);
        }

        return { success: true, status: "updated" as const };
      }),

    // Obtener parcelas (para selector offline)
    getParcels: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      return drizzle.select({ id: parcels.id, code: parcels.code, name: parcels.name, polygon: parcels.polygon })
        .from(parcels)
        .where(eq(parcels.isActive, true))
        .orderBy(parcels.name);
    }),

    // Sincronizar actividades de la libreta de campo desde la app móvil
    // IDEMPOTENTE: usa clientUuid como clave única (reintentos no duplican)
    syncFieldActivities: protectedProcedure
      .input(z.object({
        activities: z.array(z.object({
          clientUuid: z.string().uuid(),
          // Para actividades creadas en la web (sin clientUuid): el servidor
          // actualiza por id y adopta el UUID del dispositivo
          serverId: z.number().optional(),
          activityType: z.enum([
            "riego", "fertilizacion", "nutricion", "poda",
            "control_maleza", "control_plagas", "aplicacion_fitosanitaria", "otro"
          ]),
          activitySubtype: z.string().max(128).optional(),
          description: z.string().min(1),
          performedBy: z.string().max(255).optional(),
          activityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          startTime: z.string().max(8).optional(),
          endTime: z.string().max(8).optional(),
          status: z.enum(["planificada", "en_progreso", "completada", "cancelada"]).default("planificada"),
          parcelIds: z.array(z.number()).optional(),
          collaboratorIds: z.array(z.number()).optional(),
          // Jornadas trabajadas (multi-día con horas)
          workSessions: z.array(z.object({
            workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            startTime: z.string().max(8).optional(),
            endTime: z.string().max(8).optional(),
          })).optional(),
          // Productos del almacén consumidos: lo planeado y lo realmente usado
          products: z.array(z.object({
            productId: z.number().optional(), // null si se escribió a mano
            productName: z.string().min(1).max(255),
            unit: z.enum(PRODUCT_UNITS).optional(),
            plannedQuantity: z.string().max(32).optional(),
            usedQuantity: z.string().max(32).optional(),
          })).optional(),
        })),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const userId = (ctx as any).user?.id || 0;
        const userName = (ctx as any).user?.name || "App Móvil";
        const results: { clientUuid: string; serverId?: number; status: "created" | "updated" | "deleted" | "error"; error?: string }[] = [];

        for (const act of input.activities) {
          try {
            let [existingBefore] = await drizzle.select({ id: fieldActivities.id })
              .from(fieldActivities)
              .where(eq(fieldActivities.clientUuid, act.clientUuid))
              .limit(1);

            // Fallback: actividad que la app conoce por serverId (creada en la web).
            // Si la fila aún no tiene clientUuid, adopta el del dispositivo; si ya
            // tiene otro (otro dispositivo la reclamó primero), solo se actualiza
            // por id — NUNCA se inserta un duplicado.
            if (!existingBefore && act.serverId) {
              const [byId] = await drizzle.select({ id: fieldActivities.id, clientUuid: fieldActivities.clientUuid })
                .from(fieldActivities)
                .where(eq(fieldActivities.id, act.serverId))
                .limit(1);
              if (byId) {
                if (!byId.clientUuid) {
                  await drizzle.update(fieldActivities)
                    .set({ clientUuid: act.clientUuid })
                    .where(eq(fieldActivities.id, byId.id));
                }
                existingBefore = { id: byId.id };
              } else {
                // La actividad fue eliminada en la web: no resucitarla
                results.push({ clientUuid: act.clientUuid, serverId: undefined, status: "deleted" });
                continue;
              }
            }
            const isNew = !existingBefore;

            const sessionMinutes = act.workSessions?.length ? sumSessionMinutes(act.workSessions) : 0;

            if (isNew) {
              // Actividad creada en el dispositivo: insert completo
              await drizzle.insert(fieldActivities).values({
                clientUuid: act.clientUuid,
                activityType: act.activityType as any,
                activitySubtype: act.activitySubtype || null,
                description: act.description,
                performedBy: act.performedBy || userName,
                activityDate: act.activityDate as any,
                startTime: act.startTime || null,
                endTime: act.endTime || null,
                durationMinutes: sessionMinutes || null,
                status: act.status as any,
                createdByUserId: userId,
              }).onDuplicateKeyUpdate({
                // Reintento del mismo dispositivo tras respuesta perdida
                set: { status: act.status as any },
              });
            } else {
              // Actividad ya existente: la app solo puede cambiar estado y horas
              // trabajadas. No se pisan descripción/fechas/parcelas editadas en la web.
              const upd: Record<string, unknown> = { status: act.status as any };
              if (act.startTime !== undefined) upd.startTime = act.startTime || null;
              if (act.endTime !== undefined) upd.endTime = act.endTime || null;
              if (sessionMinutes > 0) upd.durationMinutes = sessionMinutes;
              await drizzle.update(fieldActivities)
                .set(upd)
                .where(eq(fieldActivities.id, existingBefore.id));
            }

            const [row] = await drizzle.select({ id: fieldActivities.id })
              .from(fieldActivities)
              .where(eq(fieldActivities.clientUuid, act.clientUuid))
              .limit(1);
            const rowId = row?.id ?? existingBefore?.id;

            // Vínculos de parcelas solo al crear (en updates la web es la autoridad)
            if (isNew && rowId && act.parcelIds) {
              await drizzle.delete(fieldActivityParcels).where(eq(fieldActivityParcels.activityId, rowId));
              for (const parcelId of act.parcelIds) {
                await drizzle.insert(fieldActivityParcels).values({ activityId: rowId, parcelId });
              }
            }

            // Colaboradores asignados solo al crear (en updates la web es la autoridad)
            if (isNew && rowId && act.collaboratorIds && act.collaboratorIds.length > 0) {
              for (const cid of act.collaboratorIds) {
                await drizzle.insert(fieldActivityAssignments).values({
                  activityId: rowId,
                  collaboratorId: cid,
                  status: (act.status === "completada" ? "completada" : "pendiente") as any,
                  assignedByUserId: userId,
                });
              }
            }

            // Jornadas trabajadas: la app es la autoridad (vienen del campo)
            if (rowId && act.workSessions !== undefined && act.workSessions.length > 0) {
              await drizzle.delete(fieldActivityWorkSessions).where(eq(fieldActivityWorkSessions.activityId, rowId));
              for (const ws of act.workSessions) {
                await drizzle.insert(fieldActivityWorkSessions).values({
                  activityId: rowId,
                  workDate: ws.workDate,
                  startTime: ws.startTime || null,
                  endTime: ws.endTime || null,
                });
              }
            }

            // Productos consumidos.
            //
            // Al CREAR la actividad se insertan tal cual (no hay nada que perder).
            // Al ACTUALIZAR solo se tocan las cantidades del producto que coincide:
            // la dosis/ha, el método y las notas se capturan en la web y el
            // teléfono no las conoce — borrar y reinsertar las perdería.
            if (rowId && act.products !== undefined && act.products.length > 0) {
              if (isNew) {
                for (const p of act.products) {
                  await drizzle.insert(fieldActivityProducts).values({
                    activityId: rowId,
                    productId: p.productId ?? null,
                    productName: p.productName,
                    plannedQuantity: p.plannedQuantity || null,
                    quantity: p.usedQuantity || null,
                    unit: (p.unit || "kg") as any,
                  });
                }
              } else {
                const existingProducts = await drizzle.select()
                  .from(fieldActivityProducts)
                  .where(eq(fieldActivityProducts.activityId, rowId));
                for (const p of act.products) {
                  // Se empareja por producto del almacén y, si no, por nombre
                  const match = existingProducts.find(e =>
                    (p.productId != null && e.productId === p.productId) ||
                    e.productName === p.productName
                  );
                  if (match) {
                    const upd: Record<string, unknown> = {};
                    if (p.plannedQuantity !== undefined) upd.plannedQuantity = p.plannedQuantity || null;
                    if (p.usedQuantity !== undefined) upd.quantity = p.usedQuantity || null;
                    if (Object.keys(upd).length > 0) {
                      await drizzle.update(fieldActivityProducts)
                        .set(upd)
                        .where(eq(fieldActivityProducts.id, match.id));
                    }
                  } else {
                    // Producto agregado desde el campo a una actividad ya existente
                    await drizzle.insert(fieldActivityProducts).values({
                      activityId: rowId,
                      productId: p.productId ?? null,
                      productName: p.productName,
                      plannedQuantity: p.plannedQuantity || null,
                      quantity: p.usedQuantity || null,
                      unit: (p.unit || "kg") as any,
                    });
                  }
                }
              }
            }

            results.push({ clientUuid: act.clientUuid, serverId: rowId, status: isNew ? "created" : "updated" });
          } catch (error: any) {
            console.error(`[OfflineSync] Error syncing actividad ${act.clientUuid}:`, error.message);
            results.push({ clientUuid: act.clientUuid, status: "error", error: error.message });
          }
        }

        return { success: true, results, syncedCount: results.filter(r => r.status !== "error").length };
      }),

    // Obtener actividades de la libreta para la app móvil (lista ligera,
    // incluye las planificadas desde la web para verlas en campo)
    getActivities: protectedProcedure
      .input(z.object({
        since: z.string().optional(), // ISO timestamp de updatedAt
        limit: z.number().max(500).default(100),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const activities = input.since
          ? await drizzle.select().from(fieldActivities)
              .where(gte(fieldActivities.updatedAt, new Date(input.since)))
              .orderBy(desc(fieldActivities.updatedAt)).limit(input.limit)
          : await drizzle.select().from(fieldActivities)
              .orderBy(desc(fieldActivities.updatedAt)).limit(input.limit);

        // Asignar un clientUuid canónico a las filas creadas en la web:
        // así todos los dispositivos comparten la misma clave de idempotencia
        // y no se generan duplicados entre teléfonos.
        for (const a of activities) {
          if (!a.clientUuid) {
            const uuid = randomUUID();
            await drizzle.update(fieldActivities)
              .set({ clientUuid: uuid })
              .where(and(eq(fieldActivities.id, a.id), isNull(fieldActivities.clientUuid)));
            const [refreshed] = await drizzle.select({ clientUuid: fieldActivities.clientUuid })
              .from(fieldActivities)
              .where(eq(fieldActivities.id, a.id))
              .limit(1);
            a.clientUuid = refreshed?.clientUuid ?? uuid;
          }
        }

        // parcelIds, jornadas y colaboradores de todas las actividades en 3 queries
        const ids = activities.map((a) => a.id);
        const parcelsByActivity: Record<number, number[]> = {};
        const sessionsByActivity: Record<number, { workDate: string; startTime: string | null; endTime: string | null }[]> = {};
        const collabsByActivity: Record<number, number[]> = {};
        const productsByActivity: Record<number, {
          productId: number | null; productName: string; unit: string | null;
          plannedQuantity: string | null; usedQuantity: string | null;
        }[]> = {};
        if (ids.length > 0) {
          const links = await drizzle
            .select({ activityId: fieldActivityParcels.activityId, parcelId: fieldActivityParcels.parcelId })
            .from(fieldActivityParcels)
            .where(inArray(fieldActivityParcels.activityId, ids));
          for (const l of links) {
            if (!parcelsByActivity[l.activityId]) parcelsByActivity[l.activityId] = [];
            parcelsByActivity[l.activityId].push(l.parcelId);
          }
          const sessions = await drizzle
            .select()
            .from(fieldActivityWorkSessions)
            .where(inArray(fieldActivityWorkSessions.activityId, ids))
            .orderBy(asc(fieldActivityWorkSessions.workDate));
          for (const s of sessions) {
            if (!sessionsByActivity[s.activityId]) sessionsByActivity[s.activityId] = [];
            sessionsByActivity[s.activityId].push({
              workDate: typeof s.workDate === "string" ? s.workDate : new Date(s.workDate as any).toISOString().split("T")[0],
              startTime: s.startTime,
              endTime: s.endTime,
            });
          }
          const assigns = await drizzle
            .select({ activityId: fieldActivityAssignments.activityId, collaboratorId: fieldActivityAssignments.collaboratorId })
            .from(fieldActivityAssignments)
            .where(inArray(fieldActivityAssignments.activityId, ids));
          for (const a of assigns) {
            if (!collabsByActivity[a.activityId]) collabsByActivity[a.activityId] = [];
            collabsByActivity[a.activityId].push(a.collaboratorId);
          }
          const prods = await drizzle
            .select()
            .from(fieldActivityProducts)
            .where(inArray(fieldActivityProducts.activityId, ids))
            .orderBy(asc(fieldActivityProducts.id));
          for (const p of prods) {
            if (!productsByActivity[p.activityId]) productsByActivity[p.activityId] = [];
            productsByActivity[p.activityId].push({
              productId: p.productId,
              productName: p.productName,
              unit: p.unit,
              plannedQuantity: p.plannedQuantity,
              usedQuantity: p.quantity,
            });
          }
        }

        return activities.map((a) => ({
          id: a.id,
          clientUuid: a.clientUuid,
          activityType: a.activityType,
          activitySubtype: a.activitySubtype,
          description: a.description,
          performedBy: a.performedBy,
          activityDate: typeof a.activityDate === "string"
            ? a.activityDate
            : new Date(a.activityDate as any).toISOString().split("T")[0],
          startTime: a.startTime,
          endTime: a.endTime,
          status: a.status,
          parcelIds: parcelsByActivity[a.id] ?? [],
          collaboratorIds: collabsByActivity[a.id] ?? [],
          workSessions: sessionsByActivity[a.id] ?? [],
          products: productsByActivity[a.id] ?? [],
          updatedAt: a.updatedAt,
        }));
      }),

    // Colaboradores de campo para la app (módulo de Personal)
    getCollaborators: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      const rows = await drizzle
        .select({
          id: collaborators.id,
          name: collaborators.name,
          role: collaborators.role,
          phone: collaborators.phone,
          isActive: collaborators.isActive,
        })
        .from(collaborators)
        .where(eq(collaborators.isActive, true))
        .orderBy(collaborators.name);
      return rows;
    }),

    // Catálogo de puestos para el selector de la app.
    // Incluye los sembrados y los que se hayan capturado con la opción "Otro".
    getCollaboratorRoles: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      const rows = await drizzle
        .select({ id: collaboratorRoles.id, name: collaboratorRoles.name })
        .from(collaboratorRoles)
        .where(eq(collaboratorRoles.isActive, true))
        .orderBy(asc(collaboratorRoles.name));
      return rows;
    }),

    // Alta de colaboradores desde la app móvil (idempotente por clientUuid)
    syncCollaborators: protectedProcedure
      .input(z.object({
        collaborators: z.array(z.object({
          clientUuid: z.string().uuid(),
          name: z.string().min(1).max(255),
          phone: z.string().max(32).optional(),
          role: z.string().max(128).optional(),
        })),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const userId = (ctx as any).user?.id || 0;
        const results: { clientUuid: string; serverId?: number; status: "created" | "updated" | "error"; error?: string }[] = [];

        for (const col of input.collaborators) {
          try {
            const [existing] = await drizzle.select({ id: collaborators.id })
              .from(collaborators)
              .where(eq(collaborators.clientUuid, col.clientUuid))
              .limit(1);

            if (!existing) {
              await drizzle.insert(collaborators).values({
                clientUuid: col.clientUuid,
                name: col.name,
                phone: col.phone || null,
                role: col.role || null,
                createdByUserId: userId,
              }).onDuplicateKeyUpdate({ set: { name: col.name } });
            } else {
              await drizzle.update(collaborators)
                .set({ name: col.name, phone: col.phone || null, role: col.role || null })
                .where(eq(collaborators.id, existing.id));
            }

            // Puesto capturado con "Otro": queda en el catálogo del servidor
            await registerCollaboratorRole(drizzle, col.role);

            const [row] = await drizzle.select({ id: collaborators.id })
              .from(collaborators)
              .where(eq(collaborators.clientUuid, col.clientUuid))
              .limit(1);
            results.push({ clientUuid: col.clientUuid, serverId: row?.id, status: existing ? "updated" : "created" });
          } catch (error: any) {
            console.error(`[OfflineSync] Error syncing colaborador ${col.clientUuid}:`, error.message);
            results.push({ clientUuid: col.clientUuid, status: "error", error: error.message });
          }
        }

        return { success: true, results, syncedCount: results.filter(r => r.status !== "error").length };
      }),

    // ── ALMACÉN: catálogo de productos para la app ──
    // Misma lógica offline/online que el personal: la app baja el catálogo
    // cuando hay red y puede dar de alta productos sin señal.

    /** Productos activos del almacén (selector de consumo en actividades) */
    getProducts: protectedProcedure.query(async () => {
      const drizzle = await getDb();
      if (!drizzle) throw new Error("Base de datos no disponible");
      const rows = await drizzle
        .select({
          id: warehouseProducts.id,
          clientUuid: warehouseProducts.clientUuid,
          name: warehouseProducts.name,
          brand: warehouseProducts.brand,
          category: warehouseProducts.category,
          unit: warehouseProducts.unit,
          presentation: warehouseProducts.presentation,
          description: warehouseProducts.description,
          activeIngredient: warehouseProducts.activeIngredient,
          concentration: warehouseProducts.concentration,
          storageLocation: warehouseProducts.storageLocation,
          photoUrl: warehouseProducts.photoUrl,
        })
        .from(warehouseProducts)
        .where(eq(warehouseProducts.isActive, true))
        .orderBy(asc(warehouseProducts.name));
      return rows;
    }),

    /**
     * Alta y edición de productos desde la app móvil.
     *
     * Cómo se identifica el producto:
     *  - serverId → el producto nació en la web y el campo lo está editando
     *  - clientUuid → el producto nació en el teléfono (clave de idempotencia)
     *
     * SOLO se tocan los campos que la app manda. Stock, costos, proveedor y
     * lote se capturan en la web y el teléfono ni los conoce: sobrescribirlos
     * con null borraría trabajo de oficina.
     */
    syncProducts: protectedProcedure
      .input(z.object({
        products: z.array(z.object({
          clientUuid: z.string().uuid(),
          serverId: z.number().int().positive().optional(),
          name: z.string().min(1).max(255),
          brand: z.string().max(255).nullish(),
          category: z.string().max(64).optional(),
          unit: z.enum(PRODUCT_UNITS).optional(),
          description: z.string().max(1000).nullish(),
          activeIngredient: z.string().max(255).nullish(),
          concentration: z.string().max(128).nullish(),
          presentation: z.string().max(128).nullish(),
          storageLocation: z.string().max(255).nullish(),
        })),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const userId = (ctx as any).user?.id || 0;
        const results: { clientUuid: string; serverId?: number; status: "created" | "updated" | "deleted" | "error"; error?: string }[] = [];

        // Categorías válidas del catálogo; cualquier otra cae en "otro"
        const validCategories = new Set(warehouseProducts.category.enumValues as string[]);
        const limpia = (v: string | null | undefined, max: number) => {
          if (v === undefined) return undefined;
          const t = (v ?? "").trim();
          return t === "" ? null : t.slice(0, max);
        };

        for (const p of input.products) {
          try {
            // 1) Por serverId (producto de la web que se edita desde el campo)
            let existing: { id: number } | undefined;
            if (p.serverId) {
              [existing] = await drizzle.select({ id: warehouseProducts.id })
                .from(warehouseProducts)
                .where(eq(warehouseProducts.id, p.serverId))
                .limit(1);
              if (!existing) {
                // Lo borraron en la web mientras el teléfono estaba sin señal:
                // no se recrea a escondidas, se le avisa a la app para que lo quite
                results.push({ clientUuid: p.clientUuid, status: "deleted" });
                continue;
              }
            }
            // 2) Por clientUuid (producto dado de alta en el teléfono)
            if (!existing) {
              [existing] = await drizzle.select({ id: warehouseProducts.id })
                .from(warehouseProducts)
                .where(eq(warehouseProducts.clientUuid, p.clientUuid))
                .limit(1);
            }

            const category = (p.category && validCategories.has(p.category) ? p.category : "otro") as any;

            if (!existing) {
              await drizzle.insert(warehouseProducts).values({
                clientUuid: p.clientUuid,
                name: p.name,
                brand: limpia(p.brand, 255) ?? null,
                category,
                unit: (p.unit || "kg") as any,
                // description es obligatoria en el esquema; sin captura en campo
                // se deja una nota trazable en vez de texto vacío
                description: limpia(p.description, 1000) || "Alta desde la app de campo",
                activeIngredient: limpia(p.activeIngredient, 255) ?? null,
                concentration: limpia(p.concentration, 128) ?? null,
                presentation: limpia(p.presentation, 128) ?? null,
                storageLocation: limpia(p.storageLocation, 255) ?? null,
                createdByUserId: userId,
              }).onDuplicateKeyUpdate({ set: { name: p.name } });
            } else {
              // Solo los campos que el teléfono realmente mandó
              const cambios: Record<string, any> = { name: p.name, category, unit: (p.unit || "kg") as any };
              const brand = limpia(p.brand, 255);
              if (brand !== undefined) cambios.brand = brand;
              const desc = limpia(p.description, 1000);
              if (desc) cambios.description = desc; // description es NOT NULL
              const ai = limpia(p.activeIngredient, 255);
              if (ai !== undefined) cambios.activeIngredient = ai;
              const conc = limpia(p.concentration, 128);
              if (conc !== undefined) cambios.concentration = conc;
              const pres = limpia(p.presentation, 128);
              if (pres !== undefined) cambios.presentation = pres;
              const loc = limpia(p.storageLocation, 255);
              if (loc !== undefined) cambios.storageLocation = loc;

              await drizzle.update(warehouseProducts)
                .set(cambios)
                .where(eq(warehouseProducts.id, existing.id));
            }

            const [row] = existing
              ? [{ id: existing.id }]
              : await drizzle.select({ id: warehouseProducts.id })
                  .from(warehouseProducts)
                  .where(eq(warehouseProducts.clientUuid, p.clientUuid))
                  .limit(1);
            results.push({ clientUuid: p.clientUuid, serverId: row?.id, status: existing ? "updated" : "created" });
          } catch (error: any) {
            console.error(`[OfflineSync] Error syncing producto ${p.clientUuid}:`, error.message);
            results.push({ clientUuid: p.clientUuid, status: "error", error: error.message });
          }
        }

        return { success: true, results, syncedCount: results.filter(r => r.status !== "error").length };
      }),

    // ── BITÁCORA DE LA APP DE CAMPO ──
    /**
     * Recibe el lote de eventos que la app fue guardando en el teléfono
     * (entradas, fotos tomadas, altas, sincronizaciones, errores).
     *
     * Cae en la MISMA tabla que la actividad de la web, marcado source='app',
     * para poder verlo todo junto por usuario. clientLogId evita duplicados si
     * el teléfono reintenta el lote; el servidor responde qué IDs quedaron
     * guardados y solo esos se borran del teléfono.
     */
    syncAppLogs: protectedProcedure
      .input(z.object({
        device: z.string().max(160).nullish(),
        appVersion: z.string().max(32).nullish(),
        logs: z.array(z.object({
          clientLogId: z.string().max(64),
          action: z.enum(ACTIVITY_ACTIONS),
          screen: z.string().max(128).nullish(),
          detail: z.string().max(500).nullish(),
          originalBytes: z.number().int().nonnegative().nullish(),
          finalBytes: z.number().int().nonnegative().nullish(),
          durationSeconds: z.number().int().nonnegative().nullish(),
          occurredAt: z.string().max(40),
        })).max(500),
      }))
      .mutation(async ({ input, ctx }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new Error("Base de datos no disponible");
        const userId = (ctx as any).user?.id || 0;
        const req = (ctx as any).req;
        const ip = (req?.headers?.["x-forwarded-for"]?.toString().split(",")[0] || req?.ip || "")
          .trim().slice(0, 64) || null;

        const storedIds: string[] = [];
        for (const l of input.logs) {
          try {
            // La hora del teléfono puede venir corrida; si no se entiende, se
            // deja null y queda la de recepción (createdAt)
            const cuando = new Date(l.occurredAt);
            const occurredAt = Number.isNaN(cuando.getTime()) ? null : cuando;

            await drizzle.insert(userActivityLogs).values({
              userId,
              action: l.action as any,
              source: "app" as any,
              pageName: l.screen || null,
              detail: l.detail || null,
              originalBytes: l.originalBytes ?? null,
              finalBytes: l.finalBytes ?? null,
              durationSeconds: l.durationSeconds ?? null,
              clientLogId: l.clientLogId,
              device: input.device || null,
              appVersion: input.appVersion || null,
              ipAddress: ip,
              occurredAt,
            }).onDuplicateKeyUpdate({
              // Ya estaba: el teléfono reintentó. Se confirma y ya.
              set: { clientLogId: l.clientLogId },
            });
            storedIds.push(l.clientLogId);
          } catch (error: any) {
            console.error(`[AppLogs] No se pudo guardar ${l.clientLogId}:`, error.message);
          }
        }

        return { success: true, storedIds, storedCount: storedIds.length };
      }),
  }),

  // ============================================
  // REPORTS — Datos agregados para reportes PDF
  // ============================================
  reports: router({
    getWeeklyData: protectedProcedure
      .input(z.object({
        parcelId: z.number(),
        parcelCode: z.string(),
        fromDate: z.string(),
        toDate: z.string(),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });

        // 1. Datos de parcela
        const [parcel] = await drizzle.select().from(parcels).where(eq(parcels.id, input.parcelId));

        // 2. Cosecha - stats generales
        const harvestStats = await webodm.getParcelHarvestStats(input.parcelCode);

        // 3. Cosecha diaria (filtrar por rango)
        const allDaily = await webodm.getParcelDailyHarvest(input.parcelCode);
        const dailyHarvest = (allDaily || []).filter((d: any) => {
          return d.date >= input.fromDate && d.date <= input.toDate;
        });

        // 4. Datos satelitales del cache (solo stats, NO mapas - son muy pesados)
        const satelliteData: Record<string, any> = {};
        const indices = ["NDVI", "NDRE", "NDMI"];
        for (const idx of indices) {
          try {
            const rows = await drizzle.execute(
              sql`SELECT data, fetchedAt FROM parcelSatelliteCache WHERE parcelId = ${input.parcelId} AND dataType = 'stats' AND indexType = ${idx} AND mapDate IS NULL ORDER BY fetchedAt DESC LIMIT 1`
            );
            const statsRow = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0][0] : (rows as any)[0];
            if (statsRow) {
              const row = statsRow as any;
              const parsed = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
              satelliteData[idx] = { data: parsed, fetchedAt: row.fetchedAt };
            }
          } catch (e) { console.error(`[Reports] Error loading ${idx} stats:`, e); }
        }

        // 5. Notas de campo del período
        const notes = await drizzle.select({
          id: fieldNotes.id,
          folio: fieldNotes.folio,
          description: fieldNotes.description,
          category: fieldNotes.category,
          severity: fieldNotes.severity,
          status: fieldNotes.status,
          createdAt: fieldNotes.createdAt,
          updatedAt: fieldNotes.updatedAt,
          resolvedAt: fieldNotes.resolvedAt,
          resolutionNotes: fieldNotes.resolutionNotes,
        })
          .from(fieldNotes)
          .where(
            and(
              eq(fieldNotes.parcelId, input.parcelId),
              gte(fieldNotes.createdAt, new Date(input.fromDate + "T00:00:00")),
              lte(fieldNotes.createdAt, new Date(input.toDate + "T23:59:59")),
            )
          )
          .orderBy(desc(fieldNotes.createdAt));

        // 6. Clima del período
        let weatherData: any[] = [];
        try {
          const { getWeatherData } = await import("./weatherService");
          const locationConfig = await dbExt.getLocationConfig();
          if (locationConfig) {
            weatherData = await getWeatherData(
              locationConfig.latitude,
              locationConfig.longitude,
              input.fromDate,
              input.toDate,
              locationConfig.timezone
            );
          }
        } catch (e) { console.error("[Reports] Error loading weather:", e); }

        // 7. Análisis IA del cache
        let aiAnalysis: string | null = null;
        try {
          // De un invernadero no se enseña: el análisis guardado es satelital y, si la
          // parcela se marcó después, trae ET0/ETc/ET real de cuando era campo abierto
          const { idsDeInvernaderos } = await import("./invernaderos");
          if (!(await idsDeInvernaderos()).has(input.parcelId)) {
            const [cached] = await drizzle.select()
              .from(parcelAiAnalysis)
              .where(eq(parcelAiAnalysis.parcelId, input.parcelId))
              .orderBy(desc(parcelAiAnalysis.createdAt))
              .limit(1);
            if (cached) {
              aiAnalysis = cached.analysis;
            }
          }
        } catch (e) { console.error("[Reports] Error loading AI analysis:", e); }

        return {
          parcel: parcel ? {
            id: parcel.id,
            code: parcel.code,
            name: parcel.name,
            crop: (parcel as any).crop || null,
            variety: (parcel as any).variety || null,
            hectares: (parcel as any).hectares || (parcel as any).productiveHa || null,
          } : null,
          harvestStats,
          dailyHarvest,
          satelliteData,
          fieldNotes: notes,
          weatherData,
          aiAnalysis,
          period: { from: input.fromDate, to: input.toDate },
        };
      }),

    // Reporte general: todas las parcelas con polígono
    getGeneralData: protectedProcedure
      .input(z.object({
        fromDate: z.string(),
        toDate: z.string(),
      }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });

        // Solo parcelas activas con polígono
        const allParcels = await drizzle.select().from(parcels)
          .where(and(eq(parcels.isActive, true)));
        const parcelsWithPolygon = allParcels.filter(p => p.polygon && p.polygon.length > 10);

        const parcelSummaries: any[] = [];
        let totalHarvest = 0, totalFirstQ = 0, totalSecondQ = 0, totalWaste = 0, totalBoxes = 0;
        let totalNotes = 0, totalNotesResolved = 0, totalNotesOpen = 0;

        for (const p of parcelsWithPolygon) {
          const stats = await webodm.getParcelHarvestStats(p.code);
          const allDaily = await webodm.getParcelDailyHarvest(p.code);
          const daily = (allDaily || []).filter((d: any) => d.date >= input.fromDate && d.date <= input.toDate);
          const weekTotal = daily.reduce((s: number, d: any) => s + (d.totalWeight || 0), 0);
          const weekFirstQ = daily.reduce((s: number, d: any) => s + (d.firstQualityWeight || 0), 0);
          const weekSecondQ = daily.reduce((s: number, d: any) => s + (d.secondQualityWeight || 0), 0);
          const weekWaste = daily.reduce((s: number, d: any) => s + (d.wasteWeight || 0), 0);
          const weekBoxes = daily.reduce((s: number, d: any) => s + (d.totalBoxes || 0), 0);

          totalHarvest += weekTotal; totalFirstQ += weekFirstQ; totalSecondQ += weekSecondQ;
          totalWaste += weekWaste; totalBoxes += weekBoxes;

          // Notas
          const notes = await drizzle.select({
            id: fieldNotes.id, status: fieldNotes.status, category: fieldNotes.category,
            severity: fieldNotes.severity, createdAt: fieldNotes.createdAt, resolvedAt: fieldNotes.resolvedAt,
          })
            .from(fieldNotes)
            .where(and(
              eq(fieldNotes.parcelId, p.id),
              gte(fieldNotes.createdAt, new Date(input.fromDate + "T00:00:00")),
              lte(fieldNotes.createdAt, new Date(input.toDate + "T23:59:59")),
            ));
          const resolved = notes.filter(n => n.resolvedAt);
          const open = notes.filter(n => !n.resolvedAt);
          totalNotes += notes.length; totalNotesResolved += resolved.length; totalNotesOpen += open.length;

          // NDVI promedio y ultimo de la semana
          let ndviAvg: number | null = null;
          let ndviLast: number | null = null;
          try {
            let parsed: any[] | null = null;
            // 1. Try cache
            const rows = await drizzle.execute(
              sql`SELECT data FROM parcelSatelliteCache WHERE parcelId = ${p.id} AND dataType = 'stats' AND indexType = 'NDVI' AND mapDate IS NULL ORDER BY fetchedAt DESC LIMIT 1`
            );
            const statsRow = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0][0] : (rows as any)[0];
            if (statsRow) {
              parsed = typeof (statsRow as any).data === "string" ? JSON.parse((statsRow as any).data) : (statsRow as any).data;
            }
            // 2. Fallback: call copernicus API if no cache
            if (!parsed && p.polygon) {
              try {
                let geoPolygon: any = null;
                const polyData = typeof p.polygon === "string" ? JSON.parse(p.polygon as string) : p.polygon;
                if (Array.isArray(polyData)) {
                  const ring = polyData.map((pt: any) => [pt.lng || pt.longitude || pt[1], pt.lat || pt.latitude || pt[0]]);
                  if (ring.length > 0 && (ring[0][0] !== ring[ring.length-1][0] || ring[0][1] !== ring[ring.length-1][1])) ring.push([...ring[0]]);
                  geoPolygon = { type: "Polygon", coordinates: [ring] };
                } else if (polyData.type === "Polygon") { geoPolygon = polyData; }
                if (geoPolygon) {
                  const { getIndexHistory } = await import("./copernicusService");
                  const from90 = new Date(Date.now() - 90 * 86400000).toISOString().split("T")[0];
                  const toNow = new Date().toISOString().split("T")[0];
                  parsed = await getIndexHistory(geoPolygon, from90, toNow, "NDVI");
                }
              } catch (e2) { console.log(`[Reports] Copernicus fallback error for ${p.code}:`, e2); }
            }
            if (Array.isArray(parsed) && parsed.length > 0) {
              const means = parsed.filter((d: any) => d.mean != null).map((d: any) => d.mean);
              ndviAvg = means.length > 0 ? means.reduce((a: number, b: number) => a + b, 0) / means.length : null;
              // Last data point for weekly snapshot
              const lastPt = parsed.filter((d: any) => d.mean != null).pop();
              ndviLast = lastPt ? lastPt.mean : null;
            }
          } catch (e) { console.log(`[Reports] NDVI error for ${p.code}:`, e); }

          parcelSummaries.push({
            id: p.id, code: p.code, name: p.name || p.code || `Parcela ${p.id}`,
            crop: (p as any).crop || null,
            hectares: (p as any).hectares || (p as any).productiveHa || null,
            weekTotal: Math.round(weekTotal * 100) / 100,
            weekFirstQ: Math.round(weekFirstQ * 100) / 100,
            weekBoxes,
            activeDays: daily.length,
            ndviAvg: ndviAvg ? Math.round(ndviAvg * 10000) / 10000 : null,
            ndviLast: ndviLast ? Math.round(ndviLast * 10000) / 10000 : null,
            notesCount: notes.length,
            notesOpen: open.length,
            hasHarvest: weekTotal > 0,
          });
        }

        // Clima
        let weatherData: any[] = [];
        try {
          const { getWeatherData } = await import("./weatherService");
          const locationConfig = await dbExt.getLocationConfig();
          if (locationConfig) {
            weatherData = await getWeatherData(locationConfig.latitude, locationConfig.longitude, input.fromDate, input.toDate, locationConfig.timezone);
          }
        } catch (e) { /* ignore */ }

        // ===== ACTIVIDADES DE LA LIBRETA DE CAMPO (qué se hizo y dónde) =====
        const activityRows = await drizzle.select().from(fieldActivities)
          .where(and(
            gte(fieldActivities.activityDate, input.fromDate as any),
            lte(fieldActivities.activityDate, input.toDate as any),
          ))
          .orderBy(asc(fieldActivities.activityDate), asc(fieldActivities.id));

        const activityIds = activityRows.map(a => a.id);
        const parcelNamesByActivity: Record<number, string[]> = {};
        const productsByActivity: Record<number, string[]> = {};
        const hoursByActivity: Record<number, number> = {};
        const daysByActivity: Record<number, number> = {};

        if (activityIds.length > 0) {
          const links = await drizzle
            .select({ activityId: fieldActivityParcels.activityId, name: parcels.name })
            .from(fieldActivityParcels)
            .leftJoin(parcels, eq(fieldActivityParcels.parcelId, parcels.id))
            .where(inArray(fieldActivityParcels.activityId, activityIds));
          for (const l of links) {
            if (!parcelNamesByActivity[l.activityId]) parcelNamesByActivity[l.activityId] = [];
            if (l.name) parcelNamesByActivity[l.activityId].push(l.name);
          }

          const prods = await drizzle
            .select({
              activityId: fieldActivityProducts.activityId,
              productName: fieldActivityProducts.productName,
              quantity: fieldActivityProducts.quantity,
              unit: fieldActivityProducts.unit,
            })
            .from(fieldActivityProducts)
            .where(inArray(fieldActivityProducts.activityId, activityIds));
          for (const p of prods) {
            if (!productsByActivity[p.activityId]) productsByActivity[p.activityId] = [];
            productsByActivity[p.activityId].push(
              p.quantity ? `${p.productName} (${p.quantity}${p.unit ?? ""})` : p.productName
            );
          }

          const sessions = await drizzle.select().from(fieldActivityWorkSessions)
            .where(inArray(fieldActivityWorkSessions.activityId, activityIds));
          for (const s of sessions) {
            daysByActivity[s.activityId] = (daysByActivity[s.activityId] || 0) + 1;
            if (s.startTime && s.endTime) {
              const [sh, sm] = s.startTime.split(":").map(Number);
              const [eh, em] = s.endTime.split(":").map(Number);
              let dur = (eh * 60 + em) - (sh * 60 + sm);
              if (dur < 0) dur += 24 * 60;
              hoursByActivity[s.activityId] = (hoursByActivity[s.activityId] || 0) + dur;
            }
          }
        }

        const ACTIVITY_LABELS: Record<string, string> = {
          riego: "Riego", fertilizacion: "Fertilización", nutricion: "Nutrición", poda: "Poda",
          control_maleza: "Control de maleza", control_plagas: "Control de plagas",
          aplicacion_fitosanitaria: "Aplicación fitosanitaria", otro: "Otra actividad",
        };

        const activitiesReport = activityRows.map(a => {
          const minutes = hoursByActivity[a.id] ?? a.durationMinutes ?? 0;
          return {
            id: a.id,
            date: typeof a.activityDate === "string"
              ? a.activityDate
              : new Date(a.activityDate as any).toISOString().slice(0, 10),
            type: a.activityType,
            typeLabel: ACTIVITY_LABELS[a.activityType] || a.activityType,
            subtype: a.activitySubtype,
            description: a.description,
            performedBy: a.performedBy,
            status: a.status,
            parcelNames: parcelNamesByActivity[a.id] ?? [],
            products: productsByActivity[a.id] ?? [],
            days: daysByActivity[a.id] || 1,
            hours: minutes > 0 ? Math.round((minutes / 60) * 10) / 10 : null,
          };
        });

        // Resumen por tipo de actividad y por parcela (dónde se trabajó)
        const activitiesByType: Record<string, number> = {};
        const activitiesByParcel: Record<string, number> = {};
        for (const a of activitiesReport) {
          activitiesByType[a.typeLabel] = (activitiesByType[a.typeLabel] || 0) + 1;
          for (const p of a.parcelNames) {
            activitiesByParcel[p] = (activitiesByParcel[p] || 0) + 1;
          }
        }
        const activityTotals = {
          total: activitiesReport.length,
          completed: activitiesReport.filter(a => a.status === "completada").length,
          pending: activitiesReport.filter(a => a.status === "planificada" || a.status === "en_progreso").length,
          hours: Math.round(activitiesReport.reduce((s, a) => s + (a.hours || 0), 0) * 10) / 10,
          byType: activitiesByType,
          byParcel: activitiesByParcel,
        };

        // IA: Análisis semanal general
        let aiAnalysis: string | null = null;
        // Por qué no hubo análisis, para que la pantalla lo diga en vez de
        // esconder la tarjeta sin explicación
        let aiDetalle: string | null = null;
        try {
          const { pedirADeepSeek, FORMATO_TEXTO } = await import("./deepseek");
          const { resumirCuadrilla } = await import("./activityReport");
          const summaryLines = parcelSummaries.map((p: any) =>
            `${p.name}: ${p.weekTotal}kg cosechados, ${p.weekBoxes} cajas, NDVI prom ${p.ndviAvg || 'N/D'}, ${p.notesCount} notas (${p.notesOpen} abiertas)`
          ).join('\n');
          const weatherLine = weatherData.length > 0
            ? `Clima: Temp max prom ${(weatherData.reduce((s: any, d: any) => s + (d.temperatureMax || 0), 0) / weatherData.length).toFixed(1)}°C, min prom ${(weatherData.reduce((s: any, d: any) => s + (d.temperatureMin || 0), 0) / weatherData.length).toFixed(1)}°C, lluvia acum ${weatherData.reduce((s: any, d: any) => s + (d.precipitation || 0), 0).toFixed(1)}mm`
            : '';
          // Trabajo de campo del periodo (qué se hizo y en qué parcelas). La
          // cuadrilla completa son cientos de caracteres por labor y no aporta
          // al análisis: basta con quién encabeza y cuántos fueron.
          const activityLines = activitiesReport.length > 0
            ? activitiesReport.slice(0, 40).map(a =>
                `- ${a.date}: ${a.typeLabel}${a.subtype ? ` (${a.subtype})` : ""}` +
                `${a.parcelNames.length ? ` en ${a.parcelNames.join(", ")}` : ""}` +
                `${a.hours ? ` [${a.hours}h]` : ""} — ${a.description ?? ""} (${a.performedBy ? resumirCuadrilla(a.performedBy) : "sin responsable"}, ${a.status})`
              ).join('\n')
            : "- Sin actividades registradas en el periodo";
          const prompt = `Analiza el estado de esta operación agrícola de higo en el periodo del ${input.fromDate} al ${input.toDate}. Hoy es ${todayMx()}.

Resumen por parcela:
${summaryLines}

Trabajo de campo realizado (libreta de campo):
${activityLines}

Totales: ${totalHarvest.toFixed(1)}kg cosechados, ${totalBoxes} cajas, ${totalNotes} notas de campo (${totalNotesOpen} abiertas), ${activityTotals.total} actividades (${activityTotals.completed} completadas, ${activityTotals.hours}h de trabajo)
${weatherLine}

ESTRUCTURA (usa exactamente estos títulos, en este orden):
### Estado general
2 o 3 frases sobre cómo va la operación en el periodo, con las cifras de cosecha.
### Trabajo de campo
Qué labores se ejecutaron y en qué parcelas.
### Parcelas que requieren atención
Viñetas con la parcela y el motivo (NDVI bajo, notas abiertas, sin labores, caída de cosecha). Si ninguna lo requiere, dilo.
### Recomendaciones
1 o 2 viñetas accionables, considerando el clima del periodo.

Extensión total: entre 8 y 14 renglones.

${FORMATO_TEXTO}`;

          const respuesta = await pedirADeepSeek({ etiqueta: "[Reports]", prompt });
          if (respuesta.ok) aiAnalysis = respuesta.texto;
          else aiDetalle = respuesta.detalle;
        } catch (e: any) {
          console.error("[Reports] Error generating AI analysis:", e);
          aiDetalle = String(e?.message || e).slice(0, 200);
        }

        return {
          aiAnalysis,
          aiDetalle,
          parcels: parcelSummaries,
          totals: {
            harvest: Math.round(totalHarvest * 100) / 100,
            firstQ: Math.round(totalFirstQ * 100) / 100,
            secondQ: Math.round(totalSecondQ * 100) / 100,
            waste: Math.round(totalWaste * 100) / 100,
            boxes: totalBoxes,
            notes: totalNotes,
            notesResolved: totalNotesResolved,
            notesOpen: totalNotesOpen,
            parcelsCount: parcelsWithPolygon.length,
          },
          // Libreta de campo: qué se hizo y dónde
          activities: activitiesReport,
          activityTotals,
          weatherData,
          period: { from: input.fromDate, to: input.toDate },
        };
      }),

    // ═══════════════════════════════════════════════════════
    // REPORTE DE ACTIVIDADES DE CAMPO
    // Todo lo registrado de cada labor del periodo, con el resumen que
    // redacta DeepSeek a partir de ese mismo detalle.
    // ═══════════════════════════════════════════════════════
    getActivityReport: protectedProcedure
      .input(z.object({
        fromDate: z.string(),
        toDate: z.string(),
        parcelId: z.number().nullable().optional(),
        withAi: z.boolean().optional(),
        forceAi: z.boolean().optional(),
      }))
      .query(async ({ input }) => {
        const { buildActivityReport } = await import("./activityReport");
        return await buildActivityReport({
          fromDate: input.fromDate,
          toDate: input.toDate,
          parcelId: input.parcelId ?? null,
          withAi: input.withAi,
          forceAi: input.forceAi,
        });
      }),

    /**
     * Manda el reporte por correo. El cuerpo se arma aquí (para que se vea
     * bien en cualquier cliente de correo) y el documento completo que ya
     * generó el navegador viaja como adjunto.
     */
    emailActivityReport: adminProcedure
      .input(z.object({
        fromDate: z.string(),
        toDate: z.string(),
        parcelId: z.number().nullable().optional(),
        scopeLabel: z.string().optional(),
        recipients: z.array(z.string()).optional(),
        subject: z.string().optional(),
        // Documento completo tal como se ve en pantalla (opcional)
        reportHtml: z.string().max(6_000_000).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { buildActivityReport } = await import("./activityReport");
        const { renderActivityEmailHtml, renderActivityEmailText } = await import("./activityReportEmail");
        const { sendMail, parseRecipients, getSmtpConfigPublic } = await import("./mailer");

        const config = await getSmtpConfigPublic();
        if (!config) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Falta configurar el correo. Ve a Ajustes → Correo (SMTP).",
          });
        }

        // Destinatarios del formulario o, si no se indicaron, los de Ajustes
        const destinatarios = input.recipients?.length
          ? parseRecipients(input.recipients.join(","))
          : parseRecipients(config.defaultRecipients);
        if (destinatarios.length === 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "No hay destinatarios: escribe al menos un correo o define los predeterminados en Ajustes.",
          });
        }

        const data = await buildActivityReport({
          fromDate: input.fromDate,
          toDate: input.toDate,
          parcelId: input.parcelId ?? null,
        });

        const scopeLabel = input.scopeLabel || "Todas las parcelas";

        // El PDF lo dibuja el servidor, no el navegador: así el reporte que
        // se manda a mano es exactamente el mismo que sale solo cada semana.
        // Si el dibujo falla, el correo sale igual con su cuerpo completo.
        const { logoAdjunto } = await import("./logo");
        const attachments: Array<{ filename: string; content: string | Buffer; contentType?: string; cid?: string }> =
          [...logoAdjunto()];
        let hayPdf = false;
        try {
          const { generarPdf } = await import("./reportePdf");
          const { documentoDeActividades } = await import("./reporteDocumentos");
          attachments.push({
            filename: `actividades-${input.fromDate}_${input.toDate}.pdf`,
            content: await generarPdf(documentoDeActividades({ ...data, scopeLabel })),
            contentType: "application/pdf",
          });
          hayPdf = true;
        } catch (e) {
          console.error("[Correo] No se pudo generar el PDF del reporte:", e);
        }

        const html = renderActivityEmailHtml({ ...data, scopeLabel, hasAttachment: hayPdf });
        const text = renderActivityEmailText({ ...data, scopeLabel });
        const subject = input.subject
          || `Reporte de actividades ${input.fromDate} a ${input.toDate} — Agra Tec-Ti`;

        const result = await sendMail({
          to: destinatarios,
          subject,
          html,
          text,
          attachments: attachments.length > 0 ? attachments : undefined,
          kind: "reporte-actividades",
          userId: ctx.user?.id ?? null,
        });

        if (!result.ok) {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: result.error || "No se pudo enviar el correo" });
        }

        return { ok: true, recipients: destinatarios, subject };
      }),

    getSpatialAnalysis: protectedProcedure
      .input(z.object({ parcelId: z.number() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) return { quadrants: [], summary: null };
        try {
          const [parcel] = await drizzle.select().from(parcels).where(eq(parcels.id, input.parcelId));
          if (!parcel || !parcel.polygon) return { quadrants: [], summary: null };
          
          const polyData = typeof parcel.polygon === "string" ? JSON.parse(parcel.polygon as string) : parcel.polygon;
          let coords: [number, number][];
          if (Array.isArray(polyData) && polyData.length > 0 && (polyData[0].lat !== undefined || polyData[0].latitude !== undefined)) {
            coords = polyData.map((pt: any) => [pt.lng || pt.longitude || pt[1], pt.lat || pt.latitude || pt[0]]);
          } else if (polyData.type === "Polygon") {
            coords = polyData.coordinates[0];
          } else return { quadrants: [], summary: null };
          
          // Get bounding box
          const lngs = coords.map(c => c[0]);
          const lats = coords.map(c => c[1]);
          const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
          const minLat = Math.min(...lats), maxLat = Math.max(...lats);
          const dLng = (maxLng - minLng) / 3;
          const dLat = (maxLat - minLat) / 3;
          
          const { getIndexHistory } = await import("./copernicusService");
          const toDate = new Date().toISOString().split("T")[0];
          const fromDate = new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
          
          const labels = ["NO", "N", "NE", "O", "Centro", "E", "SO", "S", "SE"];
          const quadrants: any[] = [];
          
          for (let row = 0; row < 3; row++) {
            for (let col = 0; col < 3; col++) {
              const qMinLng = minLng + col * dLng;
              const qMaxLng = minLng + (col + 1) * dLng;
              const qMinLat = maxLat - (row + 1) * dLat; // top-down
              const qMaxLat = maxLat - row * dLat;
              const qPoly = {
                type: "Polygon",
                coordinates: [[
                  [qMinLng, qMinLat], [qMaxLng, qMinLat],
                  [qMaxLng, qMaxLat], [qMinLng, qMaxLat],
                  [qMinLng, qMinLat]
                ]]
              };
              const label = labels[row * 3 + col];
              const result: any = { label, row, col, ndvi: null, ndre: null, ndmi: null };
              try {
                for (const idx of ["NDVI", "NDRE", "NDMI"] as const) {
                  const hist = await getIndexHistory(qPoly, fromDate, toDate, idx);
                  if (hist && hist.length > 0) {
                    const lastPt = hist.filter((d: any) => d.mean != null).pop();
                    result[idx.toLowerCase()] = lastPt ? {
                      mean: Math.round(lastPt.mean * 10000) / 10000,
                      min: lastPt.min != null ? Math.round(lastPt.min * 10000) / 10000 : null,
                      max: lastPt.max != null ? Math.round(lastPt.max * 10000) / 10000 : null,
                      stDev: lastPt.stDev != null ? Math.round(lastPt.stDev * 10000) / 10000 : null,
                    } : null;
                  }
                }
              } catch (e) { console.log(`[SpatialAnalysis] Error for quadrant ${label}:`, e); }
              quadrants.push(result);
            }
          }
          
          // Identify problem zones (low NDVI or high variability)
          const withNdvi = quadrants.filter(q => q.ndvi?.mean != null);
          const avgNdvi = withNdvi.length ? withNdvi.reduce((s, q) => s + q.ndvi.mean, 0) / withNdvi.length : null;
          const problemZones = withNdvi
            .filter(q => avgNdvi && q.ndvi.mean < avgNdvi * 0.85)
            .map(q => ({ label: q.label, ndvi: q.ndvi.mean, diff: avgNdvi ? Math.round((q.ndvi.mean - avgNdvi) * 10000) / 10000 : 0 }));
          
          return {
            quadrants,
            summary: {
              avgNdvi: avgNdvi ? Math.round(avgNdvi * 10000) / 10000 : null,
              problemZones,
              totalQuadrants: quadrants.length,
              withData: withNdvi.length,
            }
          };
        } catch (e) {
          console.error("[SpatialAnalysis] Error:", e);
          return { quadrants: [], summary: null };
        }
      }),

    // Mapa satelital individual (separado para no sobrecargar)
    getSatelliteMap: protectedProcedure
      .input(z.object({ parcelId: z.number(), indexType: z.string() }))
      .query(async ({ input }) => {
        const drizzle = await getDb();
        if (!drizzle) return { image: null };
        try {
          const rows = await drizzle.execute(
            sql`SELECT data FROM parcelSatelliteCache WHERE parcelId = ${input.parcelId} AND dataType = 'map' AND indexType = ${input.indexType} ORDER BY fetchedAt DESC LIMIT 1`
          );
          const mapRow = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0][0] : (rows as any)[0];
          return { image: mapRow ? (mapRow as any).data : null };
        } catch (e) { return { image: null }; }
      }),
  }),

  // ══════ ETIQUETAS ══════
  //
  // El folio ya NO lo calcula el navegador. Antes preguntaba cuál fue el
  // último, le sumaba uno e imprimía: dos personas en esa ventana recibían el
  // mismo rango y salían etiquetas físicas repetidas. Ahora se piden N folios y
  // el servidor contesta cuáles tocaron; la respuesta ES el apartado.
  //
  // La lógica vive en server/etiquetas.ts porque el kiosco de báscula llama a
  // las mismas funciones por REST. Si cada uno tuviera su copia, tarde o
  // temprano uno repartiría un folio que el otro ya dio.

  /** Informativo: por dónde va el contador del ciclo abierto. */
  getLastFolio: protectedProcedure
    .query(async () => {
      const { cicloDeHoy } = await import("./etiquetas");
      const drizzle = await getDb();
      if (!drizzle) return { lastFolio: 0, cicloId: null, cicloNombre: null };

      const ciclo = await cicloDeHoy();
      if (!ciclo) return { lastFolio: 0, cicloId: null, cicloNombre: null };

      const filas = await drizzle.execute(
        sql`SELECT lastFolio FROM labelFolioCounters WHERE cycleId = ${ciclo.id}`
      );
      const fila = Array.isArray(filas) && Array.isArray(filas[0]) ? (filas[0] as any[])[0] : (filas as any)[0];
      return {
        lastFolio: Number(fila?.lastFolio ?? 0),
        cicloId: ciclo.id,
        cicloNombre: ciclo.name,
      };
    }),

  /**
   * Aparta folios. Devuelve el rango que TOCÓ, no el que se pidió.
   * El lote queda "pendiente" hasta que se confirme o se cancele.
   */
  apartarFolios: protectedProcedure
    .input(z.object({
      harvesterNumber: z.number().int().min(1).max(99),
      labelText: z.string().min(1).max(255),
      quantity: z.number().int().min(1).max(5000),
      /** Para qué ciclo. Sin esto, el de hoy. */
      cicloId: z.number().int().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { apartarFolios, ErrorEtiqueta } = await import("./etiquetas");
      try {
        return await apartarFolios({
          cortadora: input.harvesterNumber,
          cantidad: input.quantity,
          texto: input.labelText,
          cicloId: input.cicloId,
          usuarioId: (ctx as any).user?.id ?? null,
        });
      } catch (e) {
        if (e instanceof ErrorEtiqueta) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: e.ayuda ? `${e.message}. ${e.ayuda}` : e.message,
          });
        }
        throw e;
      }
    }),

  /** La impresora terminó bien: las etiquetas salen al campo. */
  confirmarLote: protectedProcedure
    .input(z.object({ loteId: z.number().int() }))
    .mutation(async ({ input }) => {
      const { confirmarLote, ErrorEtiqueta } = await import("./etiquetas");
      try {
        return await confirmarLote(input.loteId);
      } catch (e) {
        if (e instanceof ErrorEtiqueta) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
        }
        throw e;
      }
    }),

  /** Se atoró: los folios quedan quemados y NO se reutilizan. */
  cancelarLote: protectedProcedure
    .input(z.object({ loteId: z.number().int(), motivo: z.string().max(255).optional() }))
    .mutation(async ({ input }) => {
      const { cancelarLote, ErrorEtiqueta } = await import("./etiquetas");
      try {
        return await cancelarLote(input.loteId, input.motivo);
      } catch (e) {
        if (e instanceof ErrorEtiqueta) {
          throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
        }
        throw e;
      }
    }),

  /**
   * Los ciclos entre los que se puede escoger al imprimir, con su contador.
   *
   * En el cambio de ciclo puede haber cortadoras terminando la cosecha vieja
   * mientras el ciclo nuevo ya está abierto: sus etiquetas tienen que llevar la
   * numeración del ciclo al que van a pertenecer las cajas.
   */
  ciclosParaImprimir: protectedProcedure
    .query(async () => {
      const { ciclosParaImprimir } = await import("./etiquetas");
      const drizzle = await getDb();
      if (!drizzle) return [];
      return await ciclosParaImprimir();
    }),

  /** Las impresas que nunca volvieron, por cortadora. */
  etiquetasPendientes: protectedProcedure
    .input(z.object({ cicloId: z.number().int().optional() }).optional())
    .query(async ({ input }) => {
      const { etiquetasPendientes } = await import("./etiquetas");
      return await etiquetasPendientes({ cicloId: input?.cicloId });
    }),

  /** Cuántas impresas, usadas y canceladas lleva el ciclo. */
  resumenEtiquetas: protectedProcedure
    .input(z.object({ cicloId: z.number().int().optional() }).optional())
    .query(async ({ input }) => {
      const { resumenEtiquetas } = await import("./etiquetas");
      return await resumenEtiquetas(input?.cicloId);
    }),

  labelHistory: protectedProcedure
    .query(async () => {
      const drizzle = await getDb();
      if (!drizzle) return [];
      return await drizzle.select().from(labelPrintHistory).orderBy(desc(labelPrintHistory.printedAt)).limit(50);
    }),
});
export type AppRouter = typeof appRouter;
