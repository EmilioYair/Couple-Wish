-- ============================================================================
-- Wishlist En Pareja - Fase 2: Invitaciones seguras + Lotes de 3 con FOR UPDATE
-- Requiere haber aplicado previamente: 20261222000000_init_wishlist_schema.sql
-- ============================================================================

-- 1. Garantía de concurrencia en BD: máximo 1 ítem SELECTED/PURCHASED por lote
CREATE UNIQUE INDEX IF NOT EXISTS idx_items_unique_selected_per_batch
  ON public.items (batch_id)
  WHERE batch_id IS NOT NULL
    AND status IN ('SELECTED', 'PURCHASED');

CREATE INDEX IF NOT EXISTS idx_items_batch_id
  ON public.items (batch_id)
  WHERE batch_id IS NOT NULL;

-- 2. Tabla de invitaciones por token (evita exponer public.users o usar service_role)
CREATE TABLE public.wishlist_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wishlist_id uuid NOT NULL REFERENCES public.wishlists(id) ON DELETE CASCADE,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role public.wishlist_role NOT NULL CHECK (role IN ('EDITOR', 'VIEWER')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_wishlist_invitations_wishlist_created
  ON public.wishlist_invitations (wishlist_id, created_at DESC);

CREATE INDEX idx_wishlist_invitations_active_expires
  ON public.wishlist_invitations (expires_at)
  WHERE used_at IS NULL;

-- Permisos y RLS para invitaciones
-- Solo el OWNER gestiona/consulta invitaciones; el consumo ocurre vía RPC SECURITY DEFINER
REVOKE ALL ON TABLE public.wishlist_invitations FROM anon;
GRANT SELECT, DELETE ON TABLE public.wishlist_invitations TO authenticated;

ALTER TABLE public.wishlist_invitations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "wishlist_invitations_select_owner"
  ON public.wishlist_invitations FOR SELECT
  TO authenticated
  USING (public.is_wishlist_owner(wishlist_id, auth.uid()));

CREATE POLICY "wishlist_invitations_delete_owner"
  ON public.wishlist_invitations FOR DELETE
  TO authenticated
  USING (public.is_wishlist_owner(wishlist_id, auth.uid()));

-- 3. RPC: crear invitación de un solo uso (solo OWNER)
CREATE OR REPLACE FUNCTION public.create_wishlist_invite(
  p_wishlist_id uuid,
  p_role public.wishlist_role DEFAULT 'EDITOR',
  p_expires_hours integer DEFAULT 72
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_raw_token text;
  v_token_hash text;
  v_expires_at timestamptz;
  v_invite_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF NOT public.is_wishlist_owner(p_wishlist_id, v_user_id) THEN
    RAISE EXCEPTION 'Solo el OWNER puede crear invitaciones para esta wishlist';
  END IF;

  IF p_role NOT IN ('EDITOR', 'VIEWER') THEN
    RAISE EXCEPTION 'El rol invitado debe ser EDITOR o VIEWER';
  END IF;

  IF p_expires_hours IS NULL OR p_expires_hours < 1 OR p_expires_hours > 720 THEN
    RAISE EXCEPTION 'La expiración debe estar entre 1 y 720 horas';
  END IF;

  v_raw_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := encode(extensions.digest(v_raw_token, 'sha256'), 'hex');
  v_expires_at := now() + make_interval(hours => p_expires_hours);

  INSERT INTO public.wishlist_invitations (
    wishlist_id,
    created_by_user_id,
    role,
    token_hash,
    expires_at
  )
  VALUES (
    p_wishlist_id,
    v_user_id,
    p_role,
    v_token_hash,
    v_expires_at
  )
  RETURNING id INTO v_invite_id;

  RETURN jsonb_build_object(
    'id', v_invite_id,
    'wishlist_id', p_wishlist_id,
    'role', p_role,
    'token', v_raw_token,
    'expires_at', v_expires_at
  );
END;
$$;

-- 4. RPC: aceptar invitación por token (bloqueo FOR UPDATE para uso único real)
CREATE OR REPLACE FUNCTION public.accept_wishlist_invite(
  p_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_token_hash text;
  v_invite public.wishlist_invitations%ROWTYPE;
  v_wishlist_title text;
  v_already_member boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión para aceptar la invitación';
  END IF;

  IF p_token IS NULL OR char_length(trim(p_token)) < 16 THEN
    RAISE EXCEPTION 'Token de invitación inválido';
  END IF;

  v_token_hash := encode(extensions.digest(trim(p_token), 'sha256'), 'hex');

  SELECT *
  INTO v_invite
  FROM public.wishlist_invitations wi
  WHERE wi.token_hash = v_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitación no encontrada';
  END IF;

  IF v_invite.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'Esta invitación ya fue utilizada';
  END IF;

  IF v_invite.expires_at < now() THEN
    RAISE EXCEPTION 'Esta invitación ha expirado';
  END IF;

  SELECT w.title INTO v_wishlist_title
  FROM public.wishlists w
  WHERE w.id = v_invite.wishlist_id;

  IF v_wishlist_title IS NULL THEN
    RAISE EXCEPTION 'La wishlist asociada ya no existe';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.wishlist_members wm
    WHERE wm.wishlist_id = v_invite.wishlist_id
      AND wm.user_id = v_user_id
  ) INTO v_already_member;

  IF NOT v_already_member THEN
    INSERT INTO public.wishlist_members (wishlist_id, user_id, role, is_hidden_from_home)
    VALUES (v_invite.wishlist_id, v_user_id, v_invite.role, false)
    ON CONFLICT (wishlist_id, user_id) DO NOTHING;
  END IF;

  UPDATE public.wishlist_invitations
  SET used_at = now(),
      used_by_user_id = v_user_id
  WHERE id = v_invite.id;

  RETURN jsonb_build_object(
    'wishlist_id', v_invite.wishlist_id,
    'wishlist_title', v_wishlist_title,
    'role', v_invite.role,
    'already_member', v_already_member
  );
END;
$$;

-- 5. RPC: proponer un lote de estilo de EXACTAMENTE 3 ítems
CREATE OR REPLACE FUNCTION public.propose_style_batch(
  p_wishlist_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_batch_id uuid := gen_random_uuid();
  v_elem jsonb;
  v_title text;
  v_label text;
  v_inserted jsonb := '[]'::jsonb;
  v_row public.items%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF NOT public.has_wishlist_role(
    p_wishlist_id,
    v_user_id,
    ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
  ) THEN
    RAISE EXCEPTION 'Solo OWNER o EDITOR pueden proponer lotes de 3 ítems';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) <> 3 THEN
    RAISE EXCEPTION 'Un lote de prueba de estilo debe contener exactamente 3 ítems';
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_title := trim(COALESCE(v_elem ->> 'title', ''));
    v_label := NULLIF(trim(COALESCE(v_elem ->> 'label', '')), '');

    IF char_length(v_title) = 0 OR char_length(v_title) > 160 THEN
      RAISE EXCEPTION 'Cada ítem del lote requiere un título válido (1 a 160 caracteres)';
    END IF;

    IF v_label IS NOT NULL AND char_length(v_label) > 50 THEN
      RAISE EXCEPTION 'El label de cada ítem no puede exceder 50 caracteres';
    END IF;

    INSERT INTO public.items (
      wishlist_id,
      proposed_by_user_id,
      label,
      title,
      status,
      batch_id
    )
    VALUES (
      p_wishlist_id,
      v_user_id,
      v_label,
      v_title,
      'PROPOSED_BATCH',
      v_batch_id
    )
    RETURNING * INTO v_row;

    v_inserted := v_inserted || jsonb_build_object(
      'id', v_row.id,
      'title', v_row.title,
      'label', v_row.label,
      'status', v_row.status,
      'batch_id', v_row.batch_id
    );
  END LOOP;

  RETURN jsonb_build_object(
    'batch_id', v_batch_id,
    'wishlist_id', p_wishlist_id,
    'items', v_inserted
  );
END;
$$;

-- 6. RPC: revisar lote de 3 ítems con SELECT ... FOR UPDATE (previene compras duplicadas)
CREATE OR REPLACE FUNCTION public.review_style_batch(
  p_batch_id uuid,
  p_selected_item_id uuid,
  p_new_status public.item_status DEFAULT 'SELECTED',
  p_feedback_note text DEFAULT NULL,
  p_is_surprise_hidden boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_wishlist_id uuid;
  v_batch_count integer;
  v_existing_chosen_count integer;
  v_selected_in_batch boolean;
  v_note text := NULLIF(trim(COALESCE(p_feedback_note, '')), '');
  v_rejected_count integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF p_new_status NOT IN ('SELECTED', 'PURCHASED') THEN
    RAISE EXCEPTION 'El estado elegido para el lote debe ser SELECTED o PURCHASED';
  END IF;

  IF v_note IS NOT NULL AND char_length(v_note) > 2000 THEN
    RAISE EXCEPTION 'La nota de feedback no puede exceder 2000 caracteres';
  END IF;

  -- Bloqueo pesimista ordenado por id para evitar deadlocks y carreras concurrentes
  PERFORM 1
  FROM public.items i
  WHERE i.batch_id = p_batch_id
  ORDER BY i.id
  FOR UPDATE;

  SELECT
    count(*),
    (array_agg(i.wishlist_id))[1],
    count(*) FILTER (WHERE i.status IN ('SELECTED', 'PURCHASED')),
    bool_or(i.id = p_selected_item_id)
  INTO
    v_batch_count,
    v_wishlist_id,
    v_existing_chosen_count,
    v_selected_in_batch
  FROM public.items i
  WHERE i.batch_id = p_batch_id;

  IF v_batch_count = 0 THEN
    RAISE EXCEPTION 'Lote no encontrado';
  END IF;

  IF NOT public.has_wishlist_role(
    v_wishlist_id,
    v_user_id,
    ARRAY['OWNER', 'EDITOR']::public.wishlist_role[]
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para revisar este lote';
  END IF;

  IF v_batch_count <> 3 THEN
    RAISE EXCEPTION 'El lote no contiene 3 ítems válidos';
  END IF;

  IF NOT COALESCE(v_selected_in_batch, false) THEN
    RAISE EXCEPTION 'El ítem elegido no pertenece a este lote';
  END IF;

  IF v_existing_chosen_count > 0 THEN
    RAISE EXCEPTION 'Este lote ya tiene una prenda seleccionada o comprada (se evitó duplicado)';
  END IF;

  -- Primero descartar las otras 2 prendas y luego marcar la elegida
  UPDATE public.items
  SET status = 'FEEDBACK_REJECTED'
  WHERE batch_id = p_batch_id
    AND id <> p_selected_item_id;
  GET DIAGNOSTICS v_rejected_count = ROW_COUNT;

  UPDATE public.items
  SET status = p_new_status
  WHERE id = p_selected_item_id
    AND batch_id = p_batch_id;

  IF v_note IS NOT NULL THEN
    INSERT INTO public.item_comments (
      item_id,
      author_user_id,
      body,
      is_surprise_hidden
    )
    VALUES (
      p_selected_item_id,
      v_user_id,
      v_note,
      COALESCE(p_is_surprise_hidden, false)
    );
  END IF;

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'wishlist_id', v_wishlist_id,
    'selected_item_id', p_selected_item_id,
    'status', p_new_status,
    'rejected_count', v_rejected_count,
    'feedback_saved', (v_note IS NOT NULL)
  );
END;
$$;

-- 7. Permisos de ejecución de RPC (solo usuarios autenticados)
REVOKE ALL ON FUNCTION
  public.create_wishlist_invite(uuid, public.wishlist_role, integer),
  public.accept_wishlist_invite(text),
  public.propose_style_batch(uuid, jsonb),
  public.review_style_batch(uuid, uuid, public.item_status, text, boolean)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
  public.create_wishlist_invite(uuid, public.wishlist_role, integer),
  public.accept_wishlist_invite(text),
  public.propose_style_batch(uuid, jsonb),
  public.review_style_batch(uuid, uuid, public.item_status, text, boolean)
TO authenticated;
