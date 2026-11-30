// ayuda.js — una D1 falsa sobre node:sqlite (en memoria) con las migraciones aplicadas,
// y atajos para llamar a los dos Workers como lo haría Cloudflare.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../src/app/worker.js';
import { handleApi } from '../src/coach/api.js';
import { cifrarPin } from '../src/comun/pin.js';

const MIGRACIONES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const limpiar = (ps) => ps.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
const plano = (f) => (f ? { ...f } : null);

class Sentencia {
  constructor(raw, sql, params = []) { this.raw = raw; this.sql = sql; this.params = params; }
  bind(...p) { return new Sentencia(this.raw, this.sql, p); }
  async all() { return { results: this.raw.prepare(this.sql).all(...limpiar(this.params)).map(plano) }; }
  async first() { return plano(this.raw.prepare(this.sql).get(...limpiar(this.params))); }
  async run() { const r = this.raw.prepare(this.sql).run(...limpiar(this.params)); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
}

export function crearD1() {
  const raw = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRACIONES).filter((x) => x.endsWith('.sql')).sort()) raw.exec(readFileSync(path.join(MIGRACIONES, f), 'utf8'));
  return {
    raw,
    prepare: (sql) => new Sentencia(raw, sql),
    async batch(lista) {
      raw.exec('BEGIN');
      try {
        const out = [];
        for (const s of lista) out.push(await s.run());
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/** Entorno de prueba con un par de clientes y una rutina. */
export async function entorno() {
  const DB = crearD1();
  const q = (sql, ...p) => DB.raw.prepare(sql).run(...p);
  q("INSERT INTO usuarios (nombre, pin_hash, estado) VALUES ('LAURA', ?, 'ACTIVO')", await cifrarPin('123456'));
  q("INSERT INTO usuarios (nombre, pin_hash, estado) VALUES ('PEPE', ?, 'ACTIVO')", await cifrarPin('ABCDEF'));
  q("INSERT INTO usuarios (nombre, pin_hash, estado) VALUES ('ANTIGUO', ?, 'BAJA')", await cifrarPin('111111'));
  const ej = (atleta, dia, bloque, ejercicio, orden) => q('INSERT INTO entrenamientos (atleta, dia, bloque, ejercicio, series, reps, descanso, notas, video, orden) VALUES (?,?,?,?,?,?,?,?,?,?)',
    atleta, dia, bloque, ejercicio, '3', '10', '90s', '', 'https://youtu.be/abcdefghijk', orden);
  ej('LAURA', 'DÍA 1', 'A', 'Sentadilla', 0);
  ej('LAURA', 'DÍA 1', 'B', 'Press banca', 1);
  ej('LAURA', '2026-11-01T23:00:00.000Z', 'A', 'Peso muerto', 2);
  ej('PEPE', 'COLUMNA', 'A', 'Bird dog', 0);
  const env = { DB };
  return {
    DB,
    env,
    /** Llama a una función de la app de clientes como lo hace su HTML. */
    async app(funcion, ...args) {
      const req = new Request('https://app.test/api/app/' + funcion, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://app.test' }, body: JSON.stringify({ args }) });
      const res = await app.fetch(req, env);
      return { status: res.status, json: await res.json() };
    },
    /** Llama a la API del panel (sin Access: eso se prueba aparte). */
    async coach(metodo, ruta, cuerpo) {
      const url = new URL('https://coach.test' + ruta);
      const req = new Request(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
      const res = await handleApi(req, env, url.pathname, url);
      return res.json();
    },
  };
}
