const { isUuid } = require('./wishlistController');

function expectsJson(req) {
  return Boolean(req.headers.accept && req.headers.accept.includes('application/json'));
}

function parseBatchItems(body) {
  if (Array.isArray(body.items)) {
    return body.items.map((item) => ({
      title: typeof item?.title === 'string' ? item.title.trim() : '',
      label: typeof item?.label === 'string' ? item.label.trim() : ''
    }));
  }

  // Soporte directo para formulario SSR con 3 pares de campos
  return [1, 2, 3].map((idx) => ({
    title: typeof body[`title_${idx}`] === 'string' ? body[`title_${idx}`].trim() : '',
    label: typeof body[`label_${idx}`] === 'string' ? body[`label_${idx}`].trim() : ''
  }));
}

async function proposeBatch(req, res, next) {
  try {
    const { wishlistId } = req.params;
    if (!isUuid(wishlistId)) {
      return res.status(400).json({ error: 'ID de wishlist inválido' });
    }

    const items = parseBatchItems(req.body);
    if (items.length !== 3 || items.some((i) => !i.title || i.title.length > 160)) {
      const msg = 'Debes proporcionar exactamente 3 ítems con título válido (máx. 160 caracteres).';
      if (expectsJson(req)) return res.status(400).json({ error: msg });
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase.rpc('propose_style_batch', {
      p_wishlist_id: wishlistId,
      p_items: items
    });

    if (error) {
      if (expectsJson(req)) return res.status(400).json({ error: error.message });
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(error.message)}`);
    }

    if (expectsJson(req)) {
      return res.status(201).json({ batch: data });
    }

    return res.redirect(
      `/wishlists/${wishlistId}?ok=${encodeURIComponent('Lote de 3 ítems propuesto para curaduría')}`
    );
  } catch (err) {
    return next(err);
  }
}

async function reviewBatch(req, res, next) {
  try {
    const { batchId } = req.params;
    const wishlistId = typeof req.body.wishlist_id === 'string' && isUuid(req.body.wishlist_id)
      ? req.body.wishlist_id
      : null;

    if (!isUuid(batchId)) {
      return res.status(400).json({ error: 'ID de lote inválido' });
    }

    const selectedItemId = req.body.selected_item_id;
    if (!isUuid(selectedItemId)) {
      const msg = 'Selecciona exactamente 1 prenda del lote.';
      if (expectsJson(req)) return res.status(400).json({ error: msg });
      return res.redirect(wishlistId ? `/wishlists/${wishlistId}?error=${encodeURIComponent(msg)}` : '/home');
    }

    const newStatus = req.body.new_status === 'PURCHASED' ? 'PURCHASED' : 'SELECTED';
    const feedbackNote = typeof req.body.feedback_note === 'string'
      ? req.body.feedback_note.trim()
      : '';
    const isSurpriseHidden =
      req.body.is_surprise_hidden === true ||
      req.body.is_surprise_hidden === 'true' ||
      req.body.is_surprise_hidden === 'on' ||
      req.body.is_surprise_hidden === '1';

    const { data, error } = await req.supabase.rpc('review_style_batch', {
      p_batch_id: batchId,
      p_selected_item_id: selectedItemId,
      p_new_status: newStatus,
      p_feedback_note: feedbackNote || null,
      p_is_surprise_hidden: isSurpriseHidden
    });

    if (error) {
      if (expectsJson(req)) return res.status(409).json({ error: error.message });
      return res.redirect(
        wishlistId
          ? `/wishlists/${wishlistId}?error=${encodeURIComponent(error.message)}`
          : `/home?error=${encodeURIComponent(error.message)}`
      );
    }

    if (expectsJson(req)) {
      return res.json({ result: data });
    }

    const targetWishlist = data?.wishlist_id || wishlistId;
    const msg = newStatus === 'PURCHASED'
      ? 'Prenda marcada como comprada y las otras 2 descartadas.'
      : 'Prenda seleccionada y las otras 2 descartadas con feedback.';

    return res.redirect(
      targetWishlist
        ? `/wishlists/${targetWishlist}?ok=${encodeURIComponent(msg)}`
        : `/home?ok=${encodeURIComponent(msg)}`
    );
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  proposeBatch,
  reviewBatch
};
