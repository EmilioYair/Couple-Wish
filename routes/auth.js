const express = require('express');
const { createPublicClient, isSupabaseConfigured } = require('../bd/supabase');
const {
  setAuthCookies,
  clearAuthCookies,
  sanitizeNextUrl,
  requireAuth
} = require('../middlewares/authMiddleware');
const { logEvent } = require('../middlewares/observability');

const router = express.Router();

function expectsJson(req) {
  return Boolean(req.headers.accept && req.headers.accept.includes('application/json'));
}

router.post('/register', async (req, res) => {
  if (!isSupabaseConfigured()) {
    const msg = 'Configura SUPABASE_URL y SUPABASE_ANON_KEY en .env antes de registrarte.';
    if (expectsJson(req)) return res.status(503).json({ error: msg });
    return res.redirect(`/registro?error=${encodeURIComponent(msg)}`);
  }

  const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const displayName = typeof req.body.display_name === 'string' ? req.body.display_name.trim() : '';

  if (!email || !password || password.length < 6 || !displayName) {
    const msg = 'Completa nombre, correo y contraseña (mínimo 6 caracteres).';
    if (expectsJson(req)) return res.status(400).json({ error: msg });
    return res.redirect(`/registro?error=${encodeURIComponent(msg)}`);
  }

  try {
    const supabase = createPublicClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName }
      }
    });

    if (error) {
      logEvent('warn', 'auth_register_failed', {
        request_id: req.requestId || null,
        status: error.status || null,
        code: error.code || null,
        message: error.message
      });
      if (expectsJson(req)) return res.status(400).json({ error: error.message });
      return res.redirect(`/registro?error=${encodeURIComponent(error.message)}`);
    }

    if (data?.session) {
      setAuthCookies(res, data.session);
      if (expectsJson(req)) return res.status(201).json({ user: data.user });
      const nextUrl = sanitizeNextUrl(req.body.next) || '/home';
      const sep = nextUrl.includes('?') ? '&' : '?';
      return res.redirect(`${nextUrl}${sep}ok=${encodeURIComponent('Cuenta creada')}`);
    }

    const nextSuffix = sanitizeNextUrl(req.body.next)
      ? `&next=${encodeURIComponent(sanitizeNextUrl(req.body.next))}`
      : '';
    const msg = 'Cuenta creada. Revisa tu correo si Supabase requiere confirmación.';
    if (expectsJson(req)) return res.status(201).json({ message: msg, user: data?.user || null });
    return res.redirect(`/login?ok=${encodeURIComponent(msg)}${nextSuffix}`);
  } catch (err) {
    if (expectsJson(req)) return res.status(500).json({ error: err.message });
    return res.redirect(`/registro?error=${encodeURIComponent(err.message)}`);
  }
});

router.post('/login', async (req, res) => {
  if (!isSupabaseConfigured()) {
    const msg = 'Configura SUPABASE_URL y SUPABASE_ANON_KEY en .env antes de iniciar sesión.';
    if (expectsJson(req)) return res.status(503).json({ error: msg });
    return res.redirect(`/login?error=${encodeURIComponent(msg)}`);
  }

  const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!email || !password) {
    const msg = 'Ingresa tu correo y contraseña.';
    if (expectsJson(req)) return res.status(400).json({ error: msg });
    return res.redirect(`/login?error=${encodeURIComponent(msg)}`);
  }

  try {
    const supabase = createPublicClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error || !data?.session) {
      logEvent('warn', 'auth_login_failed', {
        request_id: req.requestId || null,
        status: error?.status || null,
        code: error?.code || null,
        message: error?.message || 'no_session'
      });
      const nextSuffix = sanitizeNextUrl(req.body.next)
        ? `&next=${encodeURIComponent(sanitizeNextUrl(req.body.next))}`
        : '';
      const msg = 'Correo o contraseña incorrectos.';
      if (expectsJson(req)) return res.status(401).json({ error: msg });
      return res.redirect(`/login?error=${encodeURIComponent(msg)}${nextSuffix}`);
    }

    setAuthCookies(res, data.session);
    if (expectsJson(req)) return res.json({ user: data.user });
    return res.redirect(sanitizeNextUrl(req.body.next) || '/home');
  } catch (err) {
    if (expectsJson(req)) return res.status(500).json({ error: err.message });
    return res.redirect(`/login?error=${encodeURIComponent(err.message)}`);
  }
});

router.post('/logout', async (req, res) => {
  try {
    if (req.supabase) {
      await req.supabase.auth.signOut();
    }
  } catch (_) {
    // Limpiar cookies incluso si la revocación remota falla
  }

  clearAuthCookies(res);

  if (expectsJson(req)) {
    return res.json({ ok: true });
  }
  return res.redirect('/login?ok=' + encodeURIComponent('Sesión cerrada'));
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

module.exports = router;
