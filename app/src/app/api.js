// api.js — servidor de la APP DE CLIENTES (EL MÉTODO), antes en Apps Script contra la Sheet.
//
// La app (public/app/index.html) llama a cada función por su nombre de siempre:
//   POST /api/app/<funcion>   { "args": [ ...los mismos argumentos que google.script.run ] }
// y recibe lo mismo que devolvía el Apps Script, así su HTML apenas cambia.
// El primer argumento de casi todas es el token de sesión que da verificarAcceso.

import { HttpError, nrm, str, num, ahoraISO, sha256Hex, fechaEs, fechaHoraEs, diaLocal } from '../comun/util.js';
import { verificarPin } from '../comun/pin.js';
import { estadoCliente, guardarCuestionario } from '../comun/columna.js';
import { tablonVigente } from '../coach/api.js';

const DIAS_SESION = 90;
const SESION_INVALIDA = { success: false, error: 'Sesión no válida o caducada. Vuelve a entrar.' };
const CABECERAS_RUTINA = ['Atleta', 'Día', 'Bloque', 'Ejercicio', 'Series', 'Reps', 'Descanso', 'Notas', 'Imagen'];
const todas = async (db, sql, ...params) => (await db.prepare(sql).bind(...params).all()).results;

/* ================================================================ acceso */

const ventana15 = () => new Date(Math.floor(Date.now() / 900000) * 900000).toISOString();

async function demasiadosIntentos(db, claves) {
  const v = ventana15();
  for (const [clave, max] of claves) {
    const r = await db.prepare('SELECT n FROM intentos_login WHERE clave = ? AND ventana = ?').bind(clave, v).first();
    if (r && r.n >= max) return true;
  }
  return false;
}

async function apuntarFallo(db, claves) {
  const v = ventana15();
  await db.batch(claves.map(([clave]) => db.prepare(
    'INSERT INTO intentos_login (clave, ventana, n) VALUES (?, ?, 1) ON CONFLICT(clave, ventana) DO UPDATE SET n = n + 1',
  ).bind(clave, v)));
}

const log = (db, usuario, accion, resultado) =>
  db.prepare('INSERT INTO logs_acceso (fecha, usuario, accion, resultado) VALUES (?, ?, ?, ?)').bind(ahoraISO(), str(usuario).slice(0, 80), accion, resultado).run();

