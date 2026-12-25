-- 20261225140000_hide_emails_and_push_tokens.sql
--
-- ANTES DE APLICAR EN PRODUCCIÓN: desplegar la Edge Function login-with-username.
-- Sin ella, nadie podría iniciar sesión con su nombre de usuario.
--
-- PROBLEMA:
--   profiles es legible por cualquiera, incluso sin sesión, y guardaba email y push_token.
--   get_email_by_username y get_user_push_tokens también los devolvían a cualquiera.
--
-- SOLUCIÓN:
--   El email vive solo en auth.users y los tokens solo en push_tokens (RLS: cada uno los suyos).
--   Las columnas de profiles se conservan vacías: la app instalada usa select('*') y escribe
--   push_token, así que quitarlas o prohibir su lectura la rompería.

-- 1. Lo que llegue a esas columnas se redirige o se descarta
CREATE OR REPLACE FUNCTION public.keep_profile_private_data_out()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.email := NULL;

  IF NEW.push_token IS NOT NULL THEN
    -- En un INSERT el perfil aún no existe y push_tokens lo referencia: solo se descarta
    IF TG_OP = 'UPDATE' AND NEW.push_token <> '' THEN
      -- created_at = now(): push-notifications envía al token más reciente
      INSERT INTO public.push_tokens (user_id, token, created_at)
      VALUES (NEW.id, NEW.push_token, now())
      ON CONFLICT (user_id, token) DO UPDATE SET created_at = EXCLUDED.created_at;
    END IF;
    NEW.push_token := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_keep_profile_private_data_out ON public.profiles;
CREATE TRIGGER trg_keep_profile_private_data_out
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.keep_profile_private_data_out();

-- 2. Datos existentes: el propio trigger mueve los tokens a push_tokens y vacía ambas columnas
UPDATE public.profiles SET email = NULL
WHERE email IS NOT NULL OR push_token IS NOT NULL;

-- 3. Funciones que revelaban estos datos: solo para el servidor
REVOKE ALL ON FUNCTION public.get_email_by_username(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_user_push_tokens(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_email_by_username(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_user_push_tokens(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
