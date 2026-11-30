// util.js — utilidades compartidas por los dos Workers (panel del coach y app de clientes).

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const CABECERAS_SEGURIDAD = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CABECERAS_SEGURIDAD, ...extra },
  });
}

export async function readJSON(request) {
  try {
    return await request.json();
  } catch (e) {
    return {};
  }
}

/** Para comparar nombres: sin espacios en los bordes, minúsculas y sin acentos. */
export function nrm(s) {
  return (s || '').toString().trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function str(v) {
  return v === null || v === undefined ? '' : String(v);
}

export function num(v) {
  const n = parseFloat(v);
  return isNaN(n) ? null : n;
}

export const ahoraISO = () => new Date().toISOString();

export function extraerYoutubeId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/))([a-zA-Z0-9_-]{6,})/);
  return m ? m[1] : null;
}

export function thumbnailDeEjercicio(videoUrl) {
  const yid = extraerYoutubeId(videoUrl);
  return yid ? `https://img.youtube.com/vi/${yid}/hqdefault.jpg` : null;
}

/** El día de rutina a veces es una fecha ISO ("2026-11-01T23:00:00.000Z"): se muestra legible. */
export function diaLegible(d) {
  const s = (d === null || d === undefined) ? '' : String(d);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return s;
  const f = new Date(s);
  return isNaN(f) ? s : f.toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid', weekday: 'short', day: 'numeric', month: 'short' });
}

/** Fecha corta en hora de España (dd/mm/aaaa hh:mm), para mostrar en la app. */
export function fechaHoraEs(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return str(iso);
  return d.toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fechaEs(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return str(iso);
  return d.toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** 'YYYY-MM-DD' del día natural en España. */
export function diaLocal(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** SHA-256 en hexadecimal (Web Crypto: funciona igual en Workers y en Node). */
export async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Ejecuta sentencias en lotes (D1 limita el tamaño de cada batch). */
export async function enLotes(db, stmts, tam = 40) {
  for (let i = 0; i < stmts.length; i += tam) await db.batch(stmts.slice(i, i + tam));
}
