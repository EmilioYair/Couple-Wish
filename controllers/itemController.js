const { wantsJson } = require('../middlewares/authMiddleware');
const {
  ITEM_STATUS_LABELS,
  SURPRISE_STATE_LABELS,
  isUuid,
  fetchUsersMap
} = require('./wishlistController');
const { extractProductMetadata } = require('../services/metadataExtractor');
const { normalizeImageUrl, uploadItemImageToStorage } = require('../services/imageUpload');

const ALLOWED_ITEM_STATUSES = [
  'PROPOSED_BATCH',
  'IN_REVIEW',
  'SELECTED',
  'PURCHASED',
  'FEEDBACK_REJECTED'
];

const ALLOWED_STOCK_STATUSES = ['IN_STOCK', 'OUT_OF_STOCK', 'UNKNOWN'];

async function loadItemDetail(supabase, userId, itemId) {
  const { data: item, error: itemError } = await supabase
    .from('items')
    .select('id, wishlist_id, proposed_by_user_id, label, title, status, batch_id, image_url, created_at')
    .eq('id', itemId)
    .maybeSingle();

  if (itemError) throw itemError;
  if (!item) return null;

  const [
    { data: wishlist, error: wlError },
    { data: myMembership },
    { data: links, error: linksError },
    { data: comments, error: commentsError }
  ] = await Promise.all([
    supabase
      .from('wishlists')
      .select('id, owner_user_id, title')
      .eq('id', item.wishlist_id)
      .single(),
    supabase
      .from('wishlist_members')
      .select('role, is_hidden_from_home')
      .eq('wishlist_id', item.wishlist_id)
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('item_purchase_links')
      .select('id, item_id, url, price_amount, currency, stock_status, checked_at')
      .eq('item_id', itemId)
      .order('checked_at', { ascending: false, nullsFirst: false }),
    supabase
      .from('item_comments')
      .select('id, item_id, author_user_id, body, is_surprise_hidden, created_at')
      .eq('item_id', itemId)
      .order('created_at', { ascending: true })
  ]);

  if (wlError) throw wlError;
  if (linksError) throw linksError;
  if (commentsError) throw commentsError;

  const usersMap = await fetchUsersMap(supabase, [
    item.proposed_by_user_id,
    wishlist?.owner_user_id,
    ...(comments || []).map((c) => c.author_user_id)
  ]);

  const isOwner = wishlist.owner_user_id === userId;
  const canEdit = ['OWNER', 'EDITOR'].includes(myMembership?.role);
  const canDelete = isOwner || item.proposed_by_user_id === userId;
  const canSetSurpriseState = !isOwner && myMembership?.role === 'EDITOR';

  // Estado secreto de regalo (solo consultado por no-owner; además protegido por RLS)
  let surpriseState = null;
  if (!isOwner) {
    try {
      const { data: sr, error: srError } = await supabase
        .from('item_surprise_state')
        .select('item_id, reserved_by_user_id, state, updated_at')
        .eq('item_id', itemId)
        .maybeSingle();
      if (!srError && sr) {
        surpriseState = {
          ...sr,
          label: SURPRISE_STATE_LABELS[sr.state] || sr.state,
          is_mine: sr.reserved_by_user_id === userId
        };
      }
    } catch {
      surpriseState = null;
    }
  }

  return {
    item: {
      ...item,
      status_label: ITEM_STATUS_LABELS[item.status] || item.status,
      proposed_by_name: usersMap.get(item.proposed_by_user_id)?.display_name || 'Usuario'
    },
    wishlist: {
      ...wishlist,
      is_owner: isOwner,
      owner_display_name: usersMap.get(wishlist.owner_user_id)?.display_name || 'Usuario'
    },
    myMembership,
    canEdit,
    canDelete,
    canSetSurpriseState,
    surpriseState,
    statusLabels: ITEM_STATUS_LABELS,
    surpriseStateLabels: SURPRISE_STATE_LABELS,
    links: links || [],
    comments: (comments || []).map((c) => ({
      ...c,
      author_name: usersMap.get(c.author_user_id)?.display_name || 'Usuario',
      is_author: c.author_user_id === userId
    }))
  };
}

