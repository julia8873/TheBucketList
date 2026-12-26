import { supabase } from '../supabase';

/**
 * Acepta o rechaza la invitación a colaborar en un álbum.
 * Devuelve false si la invitación ya no existe (la cancelaron mientras tanto).
 */
export async function respondToAlbumInvite(albumId: string, userId: string, accept: boolean): Promise<boolean> {
  const members = supabase.from('album_members');
  const { data, error } = await (accept ? members.update({ status: 'accepted' }) : members.delete())
    .eq('album_id', albumId)
    .eq('user_id', userId)
    .select('album_id');
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}
