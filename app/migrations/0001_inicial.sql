-- 0001_inicial.sql — esquema único de EL MÉTODO en D1 (sin Google Sheets).
--
-- Parte del esquema que ya tenía coach-db (el Worker de Freddy) y añade lo que
-- hasta ahora solo vivía en la Sheet "3.0": comunicaciones, COLUMNA, logs de acceso
-- y el formulario "TU PUNTO DE PARTIDA". Además, las sesiones de la app de clientes.
--
-- Igual que en la Sheet, cada cliente se identifica por su NOMBRE (columna atleta),
-- en mayúsculas y único. Las comparaciones se hacen sin distinguir mayúsculas.

-- ---------------------------------------------------------------- clientes
CREATE TABLE usuarios (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre    TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash  TEXT NOT NULL DEFAULT '',            -- "salt$sha256" (ver src/comun/pin.js)
  estado    TEXT NOT NULL DEFAULT 'ACTIVO',      -- ACTIVO | BAJA | '' (sin estado)
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE perfiles (
  nombre     TEXT PRIMARY KEY COLLATE NOCASE,
  avatar     TEXT DEFAULT '💪',
  color_tema TEXT DEFAULT '#ff2b16',
  apodo      TEXT,
  frase      TEXT,
  tema       TEXT DEFAULT 'clasico'
);

-- Sesión de la app de clientes: se guarda el SHA-256 del token, nunca el token.
CREATE TABLE sesiones_cliente (
  token_hash TEXT PRIMARY KEY,
  atleta     TEXT NOT NULL,
  creada     TEXT NOT NULL,
  expira     TEXT NOT NULL,
  ultimo_uso TEXT NOT NULL
);

-- Limitador de intentos de login (por nombre y por IP, en ventanas de 15 min).
CREATE TABLE intentos_login (
  clave   TEXT NOT NULL,
  ventana TEXT NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (clave, ventana)
);

-- Antes, hoja "Logs".
CREATE TABLE logs_acceso (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha     TEXT NOT NULL,
  usuario   TEXT,
  accion    TEXT,
  resultado TEXT
);

-- ---------------------------------------------------------------- entrenamiento
CREATE TABLE biblioteca (
  id       TEXT PRIMARY KEY,
  nombre   TEXT NOT NULL,
  patron   TEXT,
  musculo  TEXT,
  material TEXT,
  video    TEXT
);

-- `dia` es texto tal cual lo escribe el coach: "DÍA 1", "Día 2", "TODOS", "COLUMNA"
-- o una fecha ISO (planes por fechas).
CREATE TABLE entrenamientos (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  atleta    TEXT NOT NULL,
  dia       TEXT NOT NULL,
  bloque    TEXT,
  ejercicio TEXT,
  series    TEXT,
  reps      TEXT,
  descanso  TEXT,
  notas     TEXT,
  video     TEXT,
  orden     INTEGER DEFAULT 0
);

CREATE TABLE sesiones (
  sesion_id     TEXT PRIMARY KEY,
  atleta        TEXT NOT NULL,
  dia           TEXT,
  fecha_inicio  TEXT,
  fecha_fin     TEXT,
  estado        TEXT,
  rpe           REAL,
  energia       REAL,
  fatiga        REAL,
  dolor         REAL,
  motivacion    REAL,
  observaciones TEXT
);

CREATE TABLE resultados (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha     TEXT NOT NULL,
  atleta    TEXT NOT NULL,
  dia       TEXT,
  ejercicio TEXT,
  serie     TEXT,
  peso      REAL,
  reps      TEXT,
  obs       TEXT,
  bloque    TEXT,
  rpe       REAL,
  sesion_id TEXT
);

CREATE TABLE objetivos (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  atleta         TEXT NOT NULL,
  objetivo       TEXT,
  fecha_inicio   TEXT,
  fecha_objetivo TEXT,
  notas          TEXT,
  estado         TEXT DEFAULT 'ACTIVO'
);

-- ---------------------------------------------------------------- comunicación
CREATE TABLE feedback (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha     TEXT NOT NULL DEFAULT (datetime('now')),
  atleta    TEXT NOT NULL,
  sesion_id TEXT,
  mensaje   TEXT NOT NULL,
  leido     INTEGER DEFAULT 0,
  tipo      TEXT DEFAULT 'FEEDBACK'
);

-- Antes, hoja "Comunicaciones" (hilo coach ↔ cliente).
CREATE TABLE comunicaciones (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha         TEXT NOT NULL,
  atleta        TEXT NOT NULL,
  remitente     TEXT NOT NULL CHECK (remitente IN ('coach', 'cliente')),
  mensaje       TEXT NOT NULL,
  leido_coach   INTEGER NOT NULL DEFAULT 0,
  leido_cliente INTEGER NOT NULL DEFAULT 0
);

-- Tablón. destinatario vacío o 'TODOS' = para todos; si no, el nombre del cliente.
CREATE TABLE publicaciones (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha        TEXT NOT NULL DEFAULT (datetime('now')),
  titulo       TEXT,
  resumen      TEXT,
  url          TEXT,
  boton        TEXT,
  destinatario TEXT,
  fijado       INTEGER DEFAULT 0,
  expira       TEXT
);

-- ---------------------------------------------------------------- panel
CREATE TABLE hoy_atendidos (
  atleta      TEXT NOT NULL,
  fecha       TEXT NOT NULL,
  atendido_en TEXT,
  PRIMARY KEY (atleta, fecha)
);

CREATE TABLE diario_leidos (
  clave    TEXT PRIMARY KEY,
  leido_en TEXT
);

-- ---------------------------------------------------------------- COLUMNA (protocolo de espalda)
-- ⚠ Datos de salud (RGPD, categoría especial): solo los ve el coach desde el panel.
-- respuestas = JSON [{ "l": etiqueta, "v": valor }] en el orden del cuestionario.
CREATE TABLE columna_cuestionarios (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha      TEXT NOT NULL,
  atleta     TEXT NOT NULL,
  estado     TEXT NOT NULL DEFAULT 'PENDIENTE EVALUACIÓN',  -- | EVALUADO
  alerta     TEXT,
  respuestas TEXT NOT NULL
);

CREATE TABLE columna_evaluaciones (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha        TEXT NOT NULL,
  atleta       TEXT NOT NULL,
  dolor_inicio TEXT,
  dolor_fin    TEXT,
  bloque1      TEXT,
  bloque2      TEXT,
  bloque3      TEXT,
  conclusiones TEXT,
  fase         TEXT,
  pasos        TEXT,
  guardado     TEXT,
  datos        TEXT            -- JSON con las pruebas (versión 2 del formato de Freddy)
);

-- Antes, hoja "TU PUNTO DE PARTIDA" (respuestas del Google Form de alta).
CREATE TABLE cuestionarios_inicio (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha      TEXT NOT NULL,
  nombre     TEXT,
  respuestas TEXT NOT NULL    -- JSON [{ "l": pregunta, "v": respuesta }]
);

-- ---------------------------------------------------------------- índices
CREATE INDEX ix_entrenamientos_atleta ON entrenamientos(atleta, dia);
CREATE INDEX ix_resultados_atleta ON resultados(atleta, fecha);
CREATE INDEX ix_sesiones_atleta ON sesiones(atleta, fecha_fin);
CREATE INDEX ix_objetivos_atleta ON objetivos(atleta, estado);
CREATE INDEX ix_feedback_atleta ON feedback(atleta);
CREATE INDEX ix_comunicaciones_atleta ON comunicaciones(atleta, fecha);
CREATE INDEX ix_columna_cuest_atleta ON columna_cuestionarios(atleta);
CREATE INDEX ix_columna_eval_atleta ON columna_evaluaciones(atleta);
CREATE INDEX ix_sesiones_cliente_expira ON sesiones_cliente(expira);
