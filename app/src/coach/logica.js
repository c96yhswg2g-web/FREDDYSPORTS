// logica.js — cálculos del panel (Hoy, Inteligencia, historial…).
// Copiados TAL CUAL del Worker coach-worker de Freddy (versión del 10/11/2026); solo se han
// convertido en módulo con export. Si se cambia algo aquí, cambia lo que ve el coach.

import { nrm, str, diaLegible } from "../comun/util.js";

export const FRECUENCIA_MAX = 4;

export function sesionesEsperadas(filasRutina, ventanaDias) {
  const ahora = Date.now(), desde = ahora - ventanaDias * 86400000;
  const porDia = {};
  (filasRutina || []).forEach(f => { const k = String(f.dia || '').trim().toUpperCase(); if (k) porDia[k] = (porDia[k] || 0) + 1; });
  const claves = Object.keys(porDia);
  if (!claves.length) return Math.max(1, Math.round(3 * ventanaDias / 7));
  const fechadas = claves.filter(k => /^\d{4}-\d{2}-\d{2}T/.test(k));
  if (fechadas.length > claves.length / 2) {
    const n = fechadas.filter(k => porDia[k] >= 2).map(k => new Date(k).getTime()).filter(t => t >= desde && t <= ahora).length;
    return Math.max(1, n);
  }
  const normales = claves.length - fechadas.length;
  return Math.max(1, Math.round(Math.min(normales, FRECUENCIA_MAX) * ventanaDias / 7));
}

/**
 * Sesiones efectivas: las COMPLETADAS de la tabla sesiones y, si un
 * entrenamiento solo existe en RESULTADOS (la app no siempre rellena
 * SESIONES ni sesion_id), una sesión deducida por atleta + día natural.
 */
export function sesionesEfectivas(sesiones, resultados) {
  const out = (sesiones || []).filter(f => f.estado === 'COMPLETADA' && !isNaN(new Date(f.fecha_fin)));
  const cubiertas = new Set(out.map(f => nrm(f.atleta) + '|' + new Date(f.fecha_fin).toISOString().slice(0, 10)));
  const grupos = {};
  (resultados || []).forEach(f => {
    const d = new Date(f.fecha);
    if (!f.atleta || isNaN(d)) return;
    const k = nrm(f.atleta) + '|' + d.toISOString().slice(0, 10);
    if (cubiertas.has(k)) return;
    const g = grupos[k] || (grupos[k] = { sesion_id: f.sesion_id || '', atleta: f.atleta, dia: f.dia, fecha_inicio: f.fecha, fecha_fin: f.fecha, estado: 'COMPLETADA', rpe: 0, energia: null, fatiga: null, dolor: null, motivacion: null, observaciones: '' });
    if (d > new Date(g.fecha_fin)) g.fecha_fin = f.fecha;
    if (d < new Date(g.fecha_inicio)) g.fecha_inicio = f.fecha;
    const r = parseFloat(f.rpe) || 0;
    if (r > g.rpe) g.rpe = r;
  });
  return out.concat(Object.values(grupos));
}

