import { Alert } from '@bucketlist/ui';
import { useState, useRef, useEffect, useCallback } from 'react';
import type { View } from 'react-native';
import { Share, Dimensions, Animated, Platform } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { supabase } from '@/services/supabase';
import { storageApi } from '@/services/api/storage';
import { bucketApi } from '@/services/api/bucket';
import { fetchBucketDetail, fetchBucketCollaborators, fetchBucketParticipants } from '../bucketDetailQueries';
import { processBucketImage } from '@bucketlist/shared';
import { useAuthStore } from '@/stores/auth.store';
import { useIsAdmin } from '@/hooks/useCurrentUserProfile';
import { usePullToRefresh } from '@/hooks/useAutoRefresh';
import { useAddComment, useCopyBucket, useToggleReaction, useFollowUser, useSavedBucketIds, useToggleSaveBucket } from '@/hooks/useSocial';
import { useDeleteBucket } from '@/hooks/useBuckets';
import {
  applyAddToAlbum,
  applyMoveTasks,
  applyRemoveFromAlbum,
  beginOptimistic,
  patchTasks,
  rollbackOptimistic,
  settleTaskCaches,
} from '@/utils/optimisticCache';
import { useAlbums } from '@/hooks/useAlbums';
import {
  albumSyncToBucketPatch,
  settleAlbumSyncCaches,
  useAlbumSync,
  type AlbumSyncChanges,
} from '@/hooks/useAlbumSync';
import { useUserFavorites, useToggleFavoriteBucket } from '@/hooks/useFavorites';
import { useEntitySubscription } from '@/hooks/useEntityNotifications';
import type { MentionTask } from '@/components/TaskMentionPickerSheet';
import { MENTION_TASK_COLUMNS } from '@/components/TaskMentionPickerSheet';
import type { CollaboratorItem } from '@/components/CollaboratorPickerSheet';
import type { ThumbnailMode} from '@/utils/taskImage';
import { resolveTaskImage } from '@/utils/taskImage';
import { shareLink } from '@/utils/shareUtils';
import { truncateChars } from '@/utils/unicodeUtils';
import type { PhotoSortField, PhotoSortDir } from '../components/PhotoSortModal';
import type { DatePickerConfig } from '../components/BucketDatePickerModal';
import type { CollaborationMode, CollaborationAudience } from '../collaboration.types';
import { toast, confirm } from '@bucketlist/ui';
import { useTranslation } from '@bucketlist/shared';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

