// columna.js — COLUMNA (protocolo de espalda): cuestionario del cliente y evaluación presencial.
//
// Antes vivía en dos hojas de la Sheet ("COLUMNA · Cuestionarios" y "COLUMNA · Evaluaciones")
// y lo gestionaban el Apps Script de la app y el puente del panel. Ahora todo va a D1.
// ⚠ Son datos de salud: solo se exponen al cliente que los rellena y al panel (con Access).

import { HttpError, nrm, str, ahoraISO, fechaEs } from './util.js';

/** Pregunta del cuestionario (id que envía la app) → columna que tenía la Sheet, en orden. */
export const PREGUNTAS = [
  ['nombre', 'Nombre y apellidos'], ['edad', 'Edad'], ['profesion', 'Profesión'],
  ['jornada', 'Jornada habitual'], ['deporte', 'Deporte / actividad actual'],
  ['diasActividad', 'Días de actividad física / semana'], ['motivo', 'Motivo principal para empezar'],
  ['diagnostico', 'Diagnóstico médico'], ['diagnosticoZona', 'Zona del diagnóstico'],
  ['inicio', 'Cuándo comenzaron las molestias'], ['comoEmpezo', 'Cómo comenzaron'],
  ['atencion', 'Atención sanitaria'], ['atencionDetalle', 'Profesional y tratamiento'],
  ['restriccion', 'Recomendación / restricción médica'], ['zonas', 'Zonas de molestia'],
  ['zonasOtras', 'Otras zonas'], ['sintomas', 'Síntomas'], ['sintomasOtros', 'Otros síntomas'],
  ['dolorHabitual', 'Dolor habitual (0-10)'], ['dolorMax', 'Dolor máximo última semana (0-10)'],
  ['dolorActual', 'Dolor actual (0-10)'], ['empeora', 'Qué lo empeora'], ['mejora', 'Qué lo mejora'],
  ['cambiosDia', 'Cambios a lo largo del día'], ['vd_caminar', 'Caminar (0-10)'],
  ['vd_sentado', 'Permanecer sentado (0-10)'], ['vd_pie', 'Permanecer de pie (0-10)'],
  ['vd_dormir', 'Dormir y descansar (0-10)'], ['vd_agacharse', 'Agacharse (0-10)'],
  ['vd_levantar', 'Levantar objetos (0-10)'], ['vd_escaleras', 'Subir y bajar escaleras (0-10)'],
  ['vd_trabajar', 'Trabajar (0-10)'], ['vd_deporte', 'Practicar deporte (0-10)'],
  ['dejado', 'Actividad que ha dejado o reducido'], ['volver', 'Actividad cotidiana que quiere recuperar'],
  ['fuerza', 'Experiencia en fuerza'], ['sentadoBien', 'Qué le ha sentado bien'],
  ['evita', 'Movimientos que evita y por qué'], ['miedo', 'Miedo o inseguridad al moverse'],
  ['miedoCuales', 'Qué movimientos le dan miedo'], ['diasEntreno', 'Días / semana disponibles'],
  ['minutosSesion', 'Tiempo por sesión'], ['conseguir', 'Qué quiere conseguir con COLUMNA'],
  ['mejora3m', 'Mejora importante en 3 meses'], ['recuperar', 'Actividad / deporte a recuperar'],
  ['preocupa', 'Qué le preocupa'], ['alertas', 'Síntomas de seguridad'],
  ['adicional', 'Información adicional'], ['firma', 'Firma (nombre)'],
];

const NINGUNO = 'Ninguno de los anteriores';
const LIMITE = 5000;

const comoTexto = (v) => (Array.isArray(v) ? v.map(str).join(', ') : str(v)).slice(0, LIMITE);

/** Síntomas de alarma marcados (todo lo que no sea "Ninguno de los anteriores"). */
export function alertasDe(datos) {
  const v = datos && datos.alertas;
  const lista = (Array.isArray(v) ? v : str(v).split(',')).map((x) => str(x).trim()).filter(Boolean);
  return lista.filter((x) => x !== NINGUNO);
}

/** ¿Tiene el cliente un día "COLUMNA" en su rutina? (así se asigna el protocolo, igual que antes) */
export async function columnaAsignada(db, atleta) {
  const r = await db.prepare("SELECT 1 FROM entrenamientos WHERE UPPER(TRIM(atleta)) = UPPER(TRIM(?)) AND LOWER(TRIM(dia)) = 'columna' LIMIT 1").bind(atleta).first();
  return !!r;
}

