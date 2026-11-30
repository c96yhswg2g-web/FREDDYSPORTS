// Tests de la app de clientes (lo que antes hacía el Apps Script contra la Sheet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entorno } from './ayuda.js';
import { verificarPin, cifrarPin } from '../src/comun/pin.js';
import { hashPin } from '../src/comun/pin.js';

const entrar = async (s, nombre = 'laura', pin = '123456') => (await s.app('verificarAcceso', nombre, pin)).json;

test('PIN: mismo formato que el Apps Script de Freddy (salt$sha256 de "EM7$"+salt+":"+pin)', async () => {
  const guardado = 'abc123abc123$' + (await hashPin('654321', 'abc123abc123'));
  assert.equal(await verificarPin(guardado, '654321'), true);
  assert.equal(await verificarPin(guardado, ' 654321 '), true);
  assert.equal(await verificarPin(guardado, '000000'), false);
  assert.equal(await verificarPin(await cifrarPin('ABCDEF'), 'abcdef'), true, 'los PIN antiguos con letras, sin distinguir mayúsculas');
  assert.equal(await verificarPin('', '1'), false);
});

test('login: correcto, PIN malo, baja y bloqueo tras 5 fallos', async () => {
  const s = await entorno();
  const ok = await entrar(s);
  assert.equal(ok.success, true);
  assert.equal(ok.nombre, 'LAURA');
  assert.match(ok.token, /^[0-9a-f]{64}$/);
  assert.equal(s.DB.raw.prepare('SELECT COUNT(*) n FROM sesiones_cliente').get().n, 1);
  assert.notEqual(s.DB.raw.prepare('SELECT token_hash FROM sesiones_cliente').get().token_hash, ok.token, 'solo se guarda el hash del token');

  assert.equal((await entrar(s, 'LAURA', '999999')).error, 'NOMBRE O PIN INCORRECTO');
  assert.equal((await entrar(s, 'NADIE', '999999')).error, 'NOMBRE O PIN INCORRECTO', 'no revela si el nombre existe');
  assert.match((await entrar(s, 'ANTIGUO', '111111')).error, /DESACTIVADO/);

  for (let i = 0; i < 5; i++) await entrar(s, 'PEPE', '000000');
  assert.match((await entrar(s, 'PEPE', 'ABCDEF')).error, /DEMASIADOS INTENTOS/, 'tras 5 fallos ni el PIN bueno entra');
  assert.ok(s.DB.raw.prepare("SELECT COUNT(*) n FROM logs_acceso WHERE resultado = 'PIN INCORRECTO'").get().n >= 6, 'queda en logs_acceso');
});

test('sesión inválida o cerrada: la app recibe el aviso de "caducada"', async () => {
  const s = await entorno();
  assert.match((await s.app('obtenerRutinaAtleta', 'token-falso')).json.error, /caducada/);
  const { token } = await entrar(s);
  await s.app('cerrarSesion', token);
  assert.match((await s.app('obtenerRutinaAtleta', token)).json.error, /no válida/);
  assert.equal((await s.app('noExiste', token)).status, 404);
});

test('rutina: mismo formato que la Sheet (cabeceras + filas) y los días con fecha se ven dd/mm/aaaa', async () => {
  const s = await entorno();
  const { token } = await entrar(s);
  const r = (await s.app('obtenerRutinaAtleta', token)).json;
  assert.deepEqual(r.cabeceras, ['Atleta', 'Día', 'Bloque', 'Ejercicio', 'Series', 'Reps', 'Descanso', 'Notas', 'Imagen']);
  assert.equal(r.colDiaIndex, 1);
  assert.equal(r.rutinas.length, 3, 'solo su rutina');
  assert.deepEqual(r.rutinas.map((f) => f[1]), ['DÍA 1', 'DÍA 1', '02/11/2026']);
});

