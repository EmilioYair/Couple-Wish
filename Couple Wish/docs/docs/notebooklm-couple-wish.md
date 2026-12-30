# Investigación técnica y de producto: *Wishlist En Pareja*

La investigación se apoya estrictamente en las dos fuentes del cuaderno (*Referencia de investigación: Bases de datos relacionales gratuitas (2026)* y *Wishlist En Pareja — Boceto y especificación inicial*) y en la verificación externa de cuotas vigentes del plan gratuito de Supabase (diciembre de 2026). Todo lo que no aparece en el cuaderno —incluidos esquemas DDL, máquinas de estados, wireframes, scraping y métricas— se marca explícitamente como **supuesto / diseño propuesto** o **hueco en las fuentes**.

---

## 1. Selección de base de datos gratuita (comparativa)

En el cuaderno se identifican como candidatos relacionales **Supabase (PostgreSQL)**, **Neon (PostgreSQL serverless)** y **SQLite / LibSQL (embebido)**, junto con el criterio de evitar opciones gratuitas con expiración corta o borrado automático sin respaldo. Para **Supabase**, los datos verificados en diciembre de 2026 indican 500 MB de base de datos, 1 GB de almacenamiento de archivos, 50,000 MAUs, pausado tras 1 semana de inactividad (restaurable hasta 1 año tras la pausa según reporte de diciembre de 2026) y ausencia de respaldos automáticos en el plan gratuito. Para **Neon**, **SQLite / LibSQL** y los *cold starts* exactos en 2026, el cuaderno no fija cifras ni se cuenta con confirmación verificada en esta sesión —se marcan como **hueco por verificar**.

| Criterio | Supabase (Postgres) | Neon (Postgres serverless) | SQLite / LibSQL (embebido) | Evitar (sin respaldo / expiración corta) |
| --- | --- | --- | --- | --- |
| **Soporte N:M y SQL** | Sí (PostgreSQL estándar)

 | Sí (PostgreSQL estándar)

 | Sí, con matices de concurrencia multiusuario en nube

 | Variable / no recomendado

 |
| **Almacenamiento / cómputo** | 500 MB BD, 1 GB storage, 5 GB egress (+5 GB cached), 50k MAU | *Hueco por verificar* (sujeto a límites del plan)

 | *Hueco por verificar* (local/edge)

 | No apto

 |
| **Pausas / *cold starts*** | Pausa tras 1 semana de inactividad

 | Escalado a cero (*cold start* por verificar)

 | No aplica en local; depende de capa edge | Alto riesgo operativo

 |
| **Auth / storage incluidos** | Sí (auth y storage incluidos)

 | *Hueco en fuentes* (no incluido como suite base)

 | *Hueco en fuentes* | No

 |
| **Respaldos y portabilidad** | `pg_dump` / SQL estándar; sin backups automáticos en Free

 | SQL estándar / *branching* para migraciones

 | Archivo/exportación; menor ajuste multiusuario directo

 | Sin respaldo confiable

 |
| **Expiración / borrado** | Pausa restaurable hasta 1 año (verificar política)

 | *Hueco por verificar* | *Hueco por verificar* | Alta (descartar)

 |

* **Recomendación para MVP:** **Supabase (PostgreSQL)** por reunir base relacional N:M, *auth* y *storage* en un solo paquete gratuito, complementado con exportaciones periódicas mediante `pg_dump` para compensar la falta de respaldos automáticos.


* **Recomendación para crecimiento:** Migrar a un plan de pago con respaldos automáticos y sin pausa por inactividad (por ejemplo, Supabase Pro u otro Postgres gestionado equivalente) cuando el uso pase de pruebas a continuidad real, manteniendo SQL estándar para evitar *vendor lock-in*.



---

## 2. Modelo de datos relacional (N:M)

El cuaderno solo establece la cardinalidad N:M entre usuarios y *wishlists*, la existencia de ítems, comentarios y estados de selección, y el límite de hasta 3 *wishlists* en el inicio (1 propia + hasta 2 compartidas). Todo el diseño físico siguiente es **supuesto / diseño propuesto**.

* **Tablas y llaves (propuesta):**
* `users` (`id` PK, `email` UNIQUE, `display_name`, `created_at`)
* `wishlists` (`id` PK, `owner_user_id` FK -> `users.id`, `title`, `created_at`)
* `wishlist_members` (`wishlist_id` FK -> `wishlists.id`, `user_id` FK -> `users.id`, `role` ENUM, `is_hidden_from_home` BOOL, PK compuesta `(wishlist_id, user_id)`) — tabla pivote N:M
* `items` (`id` PK, `wishlist_id` FK -> `wishlists.id`, `proposed_by_user_id` FK -> `users.id`, `label`, `title`, `status`, `batch_id`, `created_at`)
* `item_purchase_links` (`id` PK, `item_id` FK -> `items.id`, `url`, `price_amount`, `currency`, `stock_status`, `checked_at`)
* `item_comments` (`id` PK, `item_id` FK -> `items.id`, `author_user_id` FK -> `users.id`, `body`, `is_surprise_hidden` BOOL, `created_at`)