async function renderItemDetail(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).redirect('/home?error=Item+inv%C3%A1lido');
    }

    const detail = await loadItemDetail(req.supabase, req.user.id, id);
    if (!detail) {
      return res.status(404).redirect('/home?error=Item+no+encontrado+o+sin+acceso');
    }

    return res.render('Pages/logged/item-detalle', {
      title: `${detail.item.title} - Wishlist En Pareja`,
      activePage: 'wishlists',
      ...detail,
      allowedStatuses: ALLOWED_ITEM_STATUSES,
      allowedStockStatuses: ALLOWED_STOCK_STATUSES,
      flashOk: req.query.ok || null,
      flashError: req.query.error || null
    });
  } catch (err) {
    return next(err);
  }
}

async function getItemApi(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const detail = await loadItemDetail(req.supabase, req.user.id, id);
    if (!detail) {
      return res.status(404).json({ error: 'Ítem no encontrado o sin acceso' });
    }

    return res.json(detail);
  } catch (err) {
    return next(err);
  }
}

async function createItem(req, res, next) {
  try {
    const { wishlistId } = req.params;
    if (!isUuid(wishlistId)) {
      return res.status(400).json({ error: 'ID de wishlist inválido' });
    }

    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const label = typeof req.body.label === 'string' && req.body.label.trim()
      ? req.body.label.trim().slice(0, 50)
      : null;
    const status = ALLOWED_ITEM_STATUSES.includes(req.body.status)
      ? req.body.status
      : 'IN_REVIEW';
    const imageCheck = normalizeImageUrl(req.body.image_url);

    if (!imageCheck.ok) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: imageCheck.error });
      }
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(imageCheck.error)}`);
    }

    if (!title || title.length > 160) {
      const msg = 'El nombre del ítem es obligatorio (máximo 160 caracteres).';
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase
      .from('items')
      .insert({
        wishlist_id: wishlistId,
        proposed_by_user_id: req.user.id,
        label,
        title,
        status,
        image_url: imageCheck.value
      })
      .select('id, wishlist_id, proposed_by_user_id, label, title, status, batch_id, image_url, created_at')
      .single();

    if (error) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(error.message)}`);
    }

    // Si se proporcionó enlace de tienda al crear el ítem, guardarlo en item_purchase_links
    const purchaseUrl = typeof req.body.purchase_url === 'string' ? req.body.purchase_url.trim() : '';
    if (purchaseUrl && /^https?:\/\//i.test(purchaseUrl)) {
      let priceAmount = null;
      if (req.body.price_amount !== undefined && req.body.price_amount !== '') {
        const parsedPrice = Number(req.body.price_amount);
        if (!Number.isNaN(parsedPrice) && parsedPrice >= 0) {
          priceAmount = parsedPrice;
        }
      }
      const currencyRaw = typeof req.body.currency === 'string' ? req.body.currency.trim().toUpperCase() : 'MXN';
      const currency = /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : 'MXN';
      const stockStatus = ALLOWED_STOCK_STATUSES.includes(req.body.stock_status)
        ? req.body.stock_status
        : 'UNKNOWN';

      await req.supabase
        .from('item_purchase_links')
        .insert({
          item_id: data.id,
          url: purchaseUrl,
          price_amount: priceAmount,
          currency,
          stock_status: stockStatus,
          checked_at: new Date().toISOString()
        });
    }

    if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
      return res.status(201).json({ item: data });
    }

    return res.redirect(`/wishlists/${wishlistId}?ok=${encodeURIComponent('Ítem agregado')}`);
  } catch (err) {
    return next(err);
  }
}

async function updateItemStatus(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const status = req.body.status;
    if (!ALLOWED_ITEM_STATUSES.includes(status)) {
      const msg = 'Estado no válido.';
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase
      .from('items')
      .update({ status })
      .eq('id', id)
      .select('id, status')
      .single();

    if (error) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
      return res.json({ item: data });
    }

    return res.redirect(`/items/${id}?ok=${encodeURIComponent('Estado actualizado')}`);
  } catch (err) {
    return next(err);
  }
}

