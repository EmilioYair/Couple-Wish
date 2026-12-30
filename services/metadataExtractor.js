const dns = require('dns').promises;
const http = require('http');
const https = require('https');
const net = require('net');

const FETCH_TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 512 * 1024; // 512 KB máximo de HTML
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutos
const CACHE_MAX_ENTRIES = 200;

const metadataCache = new Map();

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inCidrV4(ipInt, baseIp, prefixBits) {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null || ipInt === null) return false;
  const mask = prefixBits === 0 ? 0 : ((0xffffffff << (32 - prefixBits)) >>> 0);
  return (ipInt & mask) === (baseInt & mask);
}

function isPrivateIpv4(ip) {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) return true;

  const blockedCidrs = [
    ['0.0.0.0', 8],       // Current network
    ['10.0.0.0', 8],      // RFC 1918
    ['100.64.0.0', 10],   // CGNAT
    ['127.0.0.0', 8],     // Loopback
    ['169.254.0.0', 16],  // Link-local / Cloud metadata (169.254.169.254)
    ['172.16.0.0', 12],   // RFC 1918
    ['192.0.0.0', 24],    // IETF Protocol Assignments
    ['192.0.2.0', 24],    // TEST-NET-1
    ['192.168.0.0', 16],  // RFC 1918
    ['198.18.0.0', 15],   // Benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24],  // TEST-NET-3
    ['224.0.0.0', 4],     // Multicast
    ['240.0.0.0', 4]      // Reserved / Broadcast
  ];

  return blockedCidrs.some(([base, bits]) => inCidrV4(ipInt, base, bits));
}

function isPrivateIpv6(ip) {
  const normalized = ip.toLowerCase().split('%')[0];

  if (normalized === '::' || normalized === '::1') return true;

  // IPv4-mapped IPv6 (::ffff:127.0.0.1 o ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const tail = normalized.slice(7);
    if (net.isIPv4(tail)) {
      return isPrivateIpv4(tail);
    }
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpv4(ipv4);
      }
    }
    return true;
  }

  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
  const firstHextet = parseInt(normalized.split(':')[0] || '0', 16);
  if (Number.isNaN(firstHextet)) return true;
  if ((firstHextet & 0xfe00) === 0xfc00) return true;
  if ((firstHextet & 0xffc0) === 0xfe80) return true;
  if ((firstHextet & 0xff00) === 0xff00) return true;

  return false;
}

function isPrivateIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}

function isBlockedHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  );
}

function withTimeout(operation, timeoutMs) {
  let timer;
  return Promise.race([
    Promise.resolve().then(operation),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('Tiempo de espera agotado');
        error.name = 'AbortError';
        reject(error);
      }, timeoutMs);
    })
  ]).finally(() => clearTimeout(timer));
}