export function useBucketDetailState() {
  const { t } = useTranslation();
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const cleanId = Array.isArray(rawId) ? rawId[0] : (rawId ? String(rawId) : '');
  const id = cleanId;
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const isAdmin = useIsAdmin();
  const MAX_TASK_PHOTOS = 8;
  const getPhotoLimitMessage = () =>
    t('bucket_detail.photo_limit_message', { defaultValue: 'Solo hay un máximo de 10 fotos por tarea.' });
  const { refreshing, onRefresh } = usePullToRefresh();

  const [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const [sheetVisible, setSheetVisible] = useState(false);
  const [sheetMode, setSheetMode] = useState<'menu' | 'visibility' | 'albums' | 'status' | 'category' | 'priority' | 'cover'>('menu');
  const [viewingPhotoIndex, setViewingPhotoIndex] = useState<number | null>(null);
  const [newSubtaskText, setNewSubtaskText] = useState('');
  const [scrollEnabled, setScrollEnabled] = useState(true);
  const [showMentionPicker, setShowMentionPicker] = useState(false);

  const [cropRequest, setCropRequest] = useState<{ uri: string; width: number; height: number; index: number; total: number } | null>(null);
  const cropResolver = useRef<((uri: string | null) => void) | null>(null);
  const [datePickerConfig, setDatePickerConfig] = useState<DatePickerConfig | null>(null);
  const [showCollaboratorPicker, setShowCollaboratorPicker] = useState(false);
  const [showNotificationModal, setShowNotificationModal] = useState(false);
  const { data: entitySub } = useEntitySubscription('bucket', id, user?.id);
  const subStatus = entitySub?.status;
  const [locationModalVisible, setLocationModalVisible] = useState(false);
  const [driveModalVisible, setDriveModalVisible] = useState(false);
  const [showAddPhotoSheet, setShowAddPhotoSheet] = useState(false);
  const [showPhotoLinkModal, setShowPhotoLinkModal] = useState(false);
  const sheetTranslateY = useRef(new Animated.Value(420)).current;

  const subtaskTimeouts = useRef<Record<string, any>>({});
  const pendingSubtasks = useRef<Record<string, string>>({});
  const lastSavedSubtasks = useRef<Record<string, string>>({});
  const titleTimeout = useRef<any>(null);
  const descTimeout = useRef<any>(null);
  const counterLabelTimeout = useRef<any>(null);
  const counterTargetTimeout = useRef<any>(null);
  const counterCountTimeout = useRef<any>(null);

  const addComment = useAddComment();
  const copyBucket = useCopyBucket();
  const toggleReaction = useToggleReaction();
  const deleteBucket = useDeleteBucket();
  const { isBucketFavorite } = useUserFavorites(user?.id);
  const toggleFavorite = useToggleFavoriteBucket();
  const isFav = isBucketFavorite(id);
  const { data: albumsData, isLoading: albumsLoading } = useAlbums(user?.id);
  const { askAlbumSync, albumSyncSheet } = useAlbumSync();

  const { data: savedBucketIds } = useSavedBucketIds(user?.id);
  const toggleSaveBucket = useToggleSaveBucket();
  const isSaved = !!savedBucketIds?.includes(cleanId);
  const handleToggleSaveBucket = () => {
    if (!user) return;
    toggleSaveBucket.mutate(
      { userId: user.id, bucketId: cleanId, currentlySaved: isSaved },
      {
        onSuccess: () => {
          toast.success(isSaved ? t('bucket.saved_removed') : t('bucket.saved_success'));
        },
        onError: (err: any) => {
          toast.error(err?.message || t('bucket.save_error'));
        },
      }
    );
  };

  const { data: categories = [] } = useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      const { data, error } = await supabase.from('categories').select('*').order('name_es');
      if (error) throw error;
      return data || [];
    },
  });

  const { data: bucket, isLoading } = useQuery({
    queryKey: ['bucketDetail', id],
    queryFn: () => fetchBucketDetail(id as string),
    enabled: !!id,
  });

  const { data: bucketAlbums } = useQuery({
    queryKey: ['bucketAlbum', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('album_items')
        .select('album_id')
        .eq('bucket_id', id);
      if (error) throw error;
      return data;
    },
    enabled: !!id,
  });

  const { data: mentionsData } = useQuery({
    queryKey: ['bucketMentions', id],
    queryFn: async () => {
      const cols = MENTION_TASK_COLUMNS;
      const { data, error } = await supabase
        .from('bucket_mentions')
        .select(`
          id,
          bucket_a,
          bucket_b,
          a:buckets!bucket_mentions_bucket_a_fkey(${cols}),
          b:buckets!bucket_mentions_bucket_b_fkey(${cols})
        `)
        .or(`bucket_a.eq.${id},bucket_b.eq.${id}`);
      if (error) throw error;
      const mapped = ((data ?? []) as any[])
        .map((row) => {
          const other = row.bucket_a === id ? row.b : row.a;
          return other ? { mentionId: row.id as string, task: other as MentionTask } : null;
        })
        .filter(Boolean) as { mentionId: string; task: MentionTask }[];

      try {
        const stored = await AsyncStorage.getItem(`@bucket_mentions_order_${id}`);
        if (stored) {
          const savedIds: string[] = JSON.parse(stored);
          mapped.sort((a, b) => {
            const idxA = savedIds.indexOf(a.task.id);
            const idxB = savedIds.indexOf(b.task.id);
            if (idxA === -1 && idxB === -1) return 0;
            if (idxA === -1) return 1;
            if (idxB === -1) return -1;
            return idxA - idxB;
          });
        }
      } catch {}

      return mapped;
    },
    enabled: !!id,
  });

  const { data: reactionsData } = useQuery({
    queryKey: ['bucketReactions', id],
    queryFn: async () => {
      const { data } = await supabase
        .from('reactions')
        .select('*')
        .eq('bucket_id', id);
      return data || [];
    },
    enabled: !!id,
  });

  const { data: commentsData } = useQuery({
    queryKey: ['bucketComments', id],
    queryFn: async () => {
      const { data } = await supabase
        .from('comments')
        .select('*, user:profiles!comments_user_id_fkey(*)')
        .eq('bucket_id', id)
        .order('created_at', { ascending: false });
      return data || [];
    },
    enabled: !!id,
  });

  const { data: collaborators = [], refetch: refetchCollaborators } = useQuery({
    queryKey: ['bucketCollaborators', id],
    queryFn: () => fetchBucketCollaborators(id as string),
    enabled: !!id,
  });

  const { data: participantsData = [] } = useQuery({
    queryKey: ['bucketParticipants', id],
    queryFn: () => fetchBucketParticipants(id as string),
    enabled: !!id,
  });

  useEffect(() => {
    if (!sheetVisible) return;
    sheetTranslateY.setValue(420);
    Animated.spring(sheetTranslateY, {
      toValue: 0,
      damping: 24,
      stiffness: 220,
      mass: 0.8,
      useNativeDriver: true,
    }).start();
  }, [sheetVisible, sheetTranslateY]);

  const [photoSearchQuery, setPhotoSearchQuery] = useState('');
  const [photoSortField, setPhotoSortField] = useState<PhotoSortField>('date');
  const [photoSortDir, setPhotoSortDir] = useState<PhotoSortDir>('desc');
  const [photoSortMenuOpen, setPhotoSortMenuOpen] = useState(false);
  const [sortMenuPos, setSortMenuPos] = useState({ top: 0, right: 20 });
  const sortTriggerRef = useRef<View>(null);

  const openSortMenu = () => {
    sortTriggerRef.current?.measureInWindow((x, y, w, h) => {
      setSortMenuPos({
        top: y + h + 6,
        right: Dimensions.get('window').width - (x + w),
      });
      setPhotoSortMenuOpen(true);
    });
  };

  const handleSortOption = (field: PhotoSortField) => {
    if (field === 'manual') {
      setPhotoSortField('manual');
      setPhotoSortMenuOpen(false);
      return;
    }
    if (photoSortField === field) {
      setPhotoSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setPhotoSortField(field);
      setPhotoSortDir(field === 'date' ? 'desc' : 'asc');
      setPhotoSortMenuOpen(false);
    }
  };

  const isOwner = bucket?.user_id === user?.id;
  const isParticipant =
    !isOwner &&
    participantsData.some((p: any) => p.id === user?.id && p.status === 'accepted' && !p.isOwner);
  const isCollaborator =
    !isOwner &&
    (collaborators.some((c: any) => c.id === user?.id && c.status === 'accepted') || isParticipant);
  const isInSharedAlbum = (bucketAlbums ?? []).some((bi: any) =>
    (albumsData ?? []).some((a: any) => a.id === bi.album_id),
  );
  const canEdit = isOwner || isCollaborator || isInSharedAlbum;
  // El creador y todos los colaboradores gestionan a las demás personas; el creador nunca se puede quitar.
  const canManageCollaborators = isOwner || isCollaborator;

  const collaborationMode = ((bucket)?.collaboration_mode as CollaborationMode) || 'invite_only';
  const collaborationAudience = ((bucket)?.collaboration_audience as CollaborationAudience) || 'followers';

  const myCollaboration =
    collaborators.find((c: any) => c.id === user?.id) ||
    participantsData.find((p: any) => p.id === user?.id);
  const isPending = myCollaboration?.status === 'pending';
  // `origin` indica quién originó la fila pendiente:
  //  · 'invite'  → el dueño me invitó a mí (yo debo aceptar o rechazar).
  //  · 'request' → yo pedí unirme (el dueño debe aprobar).
  const isPendingInvitation = isPending && (myCollaboration)?.origin === 'invite';
  const isPendingCollaborator = isPending && !isPendingInvitation;

  // Colaboradores para los ajustes de colaboración: directos (aceptados o con invitación pendiente,
  // se pueden quitar) y los que lo son por un álbum compartido (se gestionan desde el álbum).
  const collaboratorsList = (() => {
    const ownerId = bucket?.user_id;
    const visibleStatus = (s?: string) => !s || s === 'accepted' || s === 'pending';
    const direct = collaborators
      .filter((c: any) => c.id !== ownerId && c.id !== user?.id && visibleStatus(c.status))
      .map((c: any) => ({ ...c, viaAlbum: false }));
    const directIds = new Set(direct.map((c: any) => c.id));
    const viaAlbum = participantsData
      .filter(
        (p: any) =>
          p.id !== ownerId && p.id !== user?.id && !directIds.has(p.id) && !p.isOwner && visibleStatus(p.status),
      )
      .map((p: any) => ({ ...p, viaAlbum: true }));
    return [...direct, ...viaAlbum];
  })();

  const { data: isFollowerData } = useQuery({
    queryKey: ['isFollowerOf', user?.id, bucket?.user_id],
    queryFn: async () => {
      if (!user?.id || !bucket?.user_id || user.id === bucket.user_id) return false;
      const { data } = await supabase
        .from('follows')
        .select('id')
        .eq('follower_id', user.id)
        .eq('following_id', bucket.user_id)
        .eq('status', 'accepted')
        .maybeSingle();
      return !!data;
    },
    enabled: Boolean(user?.id && bucket?.user_id && user.id !== bucket.user_id),
  });
  const isFollower = !!isFollowerData;

  const followUserMutation = useFollowUser();
  const handleFollowOwner = async () => {
    if (!user?.id || !bucket?.user_id) return;
    try {
      await followUserMutation.mutateAsync({
        followerId: user.id,
        followingId: bucket.user_id,
      });
      void queryClient.invalidateQueries({ queryKey: ['isFollowerOf', user.id, bucket.user_id] });
    } catch (e: any) {
      Alert.alert(t('common.error'), e?.message || t('bucket_detail.follow_error', { defaultValue: 'No se pudo seguir al usuario' }));
    }
  };

  const handleRequestOrJoinCollaboration = async () => {
    if (!id) return;
    const bucketId = Array.isArray(id) ? id[0] : id;
    try {
      const res = await bucketApi.requestOrJoinCollaboration(bucketId, false);
      Alert.alert(t('bucket_detail.collab_title', { defaultValue: 'Colaboración' }), res.message);
      void refetchCollaborators();
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['bucketCollaborators', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    } catch (e: any) {
      Alert.alert(t('bucket_detail.collab_title', { defaultValue: 'Colaboración' }), e?.message || t('bucket_detail.collab_process_error', { defaultValue: 'No se pudo procesar la solicitud' }));
    }
  };

  const handleCancelCollaborationRequest = async () => {
    if (!id || !user?.id) return;
    const bucketId = Array.isArray(id) ? id[0] : id;
    try {
      await supabase
        .from('bucket_collaborators')
        .delete()
        .eq('bucket_id', bucketId)
        .eq('user_id', user.id);
      Alert.alert(t('bucket_detail.cancel_request_title', { defaultValue: 'Solicitud cancelada' }), t('bucket_detail.cancel_request_msg', { defaultValue: 'Has cancelado tu solicitud de colaboración' }));
      void refetchCollaborators();
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['bucketCollaborators', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    } catch (e: any) {
      Alert.alert(t('common.error'), e?.message || t('bucket_detail.cancel_request_error', { defaultValue: 'No se pudo cancelar la solicitud' }));
    }
  };

  /** La persona invitada acepta o rechaza la invitación que le envió el creador. */
  const handleRespondToCollaborationInvite = async (accept: boolean) => {
    if (!id || !user?.id) return;
    const bucketId = Array.isArray(id) ? id[0] : id;
    try {
      if (accept) {
        const { error } = await supabase
          .from('bucket_collaborators')
          .update({ status: 'accepted' })
          .eq('bucket_id', bucketId)
          .eq('user_id', user.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('bucket_collaborators')
          .delete()
          .eq('bucket_id', bucketId)
          .eq('user_id', user.id);
        if (error) throw error;
      }
      // La invitación ya está respondida: quita sus botones en la lista de notificaciones.
      void supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('recipient_id', user.id)
        .eq('bucket_id', bucketId)
        .eq('type', 'collaboration_invite')
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['notifications'] });
          void queryClient.invalidateQueries({ queryKey: ['unreadNotificationsCount'] });
        });
      void refetchCollaborators();
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['bucketCollaborators', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['bucketParticipants', bucketId] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    } catch (e: any) {
      Alert.alert(t('bucket_detail.collab_title', { defaultValue: 'Colaboración' }), e?.message || t('bucket_detail.respond_invite_error', { defaultValue: 'No se pudo responder a la invitación' }));
    }
  };

  /** El creador o cualquier colaborador quita a otro colaborador (o cancela una invitación pendiente). */
  const handleRemoveCollaborator = async (targetUserId: string) => {
    if (!id || !canManageCollaborators) return;
    if (targetUserId === bucket?.user_id) return; // al creador no lo puede quitar nadie
    const bucketId = Array.isArray(id) ? id[0] : id;
    queryClient.setQueryData(['bucketCollaborators', bucketId], (old: any) =>
      Array.isArray(old) ? old.filter((c: any) => c.id !== targetUserId) : old,
    );
    queryClient.setQueryData(['bucketParticipants', bucketId], (old: any) =>
      Array.isArray(old) ? old.filter((p: any) => p.id !== targetUserId || p.isOwner) : old,
    );
    const { error } = await supabase
      .from('bucket_collaborators')
      .delete()
      .eq('bucket_id', bucketId)
      .eq('user_id', targetUserId);
    if (error) {
      Alert.alert(t('common.error'), error.message || t('bucket_detail.remove_collab_error', { defaultValue: 'No se pudo quitar al colaborador' }));
    }
    void refetchCollaborators();
    void queryClient.invalidateQueries({ queryKey: ['bucketCollaborators', bucketId] });
    void queryClient.invalidateQueries({ queryKey: ['bucketParticipants', bucketId] });
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', bucketId] });
    void queryClient.invalidateQueries({ queryKey: ['item_participants'] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
  };

  // La visibilidad de cada foto ya la aplica RLS en Supabase (política
  // "Photos are viewable by those who can view the bucket"). No se vuelve a
  // filtrar aquí con otra regla: así el listado y el contador coinciden siempre.
  let photos: any[] = [...(bucket?.bucket_photos || [])];
  if (photoSearchQuery.trim()) {
    const q = photoSearchQuery.toLowerCase();
    photos = photos.filter((p: any) => p.title?.toLowerCase().includes(q));
  }
  photos.sort((a, b) => {
    if (photoSortField === 'manual') {
      const dp = (a.position ?? 0) - (b.position ?? 0);
      if (dp !== 0) return dp;
      return new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
    }
    if (photoSortField === 'title') {
      const cmp = (a.title || '').localeCompare(b.title || '');
      return photoSortDir === 'asc' ? cmp : -cmp;
    }
    const da = new Date(a.created_at || 0).getTime();
    const db = new Date(b.created_at || 0).getTime();
    return photoSortDir === 'asc' ? da - db : db - da;
  });

  const thumbPhotos: any[] = [...(bucket?.bucket_photos || [])]
    .filter((p: any) => !!p.storage_path)
    .sort((a: any, b: any) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
  const hasCover = !!bucket?.cover_image;
  const resolvedCover = resolveTaskImage(bucket);
  const isCustomCover = !!resolvedCover && !resolvedCover.startsWith('preset:');
  const chosenPhotoId =
    thumbPhotos.some((p: any) => p.id === bucket?.thumbnail_photo_id)
      ? (bucket.thumbnail_photo_id as string)
      : (thumbPhotos[0]?.id as string | null) ?? null;
  const thumbSelection: ThumbnailMode = chosenPhotoId ? 'photo' : 'auto';
  const showThumbnailPicker = Boolean(canEdit && thumbPhotos.length > 0);
  const subtasks: any[] = [...(bucket?.item_subtasks || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const comments: any[] = commentsData || [];
  const subtasksDone = subtasks.filter((s) => s.done).length;
  const totalReactions = reactionsData?.length || 0;
  const myReaction = reactionsData?.find((r: any) => r.user_id === user?.id);

  const shareMoment = async () => {
    try {
      const siteUrl = (process.env['EXPO_PUBLIC_SITE_URL'] || 'https://thebucketlist-8zk.pages.dev').replace(/\/$/, '');
      const shareUrl = `${siteUrl}/bucket/${bucket?.id}`;

      await shareLink({
        title: bucket?.title,
        url: shareUrl,
      });
    } catch (error) {
      console.error('Unable to share moment', error);
    }
  };

  const openMoreMenu = () => {
    setSheetMode('menu');
    setSheetVisible(true);
  };

  const closeSheet = (after?: () => void) => {
    Animated.timing(sheetTranslateY, {
      toValue: 420,
      duration: 180,
      useNativeDriver: true,
    }).start(({ finished }: { finished: boolean }) => {
      if (finished) {
        setSheetVisible(false);
        after?.();
      }
    });
  };

  const invalidateBucket = () => {
    void queryClient.invalidateQueries({ queryKey: ['bucketAlbum', id] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    void queryClient.invalidateQueries({ queryKey: ['albums'] });
    void queryClient.invalidateQueries({ queryKey: ['album'] });
    settleTaskCaches(queryClient);
  };

  const handleChangeStatus = async (status: string) => {
    const patch: Record<string, any> = { status };
    if (status !== 'completed') {
      patch.completed_at = null;
    } else {
      patch.completed_at = bucket?.completed_at || null;
    }
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => oldData ? { ...oldData, ...patch } : oldData);
    // Refleja el estado al instante también en las listas y en los álbumes.
    patchTasks(queryClient, [id], {
      bucket: patch,
      task: { status, isCompleted: status === 'completed', completedAt: patch.completed_at ?? null },
    });
    const { error } = await supabase
      .from('buckets')
      .update(patch)
      .eq('id', id);

    if (error) {
      Alert.alert(t('bucket_detail.change_status_error', { defaultValue: 'No se pudo cambiar el estado' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      settleTaskCaches(queryClient);
      return;
    }

    invalidateBucket();
    closeSheet();
  };

  /** Pregunta si la visibilidad elegida para la tarea también se aplica a sus fotos. */
  const askApplyVisibilityToPhotos = (visibility: 'public' | 'followers' | 'private', photoCount: number) => {
    const visibilityLabel = t(`bucket.visibility_${visibility}`);
    return confirm.ask({
      title: t('bucket_detail.photos_visibility_title'),
      message:
        photoCount === 1
          ? t('bucket_detail.photos_visibility_msg_single', { visibility: visibilityLabel })
          : t('bucket_detail.photos_visibility_msg_plural', { count: photoCount, visibility: visibilityLabel }),
      confirmLabel: t('bucket_detail.photos_visibility_yes'),
      cancelLabel: t('bucket_detail.photos_visibility_no'),
    });
  };

  const applyVisibilityToPhotos = async (visibility: 'public' | 'followers' | 'private', photoCount: number) => {
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
      oldData
        ? { ...oldData, bucket_photos: (oldData.bucket_photos || []).map((p: any) => ({ ...p, visibility })) }
        : oldData
    );
    const { data, error } = await supabase
      .from('bucket_photos')
      .update({ visibility })
      .eq('bucket_id', id)
      .select('id');

    if (error) {
      Alert.alert(t('common.error'), error.message);
    } else if ((data?.length ?? 0) < photoCount) {
      // La RLS solo deja editar las fotos que cada persona subió: las de colaboradores no cambian.
      Alert.alert(t('common.error'), t('bucket_detail.photos_visibility_partial'));
    }
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
  };

  const handleChangeVisibility = async (visibility: 'public' | 'followers' | 'private') => {
    const photoCount = bucket?.bucket_photos?.length ?? 0;
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => oldData ? { ...oldData, visibility } : oldData);
    const { error } = await supabase
      .from('buckets')
      .update({ visibility })
      .eq('id', id);

    if (error) {
      Alert.alert(t('bucket_detail.change_visibility_error', { defaultValue: 'No se pudo cambiar la visibilidad' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      return;
    }

    invalidateBucket();
    closeSheet(() => {
      // El menú es un Modal: la pregunta se muestra cuando ya se ha cerrado.
      if (photoCount === 0) return;
      void askApplyVisibilityToPhotos(visibility, photoCount).then((applyToPhotos) => {
        if (applyToPhotos) return applyVisibilityToPhotos(visibility, photoCount);
      });
    });
  };

  const handleChangeCategory = async (categoryId: string) => {
    const selectedCat = categories.find((c: any) => c.id === categoryId);
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
      oldData ? { ...oldData, category_id: categoryId, category: selectedCat } : oldData
    );
    const { error } = await supabase
      .from('buckets')
      .update({ category_id: categoryId })
      .eq('id', id);

    if (error) {
      Alert.alert(t('bucket_detail.change_category_error', { defaultValue: 'No se pudo cambiar la categoría' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      return;
    }

    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    closeSheet();
  };

  const handleChangePriority = async (priority: 'low' | 'medium' | 'high') => {
    patchTasks(queryClient, [id], { bucket: { priority }, task: { priority } });
    const { error } = await supabase
      .from('buckets')
      .update({ priority })
      .eq('id', id);

    if (error) {
      Alert.alert(t('bucket_detail.change_priority_error', { defaultValue: 'No se pudo cambiar la prioridad' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      settleTaskCaches(queryClient);
      return;
    }

    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    closeSheet();
  };

  const handleSaveLocation = async (loc: { text: string; lat: number; lng: number } | null) => {
    const newText = loc?.text || null;
    const newLat = loc?.lat || null;
    const newLng = loc?.lng || null;
    queryClient.setQueryData(['bucketDetail', id], (old: any) =>
      old ? { ...old, location_text: newText, location_lat: newLat, location_lng: newLng } : old
    );
    const { error } = await supabase
      .from('buckets')
      .update({ location_text: newText, location_lat: newLat, location_lng: newLng })
      .eq('id', id);

    if (error) {
      Alert.alert('No se pudo actualizar la ubicación', error.message);
    }
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    void queryClient.invalidateQueries({ queryKey: ['map-tasks'] });
  };

  const handleRemoveLocation = async () => {
    await handleSaveLocation(null);
  };

  const handleRemoveDeadline = async () => {
    queryClient.setQueryData(['bucketDetail', id], (old: any) =>
      old ? { ...old, deadline: null } : old
    );
    patchTasks(queryClient, [id], {
      bucket: { deadline: null },
      task: { dueDate: undefined },
    });
    const { error } = await supabase.from('buckets').update({ deadline: null }).eq('id', id);
    if (error) {
      Alert.alert('No se pudo quitar la fecha límite', error.message);
    }
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    settleTaskCaches(queryClient);
  };

  const handleSaveDriveUrl = async (newUrl: string | null) => {
    queryClient.setQueryData(['bucketDetail', id], (old: any) =>
      old ? { ...old, drive_url: newUrl } : old
    );
    const { error } = await supabase.from('buckets').update({ drive_url: newUrl }).eq('id', id);
    if (error) {
      toast.error(t('bucket_detail.save_link_error'));
    } else {
      toast.success(newUrl ? t('bucket_detail.drive_link_saved') : t('bucket_detail.link_removed'));
    }
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
  };

  const handleRemoveCompletedAt = async () => {
    if (!bucket?.completed_at) {
      Alert.alert(
        t('bucket.mark_as_pending_title', { defaultValue: 'Marcar como pendiente' }),
        t('bucket.mark_as_pending_msg', { defaultValue: '¿Deseas volver a marcar esta tarea como pendiente?' }),
        [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t('bucket.mark_pending', { defaultValue: 'Marcar como pendiente' }),
            style: 'destructive',
            onPress: () => void handleChangeStatus('pending'),
          },
        ]
      );
      return;
    }

    Alert.alert(
      t('bucket.remove_completed_date_title'),
      t('bucket.remove_completed_date_msg'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('bucket.only_remove_date'),
          onPress: async () => {
            queryClient.setQueryData(['bucketDetail', id], (old: any) =>
              old ? { ...old, completed_at: null } : old
            );
            // Refleja el cambio al instante en listas y álbumes.
            patchTasks(queryClient, [id], {
              bucket: { completed_at: null },
              task: { completedAt: null },
            });
            const { error } = await supabase.from('buckets').update({ completed_at: null }).eq('id', id);
            if (error) Alert.alert(t('common.error'), error.message);
            void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
            settleTaskCaches(queryClient);
          },
        },
        {
          text: t('bucket.remove_and_mark_pending'),
          style: 'destructive',
          onPress: async () => {
            queryClient.setQueryData(['bucketDetail', id], (old: any) =>
              old ? { ...old, completed_at: null, status: 'pending' } : old
            );
            // Refleja el estado al instante en listas y álbumes (antes solo cambiaba el detalle).
            patchTasks(queryClient, [id], {
              bucket: { completed_at: null, status: 'pending' },
              task: { isCompleted: false, completedAt: null },
            });
            const { error } = await supabase
              .from('buckets')
              .update({ completed_at: null, status: 'pending' })
              .eq('id', id);
            if (error) Alert.alert('No se pudo cambiar el estado', error.message);
            void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
            settleTaskCaches(queryClient);
          },
        },
      ]
    );
  };

  const loadAlbums = () => {
    setSheetMode('albums');
  };

  const toggleAlbum = async (albumId: string) => {
    if (!user) return;
    const isCurrentlySelected = bucketAlbums?.some((a: any) => a.album_id === albumId);

    // Al AÑADIR la tarea a un álbum se pregunta si se iguala su visibilidad y prioridad a las
    // del álbum (solo si difieren). Si el usuario cierra el menú, no se añade.
    let sync: AlbumSyncChanges = {};
    if (!isCurrentlySelected) {
      const album = (albumsData ?? []).find((a: any) => a.id === albumId);
      if (album) {
        const answer = await askAlbumSync(album, [
          { visibility: bucket?.visibility, priority: bucket?.priority },
        ]);
        if (answer === null) return;
        sync = answer;
      }
    }
    const patch = albumSyncToBucketPatch(sync);
    const hasPatch = Object.keys(patch).length > 0;

    // Optimista: el selector de álbumes y la lista del álbum cambian al instante.
    const snap = await beginOptimistic(queryClient);
    if (isCurrentlySelected) {
      applyRemoveFromAlbum(queryClient, [id], albumId);
    } else {
      queryClient.setQueryData(['bucketAlbum', id], (old: any) => [...(old ?? []), { album_id: albumId }]);
      applyAddToAlbum(queryClient, [id], albumId);
      if (hasPatch) {
        patchTasks(queryClient, [id], {
          bucket: patch,
          task: sync.priority ? { priority: sync.priority } : undefined,
        });
      }
    }

    // 1) Visibilidad / prioridad de la tarea (comprobando el error: antes se ignoraba).
    if (hasPatch) {
      const { error: patchError } = await supabase.from('buckets').update(patch).eq('id', id);
      if (patchError) {
        rollbackOptimistic(queryClient, snap);
        Alert.alert(t('add_task.sync_error'), patchError.message);
        return;
      }
    }

    // 2) Pertenencia al álbum.
    const { error } = isCurrentlySelected
      ? await supabase.from('album_items').delete().eq('bucket_id', id).eq('album_id', albumId)
      : await supabase.from('album_items').insert({ album_id: albumId, bucket_id: id, position: 0 });

    if (error) {
      rollbackOptimistic(queryClient, snap);
      // La tarea ya se había actualizado en la BD: se revalida para reflejar el estado real.
      if (hasPatch) settleAlbumSyncCaches(queryClient, [id]);
      Alert.alert('Error', error.message);
      return;
    }
    if (hasPatch) settleAlbumSyncCaches(queryClient, [id]);
    else settleTaskCaches(queryClient);
  };

  const removeAllAlbums = async () => {
    if (!user) return;

    // «Sin álbum»: se aplica directamente, sin diálogo de confirmación.
    // Optimista: se vacía al instante y la hoja se cierra sin esperar a la red.
    const snap = await beginOptimistic(queryClient);
    applyMoveTasks(queryClient, [id], null);
    closeSheet();

    const { error } = await supabase.from('album_items').delete().eq('bucket_id', id);
    if (error) {
      rollbackOptimistic(queryClient, snap);
      Alert.alert('Error', error.message);
      return;
    }
    settleTaskCaches(queryClient);
  };

  const addMention = async (task: MentionTask) => {
    queryClient.setQueryData(['bucketMentions', id], (old: any) => [
      ...(old ?? []),
      { mentionId: `tmp-${task.id}`, task },
    ]);
    const { error } = await supabase.from('bucket_mentions').insert({ bucket_a: id, bucket_b: task.id });
    if (error && error.code !== '23505') {
      queryClient.setQueryData(['bucketMentions', id], (old: any) =>
        (old ?? []).filter((m: any) => m.task.id !== task.id),
      );
      Alert.alert('No se pudo mencionar la tarea', error.message || 'Inténtalo de nuevo.');
      return;
    }
    try {
      const stored = await AsyncStorage.getItem(`@bucket_mentions_order_${id}`);
      const savedIds: string[] = stored ? JSON.parse(stored) : [];
      if (!savedIds.includes(task.id)) {
        savedIds.push(task.id);
        await AsyncStorage.setItem(`@bucket_mentions_order_${id}`, JSON.stringify(savedIds));
      }
    } catch {}
    void queryClient.invalidateQueries({ queryKey: ['bucketMentions'] });
  };

  const deleteMention = async (mentionId: string) => {
    const previous = queryClient.getQueryData<any[]>(['bucketMentions', id]);
    const deleted = (previous ?? []).find((m) => m.mentionId === mentionId);
    queryClient.setQueryData(['bucketMentions', id], (old: any) =>
      (old ?? []).filter((m: any) => m.mentionId !== mentionId),
    );
    const { data, error } = await supabase.from('bucket_mentions').delete().eq('id', mentionId).select('id');
    if (error || !data || data.length === 0) {
      queryClient.setQueryData(['bucketMentions', id], previous);
      Alert.alert('No se pudo quitar la mención', error?.message || 'No tienes permiso para quitarla.');
      return;
    }
    if (deleted?.task?.id) {
      try {
        const stored = await AsyncStorage.getItem(`@bucket_mentions_order_${id}`);
        if (stored) {
          const savedIds: string[] = JSON.parse(stored);
          const next = savedIds.filter((tid) => tid !== deleted.task.id);
          await AsyncStorage.setItem(`@bucket_mentions_order_${id}`, JSON.stringify(next));
        }
      } catch {}
    }
    void queryClient.invalidateQueries({ queryKey: ['bucketMentions'] });
  };

  const handleMoveMention = async (fromIndex: number, toIndex: number) => {
    if (!mentionsData) return;
    const clampedToIndex = Math.max(0, Math.min(toIndex, mentionsData.length - 1));
    if (fromIndex === clampedToIndex || clampedToIndex < 0 || clampedToIndex >= mentionsData.length) return;

    const reordered = [...mentionsData];
    const [moved] = reordered.splice(fromIndex, 1);
    if (!moved) return;
    reordered.splice(clampedToIndex, 0, moved);

    queryClient.setQueryData(['bucketMentions', id], reordered);

    try {
      const orderedIds = reordered.map((m) => m.task.id);
      await AsyncStorage.setItem(`@bucket_mentions_order_${id}`, JSON.stringify(orderedIds));
    } catch (e) {
      console.warn('Error guardando el orden de las menciones:', e);
    }
  };

  const toggleMention = (task: MentionTask) => {
    const existing = (mentionsData ?? []).find((m) => m.task.id === task.id);
    if (existing) {
      if (existing.mentionId.startsWith('tmp-')) return;
      void deleteMention(existing.mentionId);
    } else {
      void addMention(task);
    }
  };

  const removeMention = (mentionId: string, title: string) => {
    if (mentionId.startsWith('tmp-')) return;
    Alert.alert(t('bucket_detail.remove_mention_title'), t('bucket_detail.remove_mention_msg', { title }), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('bucket_detail.remove'), style: 'destructive', onPress: () => void deleteMention(mentionId) }]);
  };

  const requestPhotoEdit = (base: { uri: string; width: number; height: number }, index: number, total: number) =>
    new Promise<string | null>((resolve) => {
      cropResolver.current = resolve;
      setCropRequest({ ...base, index, total });
    });

  const finishPhotoEdit = (uri: string | null) => {
    const resolve = cropResolver.current;
    cropResolver.current = null;
    resolve?.(uri);
  };

  const processAndUploadPhotoAssets = async (
    assets: Array<{ uri: string; width?: number; height?: number }>,
  ) => {
    if (!user || assets.length === 0) return;

    const currentCount = ((bucket?.bucket_photos ?? []) as any[]).length;
    if (!isAdmin && currentCount + assets.length > MAX_TASK_PHOTOS) {
      toast.error(getPhotoLimitMessage());
      return;
    }

    try {
      if (Platform.OS === 'ios') await new Promise((r) => setTimeout(r, 350));

      const uploadUris: string[] = [];
      for (let i = 0; i < assets.length; i++) {
        const asset = assets[i]!;
        const base = await ImageManipulator.manipulateAsync(
          asset.uri,
          asset.width && asset.width > 1600 ? [{ resize: { width: 1600 } }] : [],
          { compress: 1, format: ImageManipulator.SaveFormat.JPEG },
        );
        uploadUris.push(base.uri);
      }

      const maxPosition = Math.max(
        -1,
        ...((bucket?.bucket_photos ?? []) as any[]).map((p: any) => p.position ?? 0),
      );
      let nextPosition = maxPosition + 1;

      for (const uri of uploadUris) {
        const processed = await processBucketImage(uri);
        const paths = await storageApi.uploadPhoto(
          user.id,
          cleanId,
          processed.original.uri,
          processed.thumbnail.uri,
        );

        const { error } = await supabase.from('bucket_photos').insert({
          bucket_id: cleanId,
          user_id: user.id,
          storage_path: paths.photoPath,
          thumb_path: paths.thumbPath,
          width: processed.original.width,
          height: processed.original.height,
          size_bytes: processed.original.sizeBytes,
          thumb_size_bytes: processed.thumbnail.sizeBytes,
          position: nextPosition++,
          visibility: bucket?.visibility || 'public',
        });

        if (error) throw error;
      }

      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', cleanId]);
      const nextImage = resolveTaskImage(currentBucket, { preferThumb: true });
      patchTasks(queryClient, [cleanId], {
        task: { imageValue: nextImage },
      });

      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', cleanId] });
      invalidateBucket();
      toast.success(uploadUris.length > 1 ? t('bucket_detail.photos_added_plural') : t('bucket_detail.photos_added_single'));
    } catch (error: any) {
      Alert.alert(t('bucket_detail.upload_photos_error_title'), error?.message || t('common.retry'));
    }
  };

  const pickAndUploadPhotos = async () => {
    if (!user) return;

    const currentCount = ((bucket?.bucket_photos ?? []) as any[]).length;
    if (!isAdmin && currentCount >= MAX_TASK_PHOTOS) {
      toast.error(getPhotoLimitMessage());
      return;
    }

    const remaining = MAX_TASK_PHOTOS - currentCount;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      ...(isAdmin ? {} : { selectionLimit: Math.max(1, remaining) }),
      quality: 1,
    });

    if (result.canceled || !result.assets.length) return;

    if (!isAdmin && currentCount + result.assets.length > MAX_TASK_PHOTOS) {
      toast.error(getPhotoLimitMessage());
      return;
    }

    await processAndUploadPhotoAssets(result.assets);
  };

  const takePhotoAndUploadPhotos = async () => {
    if (!user) return;

    const currentCount = ((bucket?.bucket_photos ?? []) as any[]).length;
    if (!isAdmin && currentCount >= MAX_TASK_PHOTOS) {
      toast.error(getPhotoLimitMessage());
      return;
    }

    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Permiso de cámara', 'Necesitamos acceso a la cámara para tomar una foto.');
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: false,
      quality: 1,
    });

    if (result.canceled || !result.assets.length) return;
    await processAndUploadPhotoAssets(result.assets);
  };

  const addPhotoFromUrl = async (targetUrl: string) => {
    if (!user) return;

    const currentCount = ((bucket?.bucket_photos ?? []) as any[]).length;
    if (!isAdmin && currentCount >= MAX_TASK_PHOTOS) {
      toast.error(getPhotoLimitMessage());
      return;
    }

    try {
      let localUri = targetUrl;
      if (targetUrl.startsWith('http') && Platform.OS !== 'web') {
        const filename = `photo_remote_${Date.now()}.jpg`;
        const dest = `${FileSystem.cacheDirectory}${filename}`;
        const download = await FileSystem.downloadAsync(targetUrl, dest);
        localUri = download.uri;
      }
      await processAndUploadPhotoAssets([{ uri: localUri }]);
    } catch (err: any) {
      toast.error(err?.message || t('bucket_detail.download_photo_error'));
    }
  };

  const persistPhotoOrder = async (orderedIds: string[]) => {
    const current = new Map<string, number | null>(
      ((bucket?.bucket_photos ?? []) as any[]).map((p: any) => [p.id, p.position ?? null]),
    );
    queryClient.setQueryData(['bucketDetail', id], (old: any) => {
      if (!old) return old;
      return {
        ...old,
        bucket_photos: (old.bucket_photos || []).map((p: any) => {
          const idx = orderedIds.indexOf(p.id);
          return idx >= 0 ? { ...p, position: idx } : p;
        }),
      };
    });
    const changed = orderedIds
      .map((pid, idx) => ({ pid, idx }))
      .filter(({ pid, idx }) => current.get(pid) !== idx);
    const results = await Promise.all(
      changed.map(({ pid, idx }) => supabase.from('bucket_photos').update({ position: idx }).eq('id', pid)),
    );
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      if (__DEV__) console.error('Error guardando el orden de las fotos:', failed.error);
      Alert.alert(t('common.error'), t('tasks.save_photo_order_error'));
    }
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
  };

  const confirmDeletePhoto = (photo: any) => {
    void deletePhoto(photo);
  };

  const deletePhoto = async (photo: any) => {
    const previous = queryClient.getQueryData(['bucketDetail', id]);
    const shownIndex = photos.findIndex((p: any) => p.id === photo.id);
    const remaining = photos.length - 1;

    queryClient.setQueryData(['bucketDetail', id], (old: any) =>
      old ? { ...old, bucket_photos: (old.bucket_photos || []).filter((p: any) => p.id !== photo.id) } : old,
    );
    setViewingPhotoIndex(remaining <= 0 ? null : Math.min(Math.max(shownIndex, 0), remaining - 1));

    const { data, error } = await supabase.from('bucket_photos').delete().eq('id', photo.id).select('id');
    if (error || !data || data.length === 0) {
      queryClient.setQueryData(['bucketDetail', id], previous);
      Alert.alert(t('tasks.delete_photo_error'), error?.message || t('tasks.delete_photo_no_permission'));
      return;
    }

    try {
      const files = [photo.storage_path, photo.thumb_path].filter(Boolean) as string[];
      if (files.length) await supabase.storage.from('photos').remove(files);
    } catch (e) {
      console.warn('No se pudieron borrar los archivos de la foto', e);
    }

    const currentBucket = queryClient.getQueryData<any>(['bucketDetail', id]);
    const remainingPhotos = (currentBucket?.bucket_photos || []).filter((p: any) => p.id !== photo.id);
    const nextImage = resolveTaskImage(
      currentBucket ? { ...currentBucket, bucket_photos: remainingPhotos } : null,
      { preferThumb: true },
    );
    patchTasks(queryClient, [id], {
      task: { imageValue: nextImage },
    });

    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    invalidateBucket();
  };

  const handleUpdatePhotoTitle = useCallback(
    async (photoId: string, title: string) => {
      const targetId = Array.isArray(id) ? id[0] : id;
      queryClient.setQueryData(['bucketDetail', targetId], (oldData: any) => {
        if (!oldData) return oldData;
        return {
          ...oldData,
          bucket_photos: (oldData.bucket_photos || []).map((p: any) =>
            p.id === photoId ? { ...p, title } : p
          ),
        };
      });
      const { error } = await supabase
        .from('bucket_photos')
        .update({ title: title.trim() || null })
        .eq('id', photoId);
      if (error) {
        if (__DEV__) console.error('Error al actualizar título de foto:', error);
      }
    },
    [id, queryClient]
  );

  const handleUpdatePhotoDate = useCallback(
    async (photoId: string, field: 'created_at' | 'completed_at', date: string | null) => {
      const targetId = cleanId;
      const previous = queryClient.getQueryData(['bucketDetail', targetId]);

      // 1. Actualización optimista inmediata en cache
      queryClient.setQueryData(['bucketDetail', targetId], (oldData: any) => {
        if (!oldData) return oldData;
        return {
          ...oldData,
          bucket_photos: (oldData.bucket_photos || []).map((p: any) =>
            p.id === photoId ? { ...p, [field]: date } : p
          ),
        };
      });

      // 2. Persistencia en Supabase
      const { error } = await supabase
        .from('bucket_photos')
        .update({ [field]: date })
        .eq('id', photoId);

      if (error) {
        console.error('Error al guardar fecha de foto:', error);
        queryClient.setQueryData(['bucketDetail', targetId], previous);
        Alert.alert('Error', 'No se pudo guardar la fecha: ' + (error.message || 'Error desconocido'));
        return;
      }

      // 3. Invalidación solo tras confirmación de la BD
      await queryClient.invalidateQueries({ queryKey: ['bucketDetail', targetId] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
      toast.success(date ? t('bucket_detail.date_saved') : t('bucket_detail.date_removed'));
    },
    [cleanId, queryClient]
  );

  const handleUpdatePhotoVisibility = useCallback(
    async (photoId: string, visibility: 'public' | 'followers' | 'private') => {
      const targetId = cleanId;
      const previous = queryClient.getQueryData(['bucketDetail', targetId]);

      // 1. Actualización optimista inmediata en cache
      queryClient.setQueryData(['bucketDetail', targetId], (oldData: any) => {
        if (!oldData) return oldData;
        return {
          ...oldData,
          bucket_photos: (oldData.bucket_photos || []).map((p: any) =>
            p.id === photoId ? { ...p, visibility } : p
          ),
        };
      });

      // 2. Persistencia en Supabase
      const { error } = await supabase
        .from('bucket_photos')
        .update({ visibility })
        .eq('id', photoId);

      if (error) {
        console.error('Error al guardar visibilidad de foto:', error);
        queryClient.setQueryData(['bucketDetail', targetId], previous);
        Alert.alert(t('common.error'), 'No se pudo guardar la visibilidad: ' + (error.message || 'Error desconocido'));
        return;
      }

      await queryClient.invalidateQueries({ queryKey: ['bucketDetail', targetId] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
      toast.success(t('bucket.photo_visibility_updated', { defaultValue: 'Visibilidad de la foto actualizada' }));
    },
    [cleanId, queryClient, t]
  );

  const handleRecropPhoto = useCallback(
    async (photoId: string, croppedUri: string) => {
      if (!user) return;
      try {
        const processed = await processBucketImage(croppedUri);
        const paths = await storageApi.uploadPhoto(
          user.id,
          cleanId,
          processed.original.uri,
          processed.thumbnail.uri,
        );

        const currentBucket = queryClient.getQueryData<any>(['bucketDetail', cleanId]);
        const oldPhoto = (currentBucket?.bucket_photos || []).find((p: any) => p.id === photoId);

        queryClient.setQueryData(['bucketDetail', cleanId], (oldData: any) => {
          if (!oldData) return oldData;
          return {
            ...oldData,
            bucket_photos: (oldData.bucket_photos || []).map((p: any) =>
              p.id === photoId
                ? {
                    ...p,
                    storage_path: paths.photoPath,
                    thumb_path: paths.thumbPath,
                    width: processed.original.width,
                    height: processed.original.height,
                    size_bytes: processed.original.sizeBytes,
                    thumb_size_bytes: processed.thumbnail.sizeBytes,
                  }
                : p
            ),
          };
        });

        const { error } = await supabase
          .from('bucket_photos')
          .update({
            storage_path: paths.photoPath,
            thumb_path: paths.thumbPath,
            width: processed.original.width,
            height: processed.original.height,
            size_bytes: processed.original.sizeBytes,
            thumb_size_bytes: processed.thumbnail.sizeBytes,
          })
          .eq('id', photoId);

        if (error) throw error;

        if (oldPhoto) {
          try {
            const filesToRemove = [oldPhoto.storage_path, oldPhoto.thumb_path].filter(Boolean);
            if (filesToRemove.length > 0) {
              await supabase.storage.from('photos').remove(filesToRemove);
            }
          } catch (e) {
            console.warn('Error eliminando fotos viejas tras recorte:', e);
          }
        }

        const nextImage = resolveTaskImage(
          queryClient.getQueryData<any>(['bucketDetail', cleanId]),
          { preferThumb: true },
        );
        patchTasks(queryClient, [cleanId], {
          task: { imageValue: nextImage },
        });

        void queryClient.invalidateQueries({ queryKey: ['bucketDetail', cleanId] });
        invalidateBucket();
        toast.success(t('bucket.photo_crop_saved', { defaultValue: 'Foto actualizada' }));
      } catch (err: any) {
        Alert.alert(t('common.error'), err?.message || 'Error al actualizar la foto');
      }
    },
    [user, cleanId, queryClient, invalidateBucket, t]
  );

  const uploadPhotos = () => {
    closeSheet(() => setShowAddPhotoSheet(true));
  };

  const pickAndUploadCover = async () => {
    if (!user) return;

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 1,
    });

    if (result.canceled || !result.assets.length) return;
    const asset = result.assets[0];
    if (!asset) return;

    try {
      const base = await ImageManipulator.manipulateAsync(
        asset.uri,
        asset.width && asset.width > 1600 ? [{ resize: { width: 1600 } }] : [],
        { compress: 1, format: ImageManipulator.SaveFormat.JPEG },
      );
      const edited = await requestPhotoEdit(base, 0, 1);
      if (edited === null) {
        setCropRequest(null);
        return;
      }
      setCropRequest(null);

      const processed = await processBucketImage(edited);
      const path = `covers/${id}_${Date.now()}.jpg`;
      const publicUrl = await storageApi.uploadSingle(path, processed.original.uri);

      const { error } = await supabase
        .from('buckets')
        .update({ cover_image: publicUrl })
        .eq('id', id);

      if (error) throw error;

      queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
        oldData ? { ...oldData, cover_image: publicUrl } : oldData
      );
      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', id]);
      const nextImage = resolveTaskImage(
        currentBucket ? { ...currentBucket, cover_image: publicUrl } : { cover_image: publicUrl },
        { preferThumb: true },
      );
      patchTasks(queryClient, [id], {
        bucket: { cover_image: publicUrl },
        task: { imageValue: nextImage || publicUrl },
      });
      invalidateBucket();
      toast.success(t('bucket_detail.cover_updated'));
    } catch (error: any) {
      toast.error(error?.message || t('bucket_detail.cover_update_error'));
    }
  };

  const takePhotoAndUploadCover = async () => {
    if (!user) return;

    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      toast.error(t('bucket_detail.camera_permission_cover'));
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: false,
      quality: 1,
    });

    if (result.canceled || !result.assets.length) return;
    const asset = result.assets[0];
    if (!asset) return;

    try {
      const base = await ImageManipulator.manipulateAsync(
        asset.uri,
        asset.width && asset.width > 1600 ? [{ resize: { width: 1600 } }] : [],
        { compress: 1, format: ImageManipulator.SaveFormat.JPEG },
      );
      const edited = await requestPhotoEdit(base, 0, 1);
      if (edited === null) {
        setCropRequest(null);
        return;
      }
      setCropRequest(null);

      const processed = await processBucketImage(edited);
      const path = `covers/${id}_${Date.now()}.jpg`;
      const publicUrl = await storageApi.uploadSingle(path, processed.original.uri);

      const { error } = await supabase
        .from('buckets')
        .update({ cover_image: publicUrl })
        .eq('id', id);

      if (error) throw error;

      queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
        oldData ? { ...oldData, cover_image: publicUrl } : oldData
      );
      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', id]);
      const nextImage = resolveTaskImage(
        currentBucket ? { ...currentBucket, cover_image: publicUrl } : { cover_image: publicUrl },
        { preferThumb: true },
      );
      patchTasks(queryClient, [id], {
        bucket: { cover_image: publicUrl },
        task: { imageValue: nextImage || publicUrl },
      });
      invalidateBucket();
      toast.success(t('bucket_detail.cover_updated'));
    } catch (error: any) {
      toast.error(error?.message || t('bucket_detail.cover_update_error'));
    }
  };

  const recropCurrentCover = async () => {
    if (!user || !bucket?.cover_image) return;
    try {
      const uri = bucket.cover_image.startsWith('http')
        ? bucket.cover_image
        : storageApi.getPublicUrl(bucket.cover_image);

      const base = await ImageManipulator.manipulateAsync(
        uri,
        [],
        { compress: 1, format: ImageManipulator.SaveFormat.JPEG },
      );
      const edited = await requestPhotoEdit(base, 0, 1);
      if (edited === null) {
        setCropRequest(null);
        return;
      }
      setCropRequest(null);

      const processed = await processBucketImage(edited);
      const path = `covers/${id}_${Date.now()}.jpg`;
      const publicUrl = await storageApi.uploadSingle(path, processed.original.uri);

      const { error } = await supabase
        .from('buckets')
        .update({ cover_image: publicUrl })
        .eq('id', id);

      if (error) throw error;

      queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
        oldData ? { ...oldData, cover_image: publicUrl } : oldData
      );
      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', id]);
      const nextImage = resolveTaskImage(
        currentBucket ? { ...currentBucket, cover_image: publicUrl } : { cover_image: publicUrl },
        { preferThumb: true },
      );
      patchTasks(queryClient, [id], {
        bucket: { cover_image: publicUrl },
        task: { imageValue: nextImage || publicUrl },
      });
      invalidateBucket();
      toast.success(t('bucket_detail.cover_updated'));
    } catch (error: any) {
      toast.error(error?.message || t('bucket_detail.cover_recrop_error'));
    }
  };

  const removeCover = async () => {
    if (!user) return;
    try {
      const { error } = await supabase
        .from('buckets')
        .update({ cover_image: null })
        .eq('id', id);

      if (error) throw error;

      queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
        oldData ? { ...oldData, cover_image: null } : oldData
      );
      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', id]);
      const nextImage = resolveTaskImage(
        currentBucket ? { ...currentBucket, cover_image: null } : null,
        { preferThumb: true },
      );
      patchTasks(queryClient, [id], {
        bucket: { cover_image: null },
        task: { imageValue: nextImage },
      });
      invalidateBucket();
      toast.success(t('bucket_detail.cover_removed'));
    } catch (error: any) {
      toast.error(error?.message || t('bucket_detail.cover_remove_error'));
    }
  };

  /** Portada con degradado o color (`preset:<clave>`, `preset:gradient:#a,#b` o `preset:color:#hex`). */
  const applyCoverPreset = async (value: string) => {
    if (!user) return;
    try {
      const { error } = await supabase.from('buckets').update({ cover_image: value }).eq('id', id);
      if (error) throw error;

      queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
        oldData ? { ...oldData, cover_image: value } : oldData
      );
      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', id]);
      const nextImage = resolveTaskImage(
        currentBucket ? { ...currentBucket, cover_image: value } : { cover_image: value },
        { preferThumb: true },
      );
      patchTasks(queryClient, [id], {
        bucket: { cover_image: value },
        task: { imageValue: nextImage || value },
      });
      invalidateBucket();
      toast.success(t('bucket_detail.cover_updated'));
    } catch (error: any) {
      toast.error(error?.message || t('bucket_detail.cover_update_error'));
    }
  };

  const [showCoverLinkModal, setShowCoverLinkModal] = useState(false);

  const handleApplyCoverUrl = async (rawUrl: string) => {
    const targetId = Array.isArray(id) ? id[0] : id;
    try {
      // Cualquier imagen externa (data: o http de internet) se descarga, optimiza y sube a Supabase Storage
      const isAlreadyOurStorage = rawUrl.includes('/storage/v1/object/public/photos/') ||
        (rawUrl.startsWith('covers/') && !rawUrl.includes('://'));
      const url = isAlreadyOurStorage
        ? rawUrl
        : await storageApi.uploadCover(user?.id || 'anon', rawUrl);
      const { error } = await supabase
        .from('buckets')
        .update({ cover_image: url })
        .eq('id', targetId);

      if (error) throw error;

      queryClient.setQueryData(['bucketDetail', targetId], (oldData: any) =>
        oldData ? { ...oldData, cover_image: url } : oldData
      );
      const currentBucket = queryClient.getQueryData<any>(['bucketDetail', targetId]);
      const nextImage = resolveTaskImage(
        currentBucket ? { ...currentBucket, cover_image: url } : { cover_image: url },
        { preferThumb: true },
      );
      patchTasks(queryClient, [targetId], {
        bucket: { cover_image: url },
        task: { imageValue: nextImage || url },
      });
      invalidateBucket();
      toast.success(t('bucket_detail.cover_updated'));
    } catch (error: any) {
      toast.error(error?.message || t('bucket_detail.cover_update_error'));
    }
  };

  const uploadCover = () => {
    setSheetMode('cover');
    setSheetVisible(true);
  };

  const chooseThumbnail = async (modeOrPhotoId: string, photoId?: string | null) => {
    const targetId = Array.isArray(id) ? id[0] : id;
    const finalPhotoId = photoId !== undefined ? photoId : modeOrPhotoId;
    const patch = {
      thumbnail_mode: 'photo',
      thumbnail_photo_id: finalPhotoId,
    };
    const previous = queryClient.getQueryData(['bucketDetail', targetId]);
    queryClient.setQueryData(['bucketDetail', targetId], (oldData: any) =>
      oldData ? { ...oldData, ...patch } : oldData,
    );

    const currentBucket = queryClient.getQueryData<any>(['bucketDetail', targetId]);
    const nextImage = resolveTaskImage(
      currentBucket ? { ...currentBucket, ...patch } : null,
      { preferThumb: true },
    );
    patchTasks(queryClient, [targetId], {
      bucket: patch,
      task: { imageValue: nextImage },
    });

    const { error } = await supabase.from('buckets').update(patch).eq('id', targetId);
    if (error) {
      queryClient.setQueryData(['bucketDetail', targetId], previous);
      Alert.alert('No se pudo cambiar la imagen', error.message || 'Inténtalo de nuevo.');
      return;
    }

    invalidateBucket();
    void queryClient.invalidateQueries({ queryKey: ['bucketDetail', targetId] });
    void queryClient.invalidateQueries({ queryKey: ['feed'] });
    void queryClient.invalidateQueries({ queryKey: ['explore'] });
    void queryClient.invalidateQueries({ queryKey: ['unassigned_tasks'] });
    void queryClient.invalidateQueries({ queryKey: ['map-tasks'] });
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    void queryClient.invalidateQueries({ queryKey: ['album'] });
  };

  const handleDelete = () => {
    closeSheet(() => {
      confirm.show({
        title: t('bucket.delete_task_title'),
        message: t('bucket.delete_task_confirm', { title: bucket?.title || '' }),
        confirmLabel: t('common.delete'),
        cancelLabel: t('common.cancel'),
        destructive: true,
        onConfirm: () => deleteBucket.mutate(id, { onSuccess: () => router.back() }),
      });
    });
  };

  const handleLeaveCollaboration = () => {
    closeSheet(() => {
      confirm.show({
        title: t('bucket.leave_collab_title'),
        message: t('bucket.leave_collab_msg'),
        confirmLabel: t('bucket.leave_collab_confirm'),
        cancelLabel: t('common.cancel'),
        destructive: true,
        onConfirm: async () => {
          const { error } = await supabase
            .from('bucket_collaborators')
            .delete()
            .eq('bucket_id', id)
            .eq('user_id', user!.id);
          if (error) {
            toast.error(error.message);
          } else {
            void queryClient.invalidateQueries({ queryKey: ['buckets'] });
            router.back();
          }
        },
      });
    });
  };

  const updateCounter = async (patch: Record<string, any>) => {
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => oldData ? { ...oldData, ...patch } : oldData);
    patchTasks(queryClient, [id], {
      bucket: patch,
      task: {
        ...(patch.counter_count !== undefined ? { counterCount: patch.counter_count } : {}),
        ...(patch.counter_target !== undefined ? { counterTarget: patch.counter_target } : {}),
        ...(patch.counter_label !== undefined ? { counterLabel: patch.counter_label } : {}),
        ...(patch.counter_enabled !== undefined ? { counterEnabled: patch.counter_enabled } : {}),
      },
    });

    const { error } = await supabase.from('buckets').update(patch).eq('id', id);
    if (error) {
      Alert.alert(t('bucket_detail.update_counter_error', { defaultValue: 'No se pudo actualizar el contador' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    void queryClient.invalidateQueries({ queryKey: ['album'] });
    void queryClient.invalidateQueries({ queryKey: ['albums'] });
  };

  const COUNTER_MAX = 999_999_999;

  const changeCounter = (delta: number) => {
    const current = queryClient.getQueryData<any>(['bucketDetail', id])?.counter_count ?? 0;
    const safeCurrent = typeof current === 'number' && Number.isFinite(current) ? current : 0;
    const nextVal = Math.max(0, Math.min(COUNTER_MAX, Math.floor(safeCurrent + delta)));
    void updateCounter({ counter_count: nextVal });
  };

  const handleCounterCountChange = (n: number) => {
    const safeN = Number.isFinite(n) ? Math.max(0, Math.min(COUNTER_MAX, Math.floor(n))) : 0;
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => oldData ? { ...oldData, counter_count: safeN } : oldData);
    patchTasks(queryClient, [id], {
      bucket: { counter_count: safeN },
      task: { counterCount: safeN },
    });
    if (counterCountTimeout.current) clearTimeout(counterCountTimeout.current);
    counterCountTimeout.current = setTimeout(() => {
      void updateCounter({ counter_count: safeN });
    }, 500);
  };

  const handleCounterLabelChange = (text: string) => {
    const safeText = truncateChars(text, 30);
    const trimmed = safeText.trim() || null;
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => oldData ? { ...oldData, counter_label: safeText } : oldData);
    patchTasks(queryClient, [id], {
      bucket: { counter_label: trimmed },
      task: { counterLabel: trimmed },
    });
    if (counterLabelTimeout.current) clearTimeout(counterLabelTimeout.current);
    counterLabelTimeout.current = setTimeout(() => {
      void updateCounter({ counter_label: trimmed });
    }, 500);
  };

  const handleCounterTargetChange = (text: string) => {
    const clean = text.replace(/[^0-9]/g, '').slice(0, 9);
    const n = parseInt(clean, 10);
    const value = Number.isFinite(n) && n > 0 ? Math.min(COUNTER_MAX, n) : null;

    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => oldData ? { ...oldData, counter_target: value } : oldData);
    patchTasks(queryClient, [id], {
      bucket: { counter_target: value },
      task: { counterTarget: value },
    });
    if (counterTargetTimeout.current) clearTimeout(counterTargetTimeout.current);
    counterTargetTimeout.current = setTimeout(() => {
      void updateCounter({ counter_target: value });
    }, 500);
  };

  const removeCounter = () => {
    Alert.alert(t('bucket_detail.remove_counter_title'), t('bucket_detail.remove_counter_msg'), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('bucket_detail.remove'),
        style: 'destructive',
        onPress: () =>
          void updateCounter({ counter_enabled: false, counter_count: 0, counter_label: null, counter_target: null }),
      },
    ]);
  };

  const toggleSubtask = async (subtask: any) => {
    const nextDone = !subtask.done;
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => {
      if (!oldData) return oldData;
      return {
        ...oldData,
        item_subtasks: (oldData.item_subtasks || []).map((st: any) =>
          st.id === subtask.id ? { ...st, done: nextDone } : st
        ),
      };
    });

    const { error } = await supabase
      .from('item_subtasks')
      .update({ done: nextDone })
      .eq('id', subtask.id);

    if (error) {
      Alert.alert(t('bucket_detail.update_step_error', { defaultValue: 'No se pudo actualizar el paso' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      return;
    }

    void queryClient.invalidateQueries({ queryKey: ['buckets'] });
  };

  const flushSubtaskChange = async (stId: string) => {
    if (subtaskTimeouts.current[stId]) {
      clearTimeout(subtaskTimeouts.current[stId]);
      delete subtaskTimeouts.current[stId];
    }
    const textToSave = pendingSubtasks.current[stId];
    if (textToSave === undefined) return;
    delete pendingSubtasks.current[stId];

    if (lastSavedSubtasks.current[stId] !== undefined && lastSavedSubtasks.current[stId] === textToSave.trim()) {
      return;
    }
    lastSavedSubtasks.current[stId] = textToSave.trim();

    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => {
      if (!oldData) return oldData;
      return {
        ...oldData,
        item_subtasks: (oldData.item_subtasks || []).map((s: any) =>
          s.id === stId ? { ...s, title: textToSave } : s
        ),
      };
    });

    const { error } = await supabase
      .from('item_subtasks')
      .update({ title: textToSave.trim() })
      .eq('id', stId);

    if (error) {
      console.error('Error updating subtask title:', error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    }
  };

  const handleSubtaskChange = (st: any, newText: string) => {
    pendingSubtasks.current[st.id] = newText;

    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => {
      if (!oldData) return oldData;
      return {
        ...oldData,
        item_subtasks: (oldData.item_subtasks || []).map((s: any) =>
          s.id === st.id ? { ...s, title: newText } : s
        ),
      };
    });

    if (subtaskTimeouts.current[st.id]) {
      clearTimeout(subtaskTimeouts.current[st.id]);
    }

    subtaskTimeouts.current[st.id] = setTimeout(() => {
      void flushSubtaskChange(st.id);
    }, 1200);
  };

  const handleDeleteSubtask = (st: any) => {
    if (subtaskTimeouts.current[st.id]) {
      clearTimeout(subtaskTimeouts.current[st.id]);
      delete subtaskTimeouts.current[st.id];
    }
    delete pendingSubtasks.current[st.id];

    queryClient.setQueryData(['bucketDetail', id], (oldData: any) => {
      if (!oldData) return oldData;
      return { ...oldData, item_subtasks: (oldData.item_subtasks || []).filter((s: any) => s.id !== st.id) };
    });

    void supabase.from('item_subtasks').delete().eq('id', st.id).then(({ error }) => {
      if (error) {
        toast.error(error.message || t('bucket_detail.delete_step_error'));
        void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    });
  };

  const handleMoveSubtask = async (fromIndex: number, toIndex: number) => {
    const clampedToIndex = Math.max(0, Math.min(toIndex, subtasks.length - 1));
    if (fromIndex === clampedToIndex || clampedToIndex < 0 || clampedToIndex >= subtasks.length) return;

    const reordered = [...subtasks];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(clampedToIndex, 0, moved);

    queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
      oldData ? { ...oldData, item_subtasks: reordered.map((st, index) => ({ ...st, position: index })) } : oldData,
    );

    const results = await Promise.all(
      reordered.map((st, index) =>
        supabase.from('item_subtasks').update({ position: index }).eq('id', st.id),
      ),
    );

    const error = results.find((result) => result.error)?.error;
    if (error) {
      Alert.alert(t('bucket_detail.reorder_steps_error', { defaultValue: 'No se pudo reorganizar los pasos' }), error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    }
  };

  const pendingTitle = useRef<string | null>(null);
  const lastSavedTitle = useRef<string | null>(null);
  const pendingDesc = useRef<string | null>(null);
  const lastSavedDesc = useRef<string | null>(null);

  const flushTitleChange = async () => {
    if (titleTimeout.current) {
      clearTimeout(titleTimeout.current);
      titleTimeout.current = null;
    }
    const titleToSave = pendingTitle.current;
    if (titleToSave === null || !titleToSave.trim()) return;
    if (lastSavedTitle.current !== null && titleToSave.trim() === lastSavedTitle.current) return;

    const trimmed = titleToSave.trim();
    lastSavedTitle.current = trimmed;
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
      oldData ? { ...oldData, title: trimmed } : oldData
    );
    patchTasks(queryClient, [id], {
      bucket: { title: trimmed },
      task: { title: trimmed },
    });
    const { error } = await supabase.from('buckets').update({ title: trimmed }).eq('id', id);
    if (!error) {
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
      settleTaskCaches(queryClient);
    }
  };

  const handleTitleChange = (newTitle: string) => {
    pendingTitle.current = newTitle;
    const trimmed = newTitle.trim();
    if (trimmed) {
      queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
        oldData ? { ...oldData, title: trimmed } : oldData
      );
      patchTasks(queryClient, [id], {
        bucket: { title: trimmed },
        task: { title: trimmed },
      });
    }
    if (titleTimeout.current) clearTimeout(titleTimeout.current);
    titleTimeout.current = setTimeout(flushTitleChange, 600);
  };

  const flushDescriptionChange = async () => {
    if (descTimeout.current) {
      clearTimeout(descTimeout.current);
      descTimeout.current = null;
    }
    const descToSave = pendingDesc.current;
    if (descToSave === null) return;
    if (lastSavedDesc.current !== null && descToSave.trim() === (lastSavedDesc.current || '').trim()) return;

    const trimmed = descToSave.trim();
    lastSavedDesc.current = trimmed;
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
      oldData ? { ...oldData, description: trimmed } : oldData
    );
    patchTasks(queryClient, [id], {
      bucket: { description: trimmed },
      task: { description: trimmed },
    });
    const { error } = await supabase.from('buckets').update({ description: trimmed }).eq('id', id);
    if (!error) {
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
      settleTaskCaches(queryClient);
    }
  };

  const handleDescriptionChange = (newDesc: string) => {
    pendingDesc.current = newDesc;
    const trimmed = newDesc.trim();
    queryClient.setQueryData(['bucketDetail', id], (oldData: any) =>
      oldData ? { ...oldData, description: trimmed } : oldData
    );
    patchTasks(queryClient, [id], {
      bucket: { description: trimmed },
      task: { description: trimmed },
    });
    if (descTimeout.current) clearTimeout(descTimeout.current);
    descTimeout.current = setTimeout(flushDescriptionChange, 600);
  };

  useEffect(() => {
    return () => {
      if (titleTimeout.current) {
        clearTimeout(titleTimeout.current);
        titleTimeout.current = null;
        void flushTitleChange();
      }
      if (descTimeout.current) {
        clearTimeout(descTimeout.current);
        descTimeout.current = null;
        void flushDescriptionChange();
      }
      Object.keys(pendingSubtasks.current).forEach((stId) => {
        void flushSubtaskChange(stId);
      });
      if (counterCountTimeout.current) clearTimeout(counterCountTimeout.current);
      if (counterLabelTimeout.current) clearTimeout(counterLabelTimeout.current);
      if (counterTargetTimeout.current) clearTimeout(counterTargetTimeout.current);
    };
  }, []);

  const handleAddSubtask = async () => {
    const text = newSubtaskText.trim();
    if (!text) return;
    setNewSubtaskText('');
    const { data: inserted, error } = await supabase
      .from('item_subtasks')
      .insert({
        bucket_id: id,
        title: text,
        done: false,
        position: subtasks.length,
      })
      .select()
      .single();

    if (error) {
      Alert.alert('Error', error.message);
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    } else if (inserted) {
      queryClient.setQueryData(['bucketDetail', id], (oldData: any) => {
        if (!oldData) return oldData;
        return {
          ...oldData,
          item_subtasks: [...(oldData.item_subtasks || []), inserted],
        };
      });
      void queryClient.invalidateQueries({ queryKey: ['buckets'] });
    }
  };

  const handleCollaboratorsChange = async (rawCollabs: CollaboratorItem[]) => {
    const collabKey = ['bucketCollaborators', id];
    const partKey = ['bucketParticipants', id];
    const prevCollabs = queryClient.getQueryData(collabKey);
    const prevParts = queryClient.getQueryData(partKey);
    try {
      const lockedIds = new Set<string>([
        ...(bucket?.user_id ? [bucket.user_id] : []),
        ...participantsData.map((p: any) => p.id),
      ]);
      const newCollabs = rawCollabs.filter((c) => !lockedIds.has(c.id));
      const currentIds = new Set(collaborators.map((c: any) => c.id));
      const newIds = new Set(newCollabs.map((c) => c.id));

      const toAdd = newCollabs.filter((c) => !currentIds.has(c.id));
      const toRemoveIds = collaborators
        .filter((c: any) => !newIds.has(c.id) && !lockedIds.has(c.id) && c.id !== user?.id)
        .map((c: any) => c.id);
      if (toAdd.length === 0 && toRemoveIds.length === 0) return;
      const removeSet = new Set(toRemoveIds);

      // Evita que una carga en vuelo pise el cambio optimista
      await Promise.all([
        queryClient.cancelQueries({ queryKey: collabKey }),
        queryClient.cancelQueries({ queryKey: partKey }),
      ]);

      // Optimista: la persona aparece al instante, con su foto y «Pendiente»
      const asPending = (c: CollaboratorItem) => ({
        id: c.id,
        username: c.username,
        display_name: c.display_name ?? null,
        avatar_url: c.avatar_url ?? null,
        status: 'pending' as const,
        origin: 'invite' as const,
      });
      queryClient.setQueryData(collabKey, [
        ...collaborators.filter((c: any) => !removeSet.has(c.id)),
        ...toAdd.map(asPending),
      ]);
      queryClient.setQueryData(partKey, (old: any) => {
        const base = Array.isArray(old) ? old : participantsData;
        const have = new Set(base.map((p: any) => p.id));
        return [
          ...base.filter((p: any) => !removeSet.has(p.id)),
          ...toAdd.filter((c) => !have.has(c.id)).map((c) => ({ ...asPending(c), isOwner: false })),
        ];
      });

      // Insertar y borrar en paralelo (antes: uno detrás de otro)
      const [insRes, delRes] = await Promise.all([
        toAdd.length > 0
          ? supabase.from('bucket_collaborators').insert(
              toAdd.map((c) => ({ bucket_id: id, user_id: c.id, status: 'pending' })),
            )
          : Promise.resolve({ error: null } as any),
        toRemoveIds.length > 0
          ? supabase.from('bucket_collaborators').delete().eq('bucket_id', id).in('user_id', toRemoveIds)
          : Promise.resolve({ error: null } as any),
      ]);
      const opError = insRes?.error || delRes?.error;
      if (opError) {
        console.warn('Error updating collaborators:', opError);
        queryClient.setQueryData(collabKey, prevCollabs);
        queryClient.setQueryData(partKey, prevParts);
        Alert.alert(t('common.error'), opError.message || t('bucket_detail.update_collabs_error', { defaultValue: 'No se pudo actualizar a los colaboradores' }));
      }
    } catch (err: any) {
      console.warn('Error updating collaborators:', err);
      queryClient.setQueryData(collabKey, prevCollabs);
      queryClient.setQueryData(partKey, prevParts);
      Alert.alert(t('common.error'), err?.message || t('bucket_detail.update_collabs_error', { defaultValue: 'No se pudo actualizar a los colaboradores' }));
    } finally {
      void queryClient.invalidateQueries({ queryKey: collabKey });
      void queryClient.invalidateQueries({ queryKey: partKey });
      void queryClient.invalidateQueries({ queryKey: ['item_participants'] });
      void queryClient.invalidateQueries({ queryKey: ['bucketDetail', id] });
    }
  };

  return {
    id,
    router,
    queryClient,
    user,
    refreshing,
    onRefresh,
    bucket,
    isLoading,
    categories,
    bucketAlbums,
    mentionsData,
    reactionsData,
    commentsData,
    collaborators,
    participantsData,
    albumsData,
    albumsLoading,
    isOwner,
    isCollaborator,
    isInSharedAlbum,
    canEdit,
    photos,
    thumbPhotos,
    hasCover,
    resolvedCover,
    isCustomCover,
    chosenPhotoId,
    thumbSelection,
    showThumbnailPicker,
    subtasks,
    subtasksDone,
    comments,
    totalReactions,
    myReaction,
    activePhotoIndex,
    setActivePhotoIndex,
    sheetVisible,
    setSheetVisible,
    sheetMode,
    setSheetMode,
    sheetTranslateY,
    openMoreMenu,
    closeSheet,
    viewingPhotoIndex,
    setViewingPhotoIndex,
    newSubtaskText,
    setNewSubtaskText,
    scrollEnabled,
    setScrollEnabled,
    showMentionPicker,
    setShowMentionPicker,
    cropRequest,
    finishPhotoEdit,
    datePickerConfig,
    setDatePickerConfig,
    showCollaboratorPicker,
    setShowCollaboratorPicker,
    showNotificationModal,
    setShowNotificationModal,
    subStatus,
    locationModalVisible,
    setLocationModalVisible,
    driveModalVisible,
    setDriveModalVisible,
    handleSaveDriveUrl,
    photoSearchQuery,
    setPhotoSearchQuery,
    photoSortField,
    photoSortDir,
    photoSortMenuOpen,
    setPhotoSortMenuOpen,
    sortMenuPos,
    sortTriggerRef,
    openSortMenu,
    handleSortOption,
    shareMoment,
    handleChangeStatus,
    handleChangeVisibility,
    handleChangeCategory,
    handleChangePriority,
    handleSaveLocation,
    handleRemoveLocation,
    handleRemoveDeadline,
    handleRemoveCompletedAt,
    loadAlbums,
    toggleAlbum,
    removeAllAlbums,
    albumSyncSheet,
    toggleMention,
    removeMention,
    handleMoveMention,
    pickAndUploadPhotos,
    takePhotoAndUploadPhotos,
    addPhotoFromUrl,
    showAddPhotoSheet,
    setShowAddPhotoSheet,
    showPhotoLinkModal,
    setShowPhotoLinkModal,
    persistPhotoOrder,
    deletePhoto,
    confirmDeletePhoto,
    uploadPhotos,
    uploadCover,
    pickAndUploadCover,
    takePhotoAndUploadCover,
    recropCurrentCover,
    removeCover,
    applyCoverPreset,
    showCoverLinkModal,
    setShowCoverLinkModal,
    handleApplyCoverUrl,
    chooseThumbnail,
    handleDelete,
    handleLeaveCollaboration,
    updateCounter,
    changeCounter,
    handleCounterCountChange,
    handleCounterLabelChange,
    handleCounterTargetChange,
    removeCounter,
    toggleSubtask,
    handleSubtaskChange,
    flushSubtaskChange,
    handleDeleteSubtask,
    handleMoveSubtask,
    handleTitleChange,
    flushTitleChange,
    handleDescriptionChange,
    flushDescriptionChange,
    handleAddSubtask,
    handleCollaboratorsChange,
    isFav,
    toggleFavorite,
    toggleReaction,
    copyBucket,
    handleUpdatePhotoTitle,
    handleUpdatePhotoDate,
    handleUpdatePhotoVisibility,
    handleRecropPhoto,
    collaborationMode,
    collaborationAudience,
    isFollower,
    isPendingCollaborator,
    isPendingInvitation,
    handleRequestOrJoinCollaboration,
    handleCancelCollaborationRequest,
    handleRespondToCollaborationInvite,
    handleRemoveCollaborator,
    canManageCollaborators,
    collaboratorsList,
    handleFollowOwner,
    isSaved,
    handleToggleSaveBucket,
    isAdmin,
  };
}
