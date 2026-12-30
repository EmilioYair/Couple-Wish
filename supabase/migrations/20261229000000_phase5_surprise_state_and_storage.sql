-- ============================================================================
-- Couple Wish - Fase 5: Estados de regalo secretos (RLS) + Storage sin listado
-- Script idempotente (seguro ejecutar más de una vez en Supabase SQL Editor)
-- ============================================================================

-- 1. Tipo ENUM para estado secreto de regalo (sin alterar public.items.status)
DO $$
BEGIN
  CREATE TYPE public.surprise_gift_status AS ENUM ('RESERVED', 'PURCHASED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 2. Tabla separada para reserva/compra secreta.
-- Al estar en su propia tabla con RLS estricto, el OWNER de la wishlist
-- no puede ver si un regalo fue reservado o comprado ni siquiera vía API JSON.
CREATE TABLE IF NOT EXISTS public.item_surprise_state (
  item_id uuid PRIMARY KEY REFERENCES public.items(id) ON DELETE CASCADE,
  reserved_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  state public.surprise_gift_status NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_item_surprise_state_reserved_by
  ON public.item_surprise_state (reserved_by_user_id);

REVOKE ALL ON TABLE public.item_surprise_state FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_surprise_state TO authenticated;

ALTER TABLE public.item_surprise_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "item_surprise_state_select_non_owner" ON public.item_surprise_state;
CREATE POLICY "item_surprise_state_select_non_owner"
  ON public.item_surprise_state FOR SELECT
  TO authenticated
  USING (
    reserved_by_user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_surprise_state.item_id
        AND public.has_wishlist_role(
          i.wishlist_id,
          auth.uid(),
          ARRAY['EDITOR']::public.wishlist_role[]
        )
        AND NOT public.is_wishlist_owner(i.wishlist_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "item_surprise_state_insert_editor_non_owner" ON public.item_surprise_state;
CREATE POLICY "item_surprise_state_insert_editor_non_owner"
  ON public.item_surprise_state FOR INSERT
  TO authenticated
  WITH CHECK (
    reserved_by_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_surprise_state.item_id
        AND public.has_wishlist_role(
          i.wishlist_id,
          auth.uid(),
          ARRAY['EDITOR']::public.wishlist_role[]
        )
        AND NOT public.is_wishlist_owner(i.wishlist_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "item_surprise_state_update_reserver" ON public.item_surprise_state;
CREATE POLICY "item_surprise_state_update_reserver"
  ON public.item_surprise_state FOR UPDATE
  TO authenticated
  USING (
    reserved_by_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_surprise_state.item_id
        AND NOT public.is_wishlist_owner(i.wishlist_id, auth.uid())
    )
  )
  WITH CHECK (
    reserved_by_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_surprise_state.item_id
        AND NOT public.is_wishlist_owner(i.wishlist_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "item_surprise_state_delete_reserver" ON public.item_surprise_state;
CREATE POLICY "item_surprise_state_delete_reserver"
  ON public.item_surprise_state FOR DELETE
  TO authenticated
  USING (reserved_by_user_id = auth.uid());

-- 3. Storage público SIN listado abierto:
-- Los archivos siguen cargando por URL pública directa (/object/public/wishlist-images/...)
-- con rutas UUID no adivinables, pero se impide enumerar objetos como anon.
DROP POLICY IF EXISTS "wishlist_images_select_public" ON storage.objects;
DROP POLICY IF EXISTS "wishlist_images_select_members" ON storage.objects;

CREATE POLICY "wishlist_images_select_members"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'wishlist-images'
    AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.is_wishlist_member(
      split_part(name, '/', 1)::uuid,
      auth.uid()
    )
  );