function isAntiBotResponse(response, body) {
  if ([403, 429].includes(response.status)) return true;
  return /(?:cf-chl-|challenge-platform|captcha|verify\s+(?:that\s+)?you(?:'re| are)\s+human|unusual traffic|automated requests|access denied)/i.test(body);
}

/**
 * Valida protocolo, host e IPs resueltas.
 * Devuelve { parsed, pinnedAddress, pinnedFamily } para fijar la conexión
 * y mitigar DNS rebinding entre la validación y la apertura del socket.
 */
async function validateExternalUrl(rawUrl, options = {}) {
  const lookupFn = options.lookupFn || dns.lookup;
  let parsed;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL inválida.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Solo se permiten URLs http:// o https://.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('La URL no debe incluir credenciales.');
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(rawHost)) {
    throw new Error('Host no permitido por seguridad.');
  }

  const ipFamily = net.isIP(rawHost);
  if (ipFamily) {
    if (isPrivateIp(rawHost)) {
      throw new Error('Dirección IP interna o reservada bloqueada por seguridad.');
    }
    return { parsed, pinnedAddress: rawHost, pinnedFamily: ipFamily };
  }

  const records = await lookupFn(rawHost, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('No se pudo resolver el dominio.');
  }

  for (const record of records) {
    if (!record?.address || isPrivateIp(record.address)) {
      throw new Error('El dominio resuelve a una dirección IP no permitida.');
    }
  }

  const selected = records[0];
  return {
    parsed,
    pinnedAddress: selected.address,
    pinnedFamily: selected.family || net.isIP(selected.address)
  };
}

/**
 * Crea un lookup fijado a la IP pública ya validada (evita segunda resolución DNS / DNS rebinding).
 */
function createPinnedLookup(pinnedAddress, pinnedFamily) {
  return function pinnedLookup(_hostname, opts, callback) {
    const cb = typeof opts === 'function' ? opts : callback;
    const options = typeof opts === 'object' && opts !== null ? opts : {};

    if (options.all) {
      return cb(null, [{ address: pinnedAddress, family: pinnedFamily }]);
    }
    return cb(null, pinnedAddress, pinnedFamily);
  };
}

function defaultPinnedHttpRequest(validated, timeoutMs, maxBytes) {
  const { parsed, pinnedAddress, pinnedFamily } = validated;
  const isHttps = parsed.protocol === 'https:';
  const transport = isHttps ? https : http;
  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '');

  const reqOptions = {
    protocol: parsed.protocol,
    hostname: rawHost,
    port: parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80),
    path: `${parsed.pathname}${parsed.search}`,
    method: 'GET',
    timeout: timeoutMs,
    lookup: createPinnedLookup(pinnedAddress, pinnedFamily),
    headers: {
      Host: parsed.host,
      'User-Agent': 'WishlistEnParejaBot/1.0 (+metadata-preview)',
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
      Connection: 'close'
    }
  };

  // Preserva SNI y verificación de certificado TLS al fijar la IP
  if (isHttps && !net.isIP(rawHost)) {
    reqOptions.servername = rawHost;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };

    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode || 0;
      const contentType = String(res.headers['content-type'] || '').toLowerCase();
      const location = res.headers.location ? String(res.headers.location) : null;

      if (status >= 300 && status < 400) {
        res.resume();
        return finish(resolve, { status, contentType, location, body: '' });
      }

      if (status < 200 || status >= 300) {
        res.resume();
        return finish(resolve, { status, contentType, location, body: '' });
      }

      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        res.destroy();
        return finish(resolve, { status, contentType, location, body: '' });
      }

      const chunks = [];
      let bytesRead = 0;

      res.on('data', (chunk) => {
        bytesRead += chunk.length;
        if (bytesRead > maxBytes) {
          const remaining = maxBytes - (bytesRead - chunk.length);
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          res.destroy();
          return finish(resolve, {
            status,
            contentType,
            location,
            body: Buffer.concat(chunks).toString('utf8')
          });
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        return finish(resolve, {
          status,
          contentType,
          location,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });

      res.on('error', (err) => finish(reject, err));
    });

    req.on('timeout', () => {
      const err = new Error('Tiempo de espera agotado');
      err.name = 'AbortError';
      req.destroy(err);
    });

    req.on('error', (err) => finish(reject, err));
    req.end();
  });
}

function decodeHtmlEntities(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .trim();
}

function parsePriceNumber(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Number(raw.toFixed(2));
  }
  if (typeof raw !== 'string') return null;

  const cleaned = raw.replace(/[^0-9.,]/g, '').trim();
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '');
  } else if (cleaned.includes(',')) {
    const parts = cleaned.split(',');
    normalized = parts[parts.length - 1].length === 2
      ? cleaned.replace(',', '.')
      : cleaned.replace(/,/g, '');
  }

  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 ? Number(value.toFixed(2)) : null;
}

function normalizeAvailability(raw) {
  if (typeof raw !== 'string') return 'UNKNOWN';
  const val = raw.toLowerCase();
  if (val.includes('instock') || val.includes('in stock') || val.includes('available')) {
    return 'IN_STOCK';
  }
  if (
    val.includes('outofstock') ||
    val.includes('out of stock') ||
    val.includes('soldout') ||
    val.includes('discontinued')
  ) {
    return 'OUT_OF_STOCK';
  }
  return 'UNKNOWN';
}

function normalizeCurrency(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function extractMetaTags(html) {
  const metas = new Map();
  const tagRegex = /<meta\s+[^>]*>/gi;
  let match;

  while ((match = tagRegex.exec(html)) !== null) {
    const tag = match[0];
    const keyMatch = tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/i);
    const contentMatch = tag.match(/content\s*=\s*["']([^"']*)["']/i);
    if (keyMatch && contentMatch) {
      const key = keyMatch[1].trim().toLowerCase();
      if (!metas.has(key)) {
        metas.set(key, decodeHtmlEntities(contentMatch[1]));
      }
    }
  }

  return metas;
}