// ---------------------------------------------------------------- app de clientes

export async function estadoCliente(db, atleta) {
  const asignado = await columnaAsignada(db, atleta);
  const q = await db.prepare('SELECT fecha, alerta FROM columna_cuestionarios WHERE UPPER(atleta) = UPPER(?) ORDER BY id DESC LIMIT 1').bind(atleta).first();
  return { asignado, enviado: !!q, fecha: q ? fechaEs(q.fecha) : '', alerta: !!(q && q.alerta) };
}

export async function guardarCuestionario(db, atleta, datos) {
  if (!datos || typeof datos !== 'object') throw new HttpError(400, 'Faltan las respuestas.');
  if (!(await columnaAsignada(db, atleta))) throw new HttpError(403, 'No tienes el protocolo COLUMNA asignado.');
  const respuestas = PREGUNTAS.map(([id, l]) => ({ l, v: comoTexto(datos[id]) }));
  const alertas = alertasDe(datos);
  const alerta = alertas.length ? '⚠ ' + alertas.join(', ') : '';
  const fecha = ahoraISO();
  const aviso = 'He completado el cuestionario inicial COLUMNA.' + (alertas.length ? ' ⚠ ' + alertas.join(', ') + ' (revisar antes de la evaluación).' : '');
  await db.batch([
    db.prepare('INSERT INTO columna_cuestionarios (fecha, atleta, estado, alerta, respuestas) VALUES (?, ?, ?, ?, ?)')
      .bind(fecha, atleta, 'PENDIENTE EVALUACIÓN', alerta, JSON.stringify(respuestas)),
    db.prepare("INSERT INTO comunicaciones (fecha, atleta, remitente, mensaje, leido_coach, leido_cliente) VALUES (?, ?, 'cliente', ?, 0, 1)")
      .bind(fecha, atleta, aviso),
  ]);
  return { success: true, alerta: !!alerta };
}

// ---------------------------------------------------------------- panel del coach

export async function clientesColumna(db) {
  const mapa = {};
  const cli = (nombre) => {
    const k = nrm(nombre);
    if (!k) return null;
    return mapa[k] || (mapa[k] = { nombre: str(nombre).trim(), asignado: false, cuestionario: '', alerta: '', estado: 'PENDIENTE CUESTIONARIO', evaluaciones: 0, ultimaEval: '' });
  };
  (await db.prepare("SELECT DISTINCT atleta FROM entrenamientos WHERE LOWER(TRIM(dia)) = 'columna'").all()).results
    .forEach((f) => { cli(f.atleta).asignado = true; });
  (await db.prepare('SELECT fecha, atleta, estado, alerta FROM columna_cuestionarios ORDER BY id').all()).results
    .forEach((f) => { const c = cli(f.atleta); c.cuestionario = fechaEs(f.fecha); c.estado = f.estado || 'PENDIENTE EVALUACIÓN'; c.alerta = f.alerta || ''; });
  (await db.prepare('SELECT fecha, atleta FROM columna_evaluaciones ORDER BY fecha').all()).results
    .forEach((f) => { const c = cli(f.atleta); c.evaluaciones++; c.ultimaEval = fechaEs(f.fecha); });

  const orden = { 'PENDIENTE EVALUACIÓN': 0, 'PENDIENTE CUESTIONARIO': 1 };
  const clientes = Object.values(mapa).sort((a, b) => {
    if (!!b.alerta !== !!a.alerta) return b.alerta ? 1 : -1;
    const oa = orden[a.estado] ?? 2;
    const ob = orden[b.estado] ?? 2;
    return oa - ob || a.nombre.localeCompare(b.nombre);
  });
  return { success: true, clientes };
}