async function addPurchaseLink(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const url = typeof req.body.url === 'string' ? req.body.url.trim() : '';
    const currencyRaw = typeof req.body.currency === 'string' ? req.body.currency.trim().toUpperCase() : 'MXN';
    const currency = /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : 'MXN';
    const stockStatus = ALLOWED_STOCK_STATUSES.includes(req.body.stock_status)
      ? req.body.stock_status
      : 'UNKNOWN';

    let priceAmount = null;
    if (req.body.price_amount !== undefined && req.body.price_amount !== '') {
      const parsed = Number(req.body.price_amount);
      if (Number.isNaN(parsed) || parsed < 0) {
        const msg = 'El precio debe ser un número mayor o igual a 0.';
        if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
          return res.status(400).json({ error: msg });
        }
        return res.redirect(`/items/${id}?error=${encodeURIComponent(msg)}`);
      }
      priceAmount = parsed;
    }

    if (!/^https?:\/\//i.test(url)) {
      const msg = 'La URL debe iniciar con http:// o https://.';
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase
      .from('item_purchase_links')
      .insert({
        item_id: id,
        url,
        price_amount: priceAmount,
        currency,
        stock_status: stockStatus,
        checked_at: new Date().toISOString()
      })
      .select('id, item_id, url, price_amount, currency, stock_status, checked_at')
      .single();

    if (error) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    // Si el usuario también trajo o pegó image_url (ej. de Autocompletar OG/JSON-LD), la guardamos
    const imageCheck = normalizeImageUrl(req.body.image_url);
    if (imageCheck.ok && imageCheck.value) {
      await req.supabase
        .from('items')
        .update({ image_url: imageCheck.value })
        .eq('id', id);
    }

    if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
      return res.status(201).json({ link: data, image_url: imageCheck.ok ? imageCheck.value : null });
    }

    const okMsg = imageCheck.ok && imageCheck.value
      ? 'Enlace e imagen guardados'
      : 'Enlace guardado';
    return res.redirect(`/items/${id}?ok=${encodeURIComponent(okMsg)}`);
  } catch (err) {
    return next(err);
  }
}

async function addComment(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
    const isSurpriseHidden =
      req.body.is_surprise_hidden === true ||
      req.body.is_surprise_hidden === 'true' ||
      req.body.is_surprise_hidden === 'on' ||
      req.body.is_surprise_hidden === '1';

    if (!body || body.length > 2000) {
      const msg = 'El comentario es obligatorio (máximo 2000 caracteres).';
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase
      .from('item_comments')
      .insert({
        item_id: id,
        author_user_id: req.user.id,
        body,
        is_surprise_hidden: isSurpriseHidden
      })
      .select('id, item_id, author_user_id, body, is_surprise_hidden, created_at')
      .single();

    if (error) {
      if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    if (wantsJson(req) && req.headers.accept?.includes('application/json')) {
      return res.status(201).json({ comment: data });
    }

    return res.redirect(`/items/${id}?ok=${encodeURIComponent('Comentario publicado')}`);
  } catch (err) {
    return next(err);
  }
}

async function extractLinkMetadataApi(req, res) {
  const url = typeof req.body.url === 'string' ? req.body.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).json({
      ok: false,
      fallback: true,
      error: 'La URL debe iniciar con http:// o https://.'
    });
  }

  const metadata = await extractProductMetadata(url);
  return res.status(metadata.ok ? 200 : 200).json(metadata);
}