function findProductNodes(node, results = []) {
  if (!node || typeof node !== 'object') return results;
  if (Array.isArray(node)) {
    for (const item of node) findProductNodes(item, results);
    return results;
  }

  const type = node['@type'];
  const isProduct =
    type === 'Product' ||
    (Array.isArray(type) && type.includes('Product'));

  if (isProduct) results.push(node);
  if (Array.isArray(node['@graph'])) findProductNodes(node['@graph'], results);

  return results;
}

const KNOWN_STORES = {
  hm: 'H&M',
  zara: 'Zara',
  pullandbear: 'Pull&Bear',
  bershka: 'Bershka',
  stradivarius: 'Stradivarius',
  massimodutti: 'Massimo Dutti',
  mercadolibre: 'Mercado Libre',
  mercadopago: 'Mercado Pago',
  liverpool: 'Liverpool',
  amazon: 'Amazon',
  sephora: 'Sephora',
  shein: 'SHEIN',
  nike: 'Nike',
  adidas: 'Adidas',
  mango: 'Mango',
  uniqlo: 'Uniqlo',
  asos: 'ASOS',
  oysho: 'Oysho',
  palaciodehierro: 'El Palacio de Hierro'
};

function inferStoreNameFromUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  let host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || net.isIP(host)) return null;

  // Quitar prefijos comunes de tienda (www., www2., m., shop., store., es., mx.)
  host = host.replace(/^(?:www\d*|m|mobile|shop|store|es|mx|us|eu|uk)\./i, '');
  // Volver a limpiar por si venían encadenados (ej. m.es.tienda.com)
  host = host.replace(/^(?:www\d*|m|shop|store)\./i, '');

  // Quitar sufijos compuestos y TLD (.com.mx, .co.uk, .com, .mx, .es, etc.)
  const stripped = host
    .replace(/\.(?:com|org|net|co|gob|edu)\.[a-z]{2}$/i, '')
    .replace(/\.[a-z]{2,10}$/i, '');

  const parts = stripped.split('.').filter(Boolean);
  const core = parts[parts.length - 1] || stripped;
  const compact = core.replace(/[^a-z0-9]/gi, '').toLowerCase();

  if (KNOWN_STORES[compact]) {
    return KNOWN_STORES[compact];
  }

  const label = core
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!label) return null;
  return label
    .split(' ')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
    .slice(0, 50);
}

