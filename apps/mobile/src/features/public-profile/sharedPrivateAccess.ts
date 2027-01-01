import { supabase } from '../../services/supabase';

/** Álbumes y tareas ajenos en los que participa quien mira el perfil (solo invitaciones aceptadas). */
export interface ViewerAccess {
  viewerId: string;
  albumIds: Set<string>;
  bucketIds: Set<string>;
}

export async function fetchViewerAlbumIds(viewerId: string): Promise<Set<string>> {
  const [members, owned] = await Promise.all([
    supabase.from('album_members').select('album_id').eq('user_id', viewerId).eq('status', 'accepted'),
    supabase.from('albums').select('id').eq('owner_id', viewerId),
  ]);
  if (members.error) throw members.error;
  if (owned.error) throw owned.error;
  return new Set([
    ...(members.data ?? []).map((m: any) => m.album_id as string),
    ...(owned.data ?? []).map((a: any) => a.id as string),
  ]);
}

export async function fetchViewerAccess(viewerId: string): Promise<ViewerAccess> {
  const [albumIds, collabs] = await Promise.all([
    fetchViewerAlbumIds(viewerId),
    supabase.from('bucket_collaborators').select('bucket_id').eq('user_id', viewerId).eq('status', 'accepted'),
  ]);
  if (collabs.error) throw collabs.error;
  return {
    viewerId,
    albumIds,
    bucketIds: new Set((collabs.data ?? []).map((c: any) => c.bucket_id as string)),
  };
}

/**
 * Lo privado solo se enseña en el perfil de otra persona a quien participa en ello.
 * La base de datos ya lo limita, pero a los administradores les devuelve todo: por eso se comprueba aquí.
 */
export function canSeeAlbumInProfile(
  album: { id: string; visibility: string; owner_id: string },
  viewerId: string | undefined,
  viewerAlbumIds: Set<string>,
): boolean {
  return album.visibility !== 'private' || album.owner_id === viewerId || viewerAlbumIds.has(album.id);
}

export function canSeeBucketInProfile(
  bucket: { id: string; visibility: string; user_id: string; album_items?: { album_id: string }[] | null },
  access: ViewerAccess | null,
): boolean {
  if (bucket.visibility !== 'private') return true;
  if (!access) return false;
  return (
    bucket.user_id === access.viewerId ||
    access.bucketIds.has(bucket.id) ||
    (bucket.album_items ?? []).some((item) => access.albumIds.has(item.album_id))
  );
}
