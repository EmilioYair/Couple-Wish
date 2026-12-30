const { wantsJson } = require('../middlewares/authMiddleware');

const ITEM_STATUS_LABELS = {
  PROPOSED_BATCH: 'Por ver',
  IN_REVIEW: 'En revisión',
  SELECTED: 'Reservado',
  PURCHASED: 'Comprado',
  FEEDBACK_REJECTED: 'Descartado'
};

const SURPRISE_STATE_LABELS = {
  RESERVED: 'Reservado (sorpresa)',
  PURCHASED: 'Comprado (sorpresa)'
};

function getPublicBaseUrl(req) {
  const configuredAppUrl = typeof process.env.APP_URL === 'string'
    ? process.env.APP_URL.trim().replace(/\/+$/, '')
    : '';
  if (configuredAppUrl && /^https?:\/\//i.test(configuredAppUrl)) {
    return configuredAppUrl;
  }
  return `${req.protocol}://${req.get('host')}`;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

async function fetchUsersMap(supabase, userIds) {
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueIds.length === 0) return new Map();

  const { data } = await supabase
    .from('users')
    .select('id, display_name, email')
    .in('id', uniqueIds);

  const map = new Map();
  for (const row of data || []) {
    map.set(row.id, row);
  }
  return map;
}

async function loadHomeWishlists(supabase, userId) {
  const { data: memberships, error: memError } = await supabase
    .from('wishlist_members')
    .select('wishlist_id, role, is_hidden_from_home')
    .eq('user_id', userId);

  if (memError) throw memError;

  const listIds = (memberships || []).map((m) => m.wishlist_id);
  if (listIds.length === 0) {
    return {
      ownWishlist: null,
      allOwnWishlists: [],
      sharedVisibleHome: [],
      allSharedWishlists: [],
      overflowSharedCount: 0
    };
  }

  const [
    { data: wishlists, error: wlError },
    { data: homeItems }
  ] = await Promise.all([
    supabase
      .from('wishlists')
      .select('id, owner_user_id, title, created_at')
      .in('id', listIds)
      .order('created_at', { ascending: false }),
    supabase
      .from('items')
      .select('id, wishlist_id')
      .in('wishlist_id', listIds)
  ]);

  if (wlError) throw wlError;

  const itemCountMap = new Map();
  const itemWishlistMap = new Map();
  for (const item of homeItems || []) {
    itemWishlistMap.set(item.id, item.wishlist_id);
    itemCountMap.set(item.wishlist_id, (itemCountMap.get(item.wishlist_id) || 0) + 1);
  }

  // Conteo de sorpresas visibles según RLS (nunca filtra sorpresas ocultas al dueño)
  const surpriseCountMap = new Map();
  const allItemIds = [...itemWishlistMap.keys()];
  if (allItemIds.length > 0) {
    const { data: surpriseComments } = await supabase
      .from('item_comments')
      .select('item_id')
      .in('item_id', allItemIds)
      .eq('is_surprise_hidden', true);

    for (const sc of surpriseComments || []) {
      const wlId = itemWishlistMap.get(sc.item_id);
      if (wlId) {
        surpriseCountMap.set(wlId, (surpriseCountMap.get(wlId) || 0) + 1);
      }
    }
  }

  const membershipMap = new Map(
    (memberships || []).map((m) => [m.wishlist_id, m])
  );

  const usersMap = await fetchUsersMap(
    supabase,
    (wishlists || []).map((w) => w.owner_user_id)
  );

  const enriched = (wishlists || []).map((w) => {
    const membership = membershipMap.get(w.id);
    const owner = usersMap.get(w.owner_user_id);
    return {
      ...w,
      role: membership?.role || 'VIEWER',
      is_hidden_from_home: Boolean(membership?.is_hidden_from_home),
      owner_display_name: owner?.display_name || 'Usuario',
      is_owner: w.owner_user_id === userId,
      item_count: itemCountMap.get(w.id) || 0,
      surprise_count: surpriseCountMap.get(w.id) || 0
    };
  });

  const allOwnWishlists = enriched.filter((w) => w.is_owner);
  const allSharedWishlists = enriched.filter((w) => !w.is_owner);
  const visibleShared = allSharedWishlists.filter((w) => !w.is_hidden_from_home);

  // Regla Fase 1: Inicio muestra 1 propia + hasta 2 compartidas visibles
  const sharedVisibleHome = visibleShared.slice(0, 2);
  const overflowSharedCount = Math.max(0, visibleShared.length - 2);

  return {
    ownWishlist: allOwnWishlists[0] || null,
    allOwnWishlists,
    sharedVisibleHome,
    allSharedWishlists,
    overflowSharedCount
  };
}

