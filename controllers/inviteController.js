const { isUuid } = require('./wishlistController');

function expectsJson(req) {
  return Boolean(req.headers.accept && req.headers.accept.includes('application/json'));
}

async function createInvite(req, res, next) {
  try {
    const wishlistId = req.params.id;
    if (!isUuid(wishlistId)) {
      return res.status(400).json({ error: 'ID de wishlist inválido' });
    }

    const role = req.body.role === 'VIEWER' ? 'VIEWER' : 'EDITOR';
    const rawHours = Number(req.body.expires_hours || 72);
    const expiresHours = Number.isInteger(rawHours) && rawHours >= 1 && rawHours <= 720
      ? rawHours
      : 72;

    const { data, error } = await req.supabase.rpc('create_wishlist_invite', {
      p_wishlist_id: wishlistId,
      p_role: role,
      p_expires_hours: expiresHours
    });

    if (error) {
      if (expectsJson(req)) return res.status(403).json({ error: error.message });
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(error.message)}`);
    }

    const configuredAppUrl = typeof process.env.APP_URL === 'string'
      ? process.env.APP_URL.trim().replace(/\/+$/, '')
      : '';
    const baseUrl = configuredAppUrl && /^https?:\/\//i.test(configuredAppUrl)
      ? configuredAppUrl
      : `${req.protocol}://${req.get('host')}`;
    const inviteUrl = `${baseUrl}/invite/${data.token}`;

    if (expectsJson(req)) {
      return res.status(201).json({ invite: { ...data, invite_url: inviteUrl } });
    }

    return res.redirect(
      `/wishlists/${wishlistId}?ok=${encodeURIComponent('Invitación generada')}&invite=${encodeURIComponent(data.token)}`
    );
  } catch (err) {
    return next(err);
  }
}

async function renderAcceptInvite(req, res) {
  const token = typeof req.params.token === 'string' ? req.params.token.trim() : '';
  const validFormat = /^[a-f0-9]{16,128}$/i.test(token);

  return res.render('Pages/logged/invite-accept', {
    title: 'Aceptar invitación - Wishlist En Pareja',
    activePage: 'home',
    token,
    validFormat,
    flashError: req.query.error || null
  });
}

async function acceptInvite(req, res, next) {
  try {
    const token = typeof req.params.token === 'string' ? req.params.token.trim() : '';
    if (!/^[a-f0-9]{16,128}$/i.test(token)) {
      const msg = 'Token de invitación inválido.';
      if (expectsJson(req)) return res.status(400).json({ error: msg });
      return res.redirect(`/invite/${encodeURIComponent(token)}?error=${encodeURIComponent(msg)}`);
    }

    const { data, error } = await req.supabase.rpc('accept_wishlist_invite', {
      p_token: token
    });

    if (error) {
      if (expectsJson(req)) return res.status(400).json({ error: error.message });
      return res.redirect(`/invite/${encodeURIComponent(token)}?error=${encodeURIComponent(error.message)}`);
    }

    if (expectsJson(req)) {
      return res.json({ result: data });
    }

    const msg = data?.already_member
      ? `Ya eras miembro de "${data.wishlist_title}".`
      : `Te uniste a "${data.wishlist_title}" como ${data.role}.`;

    return res.redirect(`/wishlists/${data.wishlist_id}?ok=${encodeURIComponent(msg)}`);
  } catch (err) {
    return next(err);
  }
}

async function revokeInvite(req, res, next) {
  try {
    const wishlistId = req.params.id;
    const inviteId = req.params.inviteId;
    if (!isUuid(wishlistId) || !isUuid(inviteId)) {
      return res.status(400).json({ error: 'ID inválido' });
    }

    const { error } = await req.supabase
      .from('wishlist_invitations')
      .delete()
      .eq('id', inviteId)
      .eq('wishlist_id', wishlistId);

    if (error) {
      if (expectsJson(req)) return res.status(403).json({ error: error.message });
      return res.redirect(`/wishlists/${wishlistId}?error=${encodeURIComponent(error.message)}`);
    }

    if (expectsJson(req)) {
      return res.json({ ok: true });
    }

    return res.redirect(`/wishlists/${wishlistId}?ok=${encodeURIComponent('Invitación revocada')}`);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  createInvite,
  revokeInvite,
  renderAcceptInvite,
  acceptInvite
};
