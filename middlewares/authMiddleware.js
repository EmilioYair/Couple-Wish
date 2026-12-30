const {
  isSupabaseConfigured,
  createPublicClient,
  createUserClient
} = require('../bd/supabase');
const { logEvent } = require('./observability');

const ACCESS_COOKIE = 'cw_access_token';
const REFRESH_COOKIE = 'cw_refresh_token';

function shouldUseSecureCookies() {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

function cookieOptions(maxAgeMs) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookies(),
    path: '/',
    maxAge: maxAgeMs
  };
}

function sanitizeNextUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')) return '';
  if (/^\/(invite\/[a-f0-9]{16,128}|wishlists\/[0-9a-f-]{36}|items\/[0-9a-f-]{36}|home)(\?[^#\s]*)?$/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function setAuthCookies(res, session) {
  if (!session || !session.access_token) return;
  const expiresInMs = (session.expires_in || 3600) * 1000;
  res.cookie(ACCESS_COOKIE, session.access_token, cookieOptions(expiresInMs));
  if (session.refresh_token) {
    res.cookie(REFRESH_COOKIE, session.refresh_token, cookieOptions(30 * 24 * 60 * 60 * 1000));
  }
}

function clearAuthCookies(res) {
  res.clearCookie(ACCESS_COOKIE, { path: '/' });
  res.clearCookie(REFRESH_COOKIE, { path: '/' });
}

function wantsJson(req) {
  return (
    req.originalUrl.startsWith('/api/') ||
    req.xhr ||
    (req.headers.accept && req.headers.accept.includes('application/json'))
  );
}

async function attachSession(req, res, next) {
  res.locals.user = null;
  res.locals.supabaseReady = isSupabaseConfigured();
  res.locals.currentPath = req.path;
  res.locals.activePage = '';
  res.locals.title = 'Wishlist En Pareja';
  res.locals.query = req.query || {};

  req.user = null;
  req.supabase = null;
  req.accessToken = null;

  if (!res.locals.supabaseReady) {
    return next();
  }

  let accessToken = req.cookies?.[ACCESS_COOKIE] || null;
  const refreshToken = req.cookies?.[REFRESH_COOKIE] || null;

  if (!accessToken && !refreshToken) {
    return next();
  }

  try {
    const publicClient = createPublicClient();
    let authUser = null;

    if (accessToken) {
      const { data, error } = await publicClient.auth.getUser(accessToken);
      if (!error && data?.user) {
        authUser = data.user;
      }
    }

    if (!authUser && refreshToken) {
      const { data, error } = await publicClient.auth.refreshSession({
        refresh_token: refreshToken
      });
      if (!error && data?.session?.access_token && data?.user) {
        accessToken = data.session.access_token;
        authUser = data.user;
        setAuthCookies(res, data.session);
      } else {
        clearAuthCookies(res);
      }
    }

    if (!authUser) {
      return next();
    }

    const userClient = createUserClient(accessToken);
    const { data: profile } = await userClient
      .from('users')
      .select('id, email, display_name, created_at')
      .eq('id', authUser.id)
      .maybeSingle();

    req.user = profile || {
      id: authUser.id,
      email: authUser.email,
      display_name: authUser.user_metadata?.display_name || authUser.email?.split('@')[0] || 'Usuario'
    };
    req.supabase = userClient;
    req.accessToken = accessToken;
    res.locals.user = req.user;
  } catch (err) {
    logEvent('warn', 'auth_session_invalid', {
      request_id: req.requestId || null,
      message: err.message
    });
    clearAuthCookies(res);
  }

  return next();
}

function requireAuth(req, res, next) {
  if (req.user && req.supabase) {
    return next();
  }

  if (wantsJson(req)) {
    return res.status(401).json({ error: 'Debes iniciar sesión para continuar.' });
  }

  const nextUrl = sanitizeNextUrl(req.originalUrl || '');
  if (nextUrl && nextUrl.startsWith('/invite/')) {
    return res.redirect(`/login?next=${encodeURIComponent(nextUrl)}`);
  }

  return res.redirect('/login');
}

function redirectIfAuthenticated(req, res, next) {
  if (req.user) {
    return res.redirect(sanitizeNextUrl(req.query.next) || '/home');
  }
  return next();
}

module.exports = {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  setAuthCookies,
  clearAuthCookies,
  sanitizeNextUrl,
  wantsJson,
  attachSession,
  requireAuth,
  redirectIfAuthenticated
};