async function renderHome(req, res, next) {
  try {
    const data = await loadHomeWishlists(req.supabase, req.user.id);
    return res.render('Pages/logged/home', {
      title: 'Inicio - Wishlist En Pareja',
      activePage: 'home',
      ...data,
      flashOk: req.query.ok || null,
      flashError: req.query.error || null
    });
  } catch (err) {
    return next(err);
  }
}

async function getWishlistsApi(req, res, next) {
  try {
    const data = await loadHomeWishlists(req.supabase, req.user.id);
    return res.json(data);
  } catch (err) {
    return next(err);
  }
}

async function loadWishlistDetail(supabase, userId, wishlistId, labelFilter) {
  const { data: wishlist, error: wlError } = await supabase
    .from('wishlists')
    .select('id, owner_user_id, title, created_at')
    .eq('id', wishlistId)
    .maybeSingle();

  if (wlError) throw wlError;
  if (!wishlist) return null;

  const { data: members, error: memError } = await supabase
    .from('wishlist_members')
    .select('wishlist_id, user_id, role, is_hidden_from_home')
    .eq('wishlist_id', wishlistId);

  if (memError) throw memError;

  const myMembership = (members || []).find((m) => m.user_id === userId) || null;

  let itemsQuery = supabase
    .from('items')
    .select('id, wishlist_id, proposed_by_user_id, label, title, status, batch_id, image_url, created_at')
    .eq('wishlist_id', wishlistId)
    .order('created_at', { ascending: false });

  const { data: allItems, error: itemsError } = await itemsQuery;
  if (itemsError) throw itemsError;

  const availableLabels = [...new Set(
    (allItems || [])
      .map((item) => item.label)
      .filter((lbl) => typeof lbl === 'string' && lbl.trim().length > 0)
  )].sort((a, b) => a.localeCompare(b, 'es'));

  const normalizedFilter = typeof labelFilter === 'string' ? labelFilter.trim() : '';
  const items = normalizedFilter
    ? (allItems || []).filter((item) => (item.label || '').toLowerCase() === normalizedFilter.toLowerCase())
    : (allItems || []);

  const userIds = [
    wishlist.owner_user_id,
    ...(members || []).map((m) => m.user_id),
    ...(allItems || []).map((i) => i.proposed_by_user_id)
  ];
  const usersMap = await fetchUsersMap(supabase, userIds);

  const enrichedItems = items.map((item) => ({
    ...item,
    status_label: ITEM_STATUS_LABELS[item.status] || item.status,
    surprise_state: null,
    proposed_by_name: usersMap.get(item.proposed_by_user_id)?.display_name || 'Usuario'
  }));

  // Cargar estados secretos de regalo (solo visibles para EDITOR no-owner según RLS)
  const itemIds = (allItems || []).map((i) => i.id);
  const surpriseStateMap = new Map();
  if (itemIds.length > 0 && wishlist.owner_user_id !== userId) {
    try {
      const { data: surpriseRows, error: srError } = await supabase
        .from('item_surprise_state')
        .select('item_id, state, reserved_by_user_id, updated_at')
        .in('item_id', itemIds);
      if (!srError) {
        for (const row of surpriseRows || []) {
          surpriseStateMap.set(row.item_id, row);
        }
      }
    } catch {
      // Tolerancia si la migración Fase 5 aún no se ha aplicado en BD
    }
  }

  for (const item of enrichedItems) {
    const sr = surpriseStateMap.get(item.id);
    if (sr) {
      item.surprise_state = {
        ...sr,
        label: SURPRISE_STATE_LABELS[sr.state] || sr.state
      };
    }
  }

  // Cargar invitaciones activas si el usuario es OWNER (RLS protege la tabla)
  let activeInvites = [];
  if (wishlist.owner_user_id === userId) {
    try {
      const { data: invRows, error: invError } = await supabase
        .from('wishlist_invitations')
        .select('id, role, expires_at, created_at')
        .eq('wishlist_id', wishlistId)
        .is('used_at', null)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false });
      if (!invError) activeInvites = invRows || [];
    } catch {
      activeInvites = [];
    }
  }

  // Agrupar lotes de estilo (batch_id) sobre allItems para mostrar siempre los 3 ítems
  const batchesMap = new Map();
  for (const item of allItems || []) {
    if (!item.batch_id) continue;
    if (!batchesMap.has(item.batch_id)) {
      batchesMap.set(item.batch_id, {
        batch_id: item.batch_id,
        items: [],
        resolved: false,
        chosen_item_id: null,
        proposed_by_name: usersMap.get(item.proposed_by_user_id)?.display_name || 'Usuario',
        created_at: item.created_at
      });
    }
    const batch = batchesMap.get(item.batch_id);
    batch.items.push({
      ...item,
      status_label: ITEM_STATUS_LABELS[item.status] || item.status,
      proposed_by_name: usersMap.get(item.proposed_by_user_id)?.display_name || 'Usuario'
    });
    if (item.status === 'SELECTED' || item.status === 'PURCHASED') {
      batch.resolved = true;
      batch.chosen_item_id = item.id;
    }
  }

  return {
    wishlist: {
      ...wishlist,
      owner_display_name: usersMap.get(wishlist.owner_user_id)?.display_name || 'Usuario',
      is_owner: wishlist.owner_user_id === userId
    },
    myMembership,
    members: (members || []).map((m) => ({
      ...m,
      display_name: usersMap.get(m.user_id)?.display_name || 'Usuario'
    })),
    items: enrichedItems,
    batches: [...batchesMap.values()].sort(
      (a, b) => new Date(b.created_at) - new Date(a.created_at)
    ),
    availableLabels,
    selectedLabel: normalizedFilter,
    activeInvites,
    statusLabels: ITEM_STATUS_LABELS,
    surpriseStateLabels: SURPRISE_STATE_LABELS
  };
}