function inferTitleFromUrlSlug(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const ignoredSegments = new Set([
    'product', 'products', 'producto', 'productos', 'productpage',
    'item', 'items', 'p', 'dp', 'gp', 's', 'pd', 'shop', 'store',
    'buy', 'detail', 'details', 'es', 'en', 'mx', 'us', 'fr', 'de', 'uk',
    'catalog', 'catalogue', 'cat', 'category', 'collection', 'collections',
    'index', 'home', 'search', 'art', 'prd'
  ]);

  const rawSegments = parsed.pathname
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .filter(Boolean);

  let best = '';
  for (const seg of rawSegments) {
    const cleaned = seg.replace(/\.(?:html?|php|aspx?|jsp)$/i, '').trim();
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    // Ignorar locales tipo es_mx, en-us o segmentos genéricos / solo numéricos
    if (/^[a-z]{2}[_-][a-z]{2}$/i.test(cleaned)) continue;
    if (ignoredSegments.has(lower)) continue;
    if (/^\d+$/.test(cleaned)) continue;
    if (!/[a-zA-ZÀ-ÿ]/.test(cleaned)) continue;

    // Preferir segmentos con guiones/palabras y más descriptivos
    if (cleaned.length > best.length) {
      best = cleaned;
    }
  }

  if (!best) return null;

  // Quitar códigos SKU finales (ej. -1234567001, -p08123456, _09876)
  let readable = best
    .replace(/[-_](?:p|sku|id)?\d{5,}[a-z0-9]*$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (readable.length < 3 || /^\d+$/.test(readable)) return null;
  readable = readable.charAt(0).toUpperCase() + readable.slice(1);
  return readable.slice(0, 120);
}

function cleanTitleSuffix(rawTitle, storeName) {
  if (typeof rawTitle !== 'string') return null;
  let cleaned = rawTitle.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;

  if (storeName) {
    const escaped = storeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\s*[|\\-–—]\\s*${escaped}(?:\\s+[A-Z]{2})?\\s*$`, 'i'), '').trim();
  }
  return cleaned.slice(0, 160) || null;
}

function extractJsonLdProduct(html) {
  const scriptRegex = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;

  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1].trim();
    if (!rawJson) continue;

    try {
      const parsed = JSON.parse(rawJson);
      const products = findProductNodes(parsed);
      if (products.length === 0) continue;

      const product = products[0];
      const offerNode = Array.isArray(product.offers) ? product.offers[0] : product.offers;
      const imageNode = Array.isArray(product.image) ? product.image[0] : product.image;
      const imageUrl = typeof imageNode === 'string'
        ? imageNode
        : (typeof imageNode?.url === 'string' ? imageNode.url : null);
      const brandNode = product.brand;
      const rawBrand = typeof brandNode === 'string'
        ? brandNode
        : (typeof brandNode?.name === 'string' ? brandNode.name : null);

      return {
        title: typeof product.name === 'string' ? decodeHtmlEntities(product.name).slice(0, 160) : null,
        storeName: rawBrand ? decodeHtmlEntities(rawBrand).slice(0, 50) : null,
        image: typeof imageUrl === 'string' && imageUrl.trim() ? imageUrl.trim() : null,
        price_amount: parsePriceNumber(offerNode?.price ?? offerNode?.lowPrice),
        currency: normalizeCurrency(offerNode?.priceCurrency),
        stock_status: normalizeAvailability(offerNode?.availability),
        source: 'json-ld'
      };
    } catch {
      // Continuar con el siguiente bloque JSON-LD
    }
  }

  return null;
}

function parseHtmlMetadata(html, finalUrl) {
  const jsonLd = extractJsonLdProduct(html);
  const metas = extractMetaTags(html);

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const htmlTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 160) : null;

  const ogSiteName = metas.get('og:site_name') || null;
  const ogTitle = metas.get('og:title') || metas.get('twitter:title') || null;
  const ogImage = metas.get('og:image') || metas.get('twitter:image') || null;
  const ogPrice = parsePriceNumber(
    metas.get('product:price:amount') || metas.get('og:price:amount')
  );
  const ogCurrency = normalizeCurrency(
    metas.get('product:price:currency') || metas.get('og:price:currency')
  );
  const ogAvailability = normalizeAvailability(
    metas.get('product:availability') || metas.get('og:availability')
  );

  let safeImage = jsonLd?.image || ogImage || null;
  if (safeImage) {
    try {
      const resolved = new URL(safeImage, finalUrl);
      safeImage = (resolved.protocol === 'http:' || resolved.protocol === 'https:')
        ? resolved.href
        : null;
    } catch {
      safeImage = null;
    }
  }

  const storeName = (ogSiteName && ogSiteName.trim().slice(0, 50))
    || jsonLd?.storeName
    || inferStoreNameFromUrl(finalUrl)
    || null;

  const rawTitle = jsonLd?.title || ogTitle || htmlTitle || null;
  const title = cleanTitleSuffix(rawTitle, storeName) || inferTitleFromUrlSlug(finalUrl) || null;

  const priceAmount = jsonLd?.price_amount ?? ogPrice ?? null;
  const currency = jsonLd?.currency || ogCurrency || 'MXN';
  const stockStatus = (jsonLd?.stock_status && jsonLd.stock_status !== 'UNKNOWN')
    ? jsonLd.stock_status
    : ogAvailability;

  return {
    title,
    storeName,
    image: safeImage,
    price_amount: priceAmount,
    currency,
    stock_status: stockStatus,
    source: jsonLd ? 'json-ld+og' : (ogTitle || ogPrice !== null ? 'opengraph' : 'title-fallback')
  };
}

function getCached(key) {
  const entry = metadataCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    metadataCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value) {
  if (metadataCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = metadataCache.keys().next().value;
    if (oldestKey) metadataCache.delete(oldestKey);
  }
  metadataCache.set(key, {
    value,
    expiresAt: Date.now() + CACHE_TTL_MS
  });
}

function clearMetadataCache() {
  metadataCache.clear();
}

/**
 * Extrae metadatos OG/JSON-LD fijando la IP resuelta (mitigación DNS rebinding),
 * preservando SNI para TLS, límite de 512 KB, timeout 4s, redirecciones manuales
 * revalidadas y caché TTL. Nunca lanza excepción al caller UI.
 */
async function extractProductMetadata(rawUrl, options = {}) {
  const requestFn = options.requestFn || defaultPinnedHttpRequest;
  const skipCache = Boolean(options.skipCache);
  const timeoutMs = options.timeoutMs || FETCH_TIMEOUT_MS;

  let validated;
  try {
    validated = await withTimeout(
      () => validateExternalUrl(rawUrl, options),
      timeoutMs
    );
  } catch (err) {
    return {
      ok: false,
      fallback: true,
      url: rawUrl,
      error: err.message || 'No se pudo validar la URL.'
    };
  }

  let currentUrl = validated.parsed.href;
  const initialUrl = currentUrl;

  if (!skipCache) {
    const cached = getCached(currentUrl);
    if (cached) {
      return { ...cached, cached: true };
    }
  }

  try {
    let redirects = 0;

    while (redirects <= MAX_REDIRECTS) {
      const response = await withTimeout(
        () => requestFn(validated, timeoutMs, MAX_BYTES),
        timeoutMs
      );

      if (response.status >= 300 && response.status < 400) {
        if (!response.location || redirects >= MAX_REDIRECTS) {
          throw new Error('Demasiadas redirecciones al consultar el enlace.');
        }
        const nextUrl = new URL(response.location, currentUrl).href;
        validated = await withTimeout(
          () => validateExternalUrl(nextUrl, options),
          timeoutMs
        );
        currentUrl = validated.parsed.href;
        redirects += 1;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        const blocked = isAntiBotResponse(response, response.body || '');
        const statusErr = new Error(
          blocked
            ? `La tienda bloqueó la lectura automática (HTTP ${response.status}).`
            : `La tienda respondió HTTP ${response.status}.`
        );
        statusErr.httpStatus = response.status;
        statusErr.blocked = blocked;
        throw statusErr;
      }

      if (isAntiBotResponse(response, response.body || '')) {
        const blockedErr = new Error('La tienda bloqueó la lectura automática mediante una página anti-bot.');
        blockedErr.blocked = true;
        throw blockedErr;
      }

      const contentType = String(response.contentType || '').toLowerCase();
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        throw new Error('El enlace no devuelve una página HTML válida.');
      }

      const parsedMeta = parseHtmlMetadata(response.body || '', currentUrl);
      const payload = {
        ok: true,
        fallback: false,
        cached: false,
        url: currentUrl,
        checked_at: new Date().toISOString(),
        ...parsedMeta
      };

      setCached(initialUrl, payload);
      setCached(currentUrl, payload);
      return payload;
    }

    throw new Error('No se pudo resolver la URL destino.');
  } catch (err) {
    const isTimeout = err.name === 'AbortError';
    const isBlocked = err.blocked === true || err.httpStatus === 403 || err.httpStatus === 429;
    // Aunque la tienda bloquee el HTML (ej. H&M 403/429), inferimos tienda y slug de la URL ya validada
    const inferredStore = inferStoreNameFromUrl(currentUrl);
    const inferredTitle = inferTitleFromUrlSlug(currentUrl);
    return {
      ok: false,
      fallback: true,
      blocked: isBlocked,
      storeName: inferredStore,
      title: inferredTitle,
      url: rawUrl,
      error: isTimeout
        ? 'Tiempo de espera agotado al consultar la tienda. Puedes completar precio y foto manualmente.'
        : (err.message || 'No se pudieron leer los metadatos. Completa precio y foto manualmente.')
    };
  }
}

module.exports = {
  isPrivateIp,
  validateExternalUrl,
  createPinnedLookup,
  inferStoreNameFromUrl,
  inferTitleFromUrlSlug,
  parseHtmlMetadata,
  extractProductMetadata,
  clearMetadataCache
};
