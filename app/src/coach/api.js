// api.js — API del panel del coach (/api/*), con D1 como única base de datos.
//
// Mismas rutas y mismas respuestas que el Worker coach-worker de Freddy, para que su panel
// (public-coach/index.html) funcione sin cambios. Lo que antes pasaba por el puente con
// Google Sheets (callBridge / mirrorToSheets) ahora lee y escribe directamente en D1.

import { HttpError, json, readJSON, nrm, str, ahoraISO, thumbnailDeEjercicio, diaLegible } from '../comun/util.js';
import { cifrarPin, generarPin } from '../comun/pin.js';
import { getFeedSocial } from '../comun/feed.js';
import { clientesColumna, fichaColumna, guardarEvaluacion } from '../comun/columna.js';
import {
  sesionesEsperadas, sesionesEfectivas, calcularCola, processSmartFeed, calcularRacha, calcularCargaProgresiva,
  claveSesion, fechaCorta, historialPorEjercicio, generarSugerenciaComercial, calcularDiario,
} from './logica.js';

const todas = async (db, sql, ...params) => (await db.prepare(sql).bind(...params).all()).results;
const COLS_RESULTADOS = 'fecha, atleta, dia, ejercicio, serie, peso, reps, obs, bloque, rpe, sesion_id';
const COLS_SESIONES = 'sesion_id, atleta, dia, fecha_inicio, fecha_fin, estado, rpe, energia, fatiga, dolor, motivacion, observaciones';
const PERFIL_POR_DEFECTO = { avatar: '💪', colorTema: '#ff2b16', apodo: '', frase: '', tema: 'clasico' };

/* ================================================================ ESTADO INICIAL */

async function getInitialState(db) {
  const perfiles = {};
  (await todas(db, 'SELECT nombre, avatar, color_tema, apodo, frase, tema FROM perfiles')).forEach((r) => {
    perfiles[nrm(r.nombre)] = { avatar: r.avatar || '💪', colorTema: r.color_tema || '#ff2b16', apodo: r.apodo || '', frase: r.frase || '', tema: r.tema || 'clasico' };
  });
  const clients = (await todas(db, 'SELECT nombre, estado FROM usuarios ORDER BY nombre')).filter((u) => u.nombre).map((u) => ({
    nombre: u.nombre,
    estado: (u.estado || '').toUpperCase(),
    perfil: perfiles[nrm(u.nombre)] || { ...PERFIL_POR_DEFECTO },
  }));
  const biblio = (await todas(db, 'SELECT id, nombre, patron, musculo, material, video FROM biblioteca ORDER BY nombre')).filter((b) => b.nombre).map((b) => ({
    id: b.id, nombre: b.nombre, patron: b.patron || '', musculo: b.musculo || '', material: b.material || '', video: b.video, thumb: thumbnailDeEjercicio(b.video),
  }));
  const objetivos = {};
  (await todas(db, "SELECT atleta, objetivo, fecha_objetivo FROM objetivos WHERE estado = 'ACTIVO'")).forEach((o) => {
    objetivos[o.atleta] = { objetivo: o.objetivo, fechaObjetivo: o.fecha_objetivo };
  });
  return { clients, biblio, objetivos, success: true };
}

/* ================================================================ HOY */

const fechaMs = (f) => {
  if (!f) return 0;
  const m = String(f).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
  const t = new Date(f).getTime();
  return isNaN(t) ? 0 : t;
};

