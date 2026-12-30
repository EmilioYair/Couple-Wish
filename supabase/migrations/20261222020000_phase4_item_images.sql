-- ============================================================================
-- Wishlist En Pareja (Couple Wish) - Imágenes reales de ítems + Storage
-- Requiere haber aplicado previamente:
--   20261222000000_init_wishlist_schema.sql
--   20261222010000_phase2_invites_and_batches.sql
-- ============================================================================

-- 1. Columna image_url en public.items (idempotente)
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS image_url text;

ALTER TABLE public.items
  DROP CONSTRAINT IF EXISTS items_image_url_check;

ALTER TABLE public.items
  ADD CONSTRAINT items_image_url_check
  CHECK (
    image_url IS NULL
    OR (image_url ~* '^https?://' AND char_length(image_url) <= 1000)
  );

-- 2. Bucket público de Supabase Storage para fotos subidas manualmente
-- Límite: 3 MB (3145728 bytes) y solo JPEG/PNG/WebP
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'wishlist-images',
  'wishlist-images',
  true,
  3145728,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 3. Políticas RLS en storage.objects (convención de ruta: <wishlist_id>/<uuid>.<ext>)
-- Solo OWNER o EDITOR de esa wishlist pueden subir, actualizar o borrar imágenes.
DROP POLICY IF EXISTS "wishlist_images_select_public" ON storage.objects;
CREATE POLICY "wishlist_images_select_public"
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'wishlist-images');

DROP POLICY IF EXISTS "wishlist_images_insert_editor" ON storage.objects;
CREATE POLICY "wishlist_images_insert_editor"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'wishlist-images'
    AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.has_wishlist_role(
      split_part(name, '/', 1)::uuid,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  );

DROP POLICY IF EXISTS "wishlist_images_update_editor" ON storage.objects;
CREATE POLICY "wishlist_images_update_editor"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'wishlist-images'
    AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.has_wishlist_role(
      split_part(name, '/', 1)::uuid,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  )
  WITH CHECK (
    bucket_id = 'wishlist-images'
    AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.has_wishlist_role(
      split_part(name, '/', 1)::uuid,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  );

DROP POLICY IF EXISTS "wishlist_images_delete_editor" ON storage.objects;
CREATE POLICY "wishlist_images_delete_editor"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'wishlist-images'
    AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.has_wishlist_role(
      split_part(name, '/', 1)::uuid,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  );
