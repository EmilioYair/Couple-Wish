const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    SUPABASE_URL.startsWith('http') &&
    !SUPABASE_URL.includes('tu-proyecto.supabase.co')
  );
}

function assertConfigured() {
  if (!isSupabaseConfigured()) {
    const err = new Error('Supabase no está configurado. Revisa SUPABASE_URL y SUPABASE_ANON_KEY en tu archivo .env.');
    err.status = 503;
    throw err;
  }
}

function createPublicClient() {
  assertConfigured();
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

/**
 * Cliente autenticado con el JWT del usuario para que PostgreSQL RLS
 * aplique automáticamente permisos de lectura/escritura y modo sorpresa.
 */
function createUserClient(accessToken) {
  assertConfigured();
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

module.exports = {
  isSupabaseConfigured,
  createPublicClient,
  createUserClient
};