async function refreshPurchaseLink(req, res, next) {
  try {
    const { linkId } = req.params;
    const itemIdHint = typeof req.body.item_id === 'string' && isUuid(req.body.item_id)
      ? req.body.item_id
      : null;

    if (!isUuid(linkId)) {
      return res.status(400).json({ error: 'ID de enlace inválido' });
    }

    const { data: existing, error: fetchError } = await req.supabase
      .from('item_purchase_links')
      .select('id, item_id, url, price_amount, currency, stock_status, checked_at')
      .eq('id', linkId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!existing) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(404).json({ error: 'Enlace no encontrado o sin acceso' });
      }
      return res.redirect(itemIdHint ? `/items/${itemIdHint}?error=Enlace+no+encontrado` : '/home');
    }

    const metadata = await extractProductMetadata(existing.url, { skipCache: true });

    if (!metadata.ok) {
      // Fallback: conservar último snapshot válido de precio/moneda y solo avisar al usuario
      const msg = `No se pudo actualizar automáticamente (${metadata.error}). Se conservó el último snapshot válido.`;
      if (req.headers.accept?.includes('application/json')) {
        return res.json({ ok: false, fallback: true, link: existing, error: metadata.error });
      }
      return res.redirect(`/items/${existing.item_id}?error=${encodeURIComponent(msg)}`);
    }

    const updatePayload = {
      checked_at: metadata.checked_at,
      price_amount: metadata.price_amount !== null ? metadata.price_amount : existing.price_amount,
      currency: metadata.currency || existing.currency,
      stock_status: metadata.stock_status !== 'UNKNOWN' ? metadata.stock_status : existing.stock_status
    };

    const { data: updated, error: updateError } = await req.supabase
      .from('item_purchase_links')
      .update(updatePayload)
      .eq('id', linkId)
      .select('id, item_id, url, price_amount, currency, stock_status, checked_at')
      .single();

    if (updateError) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: updateError.message });
      }
      return res.redirect(`/items/${existing.item_id}?error=${encodeURIComponent(updateError.message)}`);
    }

    // Si el ítem aún no tiene image_url y la tienda expone og:image / JSON-LD image, guardarla
    if (metadata.image) {
      const imgCheck = normalizeImageUrl(metadata.image);
      if (imgCheck.ok && imgCheck.value) {
        const { data: currentItem } = await req.supabase
          .from('items')
          .select('image_url')
          .eq('id', existing.item_id)
          .maybeSingle();
        if (currentItem && !currentItem.image_url) {
          await req.supabase
            .from('items')
            .update({ image_url: imgCheck.value })
            .eq('id', existing.item_id);
        }
      }
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, fallback: false, link: updated, metadata });
    }

    return res.redirect(
      `/items/${existing.item_id}?ok=${encodeURIComponent('Snapshot de enlace actualizado')}`
    );
  } catch (err) {
    return next(err);
  }
}

