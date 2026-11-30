# Arquitectura

## Antes y ahora

**Antes:**

```mermaid
flowchart LR
  C[App clientes<br/>Apps Script] <--> S[(Google Sheet 3.0)]
  P[Panel coach<br/>coach-worker] -- escribe primero --> B[Puente<br/>Apps Script]
  B <--> S
  S -- copia cada 15 min --> D[(D1 coach-db)]
  P --> D
```

**Ahora:**

```mermaid
flowchart LR
  W[Web pública] --- A
  C[App clientes<br/>public/app] -- POST /api/app/* --> A[Worker freddy-app]
  P[Panel coach<br/>public-coach] -- /api/* --> K[Worker freddy-coach<br/>Cloudflare Access]
  A --> D[(D1: única base de datos)]
  K --> D
  K -- service binding --> F[freddyfeed]
```

- **Una sola fuente de verdad (D1).** Desaparecen:
  - el puente de Apps Script;
  - la sincronización cada 15 minutos;
  - las escrituras dobles en la Sheet y en D1.
- **Dos Workers con la misma base de datos**, igual que tenía Freddy:
  - el de la web y la app de clientes, que es público;
  - el del panel, protegido por Cloudflare Access.

## Código

```
src/
├── comun/        compartido por los dos Workers
│   ├── util.js       respuestas JSON, fechas, SHA-256…
│   ├── pin.js        PIN de clientes ("salt$sha256", mismo formato que el Apps Script)
│   ├── columna.js    COLUMNA: cuestionario del cliente y evaluación del coach
│   └── feed.js       feed de redes (Worker freddyfeed)
├── app/
│   ├── worker.js     sirve public/ y /api/app/*
│   └── api.js        las 17 funciones que la app llamaba con google.script.run
└── coach/
    ├── worker.js     Access + sirve public-coach/ y /api/*
    ├── access.js     verificación del JWT de Cloudflare Access
    ├── api.js        API del panel (mismas rutas que coach-worker)
    └── logica.js     cálculos de Hoy, Inteligencia e Historial (copiados tal cual de Freddy)
public/            web de Freddy + app de clientes (public/app/index.html)
public-coach/      panel de Freddy (antes era un string dentro de coach-worker)
migrations/        esquema de D1
scripts/migrar.mjs migración de datos Sheet + coach-db → D1
test/              tests con una D1 en memoria (node:sqlite)
```

### Cómo se portó la app de clientes

El HTML de la app es el mismo que servía Apps Script. Solo se le añadió al principio un pequeño **puente**:
- crea un objeto `google.script.run` que, en lugar de llamar a Apps Script, hace un `POST /api/app/<función>` al Worker;
- envía los mismos argumentos que antes y recibe la misma respuesta.

El resto del código de la app no cambia.

## Datos (D1)

Las tablas de `coach-db` siguen como estaban, con los mismos nombres y columnas. Además hay estas:

| Tabla | Antes |
|---|---|
| `comunicaciones` | hoja *Comunicaciones* (hilo coach ↔ cliente, con leído por cada lado) |
| `columna_cuestionarios`, `columna_evaluaciones` | hojas *COLUMNA · …* (⚠ datos de salud) |
| `cuestionarios_inicio` | hoja *TU PUNTO DE PARTIDA* (respuestas del Google Form) |
| `logs_acceso` | hoja *Logs* |
| `sesiones_cliente`, `intentos_login` | no existían: sesiones de la app y límite de 5 intentos de PIN cada 15 min |

Como en la Sheet, los clientes se identifican por su **nombre** (columna `atleta`). Las comparaciones no distinguen mayúsculas.

## Cambios respecto a lo de Freddy

- **PIN cifrados.** En la Sheet, 51 PIN estaban en texto plano. En D1 se guardan cifrados con su mismo formato y nadie tiene que cambiar el suyo.
- **Sesiones de la app.** El token se guarda como hash y caduca a los 90 días. Se cierran al resetear el PIN o al dar de baja al cliente.
- **Se rellena `sesiones`** cada vez que el cliente registra un entrenamiento. Así "Hoy" e "Inteligencia" usan sesiones reales en vez de deducirlas.
- **Rutinas.** Guardar, duplicar o borrar un día se hace en una sola transacción.
- **Cloudflare Access obligatorio.** `CF_ACCESS_AUD` es obligatoria y se quitó la puerta trasera `X-Admin-Secret`.
- **Migración más completa.** Se recuperan 19 resultados que la sincronización de `coach-db` había perdido, y un ejercicio de la biblioteca (la primera fila de esa hoja, que no tiene cabecera).

## Pendiente

- **"TU PUNTO DE PARTIDA"** sigue siendo un Google Form: sus datos se han migrado, pero las respuestas nuevas seguirán llegando a la Sheet.
- **Las 4 plataformas de clubes** (Rugby, Kárate, Voleibol Astillero y CB Némesis) siguen en Apps Script.
- **PRO:** dominios propios (`freddysport.com`, `coach.freddysport.com`), D1 de producción y repo en la cuenta de Freddy.