* **Roles y permisos (propuesta):**
* `OWNER`: lectura, propuesta, selección/compra, comentarios y gestión de miembros.
dsorpresa.
* `VIEWER`: lectura y comentarios básicos.


* **Índices clave (propuesta):** `(user_id, wishlist_id)` en `wishlist_members` para resolver el inicio; `(wishlist_id, status, created_at)` en `items` para curaduría; `(item_id, created_at)` en `item_comments`.

---

## 3. Flujo de curaduría y feedback

Las fuentes respaldan el caso base: el usuario X agrega 3 prendas a la *wishlist* de Y para probar estilo, y Y revisa, decide comprar solo 1 y deja *feedback*. El ciclo de estados, lotes y notificaciones son **supuestos / diseño propuesto**.

* **Estados del ciclo de vida:** `PROPOSED_BATCH` (lote de 3) -> `IN_REVIEW` -> `SELECTED` / `PURCHASED` (1 elegida) o `FEEDBACK_REJECTED` (descartadas con nota).
* **Reglas de validación:** validar tamaño exacto de lote (3 ítems cuando se marque como prueba de estilo), unicidad de compra concurrente (evitar compras duplicadas en pareja) y transición de estado solo por roles autorizados.
* **Notificaciones sin arruinar sorpresas:** diferir alertas de `SELECTED`/`PURCHASED` hacia el destinatario cuando el ítem sea regalo sorpresa; ocultar comentarios internos de compra hasta que se entregue o se desactive el modo sorpresa.

---

## 4. Arquitectura de UI/UX y navegación

Los bocetos del cuaderno confirman: pantalla inicial con hasta 3 *wishlists* (1 propia + 2 compartidas), vista en cuadrícula (4 recuadros con encabezado *Wishlist*, *Label* e ícono circular), vista en lista (5 filas tipo "Playera H&M" con ícono de playera) y vista de detalle (recuadro con prenda, enlaces de compra y comentarios). Los estados operativos y la accesibilidad son **supuestos / diseño propuesto**.

* **(a) Inicio:** `HomeWishlistGrid` con 1 tarjeta propia destacada y hasta 2 tarjetas compartidas; si hay más compartidas, *hueco de UX* por resolver (selector/archivo o regla de truncado).
* **(b) Alternancia cuadrícula / lista + `Label`:** `ViewModeToggle` (`grid` | `list`), `LabelFilterChips` y `ItemCard` / `ItemRow` con ícono circular o de prenda.
* **(c) Detalle:** `ItemPreviewPane`, `PurchaseLinksList` y `CommentsThread` con indicador de visibilidad/sorpresa.
* **Estados y accesibilidad:** *empty state* con CTA para proponer o invitar pareja; *skeletons* en carga y *fallback* si falla la imagen; roles ARIA, contraste suficiente, foco visible y etiquetas en controles de alternancia.

---

## 5. Enlaces de compra y metadatos

Las fuentes no especifican extracción de metadatos, *scraping* ni políticas de tiendas (**hueco en las fuentes**); los mecanismos siguientes son **supuestos / diseño propuesto**.

* **Extracción y *fallbacks*:** consultar OpenGraph/JSON-LD en *backend* o *edge function* con *timeout* corto; si falla, permitir captura manual de título, imagen y precio.
* **Enlaces rotos y stock:** guardar *snapshot* del último precio/imagen válido, mostrar aviso de enlace no disponible o sin stock y ofrecer acción de reintento o reemplazo.
* **Consideraciones legales y técnicas:** respetar `robots.txt`/términos de uso, mitigar SSRF al resolver URLs de usuarios, aplicar *rate limiting* y cachear metadatos para no saturar comercios.

---

## 6. Seguridad, privacidad y escalabilidad

El cuaderno menciona reglas de acceso por fila/permisos para sorpresas y el paso de MVP a uso continuo, pero no define autenticación, moderación, caché ni KPIs (**hueco en las fuentes**).

* **Autenticación y autorización:** sesión/JWT con *auth* gestionado y políticas RLS en Postgres verificando pertenencia en `wishlist_members` más filtros por `is_surprise_hidden`.
* **Moderación y caché:** validación de longitud, sanitización XSS, bloqueo entre pareja si aplica y caché HTTP/CDN de corta duración para vistas de lectura (invalidación selectiva en mutaciones).
* **MVP por fases y métricas:**
* *Fase 1 (MVP):* auth, N:M, inicio de 3 listas, cuadrícula/lista, detalle y comentarios básicos.
* *Fase 2 (Curaduría y enlaces):* lotes de 3, modo sorpresa, metadatos OG y *fallbacks*.
* *Fase 3 (Escala):* plan sin pausa, respaldos automáticos y observabilidad.
* *Métricas (propuestas):* activación de parejas, tasa de lotes completados, conversión a compra/selección y latencia p95 de lectura.



---

¿Quieres que bajemos esto a un script SQL inicial con políticas RLS para Supabase o que definamos primero el comportamiento exacto del modo sorpresa?