test('registrar una sesión: resultados + sesión + récord, y el panel lo ve en Hoy e Historial', async () => {
  const s = await entorno();
  const { token } = await entrar(s);
  const series = [{ ejercicio: 'Sentadilla', bloque: 'A', serie: 1, peso: '60', reps: '10' }, { ejercicio: 'Sentadilla', bloque: 'A', serie: 2, peso: '62,5', reps: '8' }];
  const r1 = (await s.app('guardarEntrenamiento', token, 'DÍA 1', series, 'Buenas sensaciones', '8')).json;
  assert.equal(r1.success, true);
  assert.deepEqual(r1.records, [], 'la primera vez no es récord');
  const r2 = (await s.app('guardarEntrenamiento', token, 'DÍA 1', [{ ejercicio: 'Sentadilla', bloque: 'A', serie: 1, peso: '70', reps: '5' }], '', '9')).json;
  assert.deepEqual(r2.records, ['SENTADILLA 70KG']);

  // Día por fecha: la app manda "02/11/2026" y se guarda la fecha ISO de la rutina
  await s.app('guardarEntrenamiento', token, '02/11/2026', [{ ejercicio: 'Peso muerto', bloque: 'A', serie: 1, peso: '100', reps: '3' }], '', '7');
  assert.equal(s.DB.raw.prepare("SELECT dia FROM resultados WHERE ejercicio = 'Peso muerto'").get().dia, '2026-11-01T23:00:00.000Z');

  assert.equal(s.DB.raw.prepare('SELECT COUNT(*) n FROM resultados').get().n, 4);
  assert.equal(s.DB.raw.prepare("SELECT COUNT(*) n FROM sesiones WHERE estado = 'COMPLETADA'").get().n, 3, 'ahora sí se rellena Sesiones');

  const hoy = await s.coach('GET', '/api/hoy');
  const laura = hoy.cola.find((c) => c.cliente === 'LAURA');
  assert.equal(laura.diasSinEntrenar, 0);
  assert.ok(hoy.diarios.some((d) => d.texto === 'Buenas sensaciones'), 'la nota aparece en los diarios');
  const hist = await s.coach('GET', '/api/historial?cliente=LAURA');
  assert.equal(hist.resumen.sesiones, 3);

  const dash = (await s.app('obtenerDatosDashboard', token)).json;
  assert.equal(dash.anillosSemana.length, 7);
  assert.ok(dash.anillosSemana.some((a) => a.activa));
  assert.equal(dash.prs.Sentadilla, 70);
  assert.ok(dash.historial['DÍA 1']);
  assert.equal(dash.bitacora[0].obs, 'Buenas sensaciones');
});

test('mensajes coach ↔ cliente con leídos por los dos lados', async () => {
  const s = await entorno();
  const { token } = await entrar(s);
  await s.coach('POST', '/api/comunicaciones', { atleta: 'LAURA', mensaje: '¿Qué tal la rodilla?' });
  assert.deepEqual((await s.app('obtenerNovedadesPendientes', token)).json, { pendientes: 1, comunicaciones: 1 });
  const hilo = (await s.app('obtenerComunicacionesCliente', token)).json;
  assert.equal(hilo[0].remitente, 'coach');
  await s.app('marcarComunicacionesLeidasCliente', token);
  assert.equal((await s.app('obtenerNovedadesPendientes', token)).json.comunicaciones, 0);

  assert.equal((await s.app('enviarComunicacionCliente', token, 'Mucho mejor')).json.success, true);
  const resumen = await s.coach('GET', '/api/comunicaciones/resumen');
  assert.equal(resumen[0].sinLeer, 1);
  assert.equal(resumen[0].ultimoRemitente, 'cliente');
  await s.coach('POST', '/api/comunicaciones/leidas', { atleta: 'LAURA' });
  assert.equal((await s.coach('GET', '/api/comunicaciones/resumen'))[0].sinLeer, 0);
});