export async function fichaColumna(db, nombre) {
  const res = { success: true, nombre, cuestionario: null, evaluaciones: [] };
  const q = await db.prepare('SELECT id, fecha, estado, alerta, respuestas FROM columna_cuestionarios WHERE UPPER(atleta) = UPPER(?) ORDER BY id DESC LIMIT 1').bind(nombre).first();
  if (q) {
    let campos = [];
    try { campos = JSON.parse(q.respuestas); } catch (e) { /* respuestas dañadas: se muestran vacías */ }
    res.cuestionario = { fila: q.id, fecha: fechaEs(q.fecha), estado: q.estado || '', alerta: q.alerta || '', campos };
  }
  const evals = (await db.prepare('SELECT * FROM columna_evaluaciones WHERE UPPER(atleta) = UPPER(?) ORDER BY fecha DESC, id DESC').bind(nombre).all()).results;
  res.evaluaciones = evals.map((f) => {
    let d = {};
    try { d = JSON.parse(f.datos || '{}'); } catch (e) { /* idem */ }
    d.fecha = fechaEs(f.fecha);
    d.dolorInicio = str(f.dolor_inicio);
    d.dolorFin = str(f.dolor_fin);
    d.conclusiones = str(f.conclusiones);
    d.fase = str(f.fase);
    d.pasos = str(f.pasos);
    if (!Array.isArray(d.pruebas)) d.pruebas = [];
    return d;
  });
  return res;
}

/** Guarda una evaluación presencial (misma validación y formato que guardarEvaluacionColumna de Freddy). */
export async function guardarEvaluacion(db, nombre, d) {
  if (!nombre || !d) return { success: false, error: 'Faltan datos.' };
  const c = (v, n = 300) => str(v).substring(0, n);
  const pruebas = (Array.isArray(d.pruebas) ? d.pruebas : []).map((p) => ({
    n: parseInt(p.n, 10) || 0, bloque: parseInt(p.bloque, 10) || 0, nombre: c(p.nombre, 120), protocolo: c(p.protocolo, 120),
    estado: c(p.estado, 20), resultado: c(p.resultado, 120), calidad: c(p.calidad, 2), rpe: c(p.rpe, 3), sintomas: c(p.sintomas, 3), notas: c(p.notas, 600),
  })).filter((p) => p.nombre && (p.estado || p.resultado || p.calidad || p.rpe || p.sintomas || p.notas));
  const notasBloque = d.notasBloque || {};
  if (!pruebas.length && !c(d.conclusiones).trim()) return { success: false, error: 'Rellena al menos una prueba o tus conclusiones.' };

  const textoBloque = (b) => {
    const lineas = pruebas.filter((p) => p.bloque === b).map((p) => {
      const x = [];
      if (p.resultado) x.push(p.resultado);
      if (p.calidad) x.push('calidad ' + p.calidad + '/5');
      if (p.rpe) x.push('RPE ' + p.rpe);
      if (p.sintomas) x.push('síntomas ' + p.sintomas + '/10');
      return p.n + '. ' + p.nombre + (p.estado ? ' [' + p.estado + ']' : '') + (x.length ? ': ' + x.join(' · ') : '') + (p.notas ? ' — ' + p.notas : '');
    });
    if (b === 3 && !d.cargaApta) lineas.unshift('(No realizado: bloques previos no tolerados o contraindicación)');
    if (notasBloque[b]) lineas.push('Observaciones: ' + c(notasBloque[b], 2000));
    return lineas.join('\n');
  };

  let fecha = d.fecha ? new Date(d.fecha + 'T12:00:00') : new Date();
  if (isNaN(fecha)) fecha = new Date();
  const datos = { version: 2, cargaApta: !!d.cargaApta, notasBloque: { 1: c(notasBloque[1], 2000), 2: c(notasBloque[2], 2000), 3: c(notasBloque[3], 2000) }, pruebas };
  const ultimo = await db.prepare('SELECT id FROM columna_cuestionarios WHERE UPPER(atleta) = UPPER(?) ORDER BY id DESC LIMIT 1').bind(nombre).first();

  const stmts = [
    db.prepare('INSERT INTO columna_evaluaciones (fecha, atleta, dolor_inicio, dolor_fin, bloque1, bloque2, bloque3, conclusiones, fase, pasos, guardado, datos) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(fecha.toISOString(), nombre, c(d.dolorInicio, LIMITE), c(d.dolorFin, LIMITE), textoBloque(1), textoBloque(2), textoBloque(3),
        c(d.conclusiones, LIMITE), c(d.fase, LIMITE), c(d.pasos, LIMITE), ahoraISO(), JSON.stringify(datos)),
  ];
  if (ultimo) stmts.push(db.prepare("UPDATE columna_cuestionarios SET estado = 'EVALUADO' WHERE id = ?").bind(ultimo.id));
  await db.batch(stmts);
  return { success: true };
}