export function calcularCola(usuarios, resultados, sesiones, entrenamientos) {
  const ahora = new Date();

  let cola = usuarios.map(nombre => {
    const norm = nrm(nombre);

    const propias = resultados.filter(f => nrm(f.atleta) === norm);
    const sesionesPropias = sesiones.filter(f => nrm(f.atleta) === norm && f.estado === 'COMPLETADA')
      .sort((a, b) => new Date(b.fecha_fin).getTime() - new Date(a.fecha_fin).getTime());

    const esperadas14d = sesionesEsperadas(entrenamientos.filter(f => nrm(f.atleta) === norm), 14);

    let ultimaFecha = null;
    if (sesionesPropias.length) ultimaFecha = new Date(sesionesPropias[0].fecha_fin);
    else if (propias.length) ultimaFecha = new Date(Math.max.apply(null, propias.map(f => new Date(f.fecha).getTime())));

    const diasSinEntrenar = ultimaFecha ? Math.floor((ahora - ultimaFecha) / (1000 * 60 * 60 * 24)) : null;

    const hace14d = ahora.getTime() - 14 * 24 * 60 * 60 * 1000;
    const sesiones14d = sesionesPropias.filter(f => new Date(f.fecha_fin).getTime() > hace14d).length;
    const adherencia = Math.min(100, Math.round((sesiones14d / esperadas14d) * 100) || 0);

    const ultimosRpe = sesionesPropias.slice(0, 4).map(f => parseFloat(f.rpe) || 0).filter(v => v > 0);
    const rpeReciente = ultimosRpe.slice(0, 2);
    const rpeAnterior = ultimosRpe.slice(2, 4);
    const mediaReciente = rpeReciente.length ? rpeReciente.reduce((a, b) => a + b, 0) / rpeReciente.length : 0;
    const mediaAnterior = rpeAnterior.length ? rpeAnterior.reduce((a, b) => a + b, 0) / rpeAnterior.length : mediaReciente;
    const tendenciaRpe = mediaReciente - mediaAnterior;

    const dolorReciente = sesionesPropias.slice(0, 2).some(f => (parseFloat(f.dolor) || 0) >= 7);
    const rpeMuySostenido = ultimosRpe.length >= 2 && ultimosRpe.every(v => v >= 9.5);

    let riesgo = 'OPTIMO';
    const motivos = [];

    if (dolorReciente) { riesgo = 'CRITICO'; motivos.push('Dolor reportado ≥7'); }
    if (rpeMuySostenido) { riesgo = 'CRITICO'; motivos.push('RPE máximo sostenido'); }
    if (diasSinEntrenar !== null && diasSinEntrenar >= 10) { riesgo = 'CRITICO'; motivos.push(diasSinEntrenar + ' días sin entrenar'); }
    if (ultimaFecha === null) { riesgo = 'CRITICO'; motivos.push('Nunca ha registrado una sesión'); }

    if (riesgo === 'OPTIMO') {
      if (adherencia < 70) { riesgo = 'REVISAR'; motivos.push('Adherencia ' + adherencia + '%'); }
      if (tendenciaRpe >= 1.5) { riesgo = 'REVISAR'; motivos.push('RPE en aumento'); }
      if (diasSinEntrenar !== null && diasSinEntrenar >= 5) { riesgo = 'REVISAR'; motivos.push(diasSinEntrenar + ' días sin entrenar'); }
    }

    if (!motivos.length) motivos.push('Progresión estable');

    return {
      cliente: nombre,
      riesgo,
      adherencia,
      diasSinEntrenar,
      rpeReciente: mediaReciente ? mediaReciente.toFixed(1) : '—',
      motivo: motivos[0],
      motivos,
      consejo: generarConsejo(riesgo, motivos),
      mensajeSugerido: generarMensajeSugerido(nombre, riesgo, motivos)
    };
  });

  const orden = { CRITICO: 0, REVISAR: 1, OPTIMO: 2 };
  cola.sort((a, b) => orden[a.riesgo] - orden[b.riesgo]);
  return cola;
}

export function generarConsejo(riesgo, motivos) {
  const m = motivos[0] || '';
  if (m.indexOf('Dolor') !== -1) return 'Contacta hoy antes de su próxima sesión. Valora ajustar la carga o derivar a un fisio si el dolor persiste.';
  if (m.indexOf('RPE máximo') !== -1) return 'Lleva varias sesiones al límite. Baja la intensidad un 10-15% esta semana para evitar sobreentrenamiento.';
  if (m.indexOf('Nunca ha registrado') !== -1) return 'Aún no ha empezado. Escríbele para confirmar que sabe entrar a la app y fijar su primer día.';
  if (m.indexOf('días sin entrenar') !== -1 && riesgo === 'CRITICO') return 'Inactivo hace ' + m.split(' ')[0] + ' días. Un mensaje personal ahora puede evitar la baja — pregunta cómo está, no reproches.';
  if (m.indexOf('Adherencia') !== -1) return 'Pregúntale si el horario le sigue funcionando. Muchas veces basta con mover un día para recuperar la constancia.';
  if (m.indexOf('RPE en aumento') !== -1) return 'Su esfuerzo percibido sube sesión a sesión. Revisa si la progresión de carga es demasiado agresiva.';
  if (m.indexOf('días sin entrenar') !== -1) return 'Lleva unos días sin pasar. Un recordatorio cercano suele ser suficiente en esta fase.';
  return 'Va viento en popa. Buen momento para proponerle un reto nuevo o pedirle una reseña.';
}

/**
 * Mensaje ya redactado (primera persona, listo para editar y enviar)
 * que corresponde al consejo de generarConsejo, para el botón
 * "Enviar sugerencia" del panel de Hoy — abre Comunicaciones con
 * este texto precargado en vez de dejar al coach escribirlo de cero.
 */
