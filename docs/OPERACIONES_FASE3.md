# Operaciones y Checklist E2E — Fase 3

Guía operativa mínima para operar *Wishlist En Pareja* en Supabase Free y preparar el salto a un plan gestionado sin pausa.

## 1. Respaldos automáticos con `pg_dump` (retención 7 diarios / 4 semanales)

El plan gratuito de Supabase no incluye respaldos automáticos. Usa los scripts incluidos en `scripts/` pasando `SUPABASE_DB_URL` solo por variable de entorno (nunca la subas a git):

- **Windows (PowerShell):**
  ```powershell
  $env:SUPABASE_DB_URL = "postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres"
  .\scripts\backup-supabase.ps1
  ```
- **Linux / macOS / CI:**
  ```bash
  SUPABASE_DB_URL="postgresql://..." ./scripts/backup-supabase.sh
  ```

Ambos scripts:
1. Generan `backups/daily/wishlist-<fecha>.dump` usando `pg_dump --format=custom --no-owner --no-privileges`.
2. Verifican la tabla de contenidos del respaldo con `pg_restore --list`.
3. Guardan copia en `backups/weekly/` cada domingo.
4. Eliminan automáticamente los respaldos antiguos dejando **7 diarios** y **4 semanales**.

> Prueba periódicamente una restauración real en un entorno vacío con:
> `pg_restore --clean --if-exists --no-owner --dbname="$TARGET_DB_URL" backups/daily/wishlist-<fecha>.dump`

La carpeta `backups/` está excluida en `.gitignore`.

## 2. Mitigación de pausa por inactividad (Supabase Free)

Supabase Free pausa el proyecto tras ~1 semana de inactividad.

- **Endpoint de salud:** `GET /api/health`
  - Responde `status`, `uptime_s`, `supabase_configured`, `db_ping` (`ok`, `unconfigured`, `degraded` o `error`) y `latency` (`count`, `p50_ms`, `p95_ms`).
  - Cuando Supabase está configurado, hace un ping ligero a `${SUPABASE_URL}/auth/v1/health` (timeout 2.5s) sin exponer secretos.
- **Rutina preventiva:** programa un ping externo cada 3–5 días (por ejemplo cron, UptimeRobot o GitHub Actions) apuntando a `https://<tu-dominio>/api/health`.
- **Migración a plan Pro (cuando pase a uso continuo):**
  1. Actualiza el proyecto a Supabase Pro (o Postgres gestionado equivalente) para eliminar pausas y habilitar respaldos automáticos diarios / PITR.
  2. Mantén `scripts/backup-supabase.*` como respaldo portátil externo (`pg_dump` estándar evita *vendor lock-in*).
  3. Verifica `NODE_ENV=production` para activar cookies `Secure` y ocultar detalles de error.

## 3. Caché, seguridad y observabilidad

- **`Cache-Control` diferenciado:**
  - Estáticos (`/css/*`, `/js/*`): `public, max-age=3600` + `ETag`.
  - Rutas dinámicas y `/api/*` (incluyendo vistas con sorpresas ocultas): `private, no-store, max-age=0` + `Pragma: no-cache`.
- **Trazabilidad:** cada request incluye `X-Request-Id` y un log JSON estructurado con redacción automática de `authorization`, `cookie`, `password`, `token`, `apikey`, `Bearer ...` y credenciales en URLs.
- **Rate limits:**
  - `/api/health`: 30 req / 1 min
  - `/api/auth`: 25 req / 15 min (contra fuerza bruta)
  - `/api/metadata/extract` y `/api/links/:id/refresh`: 20 req / 15 min
  - `/api/*`: 150 req / 15 min
- **SSRF endurecido:** `services/metadataExtractor.js` valida DNS y fija la IP pública resuelta en el `lookup` de `http`/`https.request` (con `servername` SNI en TLS) en cada redirección manual.

## 4. Checklist mínimo de pruebas E2E

Ejecutar verificación automatizada offline:
```bash
npm run test:e2e
```

Checklist completo (offline + instancia real Supabase):
- [ ] **Auth:** registro, login, cookies `HttpOnly`, rechazo `401` en `/api/*` y `302 /login` en vistas privadas sin sesión.
- [ ] **Inicio (límite 3 wishlists):** con el seed (`ana@couplewish.test`), comprobar 1 propia (`Mi Wishlist`) + 2 compartidas visibles (`Clóset de Luis`, `Aniversario`) y `Viaje a Oaxaca` oculta (`is_hidden_from_home = true`).
- [ ] **Invitación única:** `OWNER` genera `/invite/<token>` (`create_wishlist_invite`), pareja lo acepta (`accept_wishlist_invite`) y un segundo intento falla por uso único (`FOR UPDATE`).
- [ ] **Lote de 3 concurrente:** `propose_style_batch` rechaza ≠ 3 ítems; `review_style_batch` con dos llamadas simultáneas solo permite 1 `SELECTED`/`PURCHASED` y marca las otras 2 como `FEEDBACK_REJECTED`.
- [ ] **Sorpresa RLS:** Luis comenta con `is_surprise_hidden = true` en `Mi Wishlist`; Ana (`owner_user_id`) no ve el comentario, Luis sí.
- [ ] **OG/JSON-LD y SSRF:** bloqueo de `127.0.0.1`, `169.254.169.254`, IPv6 privada, `file://`, redirecciones privadas y fijación de IP/SNI ante DNS rebinding; fallback manual preservando último snapshot válido.
- [ ] **Observabilidad y salud:** `GET /api/health` responde `200` sin secretos, incluye `latency.p95_ms`, `X-Request-Id` y `Cache-Control` correcto por tipo de ruta.
