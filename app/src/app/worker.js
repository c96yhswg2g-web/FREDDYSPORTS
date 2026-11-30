// Worker de la WEB y la APP DE CLIENTES (en PRO: freddysport.com · en PRE: freddy-app-pre.*.workers.dev).
//   /           → web pública de Freddy (public/)
//   /app/       → app de clientes EL MÉTODO (public/app/)
//   /api/app/*  → servidor de la app (api.js)

import { HttpError, json, readJSON, CABECERAS_SEGURIDAD } from '../comun/util.js';
import { llamar, limpiar } from './api.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/api\/app\/([A-Za-z]+)$/);
    if (url.pathname.startsWith('/api/')) {
      if (!m || request.method !== 'POST') return json({ success: false, error: 'No encontrado' }, 404);
      // Solo desde la propia app (evita que otra web use la sesión del cliente)
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ success: false, error: 'Origen no permitido' }, 403);
      try {
        const { args } = await readJSON(request);
        const ctx = { ip: request.headers.get('CF-Connecting-IP') || 'local' };
        return json(await llamar(env.DB, ctx, m[1], args));
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 500;
        if (status === 500) console.error(e);
        return json({ success: false, error: status === 500 ? 'Error interno' : e.message }, status);
      }
    }
    const res = await env.ASSETS.fetch(request);
    const r = new Response(res.body, res);
    Object.entries(CABECERAS_SEGURIDAD).forEach(([k, v]) => r.headers.set(k, v));
    return r;
  },

  async scheduled(_evento, env) {
    await limpiar(env.DB);
  },
};
