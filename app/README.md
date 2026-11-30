# EL MÉTODO — FreddySport (sin Google Sheets)

Todo lo de Freddy en un solo repositorio y con **una única base de datos (Cloudflare D1)**:

| Qué | Dónde está el código | PRE |
|---|---|---|
| Web pública | `public/` (la web nueva de Freddy, repo FREDDYSPORTS) | https://freddy-app-pre.freddy-alexander-ferreras.workers.dev/ |
| App de clientes EL MÉTODO | `public/app/` + servidor `src/app/` | https://freddy-app-pre.freddy-alexander-ferreras.workers.dev/app/ |
| Panel del coach (Command Center) | `public-coach/` + API `src/coach/` | https://freddy-coach-pre.freddy-alexander-ferreras.workers.dev/ (con Cloudflare Access) |
| Base de datos | `migrations/` (esquema) | D1 `freddy-db-pre` |

La base de partida es lo que Freddy tenía en producción: su app de Apps Script, su Worker `coach-worker` y su Sheet "3.0". Las pantallas y los cálculos son los suyos; lo que cambia es que **nada lee ni escribe ya la Sheet**. Detalle en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Comandos

Requisito: Node.js 22.13 o superior.

```bash
npm install
npm test
```

| Comando | Qué hace |
|---|---|
| `npm test` | Tests de la app de clientes y del panel contra una D1 de prueba en memoria |
| `npm run migrar -- "C:\ruta\3.0.xlsx" datos.sql` | Genera `datos.sql` con todos los datos actuales (Sheet exportada a .xlsx + coach-db) |
| `npm run pre:cargar` | Carga `datos.sql` en `freddy-db-pre` (borra lo que haya) |
| `npm run pre:migrar` | Aplica `migrations/` a `freddy-db-pre` |
| `npm run pre:desplegar` | Publica los dos Workers de PRE a mano |

⚠️ El `.xlsx` y `datos.sql` llevan datos personales (y de salud, COLUMNA): están en `.gitignore` y **nunca se suben a GitHub**.

## Publicación automática (PRE)

Cada push a la rama `pre` de este repositorio (FREDDYSPORTS) lo publica Cloudflare con **Workers Builds**. Hay **dos conexiones a Git, una por Worker**, porque cada build fuerza el nombre del Worker al que está conectado y no puede publicar otro distinto:

| Worker | Root directory | Build command | Deploy command |
|---|---|---|---|
| `freddy-app-pre` | `/app` | `npm ci` | `npx wrangler d1 migrations apply freddy-db-pre --remote && npx wrangler deploy` |
| `freddy-coach-pre` | `/app` | `npm ci` | `npx wrangler deploy -c wrangler.coach.jsonc` |

Las migraciones solo las aplica el build de la app. **No uses `npm run pre:desplegar` en un build**: publicaría el panel encima de la app.

## Configuración en Cloudflare (no va en el código)

- **Panel (`freddy-coach-pre`)**: protegido con Cloudflare Access (pestaña Access del Worker, "All traffic"). Su `CF_ACCESS_AUD` está en `wrangler.coach.jsonc`.
- **App (`freddy-app-pre`)**: no necesita secretos. Los clientes entran con su nombre y su PIN de siempre.