async function getHoy(db) {
  const usuarios = (await todas(db, 'SELECT nombre, estado FROM usuarios'))
    .filter((u) => u.nombre && (u.estado || '').toUpperCase().indexOf('ACTIVO') !== -1).map((u) => u.nombre);
  const resultados = await todas(db, `SELECT ${COLS_RESULTADOS} FROM resultados`);
  const sesiones = await todas(db, `SELECT ${COLS_SESIONES} FROM sesiones`);
  const entrenamientos = await todas(db, 'SELECT atleta, dia FROM entrenamientos');

  const cola = calcularCola(usuarios, resultados, sesionesEfectivas(sesiones, resultados), entrenamientos);
  const feed = resultados.length ? processSmartFeed(resultados) : [];

  const fechaHoy = new Date().toISOString().slice(0, 10);
  const atendidos = new Set((await todas(db, 'SELECT atleta FROM hoy_atendidos WHERE fecha = ?', fechaHoy)).map((r) => nrm(r.atleta)));
  cola.forEach((c) => { c.atendido = atendidos.has(nrm(c.cliente)); });

  // Diarios: lo que escribe cada atleta al terminar la sesión (con leído / no leído)
  const leidos = new Set((await todas(db, 'SELECT clave FROM diario_leidos')).map((r) => String(r.clave)));
  const desdeResultados = new Map();
  resultados.forEach((r) => {
    const txt = r.obs ? r.obs.toString().trim() : '';
    if (!txt) return;
    const k = r.sesion_id ? String(r.sesion_id) : ('LEGADO|' + nrm(r.atleta) + '|' + String(r.fecha || '') + '|' + nrm(r.dia || ''));
    const prev = desdeResultados.get(k);
    if (!prev) desdeResultados.set(k, { sesion_id: k, atleta: r.atleta, dia: r.dia, fecha_fin: r.fecha, rpe: r.rpe, observaciones: txt });
    else if ((parseFloat(r.rpe) || 0) > (parseFloat(prev.rpe) || 0)) prev.rpe = r.rpe;
  });
  const idsSesiones = new Set(sesiones.filter((s) => s.sesion_id).map((s) => String(s.sesion_id)));
  const fuentesDiario = sesiones.concat([...desdeResultados.values()].filter((x) => !idsSesiones.has(x.sesion_id)));
  const diariosTodos = fuentesDiario
    .filter((f) => f.observaciones && f.observaciones.toString().trim())
    .map((f) => {
      const fecha = f.fecha_fin || f.fecha_inicio || '';
      const clave = f.sesion_id ? String(f.sesion_id) : (nrm(f.atleta) + '|' + fecha);
      return { clave, atleta: f.atleta || '', dia: f.dia || '', fecha, rpe: f.rpe, energia: f.energia, fatiga: f.fatiga, dolor: f.dolor, motivacion: f.motivacion, texto: f.observaciones.toString().trim(), leido: leidos.has(clave) };
    })
    .sort((a, b) => fechaMs(b.fecha) - fechaMs(a.fecha));
  diariosTodos.forEach((d) => { const ms = fechaMs(d.fecha); if (ms) d.fecha = new Date(ms).toISOString(); });
  const diariosNuevos = diariosTodos.filter((d) => !d.leido).length;
  const diarios = diariosTodos.filter((d) => !d.leido).concat(diariosTodos.filter((d) => d.leido).slice(0, 20)).slice(0, 80);

  const resumen = {
    critico: cola.filter((c) => c.riesgo === 'CRITICO').length,
    revisar: cola.filter((c) => c.riesgo === 'REVISAR').length,
    optimo: cola.filter((c) => c.riesgo === 'OPTIMO').length,
  };
  return { success: true, cola, feed, resumen, diarios, diariosNuevos };
}

async function marcarDiariosLeidos(db, claves) {
  claves = (Array.isArray(claves) ? claves : [claves]).filter(Boolean).map(String).slice(0, 500);
  if (!claves.length) return { success: false, error: 'Nada que marcar.' };
  const ahora = ahoraISO();
  await db.batch(claves.map((c) => db.prepare('INSERT OR IGNORE INTO diario_leidos (clave, leido_en) VALUES (?, ?)').bind(c, ahora)));
  return { success: true, marcados: claves.length };
}

