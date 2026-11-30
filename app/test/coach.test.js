// Tests del panel del coach: lo que antes escribía en la Sheet ahora va solo a D1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entorno } from './ayuda.js';
import coach from '../src/coach/worker.js';

test('sin Cloudflare Access configurado o sin token, el panel no deja entrar', async () => {
  const s = await entorno();
  const sinConfig = await coach.fetch(new Request('https://coach.test/api/hoy'), { ...s.env });
  assert.equal(sinConfig.status, 503);
  const sinToken = await coach.fetch(new Request('https://coach.test/api/hoy'), { ...s.env, CF_TEAM_DOMAIN: 'equipo', CF_ACCESS_AUD: 'aud' });
  assert.equal(sinToken.status, 401);
  const tokenRoto = await coach.fetch(new Request('https://coach.test/', { headers: { 'Cf-Access-Jwt-Assertion': 'a.b' } }), { ...s.env, CF_TEAM_DOMAIN: 'equipo', CF_ACCESS_AUD: 'aud' });
  assert.equal(tokenRoto.status, 403);
});

test('estado inicial: clientes, perfiles y biblioteca', async () => {
  const s = await entorno();
  s.DB.raw.prepare("INSERT INTO biblioteca (id, nombre, video) VALUES ('EJ001', 'Sentadilla', 'https://www.youtube.com/watch?v=abcdefghijk')").run();
  const e = await s.coach('GET', '/api/estado-inicial');
  assert.deepEqual(e.clients.map((c) => c.nombre), ['ANTIGUO', 'LAURA', 'PEPE']);
  assert.equal(e.clients[0].perfil.avatar, '💪');
  assert.equal(e.biblio[0].thumb, 'https://img.youtube.com/vi/abcdefghijk/hqdefault.jpg');
});

test('alta de cliente → su PIN temporal vale en la app; reset de PIN y baja cierran sus sesiones', async () => {
  const s = await entorno();
  const alta = await s.coach('POST', '/api/clientes', { nombre: ' marta ruiz ' });
  assert.equal(alta.success, true);
  assert.equal(alta.nombre, 'MARTA RUIZ');
  assert.match(alta.pinTemporal, /^\d{6}$/);
  assert.equal((await s.coach('POST', '/api/clientes', { nombre: 'Marta Ruiz' })).error, 'Ya existe un cliente con ese nombre.');

  const login = (await s.app('verificarAcceso', 'Marta Ruiz', alta.pinTemporal)).json;
  assert.equal(login.success, true);

  const nuevo = await s.coach('POST', '/api/clientes/pin', { nombre: 'MARTA RUIZ' });
  assert.match((await s.app('obtenerRutinaAtleta', login.token)).json.error, /no válida|caducada/, 'el reset cierra la sesión');
  assert.equal((await s.app('verificarAcceso', 'MARTA RUIZ', alta.pinTemporal)).json.success, false, 'el PIN viejo ya no vale');
  const otra = (await s.app('verificarAcceso', 'MARTA RUIZ', nuevo.pinTemporal)).json;
  assert.equal(otra.success, true);

  await s.coach('POST', '/api/clientes/estado', { nombre: 'MARTA RUIZ', estado: 'BAJA' });
  assert.match((await s.app('obtenerRutinaAtleta', otra.token)).json.error, /no válida|caducada/);
});

test('rutinas: guardar, duplicar y borrar días (en una sola transacción)', async () => {
  const s = await entorno();
  const r = await s.coach('POST', '/api/rutina', { atleta: 'PEPE', dia: 'Día 2', ejercicios: [{ bloque: 'A', nombre: 'Remo', series: 4, reps: '8', descanso: '60s' }, { nombre: '' }] });
  assert.equal(r.success, true);
  assert.deepEqual(await s.coach('GET', '/api/dias?cliente=PEPE'), ['Día 2', 'COLUMNA']);
  assert.equal((await s.coach('GET', '/api/rutina?cliente=PEPE&dia=día 2')).length, 1, 'los ejercicios vacíos no se guardan');

  await s.coach('POST', '/api/rutina/duplicar', { atleta: 'PEPE', diaOrigen: 'Día 2', diaDestino: 'Día 3' });
  assert.equal((await s.coach('GET', '/api/rutina?cliente=PEPE&dia=Día 3'))[0].nombre, 'Remo');
  await s.coach('POST', '/api/rutina/eliminar', { atleta: 'PEPE', dia: 'Día 2' });
  assert.deepEqual(await s.coach('GET', '/api/dias?cliente=PEPE'), ['Día 3', 'COLUMNA']);

  // Lo que guarda el panel es lo que ve el cliente en la app
  const { token } = (await s.app('verificarAcceso', 'PEPE', 'ABCDEF')).json;
  const app = (await s.app('obtenerRutinaAtleta', token)).json;
  assert.ok(app.rutinas.some((f) => f[1] === 'Día 3' && f[3] === 'Remo'));
});

test('Hoy: marcar atendido y diarios leídos', async () => {
  const s = await entorno();
  const { token } = (await s.app('verificarAcceso', 'LAURA', '123456')).json;
  await s.app('guardarEntrenamiento', token, 'DÍA 1', [{ ejercicio: 'Sentadilla', serie: 1, peso: '50', reps: '10' }], 'Me dolió la rodilla', '9');
  let hoy = await s.coach('GET', '/api/hoy');
  assert.equal(hoy.diariosNuevos, 1);
  await s.coach('POST', '/api/hoy/diarios-leidos', { claves: [hoy.diarios[0].clave] });
  await s.coach('POST', '/api/hoy/marcar', { atleta: 'LAURA' });
  hoy = await s.coach('GET', '/api/hoy');
  assert.equal(hoy.diariosNuevos, 0);
  assert.equal(hoy.cola.find((c) => c.cliente === 'LAURA').atendido, true);
  assert.equal(hoy.cola.find((c) => c.cliente === 'PEPE').riesgo, 'CRITICO', 'nunca ha registrado una sesión');

  const intel = await s.coach('GET', '/api/inteligencia?cliente=LAURA');
  assert.equal(intel.totalSesiones, 1);
  assert.equal((await s.coach('GET', '/api/inteligencia?cliente=TODOS')).prs, 'N/A');
});

test('ruta desconocida → 404', async () => {
  const s = await entorno();
  await assert.rejects(() => s.coach('GET', '/api/no-existe'), /Endpoint no encontrado/);
});
