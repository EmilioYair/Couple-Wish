# Couple Wish

Aplicación web para gestionar **wishlists en pareja** con modelo relacional N:M, curaduría en lotes de 3 prendas, imágenes reales (autocompletado OG/JSON-LD + subida a Supabase Storage) y **modo sorpresa real protegido con Row Level Security (RLS)** en PostgreSQL.

## Características principales

- **Inicio limpio (límite N:M):** 1 wishlist propia destacada + hasta 2 compartidas visibles (con control para mostrar/ocultar listas adicionales).
- **Invitaciones seguras por enlace:** generación de tokens de un solo uso (con hash SHA-256 en BD y expiración), aceptación en `/invite/:token` (conservando la redirección tras login/registro) y revocación desde la UI por el `OWNER`.
- **Vistas cuadrícula y lista + filtros:** alternancia `grid` / `list`, chips por `label`, imágenes `object-cover` con `loading="lazy"` y fallback limpio al ícono placeholder.
- **Curaduría en lotes de 3 ítems:** RPC transaccional que exige exactamente 3 opciones (`PROPOSED_BATCH`) y usa bloqueo `SELECT ... FOR UPDATE` + índice único parcial para elegir solo 1 sin compras duplicadas concurrentes.
- **CRUD completo de ítems y enlaces:** crear, editar nombre/label/foto (URL o subida a Storage), eliminar ítem con modal de confirmación, y agregar/editar/refrescar/eliminar enlaces de compra.
- **Estados humanos + modo sorpresa real:** etiquetas en español (*Por ver*, *En revisión*, *Reservado*, *Comprado*, *Descartado*), comentarios con `is_surprise_hidden` y estado secreto de regalo (`item_surprise_state`) invisible para el dueño de la wishlist incluso vía API JSON.
- **Diseño editorial 70 / 20 / 10:** morado tenue (`#e8def6`), verde botánico/menta (`#1d664a` / `#d1ebde`) y acentos naranjas (`#f26b1d`).

## Stack

- **Backend:** Node.js >= 20, Express 4, EJS (arquitectura MVC)
- **Estilos:** Tailwind CSS + tokens CSS centralizados en `public/css/style.css`
- **Base de datos, Auth y Storage:** Supabase (PostgreSQL + RLS + Supabase Storage)
- **Pruebas y operación:** suite E2E offline (`npm run test:e2e`) y scripts de respaldo `pg_dump` (`scripts/backup-supabase.*`)

## Arquitectura de seguridad

- **RLS estricta por JWT:** la app nunca usa `service_role`; cada request autenticado crea un cliente Supabase con el token del usuario (`HttpOnly`, `SameSite=Lax`, `Secure` en producción).
- **Modo sorpresa en base de datos:** tanto `item_comments` (`is_surprise_hidden`) como `item_surprise_state` (`RESERVED`/`PURCHASED`) se filtran mediante políticas RLS en PostgreSQL para que el `owner_user_id` no vea reservas ni notas ocultas.
- **Storage público sin listado abierto:** el bucket `wishlist-images` (JPEG/PNG/WebP, máx. 3 MB) sirve imágenes por ruta UUID pública no adivinable; las políticas de `storage.objects` restringen `SELECT`/`INSERT`/`UPDATE`/`DELETE` solo a miembros autorizados (`OWNER`/`EDITOR`) para evitar enumeración abierta del bucket.
- **Subida validada por bytes mágicos:** `services/imageUpload.js` verifica los *magic bytes* reales del archivo además del `Content-Type` y el límite de 3 MB (`express.raw`).
- **Mitigación SSRF / DNS rebinding:** `services/metadataExtractor.js` usa `http`/`https.request` nativo con IP pública fijada en `lookup`, SNI en TLS, límite de 512 KB, timeout de 4 s y redirecciones manuales revalidadas (máx. 3 saltos).
- **Observabilidad sin secretos:** `X-Request-Id`, logs JSON estructurados con redacción automática (`Authorization`, cookies, tokens, contraseñas), rate limits diferenciados, `Cache-Control: private, no-store` en rutas dinámicas y `public, max-age=3600` + `ETag` en estáticos.

## Instalación y uso local

1. Instala dependencias:
   ```bash
   npm install
   ```
2. Copia `.env.example` a `.env` y completa tus credenciales de Supabase (`SUPABASE_URL`, `SUPABASE_ANON_KEY`).
3. Ejecuta las migraciones en el **SQL Editor** de Supabase (en orden):
   1. `supabase/migrations/20261222000000_init_wishlist_schema.sql`
   2. `supabase/migrations/20261222010000_phase2_invites_and_batches.sql`
   3. `supabase/migrations/20261222020000_phase4_item_images.sql`
   4. `supabase/migrations/20261229000000_phase5_surprise_state_and_storage.sql`
   5. *(Opcional dev)* `supabase/seed.sql` (cuentas demo `ana@couplewish.test` y `luis@couplewish.test`, clave `Password123!`).
4. Arranca la app:
   ```bash
   npm run dev   # desarrollo con nodemon
   npm start     # producción
   ```

## Pruebas y operación

```bash
npm run test:e2e
```

- **Respaldo Supabase (`pg_dump --format=custom` + `pg_restore --list`):**
  - Windows: `.\scripts\backup-supabase.ps1` (requiere `SUPABASE_DB_URL` en el entorno)
  - Linux/macOS/CI: `./scripts/backup-supabase.sh`
- **Health check:** `GET /api/health` (devuelve estado, `db_ping` y latencia `p50`/`p95` sin exponer credenciales).
- Más detalles operativos en [docs/OPERACIONES_FASE3.md](docs/OPERACIONES_FASE3.md).

## Guía corta de despliegue (Render / Railway / Fly.io)

1. Conecta el repositorio con **Start Command:** `npm start` y **Node >= 20**.
2. Configura las variables de entorno (sin subir `.env` al repo):
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `APP_URL=https://tu-dominio.com`
   - `ALLOWED_ORIGIN=https://tu-dominio.com`
   - `SUPABASE_URL=...`
   - `SUPABASE_ANON_KEY=...`
3. Verifica `GET https://tu-dominio.com/api/health` (`status: "ok"`, `db_ping: "ok"`).
4. En Supabase Free, programa un ping preventivo a `/api/health` cada 3–5 días (o migra a Pro para evitar pausas y habilitar respaldos automáticos diarios).