export function generarMensajeSugerido(cliente, riesgo, motivos) {
  const nombre = (cliente || '').split(' ')[0];
  const m = motivos[0] || '';
  if (m.indexOf('Dolor') !== -1) return 'Hola ' + nombre + ', vi que reportaste dolor en tus últimas sesiones. ¿Cómo te sientes? Cuéntame para ajustar la carga si hace falta.';
  if (m.indexOf('RPE máximo') !== -1) return 'Hola ' + nombre + ', he notado que llevas varias sesiones al límite de esfuerzo. ¿Bajamos la intensidad un poco esta semana?';
  if (m.indexOf('Nunca ha registrado') !== -1) return '¡Hola ' + nombre + '! Vi que aún no registras tu primera sesión en la app. ¿Todo bien para entrar? Cualquier duda me dices.';
  if (m.indexOf('días sin entrenar') !== -1 && riesgo === 'CRITICO') return 'Hola ' + nombre + ', hace unos días no te veo por aquí. ¿Cómo estás? Cuéntame qué está pasando, sin problema si necesitas ajustar algo.';
  if (m.indexOf('Adherencia') !== -1) return 'Hola ' + nombre + ', ¿cómo va todo? Si el horario dejó de funcionarte lo movemos sin problema, dime qué te viene mejor.';
  if (m.indexOf('RPE en aumento') !== -1) return 'Hola ' + nombre + ', he visto que el esfuerzo te está subiendo sesión a sesión. Vamos a revisar juntos la progresión de carga.';
  if (m.indexOf('días sin entrenar') !== -1) return 'Hola ' + nombre + ', ¡te espero pronto! ¿Nos vemos esta semana?';
  return '¡Hola ' + nombre + '! Vas muy bien, sigue así 💪 ¿Te animas a un reto nuevo esta semana?';
}

export function processSmartFeed(data) {
  const sessions = {};
  const prs = {};

  data.forEach(f => {
    const cliente = f.atleta;
    const fecha = f.fecha;
    const diaNombre = f.dia;
    const ej = f.ejercicio;
    const peso = parseFloat(f.peso) || 0;
    const rpeSesion = parseFloat(f.rpe) || 0;
    const sesionId = f.sesion_id || `LEGADO_${cliente}_${fecha}_${diaNombre}`;

    if (!sessions[sesionId]) {
      sessions[sesionId] = { cliente, fecha, diaNombre, rpe: rpeSesion, sesionId: f.sesion_id || '' };
    } else if (rpeSesion > sessions[sesionId].rpe) {
      sessions[sesionId].rpe = rpeSesion;
    }

    const prKey = `${cliente}_${ej}`;
    if (peso > (prs[prKey] || 0)) {
      if (prs[prKey]) sessions[sesionId].hasPR = true;
      prs[prKey] = peso;
    }
  });

  return Object.values(sessions).map(s => {
    const dn = diaLegible(s.diaNombre);
    let tipo = 'SESION', desc = `Completó ${dn} (RPE ${s.rpe})`;
    if (s.rpe >= 9.5) { tipo = 'ALERTA'; desc = `🔥 Esfuerzo Máximo: ${dn} (RPE ${s.rpe})`; }
    if (s.rpe <= 5 && s.rpe > 0) { tipo = 'ALERTA'; desc = `❄️ Intensidad Baja: ${dn} (RPE ${s.rpe})`; }
    if (s.hasPR) { tipo = 'RECORD'; desc += ' 🏆'; }
    return { cliente: s.cliente, fecha: s.fecha, tipo, desc, sesionId: s.sesionId };
  }).reverse().slice(0, 50);
}

export function calcularRacha(fechas) {
  if (!fechas.length) return 0;
  function claveSemana(d) {
    const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - day);
    const inicioAno = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const semana = Math.ceil((((date - inicioAno) / 86400000) + 1) / 7);
    return date.getUTCFullYear() + '-W' + semana;
  }
  const semanas = new Set(fechas.map(claveSemana));
  let racha = 0;
  const cursor = new Date();
  if (!semanas.has(claveSemana(cursor))) cursor.setDate(cursor.getDate() - 7);
  while (semanas.has(claveSemana(cursor))) {
    racha++;
    cursor.setDate(cursor.getDate() - 7);
  }
  return racha;
}

/**
 * Carga progresiva: para cada ejercicio con histórico suficiente, compara
 * las últimas sesiones (peso máximo, reps y RPE medio) y sugiere si toca
 * subir carga, mantenerla o bajarla — autorregulación clásica por RPE.
 */
