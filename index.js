require('dotenv/config');

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const { isSupabaseConfigured } = require('./bd/supabase');
const { attachSession } = require('./middlewares/authMiddleware');
const {
  logEvent,
  getLatencyStats,
  requestObservability,
  privateNoStore
} = require('./middlewares/observability');
const authRoutes = require('./routes/auth');
const apiRoutes = require('./routes/api');
const webRoutes = require('./routes/rutas');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// Detrás de proxy inverso HTTPS (Render, Railway, Fly.io, Nginx), confía en X-Forwarded-*
if (process.env.TRUST_PROXY === '1' || (isProduction && process.env.TRUST_PROXY !== '0')) {
  app.set('trust proxy', 1);
}

app.disable('x-powered-by');
app.use(requestObservability);
app.use(helmet({ contentSecurityPolicy: false }));

const allowedOrigins = (process.env.ALLOWED_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins.length > 0
      ? allowedOrigins
      : (isProduction ? false : true),
    credentials: allowedOrigins.length > 0
  })
);
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));
app.use(cookieParser());

// Caché diferenciada para estáticos (CSS/JS) con ETag
app.use(
  express.static(path.join(__dirname, 'public'), {
    maxAge: '1h',
    etag: true,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  })
);

// Endpoint de salud y ping preventivo para Supabase Free (sin exponer secretos)
const healthLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.get('/api/health', healthLimiter, privateNoStore, async (_req, res) => {
  const configured = isSupabaseConfigured();
  let dbPing = 'unconfigured';

  if (configured) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const pingUrl = `${process.env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/health`;
      const pingRes = await fetch(pingUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          apikey: process.env.SUPABASE_ANON_KEY
        }
      });
      dbPing = pingRes.ok ? 'ok' : 'degraded';
    } catch {
      dbPing = 'error';
    } finally {
      clearTimeout(timer);
    }
  }

  const latency = getLatencyStats();
  const statusCode = dbPing === 'error' ? 503 : 200;

  return res.status(statusCode).json({
    status: statusCode === 200 ? 'ok' : 'degraded',
    uptime_s: Math.floor(process.uptime()),
    supabase_configured: configured,
    db_ping: dbPing,
    latency
  });
});

// Rate limit específico contra fuerza bruta en autenticación
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de autenticación. Espera unos minutos.' }
});

// Rate limit general para el resto de la API
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 150,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes, intenta nuevamente en unos minutos.' }
});

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'Views'));

// Todas las rutas dinámicas/autenticadas usan Cache-Control: private, no-store
app.use(privateNoStore);
app.use(attachSession);

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api', apiLimiter, apiRoutes);
app.use('/', webRoutes);

// 404 fallback
app.use((req, res) => {
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(404).json({ error: 'Recurso no encontrado', request_id: req.requestId });
  }

  return res.status(404).render('Pages/guest/inicio', {
    title: 'Página no encontrada - Wishlist En Pareja',
    activePage: 'home',
    notFound: true
  });
});

// Global error handler con logging estructurado y redacción de secretos
app.use((err, req, res, next) => {
  logEvent('error', 'server_error', {
    request_id: req.requestId,
    method: req.method,
    path: req.path,
    message: err.message
  });

  if (res.headersSent) {
    return next(err);
  }

  if (req.originalUrl.startsWith('/api/')) {
    return res.status(err.status || 500).json({
      error: process.env.NODE_ENV === 'production'
        ? 'Error interno del servidor'
        : err.message,
      request_id: req.requestId
    });
  }

  return res.status(err.status || 500).render('Pages/guest/inicio', {
    title: 'Error - Wishlist En Pareja',
    activePage: 'home',
    errorMessage: process.env.NODE_ENV === 'production'
      ? 'Ocurrió un error inesperado.'
      : err.message
  });
});

app.listen(PORT, () => {
  logEvent('info', 'server_started', {
    port: PORT,
    node_env: process.env.NODE_ENV || 'development',
    supabase_configured: isSupabaseConfigured()
  });
});