async function updateItemImage(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const imageCheck = normalizeImageUrl(req.body.image_url);
    if (!imageCheck.ok) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: imageCheck.error });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(imageCheck.error)}`);
    }

    const { data, error } = await req.supabase
      .from('items')
      .update({ image_url: imageCheck.value })
      .eq('id', id)
      .select('id, image_url')
      .single();

    if (error) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, item: data });
    }

    const msg = imageCheck.value ? 'Imagen actualizada' : 'Imagen eliminada';
    return res.redirect(`/items/${id}?ok=${encodeURIComponent(msg)}`);
  } catch (err) {
    return next(err);
  }
}

async function uploadWishlistImageApi(req, res, next) {
  try {
    const { wishlistId } = req.params;
    if (!isUuid(wishlistId)) {
      return res.status(400).json({ ok: false, error: 'ID de wishlist inválido' });
    }

    const upload = await uploadItemImageToStorage(
      req.supabase,
      wishlistId,
      req.body,
      req.headers['content-type']
    );

    if (!upload.ok) {
      return res.status(400).json(upload);
    }

    return res.status(201).json(upload);
  } catch (err) {
    return next(err);
  }
}

async function uploadItemImageApi(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ ok: false, error: 'ID de ítem inválido' });
    }

    const { data: item, error: itemError } = await req.supabase
      .from('items')
      .select('id, wishlist_id')
      .eq('id', id)
      .maybeSingle();

    if (itemError) throw itemError;
    if (!item) {
      return res.status(404).json({ ok: false, error: 'Ítem no encontrado o sin acceso' });
    }

    const upload = await uploadItemImageToStorage(
      req.supabase,
      item.wishlist_id,
      req.body,
      req.headers['content-type']
    );

    if (!upload.ok) {
      return res.status(400).json(upload);
    }

    const { error: updateError } = await req.supabase
      .from('items')
      .update({ image_url: upload.image_url })
      .eq('id', id);

    if (updateError) {
      return res.status(403).json({ ok: false, error: updateError.message });
    }

    return res.status(201).json(upload);
  } catch (err) {
    return next(err);
  }
}

async function updateItem(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    const label = typeof req.body.label === 'string' && req.body.label.trim()
      ? req.body.label.trim().slice(0, 50)
      : null;

    if (!title || title.length > 160) {
      const msg = 'El nombre del ítem es obligatorio (máximo 160 caracteres).';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(msg)}`);
    }

    const updatePayload = { title, label };

    if (req.body.image_url !== undefined) {
      const imageCheck = normalizeImageUrl(req.body.image_url);
      if (!imageCheck.ok) {
        if (req.headers.accept?.includes('application/json')) {
          return res.status(400).json({ error: imageCheck.error });
        }
        return res.redirect(`/items/${id}?error=${encodeURIComponent(imageCheck.error)}`);
      }
      updatePayload.image_url = imageCheck.value;
    }

    const { data, error } = await req.supabase
      .from('items')
      .update(updatePayload)
      .eq('id', id)
      .select('id, title, label, image_url, status')
      .single();

    if (error) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, item: data });
    }

    return res.redirect(`/items/${id}?ok=${encodeURIComponent('Ítem actualizado')}`);
  } catch (err) {
    return next(err);
  }
}

async function deleteItem(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const { data: existing, error: fetchError } = await req.supabase
      .from('items')
      .select('id, wishlist_id')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!existing) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(404).json({ error: 'Ítem no encontrado o sin acceso' });
      }
      return res.redirect('/home?error=' + encodeURIComponent('Ítem no encontrado o sin acceso'));
    }

    const { error } = await req.supabase
      .from('items')
      .delete()
      .eq('id', id);

    if (error) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, deleted_id: id, wishlist_id: existing.wishlist_id });
    }

    return res.redirect(`/wishlists/${existing.wishlist_id}?ok=${encodeURIComponent('Ítem eliminado')}`);
  } catch (err) {
    return next(err);
  }
}

async function updatePurchaseLink(req, res, next) {
  try {
    const { linkId } = req.params;
    const itemIdHint = typeof req.body.item_id === 'string' && isUuid(req.body.item_id)
      ? req.body.item_id
      : null;

    if (!isUuid(linkId)) {
      return res.status(400).json({ error: 'ID de enlace inválido' });
    }

    const url = typeof req.body.url === 'string' ? req.body.url.trim() : '';
    const currencyRaw = typeof req.body.currency === 'string' ? req.body.currency.trim().toUpperCase() : 'MXN';
    const currency = /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : 'MXN';
    const stockStatus = ALLOWED_STOCK_STATUSES.includes(req.body.stock_status)
      ? req.body.stock_status
      : 'UNKNOWN';

    let priceAmount = null;
    if (req.body.price_amount !== undefined && req.body.price_amount !== '') {
      const parsed = Number(req.body.price_amount);
      if (Number.isNaN(parsed) || parsed < 0) {
        const msg = 'El precio debe ser un número mayor o igual a 0.';
        if (req.headers.accept?.includes('application/json')) {
          return res.status(400).json({ error: msg });
        }
        return res.redirect(itemIdHint ? `/items/${itemIdHint}?error=${encodeURIComponent(msg)}` : '/home');
      }
      priceAmount = parsed;
    }

    if (!/^https?:\/\//i.test(url)) {
      const msg = 'La URL debe iniciar con http:// o https://.';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(itemIdHint ? `/items/${itemIdHint}?error=${encodeURIComponent(msg)}` : '/home');
    }

    const { data, error } = await req.supabase
      .from('item_purchase_links')
      .update({
        url,
        price_amount: priceAmount,
        currency,
        stock_status: stockStatus,
        checked_at: new Date().toISOString()
      })
      .eq('id', linkId)
      .select('id, item_id, url, price_amount, currency, stock_status, checked_at')
      .single();

    if (error) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(itemIdHint ? `/items/${itemIdHint}?error=${encodeURIComponent(error.message)}` : '/home');
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, link: data });
    }

    return res.redirect(`/items/${data.item_id}?ok=${encodeURIComponent('Enlace actualizado')}`);
  } catch (err) {
    return next(err);
  }
}

