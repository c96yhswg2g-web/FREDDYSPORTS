// migrar.mjs — genera datos.sql con TODOS los datos actuales de Freddy para cargarlos en D1.
//
//   npm run migrar -- "C:\ruta\a\3.0.xlsx"            → datos.sql
//   npm run migrar -- "C:\ruta\a\3.0.xlsx" otro.sql
//   npm run pre:cargar                                 → lo carga en freddy-db-pre
//
// De dónde sale cada cosa:
//   · La Sheet "3.0" (exportada a .xlsx): usuarios y PIN, resultados, comunicaciones, COLUMNA,
//     logs de acceso, "TU PUNTO DE PARTIDA" y los ejercicios de la biblioteca que falten.
//   · La base coach-db del Worker de Freddy (se lee con wrangler, solo lectura): rutinas,
//     sesiones, objetivos, feedback, perfiles, tablón, biblioteca y lo que el
//     panel ya guardaba solo en D1 (atendidos de "Hoy", diarios leídos). coach-db se
//     sincroniza con la Sheet cada 15 min y guarda las fechas ya en UTC correctas.
//
// Los PIN que estaban en texto plano en la Sheet se guardan cifrados ("salt$sha256"),
// sin cambiar el PIN de nadie. El .xlsx y datos.sql tienen datos personales: no van a git.

import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { cifrarPin } from '../src/comun/pin.js';

const [, , XLSX, SALIDA = 'datos.sql'] = process.argv;
if (!XLSX) {
  console.error('Uso: npm run migrar -- "C:\\ruta\\a\\3.0.xlsx" [datos.sql]');
  process.exit(1);
}
const ORIGEN = process.env.COACH_DB_ORIGEN || 'coach-db';

// ---------------------------------------------------------------- utilidades
const str = (v) => (v === null || v === undefined ? '' : String(v));
const lit = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return "'" + String(v).replace(/'/g, "''") + "'";
};
const sql = [];
const insertar = (tabla, columnas, filas) => {
  for (let i = 0; i < filas.length; i += 50) {
    const lote = filas.slice(i, i + 50).map((f) => '(' + f.map(lit).join(', ') + ')').join(',\n  ');
    sql.push(`INSERT INTO ${tabla} (${columnas.join(', ')}) VALUES\n  ${lote};`);
  }
  console.log(`  ${tabla}: ${filas.length}`);
};

/** ExcelJS devuelve la hora "de pared" de España en los campos UTC: se pasa a UTC real. */
function madridAUtc(d) {
  if (!(d instanceof Date) || isNaN(d)) return str(d);
  const pared = d.getTime();
  const enMadrid = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  };
  const desfase = enMadrid(pared) - pared;
  return new Date(pared - desfase).toISOString();
}

/** Texto de una celda de ExcelJS (fórmulas, texto enriquecido, enlaces…). */
function celda(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return madridAUtc(v);
  if (typeof v === 'object') {
    if ('result' in v) return celda(v.result);
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return str(v.text);
    if ('hyperlink' in v) return str(v.hyperlink);
  }
  return str(v);
}

function filas(ws, desde = 2) {
  const out = [];
  if (!ws) return out;
  ws.eachRow({ includeEmpty: false }, (row, i) => {
    if (i < desde) return;
    const vals = [];
    for (let c = 1; c <= ws.columnCount; c++) vals.push(row.getCell(c).value);
    if (vals.some((v) => celda(v).trim() !== '')) out.push(vals);
  });
  return out;
}

