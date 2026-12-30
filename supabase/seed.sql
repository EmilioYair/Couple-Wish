-- ============================================================================
-- Wishlist En Pareja - Seed mínimo (Fase 1)
-- Prueba: flujo de 2 usuarios, comentario sorpresa y límite de 3 wishlists en Inicio
-- Nota: ejecutar en entorno de desarrollo/pruebas (contraseña demo: Password123!)
-- ============================================================================

BEGIN;

-- 1. Dos usuarios en auth.users (el trigger poblará public.users automáticamente)
INSERT INTO auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
VALUES
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-1111-1111-111111111111',
    'authenticated',
    'authenticated',
    'ana@couplewish.test',
    extensions.crypt('Password123!', extensions.gen_salt('bf', 10)),
    now(),
    '',
    '',
    '',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"Ana","email_verified":true}'::jsonb,
    now(),
    now()
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '22222222-2222-2222-2222-222222222222',
    'authenticated',
    'authenticated',
    'luis@couplewish.test',
    extensions.crypt('Password123!', extensions.gen_salt('bf', 10)),
    now(),
    '',
    '',
    '',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"Luis","email_verified":true}'::jsonb,
    now(),
    now()
  )
ON CONFLICT (id) DO NOTHING;

-- 1b. Identidades de proveedor 'email' requeridas por Supabase Auth (GoTrue)
-- Nota: no se incluye la columna 'email' porque suele ser columna generada.
INSERT INTO auth.identities (
  id,
  user_id,
  provider_id,
  provider,
  identity_data,
  last_sign_in_at,
  created_at,
  updated_at
)
SELECT
  gen_random_uuid(),
  u.id,
  u.id::text,
  'email',
  jsonb_build_object(
    'sub', u.id::text,
    'email', u.email,
    'email_verified', true,
    'phone_verified', false
  ),
  now(),
  now(),
  now()
FROM auth.users u
WHERE u.id IN (
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222222'
)
AND NOT EXISTS (
  SELECT 1
  FROM auth.identities i
  WHERE i.user_id = u.id
    AND i.provider = 'email'
);

-- Respaldo idempotente por si el trigger fue omitido en una carga previa
INSERT INTO public.users (id, email, display_name)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'ana@couplewish.test', 'Ana'),
  ('22222222-2222-2222-2222-222222222222', 'luis@couplewish.test', 'Luis')
ON CONFLICT (id) DO NOTHING;

-- 2. Wishlists: 1 propia de Ana + 3 propiedad de Luis compartidas con Ana
-- Permite probar el límite de Inicio (1 propia + hasta 2 compartidas visibles) y el excedente
INSERT INTO public.wishlists (id, owner_user_id, title, created_at)
VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Mi Wishlist', now() - interval '4 days'),
  ('bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Clóset de Luis', now() - interval '3 days'),
  ('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'Aniversario', now() - interval '2 days'),
  ('bbbbbbbb-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'Viaje a Oaxaca', now() - interval '1 day')
ON CONFLICT (id) DO NOTHING;

-- 3. Membresías N:M
-- El trigger ya agregó al OWNER con is_hidden_from_home = false.
-- Ana tiene 1 propia + 2 compartidas visibles + 1 compartida oculta (excedente).
INSERT INTO public.wishlist_members (wishlist_id, user_id, role, is_hidden_from_home)
VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'EDITOR', false),
  ('bbbbbbbb-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'EDITOR', false),
  ('bbbbbbbb-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'EDITOR', false),
  ('bbbbbbbb-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'EDITOR', true)
ON CONFLICT (wishlist_id, user_id) DO UPDATE
SET role = EXCLUDED.role,
    is_hidden_from_home = EXCLUDED.is_hidden_from_home;

-- 4. Ítems mínimos (incluye "Playera H&M" del boceto)
INSERT INTO public.items (id, wishlist_id, proposed_by_user_id, label, title, status, batch_id)
VALUES
  ('cccccccc-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Ropa', 'Playera H&M', 'IN_REVIEW', NULL),
  ('cccccccc-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Ropa', 'Camisa de lino', 'IN_REVIEW', NULL),
  ('cccccccc-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Calzado', 'Tenis blancos', 'PROPOSED_BATCH', NULL),
  ('cccccccc-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Ropa', 'Chamarra de mezclilla', 'IN_REVIEW', NULL)
ON CONFLICT (id) DO NOTHING;

-- 5. Enlace de compra de ejemplo
INSERT INTO public.item_purchase_links (id, item_id, url, price_amount, currency, stock_status, checked_at)
VALUES
  (
    'dddddddd-0000-0000-0000-000000000001',
    'cccccccc-0000-0000-0000-000000000001',
    'https://www2.hm.com/es_mx/index.html',
    399.00,
    'MXN',
    'IN_STOCK',
    now()
  )
ON CONFLICT (id) DO NOTHING;

-- 6. Comentarios: 1 normal + 1 oculto por modo sorpresa (Luis -> Ana no debe verlo vía RLS)
INSERT INTO public.item_comments (id, item_id, author_user_id, body, is_surprise_hidden)
VALUES
  (
    'eeeeeeee-0000-0000-0000-000000000001',
    'cccccccc-0000-0000-0000-000000000001',
    '11111111-1111-1111-1111-111111111111',
    'Me gusta el corte oversized, talla M.',
    false
  ),
  (
    'eeeeeeee-0000-0000-0000-000000000002',
    'cccccccc-0000-0000-0000-000000000001',
    '22222222-2222-2222-2222-222222222222',
    'Ya revisé talla M en tienda para regalársela.',
    true
  )
ON CONFLICT (id) DO NOTHING;

COMMIT;

-- ============================================================================
-- Consultas rápidas de verificación (ejecutar manualmente en SQL Editor)
-- ============================================================================
-- 1) Inicio de Ana: máximo 3 wishlists (1 propia + hasta 2 compartidas visibles)
-- (
--   SELECT w.id, w.title, wm.role, wm.is_hidden_from_home, 'OWN' AS slot
--   FROM public.wishlists w
--   JOIN public.wishlist_members wm ON wm.wishlist_id = w.id AND wm.user_id = '11111111-1111-1111-1111-111111111111'
--   WHERE w.owner_user_id = '11111111-1111-1111-1111-111111111111'
--   ORDER BY w.created_at DESC
--   LIMIT 1
-- )
-- UNION ALL
-- (
--   SELECT w.id, w.title, wm.role, wm.is_hidden_from_home, 'SHARED' AS slot
--   FROM public.wishlists w
--   JOIN public.wishlist_members wm ON wm.wishlist_id = w.id AND wm.user_id = '11111111-1111-1111-1111-111111111111'
--   WHERE w.owner_user_id <> '11111111-1111-1111-1111-111111111111'
--     AND wm.is_hidden_from_home = false
--   ORDER BY w.created_at DESC
--   LIMIT 2
-- );
--
-- 2) Verificar RLS de comentario sorpresa simulando sesión de Ana vs. Luis:
-- BEGIN;
--   SET LOCAL ROLE authenticated;
--   SET LOCAL request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
--   SELECT id, body, is_surprise_hidden FROM public.item_comments; -- Ana solo debe ver el comentario normal
-- ROLLBACK;
--
-- BEGIN;
--   SET LOCAL ROLE authenticated;
--   SET LOCAL request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
--   SELECT id, body, is_surprise_hidden FROM public.item_comments; -- Luis debe ver ambos comentarios
-- ROLLBACK;