async function marcarHoyAtendido(db, atleta) {
  if (!atleta) return { success: false, error: 'Falta el nombre del cliente.' };
  await db.prepare('INSERT INTO hoy_atendidos (atleta, fecha, atendido_en) VALUES (?, ?, ?) ON CONFLICT(atleta, fecha) DO UPDATE SET atendido_en = excluded.atendido_en')
    .bind(atleta, new Date().toISOString().slice(0, 10), ahoraISO()).run();
  return { success: true };
}

/* ================================================================ INTELIGENCIA E HISTORIAL */

async function resultadosDeCliente(db, nombre) {
  return (await todas(db, `SELECT ${COLS_RESULTADOS} FROM resultados WHERE UPPER(TRIM(atleta)) = UPPER(TRIM(?))`, nombre))
    .filter((f) => nrm(f.atleta) === nrm(nombre));
}

async function getHistorialEjercicios(db, nombre) {
  if (!nombre) return { success: false, error: 'Falta el cliente.' };
  return { success: true, ejercicios: historialPorEjercicio(await resultadosDeCliente(db, nombre)) };
}

async function getHistorialCliente(db, nombre) {
  if (!nombre) return { success: false, error: 'Falta el cliente.' };
  const res = await resultadosDeCliente(db, nombre);
  const sesiones = {};
  res.forEach((f) => {
    const k = claveSesion(f);
    const s = sesiones[k] || (sesiones[k] = { t: 0, dia: f.dia, rpe: 0, series: 0, volumen: 0, ejercicios: {} });
    const t = new Date(f.fecha).getTime() || 0;
    if (t > s.t) s.t = t;
    s.rpe = Math.max(s.rpe, parseFloat(f.rpe) || 0);
    s.series++;
    s.volumen += (parseFloat(f.peso) || 0) * (parseFloat(f.reps) || 0);
    const ek = nrm(f.ejercicio);
    const e = s.ejercicios[ek] || (s.ejercicios[ek] = { ejercicio: String(f.ejercicio || '').trim(), bloque: f.bloque || '', sets: [] });
    e.sets.push({ serie: str(f.serie), peso: parseFloat(f.peso) || 0, reps: str(f.reps), rpe: parseFloat(f.rpe) || null, obs: str(f.obs) });
  });
  const lista = Object.values(sesiones).sort((a, b) => b.t - a.t).map((s) => ({
    fecha: fechaCorta(s.t), dia: diaLegible(s.dia), rpe: s.rpe || null, series: s.series, volumen: Math.round(s.volumen),
    ejercicios: Object.values(s.ejercicios).map((e) => { e.sets.sort((a, b) => (parseFloat(a.serie) || 0) - (parseFloat(b.serie) || 0)); return e; }),
  }));
  const ejercicios = historialPorEjercicio(res);
  return {
    success: true,
    resumen: {
      sesiones: lista.length, series: res.length, ejercicios: Object.keys(ejercicios).length,
      volumenTotal: lista.reduce((a, s) => a + s.volumen, 0), desde: lista.length ? lista[lista.length - 1].fecha : null, hasta: lista.length ? lista[0].fecha : null,
    },
    ejercicios: Object.values(ejercicios).sort((a, b) => b.sesiones - a.sesiones),
    sesiones: lista,
  };
}

async function obtenerObjetivoActivo(db, nombre) {
  const row = await db.prepare("SELECT objetivo, fecha_objetivo FROM objetivos WHERE UPPER(atleta) = UPPER(?) AND estado = 'ACTIVO' ORDER BY id DESC LIMIT 1").bind(nombre).first();
  return row ? { objetivo: row.objetivo, fechaObjetivo: row.fecha_objetivo } : null;
}

