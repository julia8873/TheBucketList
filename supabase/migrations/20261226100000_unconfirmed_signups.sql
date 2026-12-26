-- 20261226100000_unconfirmed_signups.sql
--
-- Prepara la verificación del correo al registrarse. Mientras la confirmación esté desactivada en
-- Supabase Auth no cambia nada: todas las cuentas nacen confirmadas.
--
-- PROBLEMA: una cuenta sin confirmar reservaba para siempre su correo y su nombre de usuario, así
-- que alguien podía bloquear los de otra persona sin tener acceso a ese correo.
--
-- SOLUCIÓN: solo las cuentas confirmadas los reservan.

-- ¿Pertenece este perfil a una cuenta que nunca confirmó su correo?
CREATE OR REPLACE FUNCTION public.is_unconfirmed_account(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_user_id
      AND u.email_confirmed_at IS NULL
      AND u.phone_confirmed_at IS NULL
      AND u.last_sign_in_at IS NULL
  );
$$;
REVOKE ALL ON FUNCTION public.is_unconfirmed_account(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_email_available(email_to_check text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  clean_e text := lower(trim(email_to_check));
BEGIN
  IF clean_e IS NULL OR clean_e = '' OR position('@' in clean_e) = 0 THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE lower(trim(u.email)) = clean_e AND NOT public.is_unconfirmed_account(u.id)
  ) AND NOT EXISTS (
    SELECT 1 FROM auth.identities i
    WHERE lower(trim(i.email)) = clean_e AND NOT public.is_unconfirmed_account(i.user_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.check_username_available(username_to_check text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  clean_u text := lower(trim(username_to_check));
BEGIN
  IF clean_u IS NULL OR length(clean_u) < 3 THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE lower(trim(p.username)) = clean_u AND NOT public.is_unconfirmed_account(p.id)
  );
END;
$$;

-- Deja libre un nombre de usuario si lo tiene una cuenta sin confirmar
CREATE OR REPLACE FUNCTION public.release_unconfirmed_username(p_username text, p_except uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.profiles p
  SET username = 'pendiente_' || substr(md5(p.id::text || random()::text), 1, 12)
  WHERE lower(trim(p.username)) = lower(trim(p_username))
    AND p.id IS DISTINCT FROM p_except
    AND public.is_unconfirmed_account(p.id);
$$;
REVOKE ALL ON FUNCTION public.release_unconfirmed_username(text, uuid) FROM PUBLIC, anon, authenticated;

-- Al registrarse, si el nombre lo tenía una cuenta sin confirmar, se le quita. El resto no cambia.
CREATE OR REPLACE FUNCTION public.create_profile_on_signup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  chosen_username text;
  display_name_val text;
  clean_email text;
  avatar_val text;
BEGIN
  clean_email := lower(trim(NEW.email));
  chosen_username := lower(trim(NEW.raw_user_meta_data->>'username'));

  -- Si se especificó username, validar que no exista ya en profiles
  IF chosen_username IS NOT NULL AND chosen_username != '' THEN
    PERFORM public.release_unconfirmed_username(chosen_username, NEW.id);
    IF EXISTS (SELECT 1 FROM public.profiles WHERE lower(trim(username)) = chosen_username) THEN
      RAISE EXCEPTION 'Este nombre de usuario ya está en uso';
    END IF;
  ELSE
    -- Si no se proporcionó username (p.ej. Google signup), generar uno único temporal
    chosen_username := COALESCE(
      SPLIT_PART(clean_email, '@', 1),
      NEW.id::text
    ) || '_' || substr(md5(random()::text), 1, 4);
  END IF;

  display_name_val := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    chosen_username
  );

  avatar_val := COALESCE(
    NEW.raw_user_meta_data->>'avatar_url',
    NEW.raw_user_meta_data->>'picture'
  );

  INSERT INTO public.profiles (id, username, email, display_name, avatar_url, onboarding_completed)
  VALUES (
    NEW.id,
    chosen_username,
    clean_email,
    display_name_val,
    avatar_val,
    COALESCE(NEW.raw_user_meta_data->>'username', '') != ''
  )
  ON CONFLICT (id) DO UPDATE SET
    avatar_url = COALESCE(public.profiles.avatar_url, EXCLUDED.avatar_url),
    display_name = COALESCE(public.profiles.display_name, EXCLUDED.display_name);

  INSERT INTO public.notification_prefs (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

-- Tras verificar el código: el nombre de usuario es el que escribió quien tiene acceso al correo,
-- no el de quien hubiera iniciado antes el registro con ese correo.
CREATE OR REPLACE FUNCTION public.claim_signup_username(p_username text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_username text := lower(trim(p_username));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado';
  END IF;
  IF v_username IS NULL OR v_username !~ '^[a-z0-9_]+(\.[a-z0-9_]+)*$' OR length(v_username) NOT BETWEEN 3 AND 30 THEN
    RAISE EXCEPTION 'Nombre de usuario no válido';
  END IF;

  PERFORM public.release_unconfirmed_username(v_username, auth.uid());
  UPDATE public.profiles
  SET username = v_username, display_name = v_username
  WHERE id = auth.uid() AND username IS DISTINCT FROM v_username;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_signup_username(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_signup_username(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
