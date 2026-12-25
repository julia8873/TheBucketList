import { supabase } from '../supabase';
import { getAuthRedirectUrl } from '../../constants/urls';

/**
 * Pide cambiar el correo de la cuenta. Supabase envía enlaces de confirmación y el correo
 * no cambia hasta que se abren: así nadie puede quedarse con un correo que no es suyo.
 */
export async function requestEmailChange(newEmail: string): Promise<void> {
  const { error } = await supabase.auth.updateUser(
    { email: newEmail.trim().toLowerCase() },
    { emailRedirectTo: getAuthRedirectUrl() },
  );
  if (error) throw error;
}
