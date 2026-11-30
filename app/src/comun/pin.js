// pin.js — PIN de los clientes.
//
// Mismo formato que usaba el Apps Script de Freddy: "salt$hash", con
// hash = SHA-256("EM7$" + salt + ":" + pin). Así los PIN creados desde el panel
// antiguo siguen valiendo. Los que estaban en la Sheet en texto plano se cifran
// con este mismo formato al migrar (scripts/migrar.mjs), sin cambiar el PIN.

import { sha256Hex } from './util.js';

const PREFIJO = 'EM7$';

export const hashPin = (pin, salt) => sha256Hex(PREFIJO + salt + ':' + String(pin).trim());

export function generarSalt() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}

/** PIN de 6 cifras (como generarPinLegible_ de Freddy, pero con aleatorio criptográfico). */
export function generarPin() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 900000;
  return String(100000 + n);
}

export async function cifrarPin(pin) {
  const salt = generarSalt();
  return salt + '$' + (await hashPin(pin, salt));
}

/** Comprueba un PIN contra lo guardado. Los PIN antiguos con letras se aceptan sin distinguir mayúsculas. */
export async function verificarPin(guardado, pin) {
  guardado = String(guardado || '');
  pin = String(pin || '').trim();
  if (!guardado || !pin) return false;
  const i = guardado.indexOf('$');
  if (i < 1) return false;
  const salt = guardado.slice(0, i);
  const hash = guardado.slice(i + 1);
  if ((await hashPin(pin, salt)) === hash) return true;
  return pin !== pin.toUpperCase() && (await hashPin(pin.toUpperCase(), salt)) === hash;
}
