-- 20261225170000_verified_email_change.sql
--
-- PROBLEMA: update_user_email cambiaba el correo al momento y lo daba por confirmado. Cualquiera
-- podía quedarse con el correo de otra persona que aún no tuviera cuenta.
--
-- SOLUCIÓN: la app usa el cambio de correo de Supabase Auth, que exige abrir un enlace enviado al
-- correo nuevo. La función se conserva solo para que las versiones ya instaladas muestren qué hacer.
CREATE OR REPLACE FUNCTION public.update_user_email(new_email text)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'Actualiza la app para cambiar tu correo. / Update the app to change your email.';
END;
$$;

REVOKE ALL ON FUNCTION public.update_user_email(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_email(text) TO authenticated;