export function calcularCargaProgresiva(resultadosCliente) {
  const porEjercicio = {};
  resultadosCliente.forEach(r => {
    if (!r.ejercicio) return;
    (porEjercicio[r.ejercicio] = porEjercicio[r.ejercicio] || []).push(r);
  });

  const recomendaciones = [];

  Object.keys(porEjercicio).forEach(ejercicio => {
    const porSesion = {};
    porEjercicio[ejercicio].forEach(f => {
      const key = f.sesion_id || f.fecha;
      (porSesion[key] = porSesion[key] || []).push(f);
    });

    const sesionesOrdenadas = Object.values(porSesion).map(sets => {
      const pesos = sets.map(s => parseFloat(s.peso) || 0).filter(v => v > 0);
      const reps = sets.map(s => parseFloat(s.reps) || 0).filter(v => v > 0);
      const rpes = sets.map(s => parseFloat(s.rpe) || 0).filter(v => v > 0);
      return {
        fecha: sets[0].fecha,
        pesoMax: pesos.length ? Math.max.apply(null, pesos) : 0,
        repsProm: reps.length ? reps.reduce((a, b) => a + b, 0) / reps.length : 0,
        rpeProm: rpes.length ? rpes.reduce((a, b) => a + b, 0) / rpes.length : 0
      };
    }).sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

    if (sesionesOrdenadas.length < 2) return;

    const ultimas = sesionesOrdenadas.slice(-3);
    const actual = ultimas[ultimas.length - 1];
    if (!actual.pesoMax || !actual.rpeProm) return;

    const pesoEstable = ultimas.every(s => Math.abs(s.pesoMax - actual.pesoMax) < 0.01);
    const rpeSubiendo = ultimas.length >= 3 && (ultimas[2].rpeProm - ultimas[0].rpeProm) >= 1;

    let recomendacion = 'MANTENER';
    let sugerencia = `RPE ${actual.rpeProm.toFixed(1)} — progresión saludable, mantén la carga una sesión más.`;

    if (actual.rpeProm <= 7.5) {
      recomendacion = 'SUBIR';
      const incremento = actual.pesoMax >= 20 ? 2.5 : (actual.pesoMax >= 5 ? 1 : 0.5);
      sugerencia = `RPE ${actual.rpeProm.toFixed(1)} en las últimas sesiones — listo para subir ~${incremento}kg o +1 rep.`;
    } else if (actual.rpeProm >= 9.3 || (pesoEstable && rpeSubiendo)) {
      recomendacion = 'BAJAR';
      sugerencia = (pesoEstable && rpeSubiendo)
        ? 'Mismo peso pero cada vez cuesta más — pide una descarga o revisa la técnica.'
        : `RPE ${actual.rpeProm.toFixed(1)} — cerca del fallo. Mantén o baja ~10% esta semana.`;
    }

    recomendaciones.push({
      ejercicio,
      ultimoPeso: actual.pesoMax,
      ultimoReps: Math.round(actual.repsProm),
      ultimoRpe: actual.rpeProm.toFixed(1),
      recomendacion,
      sugerencia
    });
  });

  const orden = { SUBIR: 0, BAJAR: 1, MANTENER: 2 };
  recomendaciones.sort((a, b) => orden[a.recomendacion] - orden[b.recomendacion]);
  return recomendaciones.slice(0, 8);
}

export function claveSesion(f) {
  const d = new Date(f.fecha);
  return f.sesion_id || (nrm(f.atleta) + '|' + (isNaN(d) ? String(f.fecha) : d.toISOString().slice(0, 10)));
}

export function e1rm(peso, reps) {
  const p = parseFloat(peso) || 0, r = parseFloat(reps) || 0;
  if (!p || !r) return 0;
  return Math.round(p * (1 + Math.min(r, 12) / 30) * 10) / 10;
}

export function fechaCorta(f) {
  const d = new Date(f);
  return isNaN(d) ? String(f || '') : d.toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: '2-digit' });
}

