-- ============================================================================
-- Wishlist En Pareja - Fase 1: Migración inicial (Supabase / PostgreSQL)
-- Fuente de verdad: modelo relacional N:M documentado en notebooklm-couple-wish.md
-- ============================================================================

-- 1. Tipos ENUM
CREATE TYPE public.wishlist_role AS ENUM (
  'OWNER',
  'EDITOR', -- Supuesto: línea truncada ("dsorpresa.") en la especificación original
  'VIEWER'
);

CREATE TYPE public.item_status AS ENUM (
  'PROPOSED_BATCH',
  'IN_REVIEW',
  'SELECTED',
  'PURCHASED',
  'FEEDBACK_REJECTED'
);

CREATE TYPE public.stock_status AS ENUM (
  'IN_STOCK',
  'OUT_OF_STOCK',
  'UNKNOWN'
);

-- 2. Tablas del modelo N:M
CREATE TABLE public.users (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL CHECK (char_length(trim(display_name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.wishlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) > 0 AND char_length(title) <= 120),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Tabla pivote N:M entre users y wishlists
CREATE TABLE public.wishlist_members (
  wishlist_id uuid NOT NULL REFERENCES public.wishlists(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role public.wishlist_role NOT NULL DEFAULT 'VIEWER',
  is_hidden_from_home boolean NOT NULL DEFAULT false,
  PRIMARY KEY (wishlist_id, user_id)
);

CREATE TABLE public.items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wishlist_id uuid NOT NULL REFERENCES public.wishlists(id) ON DELETE CASCADE,
  proposed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  label text CHECK (label IS NULL OR char_length(label) <= 50),
  title text NOT NULL CHECK (char_length(trim(title)) > 0 AND char_length(title) <= 160),
  status public.item_status NOT NULL DEFAULT 'PROPOSED_BATCH',
  batch_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.item_purchase_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  url text NOT NULL CHECK (url ~* '^https?://'),
  price_amount numeric(12, 2) CHECK (price_amount IS NULL OR price_amount >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  stock_status public.stock_status NOT NULL DEFAULT 'UNKNOWN',
  checked_at timestamptz
);

CREATE TABLE public.item_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(trim(body)) > 0 AND char_length(body) <= 2000),
  is_surprise_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Índices clave (especificación + soporte de FKs/filtros)
CREATE INDEX idx_wishlist_members_user_wishlist
  ON public.wishlist_members (user_id, wishlist_id);

CREATE INDEX idx_wishlist_members_home_visible
  ON public.wishlist_members (user_id, wishlist_id)
  WHERE is_hidden_from_home = false;

CREATE INDEX idx_wishlists_owner_created
  ON public.wishlists (owner_user_id, created_at DESC);

CREATE INDEX idx_items_wishlist_status_created
  ON public.items (wishlist_id, status, created_at DESC);

CREATE INDEX idx_items_wishlist_label
  ON public.items (wishlist_id, label);

CREATE INDEX idx_items_proposed_by
  ON public.items (proposed_by_user_id);

CREATE INDEX idx_item_purchase_links_item
  ON public.item_purchase_links (item_id);

CREATE INDEX idx_item_comments_item_created
  ON public.item_comments (item_id, created_at ASC);

CREATE INDEX idx_item_comments_author
  ON public.item_comments (author_user_id);

-- 4. Funciones auxiliares SECURITY DEFINER (evitan recursión en políticas RLS)
CREATE OR REPLACE FUNCTION public.is_wishlist_member(
  p_wishlist_id uuid,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.wishlist_members wm
    WHERE wm.wishlist_id = p_wishlist_id
      AND wm.user_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.has_wishlist_role(
  p_wishlist_id uuid,
  p_user_id uuid,
  p_roles public.wishlist_role[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.wishlist_members wm
    WHERE wm.wishlist_id = p_wishlist_id
      AND wm.user_id = p_user_id
      AND wm.role = ANY(p_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_wishlist_owner(
  p_wishlist_id uuid,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.wishlists w
    WHERE w.id = p_wishlist_id
      AND w.owner_user_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.shares_wishlist_with(
  p_other_user_id uuid,
  p_current_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_other_user_id = p_current_user_id
    OR EXISTS (
      SELECT 1
      FROM public.wishlist_members wm_self
      JOIN public.wishlist_members wm_other
        ON wm_self.wishlist_id = wm_other.wishlist_id
      WHERE wm_self.user_id = p_current_user_id
        AND wm_other.user_id = p_other_user_id
    );
$$;

-- 5. Triggers de consistencia
-- Sincroniza automáticamente auth.users -> public.users al registrarse
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, email, display_name)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(
      NULLIF(trim(NEW.raw_user_meta_data ->> 'display_name'), ''),
      split_part(NEW.email, '@', 1)
    )
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- Garantiza que el dueño siempre exista como OWNER en la tabla pivote N:M
CREATE OR REPLACE FUNCTION public.handle_new_wishlist_owner_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.wishlist_members (wishlist_id, user_id, role, is_hidden_from_home)
  VALUES (NEW.id, NEW.owner_user_id, 'OWNER', false)
  ON CONFLICT (wishlist_id, user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE TRIGGER on_wishlist_created_add_owner
  AFTER INSERT ON public.wishlists
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_wishlist_owner_member();

-- Impide que un miembro no-owner escale su propio rol o modifique llaves al ocultar en Inicio
CREATE OR REPLACE FUNCTION public.enforce_wishlist_member_update_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_wishlist_owner(OLD.wishlist_id, auth.uid()) THEN
    IF NEW.wishlist_id <> OLD.wishlist_id
      OR NEW.user_id <> OLD.user_id
      OR NEW.role <> OLD.role THEN
      RAISE EXCEPTION 'Solo el OWNER puede cambiar el rol o la membresía de una wishlist';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER before_wishlist_member_update
  BEFORE UPDATE ON public.wishlist_members
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_wishlist_member_update_rules();

-- 6. Permisos de tabla y funciones (solo usuarios autenticados en MVP Fase 1)
REVOKE ALL ON TABLE
  public.users,
  public.wishlists,
  public.wishlist_members,
  public.items,
  public.item_purchase_links,
  public.item_comments
FROM anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.users,
  public.wishlists,
  public.wishlist_members,
  public.items,
  public.item_purchase_links,
  public.item_comments
TO authenticated;

REVOKE ALL ON FUNCTION
  public.is_wishlist_member(uuid, uuid),
  public.has_wishlist_role(uuid, uuid, public.wishlist_role[]),
  public.is_wishlist_owner(uuid, uuid),
  public.shares_wishlist_with(uuid, uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
  public.is_wishlist_member(uuid, uuid),
  public.has_wishlist_role(uuid, uuid, public.wishlist_role[]),
  public.is_wishlist_owner(uuid, uuid),
  public.shares_wishlist_with(uuid, uuid)
TO authenticated;

-- 7. Habilitar Row Level Security (RLS)
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wishlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wishlist_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_purchase_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_comments ENABLE ROW LEVEL SECURITY;

-- --- Políticas: public.users ---
CREATE POLICY "users_select_self_or_shared_member"
  ON public.users FOR SELECT
  TO authenticated
  USING (public.shares_wishlist_with(id, auth.uid()));

CREATE POLICY "users_insert_self"
  ON public.users FOR INSERT
  TO authenticated
  WITH CHECK (id = auth.uid());

CREATE POLICY "users_update_self"
  ON public.users FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- --- Políticas: public.wishlists ---
CREATE POLICY "wishlists_select_member"
  ON public.wishlists FOR SELECT
  TO authenticated
  USING (
    owner_user_id = auth.uid()
    OR public.is_wishlist_member(id, auth.uid())
  );

CREATE POLICY "wishlists_insert_owner"
  ON public.wishlists FOR INSERT
  TO authenticated
  WITH CHECK (owner_user_id = auth.uid());

CREATE POLICY "wishlists_update_owner"
  ON public.wishlists FOR UPDATE
  TO authenticated
  USING (owner_user_id = auth.uid())
  WITH CHECK (owner_user_id = auth.uid());

CREATE POLICY "wishlists_delete_owner"
  ON public.wishlists FOR DELETE
  TO authenticated
  USING (owner_user_id = auth.uid());

-- --- Políticas: public.wishlist_members ---
CREATE POLICY "wishlist_members_select_member"
  ON public.wishlist_members FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_wishlist_member(wishlist_id, auth.uid())
  );

CREATE POLICY "wishlist_members_insert_owner"
  ON public.wishlist_members FOR INSERT
  TO authenticated
  WITH CHECK (public.is_wishlist_owner(wishlist_id, auth.uid()));

CREATE POLICY "wishlist_members_update_owner_or_self_hide"
  ON public.wishlist_members FOR UPDATE
  TO authenticated
  USING (
    public.is_wishlist_owner(wishlist_id, auth.uid())
    OR user_id = auth.uid()
  )
  WITH CHECK (
    public.is_wishlist_owner(wishlist_id, auth.uid())
    OR user_id = auth.uid()
  );

CREATE POLICY "wishlist_members_delete_owner_or_self_leave"
  ON public.wishlist_members FOR DELETE
  TO authenticated
  USING (
    public.is_wishlist_owner(wishlist_id, auth.uid())
    OR (user_id = auth.uid() AND role <> 'OWNER')
  );

-- --- Políticas: public.items ---
CREATE POLICY "items_select_member"
  ON public.items FOR SELECT
  TO authenticated
  USING (public.is_wishlist_member(wishlist_id, auth.uid()));

CREATE POLICY "items_insert_owner_or_editor"
  ON public.items FOR INSERT
  TO authenticated
  WITH CHECK (
    proposed_by_user_id = auth.uid()
    AND public.has_wishlist_role(
      wishlist_id,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  );

CREATE POLICY "items_update_owner_or_editor"
  ON public.items FOR UPDATE
  TO authenticated
  USING (
    public.has_wishlist_role(
      wishlist_id,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  )
  WITH CHECK (
    public.has_wishlist_role(
      wishlist_id,
      auth.uid(),
      ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
    )
  );

CREATE POLICY "items_delete_owner_or_proposer"
  ON public.items FOR DELETE
  TO authenticated
  USING (
    public.is_wishlist_owner(wishlist_id, auth.uid())
    OR proposed_by_user_id = auth.uid()
  );

-- --- Políticas: public.item_purchase_links ---
CREATE POLICY "item_purchase_links_select_member"
  ON public.item_purchase_links FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_purchase_links.item_id
        AND public.is_wishlist_member(i.wishlist_id, auth.uid())
    )
  );

CREATE POLICY "item_purchase_links_insert_owner_or_editor"
  ON public.item_purchase_links FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_purchase_links.item_id
        AND public.has_wishlist_role(
          i.wishlist_id,
          auth.uid(),
          ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
        )
    )
  );

CREATE POLICY "item_purchase_links_update_owner_or_editor"
  ON public.item_purchase_links FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_purchase_links.item_id
        AND public.has_wishlist_role(
          i.wishlist_id,
          auth.uid(),
          ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_purchase_links.item_id
        AND public.has_wishlist_role(
          i.wishlist_id,
          auth.uid(),
          ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
        )
    )
  );

CREATE POLICY "item_purchase_links_delete_owner_or_editor"
  ON public.item_purchase_links FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_purchase_links.item_id
        AND public.has_wishlist_role(
          i.wishlist_id,
          auth.uid(),
          ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
        )
    )
  );

-- --- Políticas: public.item_comments (incluye filtro básico de modo sorpresa) ---
-- Supuesto Fase 1: owner_user_id es el destinatario de su propia wishlist;
-- no ve comentarios marcados is_surprise_hidden salvo los escritos por sí mismo.
CREATE POLICY "item_comments_select_visible"
  ON public.item_comments FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_comments.item_id
        AND public.is_wishlist_member(i.wishlist_id, auth.uid())
        AND (
          item_comments.is_surprise_hidden = false
          OR item_comments.author_user_id = auth.uid()
          OR (
            public.has_wishlist_role(
              i.wishlist_id,
              auth.uid(),
              ARRAY['EDITOR']::public.wishlist_role[]
            )
            AND NOT public.is_wishlist_owner(i.wishlist_id, auth.uid())
          )
        )
    )
  );

CREATE POLICY "item_comments_insert_member"
  ON public.item_comments FOR INSERT
  TO authenticated
  WITH CHECK (
    author_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_comments.item_id
        AND public.is_wishlist_member(i.wishlist_id, auth.uid())
        AND (
          item_comments.is_surprise_hidden = false
          OR public.has_wishlist_role(
            i.wishlist_id,
            auth.uid(),
            ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
          )
        )
    )
  );

CREATE POLICY "item_comments_update_author"
  ON public.item_comments FOR UPDATE
  TO authenticated
  USING (author_user_id = auth.uid())
  WITH CHECK (
    author_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_comments.item_id
        AND public.is_wishlist_member(i.wishlist_id, auth.uid())
        AND (
          item_comments.is_surprise_hidden = false
          OR public.has_wishlist_role(
            i.wishlist_id,
            auth.uid(),
            ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
          )
        )
    )
  );

CREATE POLICY "item_comments_delete_author_or_owner"
  ON public.item_comments FOR DELETE
  TO authenticated
  USING (
    author_user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.items i
      WHERE i.id = item_comments.item_id
        AND public.is_wishlist_owner(i.wishlist_id, auth.uid())
    )
  );
