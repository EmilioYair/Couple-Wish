const crypto = require('crypto');

const MAX_LATENCY_SAMPLES = 500;
const latencySamples = [];

const SENSITIVE_KEY_PATTERN = /authorization|cookie|set-cookie|password|passwd|secret|token|apikey|api_key|supabase_db_url|supabase_anon_key/i;

function sanitizeString(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(https?:\/\/)([^:@\s]+):([^@\s]+)@/gi, '$1[REDACTED]:[REDACTED]@')
    .replace(/([?&](?:token|access_token|refresh_token|apikey|password)=)[^&\s]+/gi, '$1[REDACTED]');
}

function redactSecrets(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, depth + 1));
  }

  const output = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = '[REDACTED]';
    } else {
      output[key] = redactSecrets(val, depth + 1);
    }
  }
  return output;
}

function logEvent(level, event, meta = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...redactSecrets(meta)
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

function recordLatency(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  latencySamples.push(durationMs);
  if (latencySamples.length > MAX_LATENCY_SAMPLES) {
    latencySamples.shift();
  }
}

function getLatencyStats() {
  if (latencySamples.length === 0) {
    return { count: 0, p50_ms: 0, p95_ms: 0 };
  }
  const sorted = [...latencySamples].sort((a, b) => a - b);
  const p50Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.5));
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count: sorted.length,
    p50_ms: Number(sorted[p50Idx].toFixed(2)),
    p95_ms: Number(sorted[p95Idx].toFixed(2))
  };
}

function resolveRequestId(req) {
  const incoming = req.headers['x-request-id'];
  if (typeof incoming === 'string' && /^[A-Za-z0-9\-_]{8,64}$/.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

function requestObservability(req, res, next) {
  const requestId = resolveRequestId(req);
  const startNs = process.hrtime.bigint();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const isStatic = /^\/(css|js|uploads)\//.test(req.path);
    if (!isStatic) {
      recordLatency(durationMs);
      logEvent('info', 'http_request', {
        request_id: requestId,
        method: req.method,
        path: (req.originalUrl || req.path).split('?')[0],
        status: res.statusCode,
        duration_ms: Number(durationMs.toFixed(2)),
        user_id: req.user?.id || null
      });
    }
  });

  next();
}

function privateNoStore(_req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  next();
}

module.exports = {
  redactSecrets,
  logEvent,
  getLatencyStats,
  requestObservability,
  privateNoStore
};