test('feedback, objetivo, tablón y perfil llegan a la app', async () => {
  const s = await entorno();
  const { token } = await entrar(s);
  await s.coach('POST', '/api/feedback', { atleta: 'LAURA', mensaje: '¡Gran semana!', tipo: 'RECONOCIMIENTO' });
  await s.coach('POST', '/api/objetivo', { atleta: 'LAURA', objetivo: 'Sentadilla 80 kg', fechaObjetivo: '2027-01-31' });
  await s.coach('POST', '/api/tablon', { tit: 'Para todos', res: 'Hola', fijado: true });
  await s.coach('POST', '/api/tablon', { tit: 'Solo Pepe', dest: 'PEPE' });
  await s.coach('POST', '/api/clientes/perfil', { nombre: 'LAURA', avatar: '🔥', apodo: 'La Máquina', tema: 'neon' });

  assert.equal((await s.app('obtenerNovedadesPendientes', token)).json.pendientes, 1);
  const fb = (await s.app('obtenerFeedback', token)).json;
  assert.equal(fb[0].tipo, 'RECONOCIMIENTO');
  assert.equal((await s.app('obtenerNovedadesPendientes', token)).json.pendientes, 0, 'al verlo, se marca leído');
  assert.equal((await s.app('obtenerObjetivoActivo', token)).json.objetivo, 'Sentadilla 80 kg');
  assert.deepEqual((await s.app('obtenerPublicaciones', token)).json.map((p) => p.titulo), ['Para todos'], 'no ve lo de otro cliente');
  assert.equal((await s.app('obtenerIdentidadCliente', token)).json.apodo, 'La Máquina');
  assert.equal((await s.app('obtenerTemaVisualCliente', token)).json, 'neon');
});

test('COLUMNA: cuestionario del cliente con alerta → aviso al coach → evaluación', async () => {
  const s = await entorno();
  const laura = (await entrar(s)).token;
  assert.equal((await s.app('guardarCuestionarioColumna', laura, { nombre: 'x' })).status, 403, 'sin día COLUMNA no puede');

  const pepe = (await entrar(s, 'PEPE', 'ABCDEF')).token;
  assert.deepEqual((await s.app('obtenerEstadoColumna', pepe)).json, { asignado: true, enviado: false, fecha: '', alerta: false });
  const r = (await s.app('guardarCuestionarioColumna', pepe, { nombre: 'Pepe Pérez', edad: 40, zonas: ['Lumbar', 'Cervical'], alertas: ['Debilidad nueva o progresiva en una o ambas piernas'] })).json;
  assert.deepEqual(r, { success: true, alerta: true });
  assert.equal((await s.app('obtenerEstadoColumna', pepe)).json.enviado, true);

  const aviso = s.DB.raw.prepare('SELECT mensaje, remitente FROM comunicaciones').get();
  assert.equal(aviso.remitente, 'cliente');
  assert.match(aviso.mensaje, /^He completado el cuestionario inicial COLUMNA\. ⚠ Debilidad/);

  const lista = await s.coach('GET', '/api/columna/clientes');
  assert.equal(lista.clientes[0].nombre, 'PEPE');
  assert.equal(lista.clientes[0].estado, 'PENDIENTE EVALUACIÓN');
  const ficha = await s.coach('GET', '/api/columna/cliente?nombre=PEPE');
  assert.equal(ficha.cuestionario.campos.find((c) => c.l === 'Zonas de molestia').v, 'Lumbar, Cervical');
  assert.equal(ficha.cuestionario.campos.length, 49);

  assert.equal((await s.coach('POST', '/api/columna/evaluacion', { nombre: 'PEPE', datos: {} })).success, false);
  const ev = await s.coach('POST', '/api/columna/evaluacion', { nombre: 'PEPE', datos: { fecha: '2026-11-14', conclusiones: 'Apto fase 1', fase: '1', pruebas: [{ n: 1, bloque: 1, nombre: 'Bird dog', calidad: '4' }] } });
  assert.equal(ev.success, true);
  const tras = await s.coach('GET', '/api/columna/cliente?nombre=PEPE');
  assert.equal(tras.cuestionario.estado, 'EVALUADO');
  assert.equal(tras.evaluaciones[0].pruebas[0].nombre, 'Bird dog');
});

test('la API solo acepta POST a funciones conocidas y desde el mismo origen', async () => {
  const s = await entorno();
  const { default: app } = await import('../src/app/worker.js');
  const otra = new Request('https://app.test/api/app/verificarAcceso', { method: 'POST', headers: { Origin: 'https://malo.test' }, body: '{"args":["LAURA","123456"]}' });
  assert.equal((await app.fetch(otra, s.env)).status, 403);
  assert.equal((await app.fetch(new Request('https://app.test/api/app/verificarAcceso'), s.env)).status, 404);
});
