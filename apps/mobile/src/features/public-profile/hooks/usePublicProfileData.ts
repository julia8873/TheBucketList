import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../../services/supabase';
import { useAuthStore } from '../../../stores/auth.store';
import { blockReportApi } from '../../../services/api/blockReport';
import type { AlbumWithProgress } from '../../../hooks/useAlbums';
import {
  canSeeAlbumInProfile,
  canSeeBucketInProfile,
  fetchViewerAccess,
  fetchViewerAlbumIds,
} from '../sharedPrivateAccess';

interface UsePublicProfileDataParams {
  id?: string;
  isOwnProfile: boolean;
  isLocked: boolean;
  isBlocked?: boolean;
  followStatus: string;
  publicOnly?: boolean;
}

export function usePublicProfileData({
  id,
  isOwnProfile,
  isLocked,
  isBlocked,
  followStatus,
  publicOnly,
}: UsePublicProfileDataParams) {
  const { user } = useAuthStore();

  // Query for profile data
  const { data: profile, isLoading: profileLoading, refetch: refetchProfile } = useQuery({
    queryKey: ['profile', id, user?.id],
    queryFn: async () => {
      if (!id) return null;

      // 1. Si el usuario actual fue bloqueado por este perfil, no existe para él
      if (user?.id && user.id !== id) {
        const wasBlockedByTarget = await blockReportApi.checkIsBlockedBy(user.id, id);
        if (wasBlockedByTarget) {
          return null;
        }
      }

      // 2. Obtener el perfil
      const { data, error } = await supabase.from('profiles').select('*').eq('id', id).maybeSingle();
      if (error || !data) return null;
      return data;
    },
    enabled: !!id,
  });

  // Tareas del perfil: las visibles y, en el de otra persona, también las privadas en las que colaboras
  const { data: buckets, isLoading: bucketsLoading, refetch: refetchBuckets } = useQuery({
    queryKey: ['buckets', 'public', id, followStatus, !!publicOnly, user?.id],
    queryFn: async () => {
      const baseSelect = `
        *,
        category:categories(slug, name_es, name_en),
        item_subtasks(done),
        album_items(album_id),
        bucket_photos(id, storage_path, thumb_path, created_at, visibility)
      `;

      let ownQuery = supabase
        .from('buckets')
        .select(baseSelect)
        .eq('user_id', id!)
        .neq('status', 'archived')
        .order('created_at', { ascending: false });

      if (isOwnProfile && publicOnly) {
        ownQuery = ownQuery.neq('visibility', 'private');
      }

      const [ownRes, collabRowsRes, memberAlbumsRes, viewerAccess] = await Promise.all([
        ownQuery,
        supabase
          .from('bucket_collaborators')
          .select('bucket_id')
          .eq('user_id', id!)
          .eq('status', 'accepted'),
        supabase
          .from('album_members')
          .select('album_id')
          .eq('user_id', id!)
          .eq('status', 'accepted'),
        !isOwnProfile && user?.id ? fetchViewerAccess(user.id) : Promise.resolve(null),
      ]);

      if (ownRes.error) throw ownRes.error;
      const ownData = ownRes.data ?? [];

      const collabIds = (collabRowsRes.data ?? []).map((c: any) => c.bucket_id);
      const memberAlbumIds = (memberAlbumsRes.data ?? []).map((m: any) => m.album_id);

      let sharedQuery = supabase
        .from('buckets')
        .select(baseSelect)
        .in('id', collabIds.length > 0 ? collabIds : ['00000000-0000-0000-0000-000000000000'])
        .neq('status', 'archived')
        .order('created_at', { ascending: false });

      if (isOwnProfile && publicOnly) {
        sharedQuery = sharedQuery.neq('visibility', 'private');
      }

      const [sharedRes, albumItemRes] = await Promise.all([
        collabIds.length > 0 ? sharedQuery : Promise.resolve({ data: [] }),
        memberAlbumIds.length > 0
          ? supabase.from('album_items').select('bucket_id').in('album_id', memberAlbumIds)
          : Promise.resolve({ data: [] }),
      ]);

      const collabBuckets = sharedRes.data ?? [];
      const albumBucketIds = (albumItemRes.data ?? []).map((ai: any) => ai.bucket_id);

      let albumTasks: any[] = [];
      if (albumBucketIds.length > 0) {
        let albumQuery = supabase
          .from('buckets')
          .select(baseSelect)
          .in('id', albumBucketIds)
          .neq('status', 'archived')
          .order('created_at', { ascending: false });

        if (isOwnProfile && publicOnly) {
          albumQuery = albumQuery.neq('visibility', 'private');
        }

        const { data: sharedAlbumBuckets } = await albumQuery;
        albumTasks = sharedAlbumBuckets ?? [];
      }

      const existingIds = new Set((ownData ?? []).map((b: any) => b.id));
      const merged = [...(ownData ?? [])];
      for (const b of collabBuckets) {
        if (!existingIds.has(b.id)) {
          existingIds.add(b.id);
          merged.push(b);
        }
      }
      for (const b of albumTasks) {
        if (!existingIds.has(b.id)) {
          existingIds.add(b.id);
          merged.push(b);
        }
      }
      return isOwnProfile ? merged : merged.filter((b: any) => canSeeBucketInProfile(b, viewerAccess));
    },
    enabled: !!id && !isLocked && !isBlocked,
  });

  // Álbumes del perfil: los visibles y, en el de otra persona, también los privados en los que colaboras
  const { data: publicAlbums, isLoading: albumsLoading, refetch: refetchAlbums } = useQuery({
    queryKey: ['albums', 'public', id, followStatus, user?.id],
    queryFn: async (): Promise<AlbumWithProgress[]> => {
      if (!id) return [];

      let ownQuery = supabase
        .from('albums')
        .select('*')
        .eq('owner_id', id)
        .order('created_at', { ascending: false });
      if (isOwnProfile) ownQuery = ownQuery.neq('visibility', 'private');

      const [{ data: ownAlbums, error: ownErr }, viewerAlbumIds] = await Promise.all([
        ownQuery,
        !isOwnProfile && user?.id ? fetchViewerAlbumIds(user.id) : Promise.resolve(new Set<string>()),
      ]);

      if (ownErr) throw ownErr;

      let sharedAlbums: any[] = [];
      try {
        const { data: memberRows } = await supabase
          .from('album_members')
          .select('album_id')
          .eq('user_id', id)
          .eq('status', 'accepted');

        const sharedAlbumIds = (memberRows ?? []).map((m: any) => m.album_id);
        if (sharedAlbumIds.length > 0) {
          let memberQuery = supabase
            .from('albums')
            .select('*')
            .in('id', sharedAlbumIds)
            .order('created_at', { ascending: false });
          if (isOwnProfile) memberQuery = memberQuery.neq('visibility', 'private');
          const { data: memberAlbums } = await memberQuery;
          sharedAlbums = memberAlbums ?? [];
        }
      } catch {
        // Ignored
      }

      const ownIds = new Set((ownAlbums ?? []).map((a: any) => a.id));
      const allAlbums = [
        ...(ownAlbums ?? []),
        ...sharedAlbums.filter((a: any) => !ownIds.has(a.id)),
      ].filter((a: any) => isOwnProfile || canSeeAlbumInProfile(a, user?.id, viewerAlbumIds));

      if (allAlbums.length === 0) return [];

      const { data: progressData } = await supabase
        .from('album_progress')
        .select('*')
        .in('album_id', allAlbums.map((a: any) => a.id));

      return allAlbums.map((album: any) => {
        const prog = progressData?.find((p: any) => p.album_id === album.id);
        return {
          id: album.id,
          title: album.title,
          description: album.description,
          cover_path: album.cover_path,
          visibility: album.visibility,
          is_shared: album.is_shared,
          priority: (album.priority || 'medium') as 'low' | 'medium' | 'high' | 'urgent',
          is_closed: Boolean(album.is_closed),
          closed_at: album.closed_at || null,
          created_at: album.created_at || undefined,
          total_tasks: prog?.total_tasks || 0,
          completed_tasks: prog?.completed_tasks || 0,
        };
      });
    },
    enabled: !!id && !isLocked && !isBlocked,
  });

  const refetch = async () => {
    await Promise.all([refetchProfile(), refetchBuckets(), refetchAlbums()]);
  };

  return {
    profile,
    profileLoading,
    buckets,
    bucketsLoading,
    publicAlbums,
    albumsLoading,
    refetch,
    refetchProfile,
    refetchBuckets,
    refetchAlbums,
  };
}