async function getClientIntelligence(db, nombre) {
  const allData = await todas(db, `SELECT ${COLS_RESULTADOS} FROM resultados`);
  if (!allData.length) return { empty: true };
  const activeUsers = (await todas(db, 'SELECT nombre, estado FROM usuarios')).filter((u) => (u.estado || '').toUpperCase().indexOf('ACTIVO') !== -1);

  const res = nombre === 'TODOS' ? allData : allData.filter((f) => nrm(f.atleta) === nrm(nombre));
  if (!res.length) return { empty: true };

  const hace30d = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const sesionesRecientes = res.filter((f) => new Date(f.fecha).getTime() > hace30d);
  const numSesiones = new Set(sesionesRecientes.map((f) => f.sesion_id || `${f.atleta}_${new Date(f.fecha).toLocaleDateString()}`)).size;

  let esperadas30d = 13;
  if (nombre !== 'TODOS') esperadas30d = sesionesEsperadas(await todas(db, 'SELECT dia FROM entrenamientos WHERE UPPER(atleta) = UPPER(?)', nombre), 30);
  const divisorAdherencia = nombre === 'TODOS' ? Math.max(activeUsers.length * 12, 1) : esperadas30d;
  const adherencia = Math.min(100, Math.round((numSesiones / divisorAdherencia) * 100) || 0);
  const rpesTodos = res.map((f) => parseFloat(f.rpe) || 0).filter((v) => v > 0);
  const rpeAvg = rpesTodos.length ? (rpesTodos.reduce((a, b) => a + b, 0) / rpesTodos.length).toFixed(1) : '—';

  const sesionesRows = await todas(db, `SELECT ${COLS_SESIONES} FROM sesiones`);

  let checkin = null; let racha = 0; let totalSesiones = 0; let cargaProgresiva = null;
  if (nombre !== 'TODOS') {
    const todasSesionesCliente = sesionesEfectivas(sesionesRows.filter((f) => nrm(f.atleta) === nrm(nombre)), res);
    totalSesiones = todasSesionesCliente.length || new Set(res.map((f) => f.sesion_id || `${f.atleta}_${new Date(f.fecha).toLocaleDateString()}`)).size;
    racha = calcularRacha(todasSesionesCliente.map((f) => new Date(f.fecha_fin)).filter((d) => !isNaN(d)));
    const recientes = todasSesionesCliente.slice(-8);
    if (recientes.length) {
      const prom = (key) => {
        const vals = recientes.map((f) => parseFloat(f[key]) || 0).filter((v) => v > 0);
        return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '—';
      };
      checkin = { energia: prom('energia'), fatiga: prom('fatiga'), dolor: prom('dolor'), motivacion: prom('motivacion') };
    }
    cargaProgresiva = calcularCargaProgresiva(res);
  }

  const objetivo = nombre === 'TODOS' ? null : await obtenerObjetivoActivo(db, nombre);
  const riesgo = adherencia < 40 ? 'CRÍTICO' : (adherencia < 70 ? 'MEDIO' : 'OPTIMO');
  let proximoHito = null;
  if (nombre !== 'TODOS' && totalSesiones > 0) {
    const siguiente = Math.ceil((totalSesiones + 1) / 10) * 10;
    proximoHito = { faltan: siguiente - totalSesiones, hito: siguiente };
  }
  let valorPercibido = null; let sugerencias = null;
  if (nombre !== 'TODOS') {
    valorPercibido = Math.min(100, Math.round(adherencia * 0.45 + (objetivo ? 15 : 0) + Math.min(racha, 5) * 5 + (checkin ? 10 : 0)));
    sugerencias = generarSugerenciaComercial({ riesgo, adherencia, objetivo, racha, totalSesiones });
  }

  const porSesion = {};
  res.forEach((f) => {
    const k = claveSesion(f);
    const t = new Date(f.fecha).getTime() || 0;
    const s = porSesion[k] || (porSesion[k] = { t, vol: 0 });
    if (t > s.t) s.t = t;
    s.vol += (parseFloat(f.peso) || 0) * (parseFloat(f.reps) || 0);
  });
  const fechas = res.map((f) => new Date(f.fecha).getTime()).filter((t) => t);

  return {
    adherencia, riesgo, rpe: rpeAvg,
    prs: nombre === 'TODOS' ? 'N/A' : new Set(res.map((f) => f.ejercicio)).size,
    checkin, objetivo, valorPercibido, racha, proximoHito, sugerencias, totalSesiones, cargaProgresiva,
    diario: calcularDiario(sesionesRows, nombre),
    stats: Object.values(porSesion).sort((a, b) => a.t - b.t).map((s) => ({ fecha: fechaCorta(s.t), vol: Math.round(s.vol) })),
    historial: nombre === 'TODOS' ? null : {
      series: res.length, ejercicios: new Set(res.map((f) => nrm(f.ejercicio))).size, desde: fechas.length ? fechaCorta(Math.min(...fechas)) : null,
    },
  };
}

