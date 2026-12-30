const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const metadata = require(path.join(rootDir, 'services', 'metadataExtractor.js'));
const obs = require(path.join(rootDir, 'middlewares', 'observability.js'));
const auth = require(path.join(rootDir, 'middlewares', 'authMiddleware.js'));
const ejs = require('ejs');

function httpRequest(port, reqPath, method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function testSsrfAndPinnedLookup() {
  // 1. Bloqueo de IPs privadas/reservadas/metadata
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.10', '192.168.1.5', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) {
    assert.strictEqual(metadata.isPrivateIp(ip), true, `Debe bloquear ${ip}`);
  }
  assert.strictEqual(metadata.isPrivateIp('93.184.216.34'), false, 'Debe permitir IP pública');

  // 2. Simulación de DNS rebinding: la 1a resolución es pública, la 2a sería privada.
  // validateExternalUrl fija la 1a IP y createPinnedLookup impide re-resolver.
  let dnsCalls = 0;
  const rebindingLookup = async () => {
    dnsCalls += 1;
    if (dnsCalls === 1) {
      return [{ address: '93.184.216.34', family: 4 }];
    }
    return [{ address: '169.254.169.254', family: 4 }];
  };

  const validated = await metadata.validateExternalUrl('https://shop.example/product', {
    lookupFn: rebindingLookup
  });
  assert.strictEqual(validated.pinnedAddress, '93.184.216.34');
  assert.strictEqual(dnsCalls, 1);

  const pinnedLookup = metadata.createPinnedLookup(validated.pinnedAddress, validated.pinnedFamily);
  const pinnedResult = await new Promise((resolve, reject) => {
    pinnedLookup('shop.example', { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
  assert.strictEqual(pinnedResult[0].address, '93.184.216.34');
  assert.strictEqual(dnsCalls, 1, 'El lookup fijado no debe volver a consultar DNS');

  // 3. Bloqueo de redirección hacia metadata cloud + fallback manual
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const captured = [];
  const fakeRequest = async (val) => {
    captured.push({ url: val.parsed.href, pinnedAddress: val.pinnedAddress });
    return {
      status: 302,
      contentType: '',
      location: 'http://169.254.169.254/latest/meta-data/',
      body: ''
    };
  };

  metadata.clearMetadataCache();
  const res = await metadata.extractProductMetadata('https://shop.example/redir', {
    lookupFn: publicLookup,
    requestFn: fakeRequest,
    skipCache: true
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.fallback, true);
  assert.strictEqual(captured[0].pinnedAddress, '93.184.216.34');

  // 4. Parseo JSON-LD y caché TTL
  const sampleHtml = '<script type="application/ld+json">{"@type":"Product","name":"Playera H&amp;M","offers":{"price":"399.00","priceCurrency":"MXN","availability":"https://schema.org/InStock"}}</script>';
  let reqCount = 0;
  const okRequest = async () => {
    reqCount += 1;
    return { status: 200, contentType: 'text/html', location: null, body: sampleHtml };
  };
  const r1 = await metadata.extractProductMetadata('https://shop.example/item', { lookupFn: publicLookup, requestFn: okRequest });
  const r2 = await metadata.extractProductMetadata('https://shop.example/item', { lookupFn: publicLookup, requestFn: okRequest });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.title, 'Playera H&M');
  assert.strictEqual(r1.price_amount, 399);
  assert.strictEqual(r2.cached, true);
  assert.strictEqual(reqCount, 1);

  // 5. storeName y fallback de slug ante bloqueo 403/429 (ej. H&M / Zara)
  assert.strictEqual(metadata.inferStoreNameFromUrl('https://www2.hm.com/es_mx/productpage.1234567001.html'), 'H&M');
  assert.strictEqual(metadata.inferStoreNameFromUrl('https://www.zara.com/mx/es/camisa-lino-oversized-p01234567.html'), 'Zara');
  assert.strictEqual(metadata.inferTitleFromUrlSlug('https://www.zara.com/mx/es/camisa-lino-oversized-p01234567.html'), 'Camisa lino oversized');

  const blocked403 = async () => ({ status: 403, contentType: 'text/html', location: null, body: '' });
  const r403 = await metadata.extractProductMetadata('https://www2.hm.com/es_mx/playera-oversized-algodon-1234567001.html', {
    lookupFn: publicLookup,
    requestFn: blocked403,
    skipCache: true
  });
  assert.strictEqual(r403.ok, false);
  assert.strictEqual(r403.fallback, true);
  assert.strictEqual(r403.blocked, true);
  assert.strictEqual(r403.storeName, 'H&M');
  assert.strictEqual(r403.title, 'Playera oversized algodon');

  console.log('[OK] SSRF, IP fijada (DNS rebinding), JSON-LD, storeName/slug 403 y caché');
}

function testSecretRedaction() {
  const redacted = obs.redactSecrets({
    authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret',
    cookie: 'cw_access_token=abc',
    password: 'Password123!',
    nested: {
      note: 'Calling https://postgres:mysecret@db.host/db?token=xyz123',
      header: 'Bearer super-secret-jwt'
    }
  });

  assert.strictEqual(redacted.authorization, '[REDACTED]');
  assert.strictEqual(redacted.cookie, '[REDACTED]');
  assert.strictEqual(redacted.password, '[REDACTED]');
  assert.ok(!redacted.nested.note.includes('mysecret'));
  assert.ok(!redacted.nested.note.includes('xyz123'));
  assert.strictEqual(redacted.nested.header, 'Bearer [REDACTED]');
  console.log('[OK] Redacción de secretos en logger JSON');
}

function testSqlContracts() {
  const phase1 = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261222000000_init_wishlist_schema.sql'),
    'utf8'
  );
  const phase2 = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261222010000_phase2_invites_and_batches.sql'),
    'utf8'
  );

  assert.ok(phase1.includes('PRIMARY KEY (wishlist_id, user_id)'), 'Falta PK compuesta N:M');
  assert.ok(phase1.includes('is_hidden_from_home'), 'Falta flag is_hidden_from_home');
  assert.ok(phase1.includes('is_surprise_hidden'), 'Falta flag is_surprise_hidden');
  assert.ok(phase2.includes('idx_items_unique_selected_per_batch'), 'Falta índice único parcial de lote');
  assert.ok(phase2.includes('FOR UPDATE'), 'Falta bloqueo FOR UPDATE en RPCs');
  assert.ok(!phase2.includes('min(i.wishlist_id)'), 'min(uuid) no existe en PostgreSQL');

  const phase5 = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261229000000_phase5_surprise_state_and_storage.sql'),
    'utf8'
  );
  assert.ok(phase5.includes('CREATE TABLE IF NOT EXISTS public.item_surprise_state'));
  assert.ok(phase5.includes('DROP POLICY IF EXISTS "wishlist_images_select_public"'));
  assert.ok(phase5.includes('wishlist_images_select_members'));
  console.log('[OK] Invariantes SQL de Fase 1, Fase 2 y Fase 5');
}

async function testRedirectsAndViews() {
  const validInvite = '/invite/' + 'a'.repeat(48);
  assert.strictEqual(auth.sanitizeNextUrl(validInvite), validInvite);
  assert.strictEqual(auth.sanitizeNextUrl('//evil.com'), '');
  assert.strictEqual(auth.sanitizeNextUrl('https://evil.com/invite/' + 'a'.repeat(48)), '');

  const base = {
    user: { id: '1', display_name: 'Luis' },
    supabaseReady: true,
    activePage: 'wishlists',
    title: 'Test',
    flashOk: null,
    flashError: null
  };
  const wlHtml = await ejs.renderFile(path.join(rootDir, 'Views', 'Pages', 'logged', 'wishlist.ejs'), {
    ...base,
    viewMode: 'grid',
    wishlist: { id: 'w1', title: 'Mi Wishlist', owner_display_name: 'Ana', is_owner: true },
    myMembership: { role: 'OWNER' },
    items: [{ id: 'i1', title: 'Playera', label: 'Ropa', status: 'IN_REVIEW', status_label: 'En revisión', batch_id: null, image_url: null, surprise_state: null, proposed_by_name: 'Luis' }],
    batches: [],
    availableLabels: ['Ropa'],
    selectedLabel: '',
    canEdit: true,
    generatedInviteUrl: null,
    activeInvites: [{ id: 'inv1', role: 'EDITOR', expires_at: new Date().toISOString() }]
  });
  assert.ok(wlHtml.includes('En revisión'));
  assert.ok(wlHtml.includes('Revocar'));
  assert.ok(wlHtml.includes('overflow-x-clip'));

  const detHtml = await ejs.renderFile(path.join(rootDir, 'Views', 'Pages', 'logged', 'item-detalle.ejs'), {
    ...base,
    wishlist: { id: 'w1', title: 'Mi Wishlist', owner_display_name: 'Ana', is_owner: false },
    item: { id: 'i1', title: 'Playera', label: 'Ropa', status: 'IN_REVIEW', status_label: 'En revisión', batch_id: null, image_url: null, proposed_by_name: 'Luis' },
    canEdit: true,
    canDelete: true,
    canSetSurpriseState: true,
    surpriseState: { state: 'RESERVED', label: 'Reservado (sorpresa)' },
    statusLabels: { PROPOSED_BATCH: 'Por ver', IN_REVIEW: 'En revisión', SELECTED: 'Reservado', PURCHASED: 'Comprado', FEEDBACK_REJECTED: 'Descartado' },
    allowedStatuses: ['PROPOSED_BATCH', 'IN_REVIEW', 'SELECTED', 'PURCHASED', 'FEEDBACK_REJECTED'],
    links: [{ id: 'l1', url: 'https://hm.com', price_amount: 399, currency: 'MXN', stock_status: 'IN_STOCK', checked_at: new Date().toISOString() }],
    comments: []
  });
  assert.ok(detHtml.includes('deleteItemModal'));
  assert.ok(detHtml.includes('Reservar en secreto'));
  assert.ok(detHtml.includes('Editar enlace'));
  assert.ok(detHtml.includes('metadataDetectedInfo'));
  assert.ok(wlHtml.includes('newItemExtractBtn'));
  assert.ok(wlHtml.includes('/js/main.js?v=3'));

  for (const guestView of ['login.ejs', 'registro.ejs']) {
    const guestHtml = await ejs.renderFile(path.join(rootDir, 'Views', 'Pages', 'guest', guestView), {
      user: null,
      supabaseReady: true,
      activePage: 'login',
      title: 'Auth',
      nextUrl: '',
      flashOk: null,
      flashError: null
    });
    assert.ok(guestHtml.includes('data-toggle-password="password"'));
    assert.ok(guestHtml.includes('aria-label="Mostrar contraseña"'));
    assert.ok(!guestHtml.includes('onclick='));
  }
  console.log('[OK] Redirects seguros, navbar, ojo de contraseña y vistas de edición/borrado/sorpresa');
}

async function testLiveServer() {
  const port = 3099;
  const stdoutLines = [];
  let stderr = '';
  const srv = spawn(process.execPath, ['index.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  srv.stdout.on('data', (d) => stdoutLines.push(...d.toString('utf8').trim().split('\n').filter(Boolean)));
  srv.stderr.on('data', (d) => (stderr += d.toString('utf8')));

  await new Promise((r) => setTimeout(r, 1500));

  try {
    // 1. /api/health
    const health = await httpRequest(port, '/api/health', 'GET', { 'X-Request-Id': 'req-e2e-check-01' });
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.headers['x-request-id'], 'req-e2e-check-01');
    assert.match(String(health.headers['cache-control']), /no-store/i);
    assert.strictEqual(health.headers['x-powered-by'], undefined);
    const healthJson = JSON.parse(health.body);
    assert.strictEqual(healthJson.status, 'ok');
    assert.ok(typeof healthJson.latency?.p95_ms === 'number');
    assert.ok(!health.body.includes('SUPABASE_ANON_KEY'));
    assert.ok(!health.body.includes('postgresql://'));

    // 2. Sanitización de X-Request-Id inválido
    const badReqId = await httpRequest(port, '/login', 'GET', { 'X-Request-Id': 'bad id with spaces!!' });
    assert.strictEqual(badReqId.status, 200);
    assert.notStrictEqual(badReqId.headers['x-request-id'], 'bad id with spaces!!');
    assert.match(String(badReqId.headers['cache-control']), /private, no-store/i);

    // 3. Estáticos con Cache-Control público y ETag
    const css = await httpRequest(port, '/css/style.css');
    assert.strictEqual(css.status, 200);
    assert.match(String(css.headers['cache-control']), /public, max-age=3600/i);
    assert.ok(css.headers.etag, 'Debe incluir ETag en estáticos');

    // 4. Guardas de autenticación y rate-limit headers
    const homeGuard = await httpRequest(port, '/home');
    assert.strictEqual(homeGuard.status, 302);
    assert.strictEqual(homeGuard.headers.location, '/login');

    const authLogin = await httpRequest(port, '/api/auth/login', 'POST', { 'Content-Type': 'application/json' });
    assert.ok(authLogin.headers['ratelimit-limit'], 'Debe incluir RateLimit-Limit en /api/auth');

    const metaGuard = await httpRequest(port, '/api/metadata/extract', 'POST');
    assert.strictEqual(metaGuard.status, 401);

    // 5. Logs JSON estructurados válidos
    assert.ok(stdoutLines.length >= 2, 'Deben existir logs JSON de arranque y requests');
    for (const line of stdoutLines) {
      const parsed = JSON.parse(line);
      assert.ok(parsed.ts && parsed.level && parsed.event);
    }
    assert.strictEqual(stderr, '', `Stderr inesperado: ${stderr}`);

    console.log('[OK] Servidor HTTP: /api/health, X-Request-Id, Cache-Control, ETag, RateLimit y logs JSON');
  } finally {
    srv.kill();
  }
}

async function main() {
  await testSsrfAndPinnedLookup();
  testSecretRedaction();
  testSqlContracts();
  await testRedirectsAndViews();
  await testLiveServer();
  console.log('PHASE3_E2E_OFFLINE_PASSED');
}

main().catch((err) => {
  console.error('PHASE3_VERIFY_FAIL:', err);
  process.exit(1);
});