async function deletePurchaseLink(req, res, next) {
  try {
    const { linkId } = req.params;
    const itemIdHint = typeof req.body.item_id === 'string' && isUuid(req.body.item_id)
      ? req.body.item_id
      : null;

    if (!isUuid(linkId)) {
      return res.status(400).json({ error: 'ID de enlace inválido' });
    }

    const { data: existing, error: fetchError } = await req.supabase
      .from('item_purchase_links')
      .select('id, item_id')
      .eq('id', linkId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!existing) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(404).json({ error: 'Enlace no encontrado o sin acceso' });
      }
      return res.redirect(itemIdHint ? `/items/${itemIdHint}?error=Enlace+no+encontrado` : '/home');
    }

    const { error } = await req.supabase
      .from('item_purchase_links')
      .delete()
      .eq('id', linkId);

    if (error) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${existing.item_id}?error=${encodeURIComponent(error.message)}`);
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, deleted_id: linkId });
    }

    return res.redirect(`/items/${existing.item_id}?ok=${encodeURIComponent('Enlace eliminado')}`);
  } catch (err) {
    return next(err);
  }
}

async function updateSurpriseState(req, res, next) {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(400).json({ error: 'ID de ítem inválido' });
    }

    const action = typeof req.body.state === 'string' ? req.body.state.trim().toUpperCase() : '';
    if (!['RESERVED', 'PURCHASED', 'CLEAR'].includes(action)) {
      const msg = 'Acción de estado sorpresa inválida.';
      if (req.headers.accept?.includes('application/json')) {
        return res.status(400).json({ error: msg });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(msg)}`);
    }

    if (action === 'CLEAR') {
      const { error } = await req.supabase
        .from('item_surprise_state')
        .delete()
        .eq('item_id', id);

      if (error) {
        if (req.headers.accept?.includes('application/json')) {
          return res.status(403).json({ error: error.message });
        }
        return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
      }

      if (req.headers.accept?.includes('application/json')) {
        return res.json({ ok: true, surprise_state: null });
      }
      return res.redirect(`/items/${id}?ok=${encodeURIComponent('Reserva secreta eliminada')}`);
    }

    const { data, error } = await req.supabase
      .from('item_surprise_state')
      .upsert(
        {
          item_id: id,
          reserved_by_user_id: req.user.id,
          state: action,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'item_id' }
      )
      .select('item_id, reserved_by_user_id, state, updated_at')
      .single();

    if (error) {
      if (req.headers.accept?.includes('application/json')) {
        return res.status(403).json({ error: error.message });
      }
      return res.redirect(`/items/${id}?error=${encodeURIComponent(error.message)}`);
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ ok: true, surprise_state: data });
    }

    const okMsg = action === 'PURCHASED'
      ? 'Marcado como comprado en secreto (oculto al dueño)'
      : 'Reservado en secreto (oculto al dueño)';
    return res.redirect(`/items/${id}?ok=${encodeURIComponent(okMsg)}`);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  ALLOWED_ITEM_STATUSES,
  ALLOWED_STOCK_STATUSES,
  renderItemDetail,
  getItemApi,
  createItem,
  updateItem,
  deleteItem,
  updateItemStatus,
  updateItemImage,
  uploadWishlistImageApi,
  uploadItemImageApi,
  addPurchaseLink,
  updatePurchaseLink,
  deletePurchaseLink,
  updateSurpriseState,
  extractLinkMetadataApi,
  refreshPurchaseLink,
  addComment
};