/** Resumen por ejercicio: última vez, mejor marca, nº de sesiones y evolución. */
export function historialPorEjercicio(res) {
  const porEj = {};
  res.forEach(f => {
    if (!f.ejercicio) return;
    const k = nrm(f.ejercicio);
    const e = porEj[k] || (porEj[k] = { ejercicio: String(f.ejercicio).trim(), sesiones: {} });
    const s = claveSesion(f);
    (e.sesiones[s] = e.sesiones[s] || []).push(f);
  });
  const out = {};
  Object.keys(porEj).forEach(k => {
    const e = porEj[k];
    const ses = Object.values(e.sesiones).map(sets => {
      sets.sort((a, b) => (parseFloat(a.serie) || 0) - (parseFloat(b.serie) || 0));
      let top = sets[0], topE = -1;
      sets.forEach(s => { const v = (parseFloat(s.peso) || 0) * 1000 + (parseFloat(s.reps) || 0); if (v > topE) { topE = v; top = s; } });
      const rpes = sets.map(s => parseFloat(s.rpe) || 0).filter(v => v > 0);
      const t = Math.max.apply(null, sets.map(s => new Date(s.fecha).getTime() || 0));
      return {
        t, fecha: fechaCorta(t), series: sets.length,
        peso: parseFloat(top.peso) || 0, reps: str(top.reps),
        rpe: rpes.length ? Math.round(rpes.reduce((a, b) => a + b, 0) / rpes.length * 10) / 10 : null,
        e1rm: e1rm(top.peso, top.reps),
        volumen: Math.round(sets.reduce((a, s) => a + (parseFloat(s.peso) || 0) * (parseFloat(s.reps) || 0), 0)),
        detalle: sets.map(s => (parseFloat(s.peso) || 0) + '×' + str(s.reps)).join(' · ')
      };
    }).sort((a, b) => a.t - b.t);
    const ultima = ses[ses.length - 1];
    let mejor = ses[0];
    ses.forEach(s => { if (s.peso > mejor.peso || (s.peso === mejor.peso && (parseFloat(s.reps) || 0) > (parseFloat(mejor.reps) || 0))) mejor = s; });
    const mejorE1rm = Math.max.apply(null, ses.map(s => s.e1rm));
    const primera = ses[0];
    out[k] = {
      ejercicio: e.ejercicio,
      sesiones: ses.length,
      primera: { fecha: primera.fecha, peso: primera.peso, reps: primera.reps },
      ultima: { fecha: ultima.fecha, peso: ultima.peso, reps: ultima.reps, rpe: ultima.rpe, series: ultima.series, detalle: ultima.detalle },
      mejor: { fecha: mejor.fecha, peso: mejor.peso, reps: mejor.reps },
      mejorE1rm,
      progreso: primera.peso ? Math.round((ultima.peso - primera.peso) / primera.peso * 100) : null,
      evolucion: ses.slice(-12).map(s => ({ fecha: s.fecha, peso: s.peso, e1rm: s.e1rm }))
    };
  });
  return out;
}

export function generarSugerenciaComercial(d) {
  const frases = [];
  if (d.riesgo === 'CRÍTICO') frases.push('Prioriza la retención antes que la venta: una sesión de seguimiento 1:1 esta semana puede evitar la baja.');
  if (d.adherencia >= 80 && !d.objetivo) frases.push('Adherencia excelente y sin objetivo activo — momento perfecto para fijar una meta ambiciosa o hablarle de subir de plan.');
  if (d.adherencia >= 80 && d.totalSesiones >= 30) frases.push('Cliente muy fiel — pídele una reseña o que traiga un referido, quizá con un pequeño incentivo.');
  if (d.adherencia < 50 && d.riesgo !== 'CRÍTICO') frases.push('Refuerza el valor percibido: comparte con él/ella su progreso real (constancia, PRs) para que note que se está siguiendo su trabajo.');
  if (d.racha >= 4) frases.push('Lleva ' + d.racha + ' semanas seguidas activo — reconócelo. La constancia sostenida es el mejor momento para pedir un testimonio.');
  if (!frases.length) frases.push('Progresión estable. Mantén el contacto habitual y sigue reforzando los pequeños logros.');
  return frases;
}

/**
 * Diario técnico: una entrada por SESIÓN enviada (sesiones.observaciones),
 * no por ejercicio — antes salía una nota repetida por cada fila de
 * resultados de esa sesión.
 */
export function calcularDiario(sesionesRows, nombre) {
  const propias = (nombre === 'TODOS') ? sesionesRows : sesionesRows.filter(f => nrm(f.atleta) === nrm(nombre));

  const conNotas = propias
    .filter(f => f.observaciones && f.observaciones.toString().trim())
    .sort((a, b) => new Date(b.fecha_fin || b.fecha_inicio) - new Date(a.fecha_fin || a.fecha_inicio))
    .slice(0, 10);

  return conNotas.map(f => ({
    fecha: new Date(f.fecha_fin || f.fecha_inicio).toLocaleDateString('es-ES'),
    texto: (nombre === 'TODOS' ? (f.atleta + ': ') : '') + f.observaciones,
    sesionId: f.sesion_id || ''
  }));
}
