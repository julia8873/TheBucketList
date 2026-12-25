import "@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";

/**
 * Inicia sesión con nombre de usuario y contraseña.
 * El correo se resuelve aquí, en el servidor, y nunca se devuelve al cliente.
 *
 * Los fallos de autenticación responden 200 con `error` para que la app pueda leer el motivo.
 */
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const INVALID = 'Invalid login credentials';

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const authOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', authOptions);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);

  try {
    const { identifier, password } = await req.json().catch(() => ({}));
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
      return json({ error: INVALID });
    }

    const { data: email, error: lookupError } = await admin.rpc('get_email_by_username', {
      p_username: identifier.trim(),
    });
    if (lookupError) throw lookupError;
    if (!email) return json({ error: INVALID });

    // Cliente nuevo por petición: la sesión de un usuario no se comparte con otra petición
    const client = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY') ?? '', authOptions);
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data.session) return json({ error: error?.message ?? INVALID });

    return json({
      session: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      },
    });
  } catch (err) {
    console.error('login-with-username:', err instanceof Error ? err.message : err);
    return json({ error: 'Internal Server Error' }, 500);
  }
});