function deCoachDb(consulta) {
  const salida = execSync(`npx wrangler d1 execute ${ORIGEN} --remote --json --command "${consulta}"`, {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(salida.slice(salida.indexOf('[')))[0].results;
}

// ---------------------------------------------------------------- lectura
console.log(`Leyendo ${XLSX} …`);
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(XLSX);
const hoja = (n) => wb.getWorksheet(n);

console.log(`Leyendo ${ORIGEN} (solo lectura) …`);
const db = {};
for (const t of ['usuarios', 'entrenamientos', 'resultados', 'sesiones', 'objetivos', 'feedback', 'perfiles', 'publicaciones', 'biblioteca', 'hoy_atendidos', 'diario_leidos']) {
  db[t] = deCoachDb(`SELECT * FROM ${t}`);
}

// ---------------------------------------------------------------- escritura
const TABLAS = ['usuarios', 'perfiles', 'sesiones_cliente', 'intentos_login', 'logs_acceso', 'biblioteca', 'entrenamientos', 'sesiones', 'resultados',
  'objetivos', 'feedback', 'comunicaciones', 'publicaciones', 'hoy_atendidos', 'diario_leidos', 'columna_cuestionarios', 'columna_evaluaciones', 'cuestionarios_inicio'];
sql.push('-- datos.sql — generado por scripts/migrar.mjs el ' + new Date().toISOString() + '. Contiene datos personales: NO subir a git.');
TABLAS.forEach((t) => sql.push(`DELETE FROM ${t};`));
console.log('Filas:');

// Usuarios: la Sheet manda (nombre, PIN, estado); de coach-db solo la fecha de alta
const altas = new Map(db.usuarios.map((u) => [str(u.nombre).trim().toUpperCase(), u.creado_en]));
const usuarios = [];
const vistos = new Set();
for (const f of filas(hoja('Usuarios'))) {
  const nombre = celda(f[0]).trim();
  if (!nombre || vistos.has(nombre.toUpperCase())) continue;
  vistos.add(nombre.toUpperCase());
  const pin = celda(f[1]).trim();
  const pinHash = !pin ? '' : (/^[0-9a-f]{12}\$[0-9a-f]{64}$/i.test(pin) ? pin : await cifrarPin(pin));
  usuarios.push([nombre, pinHash, celda(f[2]).trim().toUpperCase(), altas.get(nombre.toUpperCase()) || new Date().toISOString().slice(0, 19).replace('T', ' ')]);
}
insertar('usuarios', ['nombre', 'pin_hash', 'estado', 'creado_en'], usuarios);

insertar('perfiles', ['nombre', 'avatar', 'color_tema', 'apodo', 'frase', 'tema'], db.perfiles.map((p) => [p.nombre, p.avatar, p.color_tema, p.apodo, p.frase, p.tema]));

// Biblioteca: la de coach-db + los ejercicios de la Sheet que falten (la hoja no tiene cabecera)
const idsBiblio = new Set(db.biblioteca.map((b) => str(b.id)));
const biblio = db.biblioteca.map((b) => [b.id, b.nombre, b.patron, b.musculo, b.material, b.video]);
for (const f of filas(hoja('Biblioteca'), 1)) {
  const id = celda(f[0]).trim();
  if (id && celda(f[1]).trim() && !idsBiblio.has(id)) { idsBiblio.add(id); biblio.push([id, celda(f[1]), celda(f[2]), celda(f[3]), celda(f[4]), celda(f[5])]); }
}
insertar('biblioteca', ['id', 'nombre', 'patron', 'musculo', 'material', 'video'], biblio);

insertar('entrenamientos', ['atleta', 'dia', 'bloque', 'ejercicio', 'series', 'reps', 'descanso', 'notas', 'video', 'orden'],
  db.entrenamientos.map((e) => [e.atleta, e.dia, e.bloque, e.ejercicio, e.series, e.reps, e.descanso, e.notas, e.video, e.orden]));
insertar('sesiones', ['sesion_id', 'atleta', 'dia', 'fecha_inicio', 'fecha_fin', 'estado', 'rpe', 'energia', 'fatiga', 'dolor', 'motivacion', 'observaciones'],
  db.sesiones.map((s) => [s.sesion_id, s.atleta, s.dia, s.fecha_inicio, s.fecha_fin, s.estado, s.rpe, s.energia, s.fatiga, s.dolor, s.motivacion, s.observaciones]));
// Resultados: de la Sheet (la sincronización de coach-db había perdido algunas filas)
const numero = (v) => { const n = parseFloat(celda(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
insertar('resultados', ['fecha', 'atleta', 'dia', 'ejercicio', 'serie', 'peso', 'reps', 'obs', 'bloque', 'rpe', 'sesion_id'],
  filas(hoja('Resultados')).filter((f) => celda(f[0]) && celda(f[1]).trim())
    .map((f) => [celda(f[0]), celda(f[1]), celda(f[2]), celda(f[3]), celda(f[4]), numero(f[5]), celda(f[6]), celda(f[7]), celda(f[8]), numero(f[9]), celda(f[10])]));
insertar('objetivos', ['atleta', 'objetivo', 'fecha_inicio', 'fecha_objetivo', 'notas', 'estado'],
  db.objetivos.map((o) => [o.atleta, o.objetivo, o.fecha_inicio, o.fecha_objetivo, o.notas, o.estado]));
insertar('feedback', ['fecha', 'atleta', 'sesion_id', 'mensaje', 'leido', 'tipo'],
  db.feedback.map((f) => [f.fecha, f.atleta, f.sesion_id, f.mensaje, f.leido, f.tipo]));
insertar('publicaciones', ['fecha', 'titulo', 'resumen', 'url', 'boton', 'destinatario', 'fijado', 'expira'],
  db.publicaciones.map((p) => [p.fecha, p.titulo, p.resumen, p.url, p.boton, p.destinatario, p.fijado, p.expira]));
insertar('hoy_atendidos', ['atleta', 'fecha', 'atendido_en'], db.hoy_atendidos.map((h) => [h.atleta, h.fecha, h.atendido_en]));
insertar('diario_leidos', ['clave', 'leido_en'], db.diario_leidos.map((d) => [d.clave, d.leido_en]));

// Lo que solo estaba en la Sheet
const verdad = (v) => v === true || celda(v).toUpperCase() === 'TRUE';
insertar('comunicaciones', ['fecha', 'atleta', 'remitente', 'mensaje', 'leido_coach', 'leido_cliente'],
  filas(hoja('Comunicaciones')).filter((f) => celda(f[1]).trim() && celda(f[3]).trim())
    .map((f) => [celda(f[0]), celda(f[1]).trim(), celda(f[2]).trim().toLowerCase() === 'coach' ? 'coach' : 'cliente', celda(f[3]), verdad(f[4]) ? 1 : 0, verdad(f[5]) ? 1 : 0]));

const cabQ = hoja('COLUMNA · Cuestionarios').getRow(1).values.slice(1).map(celda);
insertar('columna_cuestionarios', ['fecha', 'atleta', 'estado', 'alerta', 'respuestas'],
  filas(hoja('COLUMNA · Cuestionarios')).filter((f) => celda(f[1]).trim())
    .map((f) => [celda(f[0]), celda(f[1]).trim(), celda(f[2]) || 'PENDIENTE EVALUACIÓN', celda(f[3]),
      JSON.stringify(cabQ.slice(4).map((l, j) => ({ l, v: celda(f[j + 4]) })))]));

insertar('columna_evaluaciones', ['fecha', 'atleta', 'dolor_inicio', 'dolor_fin', 'bloque1', 'bloque2', 'bloque3', 'conclusiones', 'fase', 'pasos', 'guardado', 'datos'],
  filas(hoja('COLUMNA · Evaluaciones')).filter((f) => celda(f[1]).trim())
    .map((f) => [celda(f[0]), celda(f[1]).trim(), ...f.slice(2, 11).map(celda), celda(f[11]) || '{}']));

insertar('logs_acceso', ['fecha', 'usuario', 'accion', 'resultado'],
  filas(hoja('Logs')).map((f) => [celda(f[0]), celda(f[1]), celda(f[2]), celda(f[3])]));

const cabI = hoja('TU PUNTO DE PARTIDA').getRow(1).values.slice(1).map(celda);
insertar('cuestionarios_inicio', ['fecha', 'nombre', 'respuestas'],
  filas(hoja('TU PUNTO DE PARTIDA')).map((f) => [celda(f[0]), (celda(f[2]) + ' ' + celda(f[3])).trim(),
    JSON.stringify(cabI.slice(1).map((l, j) => ({ l, v: celda(f[j + 1]) })))]));

writeFileSync(SALIDA, sql.join('\n') + '\n');
console.log(`✔ ${SALIDA} (${sql.length} sentencias). Cárgalo con: npm run pre:cargar`);