async function verificarAcceso(db, ctx, nombre, pin) {
  nombre = str(nombre).trim();
  if (!nombre || !str(pin).trim()) return { success: false, error: 'ESCRIBE TU NOMBRE Y TU PIN' };
  const claves = [['nombre:' + nrm(nombre), 5], ['ip:' + ctx.ip, 30]];
  if (await demasiadosIntentos(db, claves)) {
    await log(db, nombre, 'LOGIN', 'BLOQUEADO');
    return { success: false, error: 'DEMASIADOS INTENTOS. ESPERA 15 MINUTOS.' };
  }
  const u = await db.prepare('SELECT nombre, pin_hash, estado FROM usuarios WHERE UPPER(TRIM(nombre)) = UPPER(?)').bind(nombre).first();
  if (!u || !(await verificarPin(u.pin_hash, pin))) {
    await apuntarFallo(db, claves);
    await log(db, nombre, 'LOGIN', 'PIN INCORRECTO');
    return { success: false, error: 'NOMBRE O PIN INCORRECTO' };
  }
  if (str(u.estado).toUpperCase() === 'BAJA') {
    await log(db, u.nombre, 'LOGIN', 'BAJA');
    return { success: false, error: 'TU ACCESO ESTÁ DESACTIVADO. HABLA CON FREDDY.' };
  }
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const ahora = ahoraISO();
  await db.batch([
    db.prepare('INSERT INTO sesiones_cliente (token_hash, atleta, creada, expira, ultimo_uso) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha256Hex(token), u.nombre, ahora, new Date(Date.now() + DIAS_SESION * 86400000).toISOString(), ahora),
    db.prepare('INSERT INTO logs_acceso (fecha, usuario, accion, resultado) VALUES (?, ?, ?, ?)').bind(ahora, u.nombre, 'LOGIN', 'OK'),
  ]);
  return { success: true, token, nombre: u.nombre };
}

/** Devuelve el nombre del atleta de la sesión, o null si el token no vale. */
async function atletaDeToken(db, token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const s = await db.prepare(
    "SELECT s.atleta, s.expira, u.estado FROM sesiones_cliente s JOIN usuarios u ON UPPER(u.nombre) = UPPER(s.atleta) WHERE s.token_hash = ?",
  ).bind(await sha256Hex(token)).first();
  if (!s || s.expira < ahoraISO() || str(s.estado).toUpperCase() === 'BAJA') return null;
  return s.atleta;
}

async function cerrarSesion(db, token) {
  if (token) await db.prepare('DELETE FROM sesiones_cliente WHERE token_hash = ?').bind(await sha256Hex(String(token))).run();
  return { success: true };
}

/* ================================================================ rutina y registro */

const esFechaIso = (d) => /^\d{4}-\d{2}-\d{2}T/.test(str(d));
/** Los días "por fecha" se guardan en ISO; a la app se le enseñan como dd/mm/aaaa. */
const etiquetaDia = (d) => (esFechaIso(d) ? fechaEs(d) : str(d));

async function filasRutina(db, atleta) {
  return todas(db, 'SELECT * FROM entrenamientos WHERE UPPER(TRIM(atleta)) = UPPER(TRIM(?)) ORDER BY orden, id', atleta);
}

async function obtenerRutinaAtleta(db, atleta) {
  const filas = await filasRutina(db, atleta);
  return {
    cabeceras: CABECERAS_RUTINA,
    rutinas: filas.map((f) => [f.atleta, etiquetaDia(f.dia), str(f.bloque), str(f.ejercicio), str(f.series), str(f.reps), str(f.descanso), str(f.notas), str(f.video)]),
    colDiaIndex: 1,
    colBloqueIndex: 2,
  };
}

async function guardarEntrenamiento(db, atleta, dia, series, obs, rpe) {
  if (!Array.isArray(series) || !series.length) return { success: false, error: 'REGISTRA AL MENOS UNA SERIE' };
  if (series.length > 300) return { success: false, error: 'DEMASIADAS SERIES EN UNA SESIÓN' };
  // La app manda la etiqueta que se le enseñó: se vuelve a la fecha ISO si era un día "por fecha"
  const diasRutina = [...new Set((await filasRutina(db, atleta)).map((f) => f.dia))];
  const diaGuardado = diasRutina.find((d) => etiquetaDia(d) === str(dia)) ?? str(dia).slice(0, 60);

  const previos = {};
  (await todas(db, 'SELECT ejercicio, MAX(peso) AS max FROM resultados WHERE UPPER(TRIM(atleta)) = UPPER(TRIM(?)) GROUP BY ejercicio', atleta))
    .forEach((r) => { previos[nrm(r.ejercicio)] = r.max || 0; });

  const fecha = ahoraISO();
  const sesionId = 'S' + Date.now().toString(36) + crypto.randomUUID().slice(0, 8);
  const textoObs = str(obs).trim().slice(0, 2000);
  const rpeNum = num(rpe);
  const mejores = {};
  const stmts = series.map((s) => {
    const ejercicio = str(s.ejercicio).trim().slice(0, 150);
    const peso = num(s.peso);
    if (peso && peso > (mejores[nrm(ejercicio)]?.peso || 0)) mejores[nrm(ejercicio)] = { ejercicio, peso };
    return db.prepare(`INSERT INTO resultados (fecha, atleta, dia, ejercicio, serie, peso, reps, obs, bloque, rpe, sesion_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(fecha, atleta, diaGuardado, ejercicio, str(s.serie), peso, str(s.reps).slice(0, 20), textoObs, str(s.bloque).slice(0, 60), rpeNum, sesionId);
  });
  stmts.push(db.prepare(`INSERT INTO sesiones (sesion_id, atleta, dia, fecha_inicio, fecha_fin, estado, rpe, observaciones) VALUES (?,?,?,?,?,'COMPLETADA',?,?)`)
    .bind(sesionId, atleta, diaGuardado, fecha, fecha, rpeNum, textoObs));
  await db.batch(stmts);

  // Récord: supera su mejor peso anterior en ese ejercicio (la primera vez no cuenta)
  const records = Object.entries(mejores)
    .filter(([k, m]) => previos[k] > 0 && m.peso > previos[k])
    .map(([, m]) => `${m.ejercicio.toUpperCase()} ${m.peso}KG`);
  return { success: true, records };
}

/* ================================================================ progreso */

async function obtenerDatosDashboard(db, atleta) {
  const res = await todas(db, 'SELECT fecha, dia, ejercicio, peso, reps, obs, rpe, sesion_id FROM resultados WHERE UPPER(TRIM(atleta)) = UPPER(TRIM(?)) ORDER BY fecha', atleta);

  // Semana actual (lunes a domingo) con los días entrenados
  const hoy = new Date();
  const lunes = new Date(hoy.getTime() - (((hoy.getUTCDay() + 6) % 7) * 86400000));
  const entrenados = new Set(res.map((r) => diaLocal(new Date(r.fecha))));
  const anillosSemana = ['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((letra, i) => ({
    letra, activa: entrenados.has(diaLocal(new Date(lunes.getTime() + i * 86400000))),
  }));

  const historial = {};
  const prs = {};
  const bitacora = new Map();
  res.forEach((r) => {
    const etiqueta = etiquetaDia(r.dia) || 'SIN DÍA';
    const iso = diaLocal(new Date(r.fecha));
    const h = historial[etiqueta] || (historial[etiqueta] = { volumen: {}, rpe: {} });
    h.volumen[iso] = (h.volumen[iso] || 0) + (num(r.peso) || 0) * (num(r.reps) || 0);
    if (num(r.rpe)) h.rpe[iso] = Math.max(h.rpe[iso] || 0, num(r.rpe));
    if (num(r.peso) && r.ejercicio && num(r.peso) > (prs[r.ejercicio] || 0)) prs[r.ejercicio] = num(r.peso);
    const txt = str(r.obs).trim();
    const k = r.sesion_id || r.fecha;
    if (txt && !bitacora.has(k)) bitacora.set(k, { fecha: fechaEs(r.fecha), dia: etiqueta, obs: txt });
  });
  Object.values(historial).forEach((h) => Object.keys(h.volumen).forEach((k) => { h.volumen[k] = Math.round(h.volumen[k]); }));
  return { anillosSemana, historial, prs, bitacora: [...bitacora.values()].reverse().slice(0, 20) };
}

/* ================================================================ novedades, feedback y mensajes */

async function obtenerPublicaciones(db, atleta) {
  const paraMi = (p) => { const d = nrm(p.destinatario); return !d || d === 'todos' || d === nrm(atleta); };
  return (await tablonVigente(db, paraMi)).map((p) => ({ fecha: fechaEs(p.fecha), titulo: str(p.titulo), resumen: str(p.resumen), url: str(p.url), btn: str(p.boton) || 'Abrir' }));
}

async function obtenerObjetivoActivo(db, atleta) {
  const o = await db.prepare("SELECT objetivo, fecha_objetivo, notas FROM objetivos WHERE UPPER(atleta) = UPPER(?) AND estado = 'ACTIVO' ORDER BY id DESC LIMIT 1").bind(atleta).first();
  return o ? { objetivo: o.objetivo, fechaObjetivo: o.fecha_objetivo ? fechaEs(o.fecha_objetivo) : '', notas: o.notas || '' } : null;
}

async function obtenerFeedback(db, atleta) {
  const items = await todas(db, 'SELECT id, fecha, mensaje, tipo FROM feedback WHERE UPPER(atleta) = UPPER(?) ORDER BY fecha DESC, id DESC LIMIT 10', atleta);
  await db.prepare('UPDATE feedback SET leido = 1 WHERE UPPER(atleta) = UPPER(?) AND leido = 0').bind(atleta).run();
  return items.map((f) => ({ mensaje: f.mensaje, fecha: fechaEs(f.fecha), tipo: f.tipo || 'FEEDBACK' }));
}

async function obtenerIdentidadCliente(db, atleta) {
  const p = await db.prepare('SELECT avatar, color_tema, apodo, frase FROM perfiles WHERE UPPER(nombre) = UPPER(?)').bind(atleta).first();
  return p ? { avatar: p.avatar || '', apodo: p.apodo || '', frase: p.frase || '', colorTema: p.color_tema || '' } : null;
}

async function obtenerTemaVisualCliente(db, atleta) {
  const p = await db.prepare('SELECT tema FROM perfiles WHERE UPPER(nombre) = UPPER(?)').bind(atleta).first();
  return (p && p.tema) || 'clasico';
}

async function obtenerComunicacionesCliente(db, atleta) {
  return (await todas(db, 'SELECT fecha, remitente, mensaje FROM comunicaciones WHERE UPPER(atleta) = UPPER(?) ORDER BY fecha, id', atleta))
    .map((c) => ({ remitente: c.remitente, mensaje: c.mensaje, fecha: fechaHoraEs(c.fecha) }));
}

async function marcarComunicacionesLeidasCliente(db, atleta) {
  await db.prepare('UPDATE comunicaciones SET leido_cliente = 1 WHERE UPPER(atleta) = UPPER(?)').bind(atleta).run();
  return { success: true };
}

async function enviarComunicacionCliente(db, atleta, mensaje) {
  const texto = str(mensaje).trim();
  if (!texto) return { success: false, error: 'ESCRIBE UN MENSAJE' };
  if (texto.length > 2000) return { success: false, error: 'EL MENSAJE ES DEMASIADO LARGO' };
  await db.prepare("INSERT INTO comunicaciones (fecha, atleta, remitente, mensaje, leido_coach, leido_cliente) VALUES (?, ?, 'cliente', ?, 0, 1)")
    .bind(ahoraISO(), atleta, texto).run();
  return { success: true };
}

async function obtenerNovedadesPendientes(db, atleta) {
  const c = await db.prepare("SELECT COUNT(*) AS n FROM comunicaciones WHERE UPPER(atleta) = UPPER(?) AND remitente = 'coach' AND leido_cliente = 0").bind(atleta).first();
  const f = await db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE UPPER(atleta) = UPPER(?) AND leido = 0').bind(atleta).first();
  return { pendientes: (c?.n || 0) + (f?.n || 0), comunicaciones: c?.n || 0 };
}

/* ================================================================ router */

const CON_SESION = {
  obtenerTemaVisualCliente,
  obtenerRutinaAtleta,
  guardarEntrenamiento,
  obtenerDatosDashboard,
  obtenerPublicaciones,
  obtenerObjetivoActivo,
  obtenerFeedback,
  obtenerIdentidadCliente,
  obtenerComunicacionesCliente,
  marcarComunicacionesLeidasCliente,
  enviarComunicacionCliente,
  obtenerNovedadesPendientes,
  obtenerEstadoColumna: (db, atleta) => estadoCliente(db, atleta),
  guardarCuestionarioColumna: (db, atleta, datos) => guardarCuestionario(db, atleta, datos),
};

/** Ejecuta la función `nombre` de la app con sus argumentos. */
export async function llamar(db, ctx, nombre, args) {
  args = Array.isArray(args) ? args : [];
  if (nombre === 'verificarAcceso') return verificarAcceso(db, ctx, args[0], args[1]);
  if (nombre === 'cerrarSesion') return cerrarSesion(db, args[0]);
  const fn = Object.prototype.hasOwnProperty.call(CON_SESION, nombre) ? CON_SESION[nombre] : null;
  if (!fn) throw new HttpError(404, 'Función desconocida: ' + nombre);
  const atleta = await atletaDeToken(db, args[0]);
  if (!atleta) return SESION_INVALIDA;
  await db.prepare('UPDATE sesiones_cliente SET ultimo_uso = ? WHERE token_hash = ?').bind(ahoraISO(), await sha256Hex(args[0])).run();
  return fn(db, atleta, ...args.slice(1));
}

/** Tarea diaria: borra sesiones caducadas e intentos de login viejos. */
export async function limpiar(db) {
  const ahora = ahoraISO();
  await db.batch([
    db.prepare('DELETE FROM sesiones_cliente WHERE expira < ?').bind(ahora),
    db.prepare('DELETE FROM intentos_login WHERE ventana < ?').bind(new Date(Date.now() - 86400000).toISOString()),
    db.prepare('DELETE FROM logs_acceso WHERE fecha < ?').bind(new Date(Date.now() - 365 * 86400000).toISOString()),
  ]);
}