async function renderWishlist(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).redirect('/home?error=Wishlist+inv%C3%A1lida');
    }

    const viewMode = req.query.view === 'list' ? 'list' : 'grid';
    const detail = await loadWishlistDetail(req.supabase, req.user.id, id, req.query.label);

    if (!detail) {
      return res.status(404).redirect('/home?error=Wishlist+no+encontrada+o+sin+acceso');
    }

    const inviteToken = typeof req.query.invite === 'string' && /^[a-f0-9]{16,128}$/i.test(req.query.invite)
      ? req.query.invite
      : null;
    const generatedInviteUrl = inviteToken
      ? `${getPublicBaseUrl(req)}/invite/${inviteToken}`
      : null;

    return res.render('Pages/logged/wishlist', {
      title: `${detail.wishlist.title} - Couple Wish`,
      activePage: 'wishlists',
      viewMode,
      ...detail,
      canEdit: ['OWNER', 'EDITOR'].includes(detail.myMembership?.role),
      generatedInviteUrl,
      flashOk: req.query.ok || null,
      flashError: req.query.error || null
    });
  } catch (err) {
    return next(err);
  }
}

async function getWishlistByIdApi(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de wishlist inválido' });
    }

    const detail = await loadWishlistDetail(req.supabase, req.user.id, id, req.query.label);
    if (!detail) {
      return res.status(404).json({ error: 'Wishlist no encontrada o sin acceso' });
    }

    return res.json(detail);
  } catch (err) {
    return next(err);
  }
}

async function createWishlist(req, res, next) {
  try {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';

    if (!title || title.length > 120) {
      const msg = 'El título es obligatorio (máximo 120 caracteres).';
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/home?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase
      .from('wishlists')
      .insert({
        owner_user_id: req.user.id,
        title
      })
      .select('id, owner_user_id, title, created_at')
      .single();

    if (error) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: error.message });
      }
      return res.redirect(`/home?error=${encodeURIComponent(error.message)}`);
    }

    if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
      return res.status(201).json({ wishlist: data });
    }

    return res.redirect(`/wishlists/${data.id}?ok=${encodeURIComponent('Wishlist creada')}`);
  } catch (err) {
    return next(err);
  }
}

async function updateMemberHomeVisibility(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de wishlist inválido' });
    }

    const rawHidden = req.body.is_hidden_from_home;
    const isHidden = rawHidden === true || rawHidden === 'true' || rawHidden === '1';

    const { data, error } = await req.supabase
      .from('wishlist_members')
      .update({ is_hidden_from_home: isHidden })
      .eq('wishlist_id', id)
      .eq('user_id', req.user.id)
      .select('wishlist_id, user_id, role, is_hidden_from_home')
      .single();

    if (error) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: error.message });
      }
      return res.redirect(`/home?error=${encodeURIComponent(error.message)}`);
    }

    if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
      return res.json({ membership: data });
    }

    const msg = isHidden ? 'Lista ocultada de Inicio' : 'Lista visible en Inicio';
    return res.redirect(`/home?ok=${encodeURIComponent(msg)}`);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  ITEM_STATUS_LABELS,
  SURPRISE_STATE_LABELS,
  isUuid,
  fetchUsersMap,
  loadHomeWishlists,
  renderHome,
  getWishlistsApi,
  renderWishlist,
  getWishlistByIdApi,
  createWishlist,
  updateMemberHomeVisibility
};
