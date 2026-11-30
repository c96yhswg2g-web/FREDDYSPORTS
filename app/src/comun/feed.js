// feed.js — publicaciones de redes (Instagram, YouTube, Facebook) que prepara el Worker freddyfeed.
// Desde otro Worker de la misma cuenta, una petición a *.workers.dev queda bloqueada:
// por eso se usa el service binding FEED. Sin él (tests), se pide por URL.

const FEED_URL = 'https://freddyfeed.freddy-alexander-ferreras.workers.dev/feed.json';

export async function getFeedSocial(env) {
  try {
    const url = env.FEED_URL || FEED_URL;
    const res = env.FEED ? await env.FEED.fetch(url) : await fetch(url, { cf: { cacheTtl: 900, cacheEverything: true } });
    if (!res.ok) return { posts: [], updatedAt: null };
    return await res.json();
  } catch (e) {
    return { posts: [], updatedAt: null };
  }
}
