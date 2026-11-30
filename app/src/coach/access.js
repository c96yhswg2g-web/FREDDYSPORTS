// access.js — segunda capa de seguridad del panel: comprueba el token de Cloudflare Access.
//
// Cloudflare Access ya bloquea en el borde a quien no esté autorizado. Aquí se vuelve a
// verificar el JWT que Access añade a cada petición (firma RS256, caducidad, emisor y audiencia).
// Basado en el de Freddy, con dos cambios: CF_ACCESS_AUD es obligatoria (si falta, no se
// entra) y ya no existe la puerta trasera X-Admin-Secret (era para el puente con la Sheet).

import { HttpError } from '../comun/util.js';

let jwksCache = { equipo: null, keys: null, fetchedAt: 0 };

async function getJWKS(env) {
  const now = Date.now();
  if (jwksCache.keys && jwksCache.equipo === env.CF_TEAM_DOMAIN && now - jwksCache.fetchedAt < 3600000) return jwksCache.keys;
  const res = await fetch(`https://${env.CF_TEAM_DOMAIN}.cloudflareaccess.com/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('No se pudo obtener las claves públicas de Cloudflare Access.');
  const data = await res.json();
  jwksCache = { equipo: env.CF_TEAM_DOMAIN, keys: data.keys || [], fetchedAt: now };
  return jwksCache.keys;
}

function b64urlToUint8(input) {
  let s = input.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const b64urlToJSON = (input) => JSON.parse(new TextDecoder().decode(b64urlToUint8(input)));

export async function verifyAccessJWT(token, env) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Token con formato inválido.');
  const [headerB64, payloadB64, sigB64] = parts;
  const header = b64urlToJSON(headerB64);
  const payload = b64urlToJSON(payloadB64);

  const jwk = (await getJWKS(env)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Clave de verificación desconocida (kid no encontrado).');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToUint8(sigB64), new TextEncoder().encode(headerB64 + '.' + payloadB64));
  if (!valid) throw new Error('Firma del token inválida.');

  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) throw new Error('Token caducado.');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.CF_ACCESS_AUD)) throw new Error('Audiencia del token no coincide.');
  if (payload.iss !== `https://${env.CF_TEAM_DOMAIN}.cloudflareaccess.com`) throw new Error('Emisor del token no coincide.');
  return payload;
}

export async function requireAccess(request, env) {
  if (!env.CF_TEAM_DOMAIN || !env.CF_ACCESS_AUD) {
    throw new HttpError(503, 'Falta configurar Cloudflare Access en este Worker (CF_TEAM_DOMAIN y CF_ACCESS_AUD).');
  }
  let token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) {
    const m = (request.headers.get('Cookie') || '').match(/CF_Authorization=([^;]+)/);
    if (m) token = m[1];
  }
  if (!token) throw new HttpError(401, 'No autenticado.');
  try {
    const payload = await verifyAccessJWT(token, env);
    return { email: payload.email };
  } catch (e) {
    throw new HttpError(403, 'Acceso denegado: ' + e.message);
  }
}