/* ================================================================ OBJETIVOS Y FEEDBACK */

async function setObjetivo(db, atleta, objetivo, fechaObjetivo, notas) {
  if (!atleta || !objetivo) return { success: false, error: 'Faltan datos del objetivo.' };
  await db.batch([
    db.prepare("UPDATE objetivos SET estado = 'COMPLETADO' WHERE UPPER(atleta) = UPPER(?) AND estado = 'ACTIVO'").bind(atleta),
    db.prepare('INSERT INTO objetivos (atleta, objetivo, fecha_inicio, fecha_objetivo, notas, estado) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(atleta, objetivo, ahoraISO(), fechaObjetivo || '', notas || '', 'ACTIVO'),
  ]);
  return { success: true };
}

async function sendFeedback(db, atleta, sesionId, mensaje, tipo) {
  if (!mensaje || !mensaje.toString().trim()) return { success: false, error: 'El mensaje está vacío.' };
  await db.prepare('INSERT INTO feedback (fecha, atleta, sesion_id, mensaje, leido, tipo) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(ahoraISO(), atleta, sesionId || '', mensaje.toString().trim(), tipo || 'FEEDBACK').run();
  return { success: true };
}

/* ================================================================ RUTINAS */

async function getDiasCliente(db, cliente) {
  const dias = (await todas(db, 'SELECT DISTINCT dia FROM entrenamientos WHERE UPPER(atleta) = UPPER(?)', cliente)).map((r) => r.dia);
  dias.sort((a, b) => {
    const na = parseInt(String(a).replace(/[^0-9]/g, ''), 10);
    const nb = parseInt(String(b).replace(/[^0-9]/g, ''), 10);
    if (isNaN(na) && isNaN(nb)) return String(a).localeCompare(String(b));
    if (isNaN(na)) return 1;
    if (isNaN(nb)) return -1;
    return na - nb;
  });
  return dias;
}

async function getRutinaActual(db, cliente, dia) {
  return (await todas(db, 'SELECT bloque, ejercicio, series, reps, descanso, notas, video FROM entrenamientos WHERE UPPER(atleta) = UPPER(?) AND UPPER(dia) = UPPER(?) ORDER BY orden, id', cliente, dia))
    .map((f) => ({ bloque: f.bloque, nombre: f.ejercicio, series: f.series, reps: f.reps, descanso: f.descanso, notas: f.notas, video: f.video, thumb: thumbnailDeEjercicio(f.video) }));
}

const insertarEjercicio = (db, atleta, dia, ej, orden) => db.prepare(
  'INSERT INTO entrenamientos (atleta, dia, bloque, ejercicio, series, reps, descanso, notas, video, orden) VALUES (?,?,?,?,?,?,?,?,?,?)',
).bind(atleta, dia, str(ej.bloque), str(ej.nombre ?? ej.ejercicio), str(ej.series), str(ej.reps), str(ej.descanso), str(ej.notas), str(ej.video), orden);

const borrarDia = (db, atleta, dia) => db.prepare('DELETE FROM entrenamientos WHERE UPPER(atleta) = UPPER(?) AND UPPER(dia) = UPPER(?)').bind(atleta, dia);

/** Guarda un día completo en una sola transacción (antes: primero la Hoja y luego D1, fila a fila). */
async function saveRoutine(db, atleta, dia, ejercicios) {
  if (!atleta || !dia) return { success: false, error: 'Selecciona cliente y día.' };
  const lista = (ejercicios || []).filter((ej) => ej && str(ej.nombre ?? ej.ejercicio).trim());
  await db.batch([borrarDia(db, atleta, dia), ...lista.map((ej, i) => insertarEjercicio(db, atleta, dia, ej, i))]);
  return { success: true };
}

async function duplicarDia(db, atleta, diaOrigen, diaDestino) {
  if (!atleta || !diaOrigen || !diaDestino) return { success: false, error: 'Faltan datos.' };
  const origen = await todas(db, 'SELECT bloque, ejercicio, series, reps, descanso, notas, video, orden FROM entrenamientos WHERE UPPER(atleta) = UPPER(?) AND UPPER(dia) = UPPER(?) ORDER BY orden, id', atleta, diaOrigen);
  await db.batch([borrarDia(db, atleta, diaDestino), ...origen.map((ej) => insertarEjercicio(db, atleta, diaDestino, ej, ej.orden))]);
  return { success: true };
}

async function eliminarDia(db, atleta, dia) {
  if (!atleta || !dia) return { success: false, error: 'Faltan datos.' };
  await borrarDia(db, atleta, dia).run();
  return { success: true };
}

/* ================================================================ TABLÓN */

export async function tablonVigente(db, filtro = null) {
  const ahora = Date.now();
  return (await todas(db, 'SELECT * FROM publicaciones'))
    .filter((p) => !p.expira || isNaN(new Date(p.expira)) || new Date(p.expira).getTime() >= ahora - 86400000)
    .filter((p) => !filtro || filtro(p))
    .sort((a, b) => (a.fijado !== b.fijado ? (a.fijado ? -1 : 1) : new Date(b.fecha) - new Date(a.fecha)));
}

async function getTablon(db) {
  return (await tablonVigente(db)).map((p) => ({
    id: p.id, fecha: p.fecha, titulo: p.titulo, resumen: p.resumen, url: p.url, boton: p.boton, destinatario: p.destinatario || '', fijado: !!p.fijado, expira: p.expira,
  }));
}

async function saveAnnouncement(db, obj) {
  if (!str(obj.tit).trim()) return { success: false, error: 'El anuncio necesita un título.' };
  await db.prepare('INSERT INTO publicaciones (fecha, titulo, resumen, url, boton, destinatario, fijado, expira) VALUES (?,?,?,?,?,?,?,?)')
    .bind(ahoraISO(), str(obj.tit), str(obj.res), str(obj.url), str(obj.btn), str(obj.dest), obj.fijado ? 1 : 0, str(obj.expira)).run();
  return { success: true };
}

async function togglePinAnuncio(db, id, fijado) {
  await db.prepare('UPDATE publicaciones SET fijado = ? WHERE id = ?').bind(fijado ? 1 : 0, id).run();
  return { success: true };
}

/* ================================================================ CLIENTES */

async function buscarUsuario(db, nombre) {
  return db.prepare('SELECT id, nombre, estado FROM usuarios WHERE UPPER(TRIM(nombre)) = UPPER(TRIM(?))').bind(nombre).first();
}

async function altaCliente(db, nombre) {
  const limpio = str(nombre).trim().toUpperCase();
  if (!limpio) return { success: false, error: 'Nombre vacío.' };
  const existentes = await todas(db, 'SELECT nombre FROM usuarios');
  if (existentes.some((u) => nrm(u.nombre) === nrm(limpio))) return { success: false, error: 'Ya existe un cliente con ese nombre.' };
  const pin = generarPin();
  await db.prepare("INSERT INTO usuarios (nombre, pin_hash, estado) VALUES (?, ?, 'ACTIVO')").bind(limpio, await cifrarPin(pin)).run();
  return { success: true, nombre: limpio, pinTemporal: pin };
}

async function resetPin(db, nombre) {
  const u = nombre && (await buscarUsuario(db, nombre));
  if (!u) return { success: false, error: 'Cliente no encontrado.' };
  const pin = generarPin();
  await db.batch([
    db.prepare('UPDATE usuarios SET pin_hash = ? WHERE id = ?').bind(await cifrarPin(pin), u.id),
    db.prepare('DELETE FROM sesiones_cliente WHERE UPPER(atleta) = UPPER(?)').bind(u.nombre), // cierra sus sesiones abiertas
  ]);
  return { success: true, pinTemporal: pin };
}

async function cambiarEstadoCliente(db, nombre, estado) {
  if (!nombre || !estado) return { success: false, error: 'Faltan datos.' };
  const u = await buscarUsuario(db, nombre);
  if (!u) return { success: false, error: 'Cliente no encontrado.' };
  const stmts = [db.prepare('UPDATE usuarios SET estado = ? WHERE id = ?').bind(str(estado).toUpperCase(), u.id)];
  if (str(estado).toUpperCase() !== 'ACTIVO') stmts.push(db.prepare('DELETE FROM sesiones_cliente WHERE UPPER(atleta) = UPPER(?)').bind(u.nombre));
  await db.batch(stmts);
  return { success: true };
}

async function setPerfil(db, nombre, datos) {
  if (!nombre) return { success: false, error: 'Falta el nombre del cliente.' };
  await db.prepare(`INSERT INTO perfiles (nombre, avatar, color_tema, apodo, frase, tema) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(nombre) DO UPDATE SET avatar = excluded.avatar, color_tema = excluded.color_tema, apodo = excluded.apodo, frase = excluded.frase, tema = excluded.tema`)
    .bind(nombre, datos.avatar || '💪', datos.colorTema || '#ff2b16', datos.apodo || '', datos.frase || '', datos.tema || 'clasico').run();
  return { success: true };
}

async function setTemaVisual(db, nombre, tema) {
  if (!nombre) return { success: false, error: 'Falta el nombre del cliente.' };
  await db.prepare('INSERT INTO perfiles (nombre, tema) VALUES (?, ?) ON CONFLICT(nombre) DO UPDATE SET tema = excluded.tema').bind(nombre, tema || 'clasico').run();
  return { success: true };
}

/* ================================================================ COMUNICACIONES */

async function getComunicaciones(db, atleta) {
  if (!atleta) return [];
  return (await todas(db, 'SELECT * FROM comunicaciones WHERE UPPER(atleta) = UPPER(?) ORDER BY fecha, id', atleta)).map((c) => ({
    id: c.id, fecha: c.fecha, remitente: c.remitente, mensaje: c.mensaje, leidoCoach: !!c.leido_coach, leidoCliente: !!c.leido_cliente,
  }));
}

async function getResumenComunicaciones(db) {
  const mapa = {};
  (await todas(db, 'SELECT * FROM comunicaciones ORDER BY fecha, id')).forEach((f) => {
    const m = mapa[nrm(f.atleta)] || (mapa[nrm(f.atleta)] = { atleta: f.atleta, ultimoMensaje: '', ultimaFecha: null, ultimoRemitente: '', sinLeer: 0 });
    m.ultimoMensaje = f.mensaje;
    m.ultimaFecha = f.fecha;
    m.ultimoRemitente = f.remitente;
    if (f.remitente === 'cliente' && !f.leido_coach) m.sinLeer++;
  });
  return Object.values(mapa).sort((a, b) => new Date(b.ultimaFecha) - new Date(a.ultimaFecha));
}

async function sendComunicacionCoach(db, atleta, mensaje) {
  if (!atleta || !mensaje || !mensaje.toString().trim()) return { success: false, error: 'Faltan datos del mensaje.' };
  await db.prepare("INSERT INTO comunicaciones (fecha, atleta, remitente, mensaje, leido_coach, leido_cliente) VALUES (?, ?, 'coach', ?, 1, 0)")
    .bind(ahoraISO(), atleta, mensaje.toString().trim().slice(0, 5000)).run();
  return { success: true };
}

async function marcarComunicacionesLeidas(db, atleta) {
  if (!atleta) return { success: false, error: 'Falta el cliente.' };
  await db.prepare('UPDATE comunicaciones SET leido_coach = 1 WHERE UPPER(atleta) = UPPER(?)').bind(atleta).run();
  return { success: true };
}

/* ================================================================ ROUTER */

export async function handleApi(request, env, path, url) {
  const db = env.DB;
  const metodo = request.method;
  const q = (k) => url.searchParams.get(k) || '';
  const cuerpo = () => readJSON(request);

  if (metodo === 'GET') {
    switch (path) {
      case '/api/estado-inicial': return json(await getInitialState(db));
      case '/api/hoy': return json(await getHoy(db));
      case '/api/inteligencia': return json(await getClientIntelligence(db, q('cliente') || 'TODOS'));
      case '/api/historial': return json(await getHistorialCliente(db, q('cliente')));
      case '/api/historial/ejercicios': return json(await getHistorialEjercicios(db, q('cliente')));
      case '/api/dias': return json(await getDiasCliente(db, q('cliente')));
      case '/api/rutina': return json(await getRutinaActual(db, q('cliente'), q('dia')));
      case '/api/feed-social': return json(await getFeedSocial(env));
      case '/api/tablon': return json(await getTablon(db));
      case '/api/comunicaciones': return json(await getComunicaciones(db, q('cliente')));
      case '/api/comunicaciones/resumen': return json(await getResumenComunicaciones(db));
      case '/api/columna/clientes': return json(await clientesColumna(db));
      case '/api/columna/cliente': return json(await fichaColumna(db, q('nombre')));
      default: break;
    }
  }
  if (metodo === 'POST') {
    const b = await cuerpo();
    switch (path) {
      case '/api/hoy/marcar': return json(await marcarHoyAtendido(db, b.atleta));
      case '/api/hoy/diarios-leidos': return json(await marcarDiariosLeidos(db, b.claves));
      case '/api/rutina': return json(await saveRoutine(db, b.atleta, b.dia, b.ejercicios || []));
      case '/api/rutina/duplicar': return json(await duplicarDia(db, b.atleta, b.diaOrigen, b.diaDestino));
      case '/api/rutina/eliminar': return json(await eliminarDia(db, b.atleta, b.dia));
      case '/api/tablon': return json(await saveAnnouncement(db, b));
      case '/api/tablon/pin': return json(await togglePinAnuncio(db, b.id, b.fijado));
      case '/api/objetivo': return json(await setObjetivo(db, b.atleta, b.objetivo, b.fechaObjetivo, b.notas));
      case '/api/feedback': return json(await sendFeedback(db, b.atleta, b.sesionId, b.mensaje, b.tipo));
      case '/api/clientes': return json(await altaCliente(db, b.nombre));
      case '/api/clientes/pin': return json(await resetPin(db, b.nombre));
      case '/api/clientes/estado': return json(await cambiarEstadoCliente(db, b.nombre, b.estado));
      case '/api/clientes/perfil': return json(await setPerfil(db, b.nombre, b));
      case '/api/clientes/tema': return json(await setTemaVisual(db, b.nombre, b.tema));
      case '/api/comunicaciones': return json(await sendComunicacionCoach(db, b.atleta, b.mensaje));
      case '/api/comunicaciones/leidas': return json(await marcarComunicacionesLeidas(db, b.atleta));
      case '/api/columna/evaluacion': return json(await guardarEvaluacion(db, b.nombre, b.datos));
      default: break;
    }
  }
  throw new HttpError(404, 'Endpoint no encontrado: ' + metodo + ' ' + path);
}
