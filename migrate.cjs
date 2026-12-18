/**
 * Migración automática — se ejecuta en el entrypoint de Docker.
 * Archivo .cjs para forzar CommonJS y evitar el "type":"module" del package.json.
 */
const mysql = require('mysql2/promise');

async function migrate() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.log('[Migration] No DATABASE_URL, saltando');
    return;
  }

  let conn;
  try {
    conn = await mysql.createConnection(url);

    // ── Invernaderos (0031) ──────────────────────────────────────
    // Va primero y en su propio try a proposito: solo crea tablas nuevas (no
    // toca ninguna existente), y la aplicacion las consulta al armar los
    // ciclos. Si una migracion de mas abajo fallara, estas igual quedan; y si
    // estas fallaran, no detienen a las demas.
    try {
      await conn.query(`CREATE TABLE IF NOT EXISTS greenhouses (
        id INT AUTO_INCREMENT PRIMARY KEY,
        parcelId INT NOT NULL,
        notes TEXT NULL,
        createdByUserId INT NULL,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY greenhouses_parcelId_unique (parcelId)
      )`);
      await conn.query(`CREATE TABLE IF NOT EXISTS greenhouseCycles (
        id INT AUTO_INCREMENT PRIMARY KEY,
        parcelId INT NOT NULL,
        name VARCHAR(255) NOT NULL,
        startDate DATE NOT NULL,
        harvestStartDate DATE NULL,
        harvestEndDate DATE NULL,
        endDate DATE NULL,
        notes TEXT NULL,
        createdByUserId INT NULL,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_greenhouseCycles_parcel (parcelId)
      )`);
      console.log('[Migration] 0031 (invernaderos) OK');

      // ── Ficha y aforo del invernadero (0032) ──
      // Solo columnas nulas sobre las tablas de la 0031; van aqui, en el mismo
      // bloque aislado, porque el codigo de invernaderos las lee con select().
      const agregarSiFalta = async (tabla, columna, ddl) => {
        const [hay] = await conn.query(
          "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
          [tabla, columna]
        );
        if (hay.length === 0) {
          await conn.query(ddl);
          console.log(`[Migration] + ADDED ${tabla}.${columna}`);
        }
      };
      await agregarSiFalta('greenhouses', 'plantingType', "ALTER TABLE greenhouses ADD COLUMN plantingType VARCHAR(32) NULL");
      await agregarSiFalta('greenhouses', 'potLiters', "ALTER TABLE greenhouses ADD COLUMN potLiters INT NULL");
      await agregarSiFalta('greenhouses', 'substrate', "ALTER TABLE greenhouses ADD COLUMN substrate VARCHAR(128) NULL");
      await agregarSiFalta('greenhouses', 'structureType', "ALTER TABLE greenhouses ADD COLUMN structureType VARCHAR(64) NULL");
      await agregarSiFalta('greenhouses', 'irrigationType', "ALTER TABLE greenhouses ADD COLUMN irrigationType VARCHAR(64) NULL");
      await agregarSiFalta('greenhouses', 'targetKgPerPlant', "ALTER TABLE greenhouses ADD COLUMN targetKgPerPlant VARCHAR(16) NULL");
      await agregarSiFalta('greenhouses', 'expectedHarvestWeeks', "ALTER TABLE greenhouses ADD COLUMN expectedHarvestWeeks INT NULL");
      await agregarSiFalta('greenhouseCycles', 'aforoDate', "ALTER TABLE greenhouseCycles ADD COLUMN aforoDate DATE NULL");
      await agregarSiFalta('greenhouseCycles', 'aforoFruitsPerPlant', "ALTER TABLE greenhouseCycles ADD COLUMN aforoFruitsPerPlant VARCHAR(16) NULL");
      await agregarSiFalta('greenhouseCycles', 'aforoFruitWeightG', "ALTER TABLE greenhouseCycles ADD COLUMN aforoFruitWeightG VARCHAR(16) NULL");
      console.log('[Migration] 0032 (ficha y aforo de invernadero) OK');
    } catch (err) {
      console.error('[Migration] 0031/0032 (invernaderos) fallo:', err.message);
    }

    // ── Nombre de cada cortadora por ciclo (0033) ────────────────
    // Tabla nueva y nada mas, en su propio try por la misma razon que la 0031.
    // Sin filas aqui, todo sigue usando harvesters.customName como siempre.
    try {
      await conn.query(`CREATE TABLE IF NOT EXISTS harvesterCycleNames (
        id INT AUTO_INCREMENT PRIMARY KEY,
        cycleId INT NOT NULL,
        harvesterNumber INT NOT NULL,
        name VARCHAR(255) NOT NULL,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY harvesterCycleNames_ciclo_numero (cycleId, harvesterNumber)
      )`);
      console.log('[Migration] 0033 (nombres de cortadoras por ciclo) OK');
    } catch (err) {
      console.error('[Migration] 0033 (nombres de cortadoras por ciclo) fallo:', err.message);
    }

    // ── Agua y evapotranspiracion con Landsat (0034) ─────────────
    // Cuatro tablas nuevas y nada mas, en su propio try por la misma razon
    // que la 0031: si algo de mas abajo falla, esto ya quedo aplicado.
    // No tocan ninguna tabla existente. Sin filas aqui, el tablero dice
    // "todavia no se ha medido" y todo lo demas funciona como siempre.
    //   climaDiario     el clima de cada dia con la ET0 llevada a referencia
    //   landsatZonas    cuando se reviso el catalogo de Landsat de cada zona
    //   landsatEscenas  las anclas fria y caliente de cada pasada (por zona)
    //   landsatPasadas  la fraccion de ET de cada parcela en cada pasada
    // Ninguna columna de las claves unicas admite NULL (MySQL deja pasar
    // duplicados cuando hay un NULL en la clave).
    try {
      await conn.query(`CREATE TABLE IF NOT EXISTS climaDiario (
        id INT AUTO_INCREMENT PRIMARY KEY,
        punto VARCHAR(32) NOT NULL,
        fecha VARCHAR(10) NOT NULL,
        tempMax DECIMAL(5,2) NULL,
        tempMin DECIMAL(5,2) NULL,
        precip DECIMAL(6,2) NULL,
        et0 DECIMAL(5,2) NULL,
        et0Om DECIMAL(5,2) NULL,
        et0Factor DECIMAL(4,3) NULL,
        humedad DECIMAL(5,2) NULL,
        rocio DECIMAL(5,2) NULL,
        vientoMedio DECIMAL(5,2) NULL,
        vientoMax DECIMAL(5,2) NULL,
        radiacion DECIMAL(5,2) NULL,
        fuente VARCHAR(16) NOT NULL DEFAULT 'archivo',
        celdaLat DECIMAL(8,4) NULL,
        elevacion DECIMAL(7,1) NULL,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY climaDiario_punto_fecha (punto, fecha)
      )`);
      await conn.query(`CREATE TABLE IF NOT EXISTS landsatZonas (
        zona VARCHAR(24) NOT NULL PRIMARY KEY,
        lat DECIMAL(7,2) NOT NULL,
        lng DECIMAL(7,2) NOT NULL,
        revisadoMs BIGINT NOT NULL DEFAULT 0,
        reintentarMs BIGINT NOT NULL DEFAULT 0,
        sinServicio TINYINT(1) NOT NULL DEFAULT 0,
        ultimoError VARCHAR(255) NULL,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`);
      await conn.query(`CREATE TABLE IF NOT EXISTS landsatEscenas (
        id INT AUTO_INCREMENT PRIMARY KEY,
        zona VARCHAR(24) NOT NULL,
        fecha VARCHAR(10) NOT NULL,
        nubes INT NULL,
        medida TINYINT(1) NOT NULL DEFAULT 0,
        ok TINYINT(1) NOT NULL DEFAULT 0,
        tc DECIMAL(6,2) NULL,
        th DECIMAL(6,2) NULL,
        despejado DECIMAL(4,2) NULL,
        motivo VARCHAR(32) NULL,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY landsatEscenas_zona_fecha (zona, fecha)
      )`);
      await conn.query(`CREATE TABLE IF NOT EXISTS landsatPasadas (
        id INT AUTO_INCREMENT PRIMARY KEY,
        parcelId INT NOT NULL,
        poligono CHAR(16) NOT NULL,
        fecha VARCHAR(10) NOT NULL,
        ok TINYINT(1) NOT NULL DEFAULT 0,
        etf DECIMAL(5,3) NULL,
        tsK DECIMAL(6,2) NULL,
        tcK DECIMAL(6,2) NULL,
        thK DECIMAL(6,2) NULL,
        pixeles INT NULL,
        margenM INT NULL,
        motivo VARCHAR(32) NULL,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY landsatPasadas_parcela_fecha (parcelId, poligono, fecha),
        INDEX landsatPasadas_parcela (parcelId)
      )`);
      console.log('[Migration] 0034 (agua y evapotranspiracion con Landsat) OK');
    } catch (err) {
      console.error('[Migration] 0034 (agua y evapotranspiracion con Landsat) fallo:', err.message);
    }

    // ── WhatsApp por OpenWA (0036) ───────────────────────────────
    // Una tabla nueva de una sola fila, en su propio try. Sin fila, WhatsApp
    // queda apagado y Telegram sigue igual que siempre. La llave de OpenWA y
    // el secreto del webhook van cifrados (los cifra el servidor).
    try {
      await conn.query(`CREATE TABLE IF NOT EXISTS whatsappConfig (
        id INT NOT NULL PRIMARY KEY,
        url VARCHAR(255) NULL,
        apiKeyEnc VARCHAR(1024) NULL,
        sessionId VARCHAR(80) NULL,
        groupChatId VARCHAR(100) NULL,
        groupName VARCHAR(255) NULL,
        enabled TINYINT(1) NOT NULL DEFAULT 0,
        avisoCosecha TINYINT(1) NOT NULL DEFAULT 1,
        horaCosecha INT NOT NULL DEFAULT 7,
        minutoCosecha INT NOT NULL DEFAULT 0,
        avisoNotas TINYINT(1) NOT NULL DEFAULT 1,
        avisoSemanal TINYINT(1) NOT NULL DEFAULT 1,
        avisoSincronizacion TINYINT(1) NOT NULL DEFAULT 0,
        responder TINYINT(1) NOT NULL DEFAULT 1,
        numerosAutorizados TEXT NULL,
        webhookId VARCHAR(80) NULL,
        webhookSecretEnc VARCHAR(512) NULL,
        webhookUrl VARCHAR(255) NULL,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`);
      console.log('[Migration] 0036 (WhatsApp por OpenWA) OK');
    } catch (err) {
      console.error('[Migration] 0036 (WhatsApp por OpenWA) fallo:', err.message);
    }

    // Obtener columnas actuales de la tabla users con info de DEFAULT
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME, COLUMN_DEFAULT, IS_NULLABLE, DATA_TYPE, COLUMN_TYPE, EXTRA FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' ORDER BY ORDINAL_POSITION"
    );
    const existing = new Map();
    for (const c of cols) {
      existing.set(c.COLUMN_NAME, c);
    }

    console.log('[Migration] Columnas actuales en users:', cols.length);

    // Todas las columnas que el schema Drizzle espera con sus definiciones MySQL
    const expectedColumns = [
      { col: 'id', sql: null }, // auto_increment, siempre existe
      { col: 'email', sql: null },
      { col: 'password', sql: null },
      { col: 'name', sql: null },
      { col: 'role', sql: null },
      { col: 'canViewDashboard', sql: "ALTER TABLE users ADD COLUMN canViewDashboard BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewBoxes', sql: "ALTER TABLE users ADD COLUMN canViewBoxes BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewAnalytics', sql: "ALTER TABLE users ADD COLUMN canViewAnalytics BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewDailyAnalysis', sql: "ALTER TABLE users ADD COLUMN canViewDailyAnalysis BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewClimate', sql: "ALTER TABLE users ADD COLUMN canViewClimate BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewPerformance', sql: "ALTER TABLE users ADD COLUMN canViewPerformance BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewParcelAnalysis', sql: "ALTER TABLE users ADD COLUMN canViewParcelAnalysis BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewParcels', sql: "ALTER TABLE users ADD COLUMN canViewParcels BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewHarvesters', sql: "ALTER TABLE users ADD COLUMN canViewHarvesters BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewEditor', sql: "ALTER TABLE users ADD COLUMN canViewEditor BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewErrors', sql: "ALTER TABLE users ADD COLUMN canViewErrors BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewCrops', sql: "ALTER TABLE users ADD COLUMN canViewCrops BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewFieldNotes', sql: "ALTER TABLE users ADD COLUMN canViewFieldNotes BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewFieldNotebook', sql: "ALTER TABLE users ADD COLUMN canViewFieldNotebook BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewWarehouse', sql: "ALTER TABLE users ADD COLUMN canViewWarehouse BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewCollaborators', sql: "ALTER TABLE users ADD COLUMN canViewCollaborators BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewLabels', sql: "ALTER TABLE users ADD COLUMN canViewLabels BOOLEAN NOT NULL DEFAULT FALSE" },
      { col: 'canViewCycles', sql: "ALTER TABLE users ADD COLUMN canViewCycles BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'canViewReports', sql: "ALTER TABLE users ADD COLUMN canViewReports BOOLEAN NOT NULL DEFAULT TRUE" },
      // Apartado de invernaderos (0032). Encendido: esas labores ya se veian en la libreta.
      { col: 'canViewGreenhouse', sql: "ALTER TABLE users ADD COLUMN canViewGreenhouse BOOLEAN NOT NULL DEFAULT TRUE" },
      // Bascula (0027). Pesar se apaga por omision; para imprimir se reutiliza canViewLabels.
      { col: 'canWeighBoxes', sql: "ALTER TABLE users ADD COLUMN canWeighBoxes BOOLEAN NOT NULL DEFAULT FALSE" },
      // Apagar una bascula perdida sin borrar al usuario ni perder su rastro.
      { col: 'isActive', sql: "ALTER TABLE users ADD COLUMN isActive BOOLEAN NOT NULL DEFAULT TRUE" },
      { col: 'avatarColor', sql: "ALTER TABLE users ADD COLUMN avatarColor VARCHAR(32) DEFAULT '#16a34a'" },
      { col: 'avatarEmoji', sql: "ALTER TABLE users ADD COLUMN avatarEmoji VARCHAR(16) DEFAULT '🌿'" },
      { col: 'bio', sql: "ALTER TABLE users ADD COLUMN bio VARCHAR(255) DEFAULT NULL" },
      { col: 'phone', sql: "ALTER TABLE users ADD COLUMN phone VARCHAR(32) DEFAULT NULL" },
      { col: 'telegramChatId', sql: "ALTER TABLE users ADD COLUMN telegramChatId VARCHAR(64) DEFAULT NULL" },
      { col: 'telegramUsername', sql: "ALTER TABLE users ADD COLUMN telegramUsername VARCHAR(128) DEFAULT NULL" },
      { col: 'telegramLinkedAt', sql: "ALTER TABLE users ADD COLUMN telegramLinkedAt TIMESTAMP NULL DEFAULT NULL" },
      { col: 'createdAt', sql: "ALTER TABLE users ADD COLUMN createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP" },
      { col: 'updatedAt', sql: "ALTER TABLE users ADD COLUMN updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP" },
      { col: 'lastSignedIn', sql: "ALTER TABLE users ADD COLUMN lastSignedIn TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP" },
    ];

    let added = 0;
    let fixed = 0;

    for (const m of expectedColumns) {
      if (!m.sql) continue; // skip core columns

      if (!existing.has(m.col)) {
        // Column doesn't exist - add it
        await conn.query(m.sql);
        console.log('[Migration] + ADDED ' + m.col);
        added++;
      } else {
        // Column exists - check if it has a proper DEFAULT for NOT NULL columns
        const info = existing.get(m.col);
        if (info.IS_NULLABLE === 'NO' && info.COLUMN_DEFAULT === null && info.EXTRA !== 'auto_increment') {
          // NOT NULL column without DEFAULT — this causes the INSERT error!
          console.log('[Migration] ! FIXING ' + m.col + ' (NOT NULL without DEFAULT)');
          // Determine the default based on the column type
          let defaultVal = 'TRUE';
          if (m.col.startsWith('canView')) {
            defaultVal = m.sql.includes('DEFAULT FALSE') ? 'FALSE' : 'TRUE';
            await conn.query(`ALTER TABLE users MODIFY COLUMN ${m.col} BOOLEAN NOT NULL DEFAULT ${defaultVal}`);
          } else if (info.DATA_TYPE === 'timestamp') {
            await conn.query(`ALTER TABLE users MODIFY COLUMN ${m.col} TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP`);
          }
          fixed++;
        }
      }
    }

    if (added === 0 && fixed === 0) {
      console.log('[Migration] Schema ya esta sincronizado');
    } else {
      console.log('[Migration] ' + added + ' columna(s) agregada(s), ' + fixed + ' columna(s) corregida(s)');
    }

    // Print summary of columns without defaults for debugging
    const problematic = cols.filter(c => c.IS_NULLABLE === 'NO' && c.COLUMN_DEFAULT === null && c.EXTRA !== 'auto_increment');
    if (problematic.length > 0) {
      console.log('[Migration] WARN: Columnas NOT NULL sin DEFAULT:');
      for (const c of problematic) {
        console.log('  - ' + c.COLUMN_NAME + ' (' + c.COLUMN_TYPE + ')');
      }
    }

    // ── Ciclos de producción (0019) ──────────────────────────────
    // Tabla nueva: idempotente por IF NOT EXISTS
    await conn.query(`CREATE TABLE IF NOT EXISTS productionCycles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      startDate DATE NOT NULL,
      harvestStartDate DATE NULL,
      harvestEndDate DATE NULL,
      endDate DATE NULL,
      notes TEXT NULL,
      createdByUserId INT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    console.log('[Migration] productionCycles OK');

    // fieldActivities.clientUuid — idempotencia del sync móvil
    const [faCols] = await conn.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fieldActivities' AND COLUMN_NAME = 'clientUuid'"
    );
    if (faCols.length === 0) {
      await conn.query("ALTER TABLE fieldActivities ADD COLUMN clientUuid VARCHAR(64) NULL");
      console.log('[Migration] + ADDED fieldActivities.clientUuid');
    }
    const [faIdx] = await conn.query(
      "SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fieldActivities' AND INDEX_NAME = 'fieldActivities_clientUuid_unique'"
    );
    if (faIdx.length === 0) {
      await conn.query("ALTER TABLE fieldActivities ADD UNIQUE INDEX fieldActivities_clientUuid_unique (clientUuid)");
      console.log('[Migration] + ADDED unique index fieldActivities.clientUuid');
    }

    // ── Jornadas, fotos móviles, colaboradores móviles, resumen semanal, APK (0020) ──
    const ensureColumn = async (table, col, ddl) => {
      const [rows] = await conn.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        [table, col]
      );
      if (rows.length === 0) {
        await conn.query(ddl);
        console.log(`[Migration] + ADDED ${table}.${col}`);
      }
    };
    const ensureIndex = async (table, indexName, ddl) => {
      const [rows] = await conn.query(
        "SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        [table, indexName]
      );
      if (rows.length === 0) {
        await conn.query(ddl);
        console.log(`[Migration] + ADDED index ${table}.${indexName}`);
      }
    };

    await conn.query(`CREATE TABLE IF NOT EXISTS fieldActivityWorkSessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      activityId INT NOT NULL,
      workDate DATE NOT NULL,
      startTime VARCHAR(8) NULL,
      endTime VARCHAR(8) NULL,
      notes VARCHAR(512) NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ws_activity (activityId)
    )`);
    console.log('[Migration] fieldActivityWorkSessions OK');

    await conn.query(`CREATE TABLE IF NOT EXISTS weeklySummaries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      weekStart DATE NOT NULL,
      weekEnd DATE NOT NULL,
      content TEXT NOT NULL,
      model VARCHAR(64) NULL,
      cycleId INT NULL,
      cyclePhase VARCHAR(64) NULL,
      statsJson TEXT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    console.log('[Migration] weeklySummaries OK');

    await conn.query(`CREATE TABLE IF NOT EXISTS appReleases (
      id INT AUTO_INCREMENT PRIMARY KEY,
      versionCode INT NOT NULL,
      versionName VARCHAR(32) NOT NULL,
      fileName VARCHAR(255) NOT NULL,
      filePath VARCHAR(512) NOT NULL,
      fileSize INT NULL,
      notes TEXT NULL,
      uploadedByUserId INT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    console.log('[Migration] appReleases OK');

    await ensureIndex('weeklySummaries', 'weeklySummaries_weekStart_unique',
      "ALTER TABLE weeklySummaries ADD UNIQUE INDEX weeklySummaries_weekStart_unique (weekStart)");
    await ensureColumn('fieldActivityPhotos', 'localPhotoId',
      "ALTER TABLE fieldActivityPhotos ADD COLUMN localPhotoId VARCHAR(64) NULL");
    await ensureColumn('collaborators', 'clientUuid',
      "ALTER TABLE collaborators ADD COLUMN clientUuid VARCHAR(64) NULL");
    await ensureIndex('collaborators', 'collaborators_clientUuid_unique',
      "ALTER TABLE collaborators ADD UNIQUE INDEX collaborators_clientUuid_unique (clientUuid)");

    // ── Personal de campo y almacén desde la app (0021) ──────────
    // Catálogo de puestos: la app lo consume y crece solo cuando alguien
    // captura un puesto nuevo con la opción "Otro"
    await conn.query(`CREATE TABLE IF NOT EXISTS collaboratorRoles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      isActive BOOLEAN NOT NULL DEFAULT TRUE,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY collaboratorRoles_name_unique (name)
    )`);
    console.log('[Migration] collaboratorRoles OK');

    // Siembra de los puestos habituales (INSERT IGNORE = idempotente)
    const DEFAULT_ROLES = [
      'Jornalero', 'Encargado de riego', 'Podador', 'Cosechador',
      'Aplicador de agroquímicos', 'Tractorista', 'Supervisor de campo',
      'Ingeniero agrónomo', 'Almacenista', 'Chofer',
    ];
    for (const role of DEFAULT_ROLES) {
      await conn.query('INSERT IGNORE INTO collaboratorRoles (name) VALUES (?)', [role]);
    }
    // Adoptar los puestos que ya se usaban en colaboradores existentes.
    // Va aparte: en una base recién creada la tabla puede no existir todavía y
    // no debe impedir el resto de la migración.
    try {
      await conn.query(
        "INSERT IGNORE INTO collaboratorRoles (name) SELECT DISTINCT TRIM(role) FROM collaborators WHERE role IS NOT NULL AND TRIM(role) <> ''"
      );
    } catch (e) {
      console.log('[Migration] Puestos existentes no adoptados:', e.message);
    }

    // Productos del almacén dados de alta desde la app (idempotencia por UUID)
    await ensureColumn('warehouseProducts', 'clientUuid',
      "ALTER TABLE warehouseProducts ADD COLUMN clientUuid VARCHAR(64) NULL");
    await ensureIndex('warehouseProducts', 'warehouseProducts_clientUuid_unique',
      "ALTER TABLE warehouseProducts ADD UNIQUE INDEX warehouseProducts_clientUuid_unique (clientUuid)");

    // Consumo de productos en actividades: producto del catálogo + cantidad planeada
    await ensureColumn('fieldActivityProducts', 'productId',
      "ALTER TABLE fieldActivityProducts ADD COLUMN productId INT NULL");
    await ensureColumn('fieldActivityProducts', 'plannedQuantity',
      "ALTER TABLE fieldActivityProducts ADD COLUMN plannedQuantity VARCHAR(32) NULL");

    // Unidades de medida nuevas (onzas, libras, galones). Solo se AGREGAN
    // valores al ENUM: los existentes no se tocan, así ninguna fila se invalida.
    const ensureEnumValue = async (table, col, sampleValue, ddl) => {
      const [rows] = await conn.query(
        "SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        [table, col]
      );
      if (rows.length === 0) return; // la tabla/columna no existe todavía
      if (!String(rows[0].COLUMN_TYPE).includes(`'${sampleValue}'`)) {
        await conn.query(ddl);
        console.log(`[Migration] ~ ENUM ampliado ${table}.${col}`);
      }
    };
    // Las nuevas van al FINAL: MySQL guarda los ENUM por índice y así ningún
    // valor ya almacenado cambia de significado.
    // ── Fecha real de la pasada satelital (0022) ──────────────
    // mapDate es la clave del cache ('latest'); captureDate es cuándo pasó de
    // verdad el satélite, que es lo que se le muestra al productor.
    await ensureColumn('parcelSatelliteCache', 'captureDate',
      "ALTER TABLE parcelSatelliteCache ADD COLUMN captureDate VARCHAR(32) NULL");
    await ensureColumn('parcelSatelliteCache', 'clearPct',
      "ALTER TABLE parcelSatelliteCache ADD COLUMN clearPct INT NULL");
    // Ciclo al que pertenece la captura: saber si el dato es del ciclo en curso
    await ensureColumn('parcelSatelliteCache', 'cycleId',
      "ALTER TABLE parcelSatelliteCache ADD COLUMN cycleId INT NULL");

    // ── Historial satelital y trazabilidad del análisis con IA (0023) ──
    // Una fila por captura: permite ver la evolución del vigor en el ciclo
    await conn.query(`CREATE TABLE IF NOT EXISTS parcelSatelliteHistory (
      id INT AUTO_INCREMENT PRIMARY KEY,
      parcelId INT NOT NULL,
      captureDate VARCHAR(32) NOT NULL,
      cycleId INT NULL,
      clearPct INT NULL,
      ndviMean DECIMAL(5,3) NULL,
      ndviMin DECIMAL(5,3) NULL,
      ndviMax DECIMAL(5,3) NULL,
      distributionJson TEXT NULL,
      zonesJson TEXT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY parcelSatelliteHistory_capture_unique (parcelId, captureDate),
      INDEX idx_history_parcel (parcelId)
    )`);
    console.log('[Migration] parcelSatelliteHistory OK');

    // De qué datos salió cada análisis: para regenerarlo solo si hay algo nuevo
    await ensureColumn('parcelAiAnalysis', 'cycleId',
      "ALTER TABLE parcelAiAnalysis ADD COLUMN cycleId INT NULL");
    await ensureColumn('parcelAiAnalysis', 'lastCaptureDate',
      "ALTER TABLE parcelAiAnalysis ADD COLUMN lastCaptureDate VARCHAR(32) NULL");
    await ensureColumn('parcelAiAnalysis', 'lastNotebookStamp',
      "ALTER TABLE parcelAiAnalysis ADD COLUMN lastNotebookStamp VARCHAR(32) NULL");
    // Sin índice único, cada sync insertaba una fila más y la tabla crecía sin
    // control (son imágenes en base64). El índice permite que el upsert que ya
    // usaba el código funcione de verdad.
    try {
      const [dupes] = await conn.query(
        `SELECT parcelId, dataType, indexType, mapDate, COUNT(*) n
           FROM parcelSatelliteCache
          GROUP BY parcelId, dataType, indexType, mapDate HAVING n > 1`
      );
      if (dupes.length > 0) {
        // Conservar solo la fila más reciente de cada combinación
        await conn.query(
          `DELETE c FROM parcelSatelliteCache c
             JOIN (SELECT MAX(id) keepId, parcelId, dataType, indexType, mapDate
                     FROM parcelSatelliteCache
                    GROUP BY parcelId, dataType, indexType, mapDate) k
               ON c.parcelId = k.parcelId AND c.dataType = k.dataType
              AND c.indexType = k.indexType
              AND (c.mapDate <=> k.mapDate)
            WHERE c.id <> k.keepId`
        );
        console.log(`[Migration] parcelSatelliteCache: ${dupes.length} grupo(s) duplicado(s) depurado(s)`);
      }
      await ensureIndex('parcelSatelliteCache', 'parcelSatelliteCache_slot_unique',
        "ALTER TABLE parcelSatelliteCache ADD UNIQUE INDEX parcelSatelliteCache_slot_unique (parcelId, dataType, indexType, mapDate)");
    } catch (e) {
      console.log('[Migration] parcelSatelliteCache sin deduplicar:', e.message);
    }

    const UNITS_SQL = "'kg','g','lt','ml','ton','bulto','saco','unidad','otro','oz','lb','gal'";
    await ensureEnumValue('warehouseProducts', 'unit', 'oz',
      `ALTER TABLE warehouseProducts MODIFY COLUMN unit ENUM(${UNITS_SQL}) NOT NULL DEFAULT 'kg'`);
    await ensureEnumValue('fieldActivityProducts', 'unit', 'oz',
      `ALTER TABLE fieldActivityProducts MODIFY COLUMN unit ENUM(${UNITS_SQL}) NULL DEFAULT 'kg'`);

    // ── Bitácora de la app de campo (0023) ────────────────────
    // La app registra en el teléfono lo que va pasando (entradas, fotos,
    // altas, sincronizaciones) y lo sube por lotes. Todo cae en la misma
    // tabla que ya usa la web; 'source' distingue de dónde vino.
    // Las acciones nuevas van al FINAL del ENUM: MySQL los guarda por índice.
    const ACTIONS_SQL = [
      'login', 'logout', 'page_view', 'page_leave',
      'login_failed', 'app_open', 'app_close', 'screen_view',
      'photo_capture', 'photo_upload',
      'note_create', 'note_status', 'activity_create',
      'person_create', 'product_create', 'product_update',
      'sync', 'error',
    ].map((a) => `'${a}'`).join(',');
    await ensureEnumValue('userActivityLogs', 'action', 'app_open',
      `ALTER TABLE userActivityLogs MODIFY COLUMN action ENUM(${ACTIONS_SQL}) NOT NULL`);
    await ensureColumn('userActivityLogs', 'source',
      "ALTER TABLE userActivityLogs ADD COLUMN source ENUM('web','app') NOT NULL DEFAULT 'web'");
    await ensureColumn('userActivityLogs', 'clientLogId',
      "ALTER TABLE userActivityLogs ADD COLUMN clientLogId VARCHAR(64) NULL");
    await ensureColumn('userActivityLogs', 'device',
      "ALTER TABLE userActivityLogs ADD COLUMN device VARCHAR(160) NULL");
    await ensureColumn('userActivityLogs', 'appVersion',
      "ALTER TABLE userActivityLogs ADD COLUMN appVersion VARCHAR(32) NULL");
    await ensureColumn('userActivityLogs', 'detail',
      "ALTER TABLE userActivityLogs ADD COLUMN detail VARCHAR(500) NULL");
    await ensureColumn('userActivityLogs', 'originalBytes',
      "ALTER TABLE userActivityLogs ADD COLUMN originalBytes INT NULL");
    await ensureColumn('userActivityLogs', 'finalBytes',
      "ALTER TABLE userActivityLogs ADD COLUMN finalBytes INT NULL");
    await ensureColumn('userActivityLogs', 'occurredAt',
      "ALTER TABLE userActivityLogs ADD COLUMN occurredAt TIMESTAMP NULL");
    // Sin este índice, reintentar un lote duplicaría los eventos
    await ensureIndex('userActivityLogs', 'userActivityLogs_clientLogId_unique',
      "ALTER TABLE userActivityLogs ADD UNIQUE INDEX userActivityLogs_clientLogId_unique (clientLogId)");
    await ensureIndex('userActivityLogs', 'idx_activity_source_date',
      "ALTER TABLE userActivityLogs ADD INDEX idx_activity_source_date (source, createdAt)");

    // ── Archivo local de fotos de KoboToolbox (0024) ──────────
    // Las fotos vivían solo en Kobo y el dashboard las pedía prestadas en cada
    // vista. Ahora se descargan al servidor (/app/photos/kobo) y la tabla
    // koboPhotos hace de índice URL → archivo, con una fila por cada variante
    // (original, large, medium, small) apuntando al mismo archivo.
    await conn.query(`CREATE TABLE IF NOT EXISTS koboPhotos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      urlHash VARCHAR(40) NOT NULL,
      koboUrl TEXT NOT NULL,
      boxId INT NULL,
      boxCode VARCHAR(64) NULL,
      variant ENUM('original','large','medium','small') NOT NULL DEFAULT 'original',
      localPath VARCHAR(512) NOT NULL,
      contentType VARCHAR(128) NULL,
      sizeBytes INT NULL,
      downloadedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY koboPhotos_urlHash_unique (urlHash),
      KEY idx_koboPhotos_box (boxId)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await ensureColumn('boxes', 'photoLocalPath',
      "ALTER TABLE boxes ADD COLUMN photoLocalPath VARCHAR(512) NULL");
    await ensureColumn('boxes', 'photoDownloadedAt',
      "ALTER TABLE boxes ADD COLUMN photoDownloadedAt TIMESTAMP NULL");
    await ensureColumn('boxes', 'photoDownloadAttempts',
      "ALTER TABLE boxes ADD COLUMN photoDownloadAttempts INT NOT NULL DEFAULT 0");
    await ensureColumn('boxes', 'photoDownloadError',
      "ALTER TABLE boxes ADD COLUMN photoDownloadError VARCHAR(255) NULL");
    // El rezagado busca cajas con foto en Kobo pero sin copia local; sin índice
    // eso es un escaneo completo de la tabla en cada ronda.
    await ensureIndex('boxes', 'idx_boxes_photo_pending',
      "ALTER TABLE boxes ADD INDEX idx_boxes_photo_pending (photoLocalPath(16), photoDownloadAttempts, submissionTime)");

    // ── Correo saliente y bitácora de envíos (0025) ───────────
    await conn.query(`CREATE TABLE IF NOT EXISTS smtpConfig (
      id INT AUTO_INCREMENT PRIMARY KEY,
      host VARCHAR(255) NOT NULL,
      port INT NOT NULL DEFAULT 587,
      secure BOOLEAN NOT NULL DEFAULT FALSE,
      username VARCHAR(255) NULL,
      password VARCHAR(1024) NULL,
      fromName VARCHAR(128) NULL DEFAULT 'Agra Tec-Ti',
      fromEmail VARCHAR(255) NOT NULL,
      defaultRecipients TEXT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      lastTestAt TIMESTAMP NULL,
      lastTestOk BOOLEAN NULL,
      lastTestError VARCHAR(512) NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await conn.query(`CREATE TABLE IF NOT EXISTS sentEmails (
      id INT AUTO_INCREMENT PRIMARY KEY,
      subject VARCHAR(512) NOT NULL,
      recipients TEXT NOT NULL,
      kind VARCHAR(64) NOT NULL DEFAULT 'reporte',
      ok BOOLEAN NOT NULL DEFAULT FALSE,
      error VARCHAR(512) NULL,
      sentByUserId INT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_sentEmails_fecha (createdAt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // -- Llaves de API para agentes y scripts (0026) --------------
    // La API publica /api/v1 no la usan personas: la usan scripts. Una llave
    // se acota a solo lectura, se revoca sola y se audita sin tocar la cuenta
    // de nadie. Solo se guarda el hash: la llave completa se muestra una vez.
    await conn.query(`CREATE TABLE IF NOT EXISTS apiKeys (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      keyHash VARCHAR(64) NOT NULL,
      keyPrefix VARCHAR(24) NOT NULL,
      scope ENUM('lectura','lectura_ia') NOT NULL DEFAULT 'lectura',
      userId INT NOT NULL,
      createdByUserId INT NULL,
      rateLimitPerMin INT NOT NULL DEFAULT 60,
      dailyQuota INT NOT NULL DEFAULT 5000,
      dailyAiQuota INT NOT NULL DEFAULT 20,
      expiresAt TIMESTAMP NULL,
      revokedAt TIMESTAMP NULL,
      lastUsedAt TIMESTAMP NULL,
      lastUsedIp VARCHAR(64) NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY apiKeys_keyHash_unique (keyHash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // Consumo diario por llave: es a la vez la bitacora y el contador de cuota.
    // Una fila por llave y dia evita guardar una fila por peticion.
    await conn.query(`CREATE TABLE IF NOT EXISTS apiKeyUsage (
      id INT AUTO_INCREMENT PRIMARY KEY,
      keyId INT NOT NULL,
      day DATE NOT NULL,
      calls INT NOT NULL DEFAULT 0,
      aiCalls INT NOT NULL DEFAULT 0,
      errors INT NOT NULL DEFAULT 0,
      lastPath VARCHAR(255) NULL,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY apiKeyUsage_key_day (keyId, day)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // La exportacion por cursor recorre las cajas por id; sin indice de fecha
    // el filtro por rango de un agente es un escaneo completo de la tabla.
    await ensureIndex('boxes', 'idx_boxes_submission',
      "ALTER TABLE boxes ADD INDEX idx_boxes_submission (submissionTime)");

    // ══ Bascula: cimientos del pesaje desde el kiosco (0027) ══════
    //
    // Esta migracion NO cambia ningun comportamiento. Crea tablas que nadie
    // lee todavia y agrega columnas nulas. Lo unico que toca datos existentes
    // es el relleno de cycleId, que es un valor deducido de la fecha: no
    // inventa nada y no pisa nada.

    // Tipos de caja con su tara estandar, en gramos (igual que boxes.weight).
    await conn.query(`CREATE TABLE IF NOT EXISTS boxTypes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      tareGrams INT NOT NULL,
      isDefault BOOLEAN NOT NULL DEFAULT FALSE,
      isActive BOOLEAN NOT NULL DEFAULT TRUE,
      notes VARCHAR(255) NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // El repartidor de folios: una fila por ciclo. Se llena sola en la fase 2,
    // la primera vez que un ciclo pide folios. Nace vacia a proposito: si se
    // sembrara aqui y la fase 2 tardara semanas en salir, el contador llegaria
    // atrasado respecto a lo que se siguio imprimiendo por el camino viejo.
    await conn.query(`CREATE TABLE IF NOT EXISTS labelFolioCounters (
      id INT AUTO_INCREMENT PRIMARY KEY,
      cycleId INT NOT NULL,
      lastFolio INT NOT NULL DEFAULT 0,
      updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY labelFolioCounters_cycle (cycleId)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // Una fila por etiqueta. Aqui SI va el indice unico, porque la tabla nace
    // vacia: no hay dato viejo que pueda impedir crearlo. Ponerselo a
    // boxes.boxCode tumbaria el despliegue, porque esa columna ya trae codigos
    // repetidos y MySQL rechaza el indice con la aplicacion a medio arrancar.
    await conn.query(`CREATE TABLE IF NOT EXISTS labels (
      id INT AUTO_INCREMENT PRIMARY KEY,
      cycleId INT NOT NULL,
      harvesterNumber INT NOT NULL,
      folio INT NOT NULL,
      code VARCHAR(64) NOT NULL,
      batchId INT NOT NULL,
      status ENUM('asignada','impresa','usada','cancelada','reimpresa') NOT NULL DEFAULT 'asignada',
      boxId INT NULL,
      replacedByLabelId INT NULL,
      printedByUserId INT NULL,
      deviceId VARCHAR(64) NULL,
      printedAt TIMESTAMP NULL,
      usedAt TIMESTAMP NULL,
      canceledAt TIMESTAMP NULL,
      canceledReason VARCHAR(255) NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY labels_ciclo_folio (cycleId, harvesterNumber, folio),
      UNIQUE KEY labels_ciclo_codigo (cycleId, code),
      KEY idx_labels_pendientes (cycleId, status),
      KEY idx_labels_box (boxId),
      KEY idx_labels_lote (batchId)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // ── Columnas nuevas en boxes ────────────────────────────────
    // OJO: `weight` no se toca. Siempre ha sido el peso NETO (lo que se captura
    // en Kobo ya viene sin tara) y lo sigue siendo. Las dos columnas de abajo
    // son el detalle: weight = grossWeight - tareWeight.
    await ensureColumn('boxes', 'cycleId',
      "ALTER TABLE boxes ADD COLUMN cycleId INT NULL");
    await ensureColumn('boxes', 'grossWeight',
      "ALTER TABLE boxes ADD COLUMN grossWeight INT NULL");
    await ensureColumn('boxes', 'tareWeight',
      "ALTER TABLE boxes ADD COLUMN tareWeight INT NULL");
    await ensureColumn('boxes', 'boxTypeId',
      "ALTER TABLE boxes ADD COLUMN boxTypeId INT NULL");
    await ensureColumn('boxes', 'labelId',
      "ALTER TABLE boxes ADD COLUMN labelId INT NULL");
    await ensureColumn('boxes', 'weighedByUserId',
      "ALTER TABLE boxes ADD COLUMN weighedByUserId INT NULL");
    await ensureColumn('boxes', 'deviceId',
      "ALTER TABLE boxes ADD COLUMN deviceId VARCHAR(64) NULL");
    await ensureColumn('boxes', 'clientUuid',
      "ALTER TABLE boxes ADD COLUMN clientUuid VARCHAR(64) NULL");
    // Sin DEFAULT a proposito: MySQL rellenaria las 28 mil filas viejas con el
    // valor por omision, y ahi hay cajas de Kobo mezcladas con cajas cargadas
    // por Excel. Nulo = no se registro el origen, que es la verdad.
    await ensureColumn('boxes', 'origin',
      "ALTER TABLE boxes ADD COLUMN origin ENUM('kobo','app','excel','manual') NULL DEFAULT NULL");
    await ensureColumn('boxes', 'weighedAt',
      "ALTER TABLE boxes ADD COLUMN weighedAt TIMESTAMP NULL DEFAULT NULL");

    // El kiosco de bascula es su propio origen: 'app' seria el telefono de
    // campo, y confundirlos borraria justo la diferencia que sirve para saber
    // de donde salio un peso. Agregar un valor AL FINAL de un ENUM es
    // instantaneo en MySQL 8 (no reescribe la tabla); se revisa el tipo actual
    // para no lanzar el ALTER en cada arranque.
    {
      const [tipo] = await conn.query(
        "SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'boxes' AND COLUMN_NAME = 'origin'"
      );
      if (tipo.length > 0 && !String(tipo[0].COLUMN_TYPE).includes("'bascula'")) {
        await conn.query(
          "ALTER TABLE boxes MODIFY COLUMN origin ENUM('kobo','app','excel','manual','bascula') NULL DEFAULT NULL"
        );
        console.log('[Migration] + boxes.origin acepta bascula');
      }
    }

    // Varios NULL conviven en un indice unico de MySQL, asi que esto no estorba
    // a lo ya capturado y hace idempotente el envio de la bascula.
    await ensureIndex('boxes', 'boxes_clientUuid_unique',
      "ALTER TABLE boxes ADD UNIQUE INDEX boxes_clientUuid_unique (clientUuid)");
    // La deteccion de duplicados tiene que agrupar por (ciclo, codigo) en cuanto
    // el folio se reinicie; sin este indice seria un escaneo completo.
    await ensureIndex('boxes', 'idx_boxes_ciclo_codigo',
      "ALTER TABLE boxes ADD INDEX idx_boxes_ciclo_codigo (cycleId, boxCode)");

    // ── Columnas nuevas en labelPrintHistory ────────────────────
    await ensureColumn('labelPrintHistory', 'cycleId',
      "ALTER TABLE labelPrintHistory ADD COLUMN cycleId INT NULL");
    await ensureColumn('labelPrintHistory', 'deviceId',
      "ALTER TABLE labelPrintHistory ADD COLUMN deviceId VARCHAR(64) NULL");
    await ensureColumn('labelPrintHistory', 'clientUuid',
      "ALTER TABLE labelPrintHistory ADD COLUMN clientUuid VARCHAR(64) NULL");
    await ensureColumn('labelPrintHistory', 'status',
      "ALTER TABLE labelPrintHistory ADD COLUMN status ENUM('pendiente','impreso','cancelado') NULL DEFAULT NULL");
    await ensureIndex('labelPrintHistory', 'labelPrintHistory_clientUuid_unique',
      "ALTER TABLE labelPrintHistory ADD UNIQUE INDEX labelPrintHistory_clientUuid_unique (clientUuid)");

    // Lo que ya esta en el historial se imprimio: marcarlo asi es un hecho, no
    // una suposicion. Solo toca las filas en nulo, asi que un lote 'pendiente'
    // de la fase 2 no se ve afectado si esta migracion vuelve a correr.
    const [lotesViejos] = await conn.query(
      "UPDATE labelPrintHistory SET status = 'impreso' WHERE status IS NULL"
    );
    if (lotesViejos.affectedRows > 0) {
      console.log(`[Migration] labelPrintHistory: ${lotesViejos.affectedRows} lote(s) marcados como impresos`);
    }

    // ── Relleno del ciclo en lo ya capturado ────────────────────
    //
    // El ciclo se deduce de la fecha. Esta consulta es la misma regla que
    // server/ciclos.ts (probada en ciclos.test.ts): entre el arranque del ciclo
    // y su cierre —o hasta hoy si sigue abierto—, y si dos se traslaparan gana
    // el de arranque mas reciente, para que la respuesta no dependa del orden
    // en que MySQL devuelva las filas.
    //
    // Solo rellena lo que esta en nulo: si alguien corrige un ciclo a mano,
    // volver a correr la migracion no le pisa la correccion.
    //
    // "Hoy" se calcula en hora de Mexico y no con CURDATE(), que usa la zona
    // horaria de MySQL — si el contenedor esta en UTC, a partir de las 6 de la
    // tarde ya seria "mañana" y las cajas del dia quedarian fuera del ciclo.
    const hoyMx = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

    const [ciclosHay] = await conn.query("SELECT COUNT(*) AS n FROM productionCycles");
    if (ciclosHay[0].n === 0) {
      console.log('[Migration] Sin ciclos registrados: no hay de donde deducir cycleId, se deja en nulo');
    } else {
      const [rellenoCajas] = await conn.query(`
        UPDATE boxes b
        SET b.cycleId = (
          SELECT c.id FROM productionCycles c
          WHERE DATE(b.submissionTime) >= c.startDate
            AND DATE(b.submissionTime) <= COALESCE(c.endDate, ?)
          ORDER BY c.startDate DESC, c.id DESC
          LIMIT 1
        )
        WHERE b.cycleId IS NULL
      `, [hoyMx]);
      console.log(`[Migration] boxes.cycleId: ${rellenoCajas.affectedRows} caja(s) revisadas`);

      await conn.query(`
        UPDATE labelPrintHistory h
        SET h.cycleId = (
          SELECT c.id FROM productionCycles c
          WHERE DATE(h.printedAt) >= c.startDate
            AND DATE(h.printedAt) <= COALESCE(c.endDate, ?)
          ORDER BY c.startDate DESC, c.id DESC
          LIMIT 1
        )
        WHERE h.cycleId IS NULL
      `, [hoyMx]);

      // El recuento es la verificacion: si un ciclo sale con cero cajas o el
      // "sin ciclo" sale enorme, es que las fechas de los ciclos estan mal
      // capturadas — y conviene enterarse ahora, no en el primer reporte.
      const [reparto] = await conn.query(`
        SELECT COALESCE(c.name, 'SIN CICLO') AS ciclo, COUNT(*) AS cajas
        FROM boxes b
        LEFT JOIN productionCycles c ON c.id = b.cycleId
        GROUP BY b.cycleId, c.name
        ORDER BY cajas DESC
      `);
      console.log('[Migration] Reparto de cajas por ciclo:');
      for (const fila of reparto) {
        console.log(`  - ${fila.ciclo}: ${fila.cajas} cajas`);
      }
    }

    console.log('[Migration] 0027 (cimientos de bascula) OK');

    // ══ Siembra del contador de folios (0028) ═════════════════════
    //
    // A partir de aqui el folio lo reparte el servidor y se reinicia en cada
    // ciclo. El ciclo que YA viene corriendo no puede empezar en cero: sus
    // etiquetas se imprimieron con folios globales y volver a uno repetiria
    // codigos a media cosecha. Por eso su contador arranca en el folio mas
    // alto que se haya impreso jamas — nunca por debajo de nada ya emitido.
    //
    // OJO: esto corre en CADA arranque, no una sola vez. Antes sembraba con el
    // folio mas alto de TODA la historia, y en cuanto se abria un ciclo nuevo
    // el siguiente despliegue le heredaba la numeracion del pasado en vez de
    // dejarlo en cero. Ahora siembra con lo impreso DENTRO del ciclo, que es
    // la misma regla de server/etiquetas.ts (apartarFolios):
    //
    //   · el ciclo de la transicion imprimio sus etiquetas con los folios
    //     globales, asi que su propio maximo es por donde iba: no repite nada;
    //   · un ciclo nuevo no ha impreso nada y nace en cero, que es el
    //     reinicio que se pidio.
    //
    // Los contadores que ya se habian heredado de mas los regresa a cero
    // server/etiquetas.ts (repararContadoresHeredados) al arrancar.
    const [ciclosAbiertos] = await conn.query(`
      SELECT id, name FROM productionCycles
      WHERE startDate <= ? AND COALESCE(endDate, ?) >= ?
      ORDER BY startDate DESC, id DESC LIMIT 1
    `, [hoyMx, hoyMx, hoyMx]);

    if (ciclosAbiertos.length === 0) {
      console.log('[Migration] Sin ciclo abierto hoy: el contador de folios se sembrara al abrir uno');
    } else {
      const ciclo = ciclosAbiertos[0];
      // INSERT IGNORE: si el contador ya existe, no se pisa. Volver a correr la
      // migracion no puede echar la cuenta para atras.
      const [siembra] = await conn.query(`
        INSERT IGNORE INTO labelFolioCounters (cycleId, lastFolio)
        SELECT ?, COALESCE(MAX(folioEnd), 0) FROM labelPrintHistory WHERE cycleId = ?
      `, [ciclo.id, ciclo.id]);

      const [contador] = await conn.query(
        "SELECT lastFolio FROM labelFolioCounters WHERE cycleId = ?", [ciclo.id]
      );
      const desde = contador[0] ? contador[0].lastFolio : 0;
      if (siembra.affectedRows > 0) {
        console.log(`[Migration] Contador de folios sembrado para "${ciclo.name}": sigue en ${desde + 1}`);
      } else {
        console.log(`[Migration] Contador de folios de "${ciclo.name}" ya existia: va en ${desde}`);
      }
    }

    console.log('[Migration] 0028 (reparto de folios) OK');

    // ── Envío semanal del reporte por correo (0029) ──────────────
    // Columnas nuevas sobre la tabla que ya existía. weeklyEnabled arranca en
    // FALSE: al desplegar esto NO empieza a salir correo a nadie hasta que
    // alguien lo encienda en Ajustes.
    await ensureColumn('smtpConfig', 'weeklyEnabled',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyEnabled BOOLEAN NOT NULL DEFAULT FALSE");
    await ensureColumn('smtpConfig', 'weeklyDay',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyDay INT NOT NULL DEFAULT 1");
    await ensureColumn('smtpConfig', 'weeklyHour',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyHour INT NOT NULL DEFAULT 7");
    await ensureColumn('smtpConfig', 'weeklyToAllUsers',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyToAllUsers BOOLEAN NOT NULL DEFAULT TRUE");
    await ensureColumn('smtpConfig', 'weeklyHarvest',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyHarvest BOOLEAN NOT NULL DEFAULT TRUE");
    await ensureColumn('smtpConfig', 'weeklyLastWeek',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyLastWeek VARCHAR(10) NULL");
    await ensureColumn('smtpConfig', 'weeklyLastAt',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyLastAt TIMESTAMP NULL");
    await ensureColumn('smtpConfig', 'weeklyLastError',
      "ALTER TABLE smtpConfig ADD COLUMN weeklyLastError VARCHAR(512) NULL");

    console.log('[Migration] 0029 (envio semanal por correo) OK');

    // ── Reporte semanal de actividades por Telegram (0030) ───────
    // Apagado de fabrica: el grupo de cosecha ya recibe el resumen diario y
    // nadie pidio un mensaje mas hasta que lo enciendan en Ajustes.
    await ensureColumn('apiConfig', 'telegramWeeklyEnabled',
      "ALTER TABLE apiConfig ADD COLUMN telegramWeeklyEnabled BOOLEAN NOT NULL DEFAULT FALSE");

    console.log('[Migration] 0030 (reporte semanal por Telegram) OK');
  } catch (err) {
    console.error('[Migration] Error:', err.message);
  }

  // ── De donde salio la nubosidad de cada captura de Sentinel-2 (0035) ──
  // Una columna NUEVA y NULL en parcelSatelliteHistory, al final y en su propio
  // try: la tabla se crea arriba, y si algo de arriba fallo esto no estorba.
  // 'parcela' = medida sobre el poligono; 'escena' = la del catalogo (110 km),
  // que el calculo del agua no debe tomar como la de la parcela. Las filas
  // viejas quedan en NULL y se leen como siempre.
  try {
    if (conn) {
      const [cols] = await conn.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'parcelSatelliteHistory' AND COLUMN_NAME = 'clearSource'"
      );
      if (cols.length === 0) {
        await conn.query("ALTER TABLE parcelSatelliteHistory ADD COLUMN clearSource VARCHAR(8) NULL");
        console.log('[Migration] + ADDED parcelSatelliteHistory.clearSource');
      }
      console.log('[Migration] 0035 (origen de la nubosidad de Sentinel-2) OK');
    }
  } catch (err) {
    console.error('[Migration] 0035 (origen de la nubosidad de Sentinel-2) fallo:', err.message);
  } finally {
    if (conn) await conn.end();
  }
}

migrate();
