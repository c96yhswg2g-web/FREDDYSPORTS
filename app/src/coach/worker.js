// Worker del PANEL DEL COACH (en PRO: coach.freddysport.com · en PRE: freddy-coach-pre.*.workers.dev).
// Todo pasa por Cloudflare Access: el panel (public-coach/) y su API (/api/*, en api.js).

import { HttpError, json, CABECERAS_SEGURIDAD } from '../comun/util.js';
import { requireAccess } from './access.js';
import { handleApi } from './api.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      await requireAccess(request, env);
      if (path.startsWith('/api/')) return await handleApi(request, env, path, url);
      const res = await env.ASSETS.fetch(request);
      const r = new Response(res.body, res);
      Object.entries(CABECERAS_SEGURIDAD).forEach(([k, v]) => r.headers.set(k, v));
      return r;
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      const mensaje = status === 500 ? 'Error interno' : e.message;
      if (path.startsWith('/api/')) return json({ success: false, error: mensaje }, status);
      return new Response('Acceso no autorizado: ' + mensaje, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  },
};
