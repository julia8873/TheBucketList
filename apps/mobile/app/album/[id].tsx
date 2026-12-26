import { goBackOrHome } from '@/utils/navigation';
import { Alert, HEART_COLOR } from '@bucketlist/ui';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocalSearchParams, useFocusEffect } from 'expo-router';
import { ActivityIndicator, View, Text, Pressable, ScrollView, RefreshControl, TextInput, StyleSheet, Dimensions } from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ChevronLeft,
  MoreHorizontal,
  Star,
  Heart,
  Bookmark,
  Bell,
  Search,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Plus,
  RotateCcw,
  CheckCircle2,
  FolderPlus,
  UserPlus,
  ListChecks,
  X,
  ChevronsUpDown,
  ChevronsDownUp,
} from 'lucide-react-native';
import { KeyboardAvoider, Skeleton, Avatar, useTheme } from '@bucketlist/ui';
import { useTranslation } from '@bucketlist/shared';
import { useQueryClient } from '@tanstack/react-query';

import { TaskRowSkeleton } from '@/components/TaskSkeletons';
import type { TaskItem } from '@/services/api/albumsService';
import { supabase } from '@/services/supabase';
import { normalizeStorageUrl } from '@/constants/urls';
import { CollaboratorPickerSheet } from '@/components/CollaboratorPickerSheet';
import { DraggableTaskList } from '@/components/DraggableTaskList';
import { BulkTaskActionBar } from '@/components/BulkTaskActionBar';
import { NotificationSubscribersModal } from '@/components/NotificationSubscribersModal';
import { ImageLinkModal } from '@/components/ImageLinkModal';
import { TagAssignSheet } from '@/components/TagAssignSheet';
import { PhotoCropModal } from '@/components/PhotoCropModal';
import { hexToRgba } from '@/constants/tagPresets';
import { TaskCommentsModal } from '@/components/TaskCommentsModal';
import type { ReplyHandoff } from '@/components/comments/useCommentsController';
import { ItemCommentsSection } from '@/components/ItemCommentsSection';
import { ItemLikesModal } from '@/components/ItemLikesModal';
import { useItemLikes } from '@/hooks/useSocial';
import { SectionHeader } from '@/features/my-list/components/ListControls';

import { styles } from '@/features/album-detail/styles/album-detail.styles';
import { AlbumTaskCard } from '@/features/album-detail/components/AlbumTaskCard';
import type { AlbumTaskViewMode } from '@/features/album-detail/components/AlbumTaskCard';
import { ViewModeSelector } from '@/components/ViewModeSelector';
import { ReportModal } from '@/components/ReportModal';
import { useReportContent } from '@/hooks/useBlockReport';
import { AlbumOptionsSheet } from '@/features/album-detail/components/AlbumOptionsSheet';
import { AlbumHeaderBadges } from '@/features/album-detail/components/AlbumHeaderBadges';
import type { TaskSortField } from '@/features/album-detail/components/AlbumSortModal';
import { AlbumSortModal } from '@/features/album-detail/components/AlbumSortModal';
import { useAlbumDetailState } from '@/features/album-detail/hooks/useAlbumDetailState';
import { useMyListCustomizationStore } from '@/stores/myListCustomization.store';
import { useIsAdmin } from '@/hooks/useCurrentUserProfile';
import { usePromoteAlbumToCollection } from '@/features/collections/hooks/useCollections';

const GRADIENTS = {
  aurora: ['#0E4B43', '#1F8560'],
  atardecer: ['#F4A460', '#C8602F'],
  cielo: ['#3A78C4', '#8CC8F4'],
  violeta: ['#5B2F98', '#2E1A5E'],
  dorado: ['#3A2F18', '#5E4E1F'],
};

export function getInitials(name?: string | null): string {
  if (!name) return '?';
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  const first = parts[0];
  const second = parts[1];
  if (first && second && first[0] && second[0]) {
    return `${first[0]}${second[0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export default function AlbumDetailScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { t, i18n } = useTranslation();
  const state = useAlbumDetailState();
  const { taskGalleryColumns, setTaskGalleryColumns } = useMyListCustomizationStore();
  // Vista de las tareas dentro del álbum: normal (lista), galería (2, 3 o 4 columnas) o compacta
  const [taskViewMode, setTaskViewMode] = useState<AlbumTaskViewMode>('gallery');

  const handleCycleGalleryColumns = () => {
    const next = taskGalleryColumns === 2 ? 3 : taskGalleryColumns === 3 ? 4 : 2;
    setTaskGalleryColumns(next);
  };
  const [collapsedSections, setCollapsedSections] = useState<{ en_progreso?: boolean; pendientes?: boolean; completadas?: boolean }>({});
  const toggleSection = (key: 'en_progreso' | 'pendientes' | 'completadas') => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };
  const isAdmin = useIsAdmin();
  const promoteMutation = usePromoteAlbumToCollection();
  const [showCommentsModal, setShowCommentsModal] = useState(false);
  const [commentsAutoFocus, setCommentsAutoFocus] = useState(false);
  const [commentsReply, setCommentsReply] = useState<ReplyHandoff | null>(null);
  const [showLikesModal, setShowLikesModal] = useState(false);
  const { data: albumLikes = [] } = useItemLikes(state.id !== 'unassigned' ? state.id : undefined, 'album');
  const albumLikesCount = albumLikes.length;

  // Al llegar desde una notificación de comentario (?openComments=1) se abre la hoja de comentarios
  const { openComments } = useLocalSearchParams<{ openComments?: string }>();
  const openedFromNotificationRef = useRef(false);
  useEffect(() => {
    if (!openComments || openedFromNotificationRef.current) return;
    openedFromNotificationRef.current = true;
    const t = setTimeout(() => setShowCommentsModal(true), 350);
    return () => clearTimeout(t);
  }, [openComments]);
  const [reportVisible, setReportVisible] = useState(false);
  const reportContent = useReportContent();
  const queryClient = useQueryClient();

  useFocusEffect(
    useCallback(() => {
      void state.refetch();
      void queryClient.invalidateQueries({ queryKey: ['album', state.cleanId || state.id] });
    }, [queryClient, state.cleanId, state.id, state.refetch])
  );

  useEffect(() => {
    if (state.taskSearchOpen) {
      const timer = setTimeout(() => {
        state.scrollRef.current?.scrollTo({
          y: Math.max(0, state.toolbarY.current - 20),
          animated: true,
        });
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [state.taskSearchOpen]);

  useEffect(() => {
    if (state.taskSearchOpen && state.keyboardHeight > 0) {
      state.scrollRef.current?.scrollTo({
        y: Math.max(0, state.toolbarY.current - 20),
        animated: true,
      });
    }
  }, [state.keyboardHeight, state.taskSearchOpen]);

  const handlePromoteToCollection = () => {
    const currentAlbum = state.album;
    if (!currentAlbum) return;
    Alert.alert(
      t('collections.promote_confirm_title'),
      t('collections.promote_confirm_msg', { title: currentAlbum.title }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('collections.promote_confirm_btn'),
          onPress: () => {
            promoteMutation.mutate({
              albumId: currentAlbum.id,
              category: 'general',
              badge: t('collections.promote_default_badge'),
              emoji: '🌟',
            });
          },
        },
      ]
    );
  };

  if (state.isLoading) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <Skeleton width="100%" height={270} borderRadius={0} />
        <View style={{ padding: 20 }}>
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 16 }}>
            <Skeleton width={100} height={32} borderRadius={16} />
            <Skeleton width={80} height={32} borderRadius={16} />
          </View>
          <Skeleton width="75%" height={32} borderRadius={8} style={{ marginBottom: 12 }} />
          <Skeleton width="50%" height={16} borderRadius={6} style={{ marginBottom: 24 }} />
          <TaskRowSkeleton />
          <TaskRowSkeleton />
          <TaskRowSkeleton />
        </View>
      </View>
    );
  }

  if (state.isError || !state.album) {
    return (
      <View style={[styles.center, { backgroundColor: theme.colors.background }]}>
        <Text style={styles.errorText}>No se pudo cargar el álbum</Text>
      </View>
    );
  }

  const { album } = state;
  const { title, coverKey, coverPath, isShared, tasks } = album;

  const normalizeText = (v: string) =>
    v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const searchQ = normalizeText(state.taskSearch.trim());
  const isSearchingTasks = searchQ.length > 0;

  const byDeadline = (a: TaskItem, b: TaskItem) => {
    if (!a.dueDate && !b.dueDate) return 0;
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
  };

  const byManual = (a: TaskItem, b: TaskItem) => {
    const pa = a.position ?? 0;
    const pb = b.position ?? 0;
    return pa !== pb ? pa - pb : byDeadline(a, b);
  };

  const priorityWeight = (p?: string | null): number => {
    switch (p) {
      case 'urgent': return 4;
      case 'high': return 3;
      case 'medium': return 2;
      case 'low': return 1;
      default: return 0;
    }
  };

  const dirSign = state.taskSortDir === 'asc' ? 1 : -1;
  const compareTasks = (a: TaskItem, b: TaskItem) => {
    if (state.taskSortField === 'priority') {
      const wa = priorityWeight(a.priority);
      const wb = priorityWeight(b.priority);
      const diff = state.taskSortDir === 'desc' ? wb - wa : wa - wb;
      return diff !== 0 ? diff : byManual(a, b);
    }
    if (state.taskSortField === 'alphabetical') {
      const cmp = a.title.localeCompare(b.title, 'es', { sensitivity: 'base' });
      return cmp !== 0 ? cmp * dirSign : byManual(a, b);
    }
    if (state.taskSortField === 'deadline') {
      // Sin fecha límite siempre al final, sea cual sea la dirección.
      const ta = a.dueDate ? new Date(a.dueDate).getTime() : null;
      const tb = b.dueDate ? new Date(b.dueDate).getTime() : null;
      if (ta === null && tb === null) return byManual(a, b);
      if (ta === null) return 1;
      if (tb === null) return -1;
      return ta !== tb ? (ta - tb) * dirSign : byManual(a, b);
    }
    if (state.taskSortField === 'completed_at') {
      const ta = a.completedAt ? new Date(a.completedAt).getTime() : null;
      const tb = b.completedAt ? new Date(b.completedAt).getTime() : null;
      if (ta === null && tb === null) return byManual(a, b);
      if (ta === null) return 1;
      if (tb === null) return -1;
      return ta !== tb ? (ta - tb) * dirSign : byManual(a, b);
    }
    if (state.taskSortField === 'created_at') {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return ta !== tb ? (ta - tb) * dirSign : byManual(a, b);
    }
    return byManual(a, b);
  };

  const visibleTasks = isSearchingTasks
    ? tasks.filter((t) => normalizeText(t.title).includes(searchQ))
    : tasks;
  const enProgreso = visibleTasks.filter((t) => t.status === 'in_progress' && !t.isCompleted).sort(compareTasks);
  const pendientes = visibleTasks.filter((t) => t.status !== 'in_progress' && !t.isCompleted).sort(compareTasks);
  const completadas = visibleTasks.filter((t) => t.isCompleted).sort(compareTasks);
  const allDone = tasks.filter((t) => t.isCompleted);

  const isEnProgresoCollapsed = !!collapsedSections.en_progreso;
  const isPendientesCollapsed = !!collapsedSections.pendientes;
  const isCompletadasCollapsed = !!collapsedSections.completadas;
  const allCollapsed =
    (enProgreso.length === 0 || isEnProgresoCollapsed) &&
    (pendientes.length === 0 || isPendientesCollapsed) &&
    (completadas.length === 0 || isCompletadasCollapsed);
  const toggleAllSections = () => {
    const next = !allCollapsed;
    setCollapsedSections({ en_progreso: next, pendientes: next, completadas: next });
  };

  const manualDragEnabled =
    state.canEdit &&
    !state.isSelectionMode &&
    state.id !== 'unassigned' &&
    state.taskSortField === 'manual' &&
    !isSearchingTasks &&
    taskViewMode !== 'gallery' &&
    state.isReorderingTasks;

  const persistTaskOrder = async (orderedIds: string[]) => {
    const current = new Map(tasks.map((t) => [t.id, t.position ?? null]));
    state.queryClient.setQueryData(['album', state.id, state.user?.id], (old: any) => {
      if (!old) return old;
      return {
        ...old,
        tasks: old.tasks.map((t: TaskItem) => {
          const idx = orderedIds.indexOf(t.id);
          return idx >= 0 ? { ...t, position: idx } : t;
        }),
      };
    });
    const changed = orderedIds
      .map((bid, idx) => ({ bid, idx }))
      .filter(({ bid, idx }) => current.get(bid) !== idx);
    const results = await Promise.all(
      changed.map(({ bid, idx }) =>
        supabase.from('album_items').update({ position: idx }).eq('album_id', state.id).eq('bucket_id', bid),
      ),
    );
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      console.error('Error guardando el orden de las tareas:', failed.error);
      Alert.alert('Error', 'No se pudo guardar el nuevo orden');
    }
    void state.queryClient.invalidateQueries({ queryKey: ['album', state.id, state.user?.id] });
  };

  const handleReorderSection = (section: 'en_progreso' | 'pendientes' | 'completadas', orderedIds: string[]) => {
    const progIds = enProgreso.map((t) => t.id);
    const pendIds = pendientes.map((t) => t.id);
    const doneIds = completadas.map((t) => t.id);
    if (section === 'en_progreso') {
      void persistTaskOrder([...orderedIds, ...pendIds, ...doneIds]);
    } else if (section === 'pendientes') {
      void persistTaskOrder([...progIds, ...orderedIds, ...doneIds]);
    } else {
      void persistTaskOrder([...progIds, ...pendIds, ...orderedIds]);
    }
  };

  const openTaskSortMenu = () => {
    state.taskSortTriggerRef.current?.measureInWindow((x, y, w, h) => {
      state.setTaskSortMenuPos({
        top: y + h + 6,
        // Alinea el menú con el borde derecho del botón (en web la app vive en una
        // columna centrada, así que 20px fijos lo sacaban fuera del "móvil").
        right: Math.max(16, Dimensions.get('window').width - (x + w)),
      });
      state.setTaskSortMenuOpen(true);
    });
  };

  const handleTaskSortOption = (field: TaskSortField) => {
    if (field === 'manual') {
      state.setTaskSortField('manual');
      state.setIsReorderingTasks(true);
      state.setTaskSortMenuOpen(false);
      return;
    }
    state.setIsReorderingTasks(false);
    if (state.taskSortField === field) {
      state.setTaskSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      state.setTaskSortField(field);
      state.setTaskSortDir(field === 'alphabetical' || field === 'deadline' ? 'asc' : 'desc');
      state.setTaskSortMenuOpen(false);
    }
  };

  const total = tasks.length;
  const completedCount = allDone.length;
  const progressPercent = total === 0 ? 0 : Math.round((completedCount / total) * 100);
  const areAllCompleted = total > 0 && completedCount === total;

  let parsedCover: any = null;
  if (coverPath) {
    try {
      parsedCover = JSON.parse(coverPath);
    } catch {}
  }

  const gradientColors = GRADIENTS[coverKey as keyof typeof GRADIENTS] || GRADIENTS.aurora;
  const heroColors = [gradientColors[0] || '#0E4B43', gradientColors[1] || '#1F8560', theme.colors.background] as readonly [
    string,
    string,
    ...string[]
  ];
  const isAlbumClosed = Boolean(album.is_closed);

  // Última fecha de actividad del álbum: cerrado > completado > última actualización
  const dateLocale = i18n.language?.startsWith('en') ? 'en-US' : 'es-ES';
  const formatAlbumDate = (iso: string) =>
    new Date(iso).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' });
  const latestIso = (values: Array<string | null | undefined>): string | null => {
    let best: string | null = null;
    let bestTime = -Infinity;
    for (const v of values) {
      if (!v) continue;
      const time = new Date(v).getTime();
      if (!Number.isNaN(time) && time > bestTime) {
        best = v;
        bestTime = time;
      }
    }
    return best;
  };
  const lastCompletedIso = latestIso(tasks.map((tk) => tk.completedAt));
  const lastUpdatedIso = latestIso([
    album.updatedAt,
    album.createdAt,
    album.closed_at,
    ...tasks.map((tk) => tk.completedAt),
  ]);
  let lastActivityText: string | null = null;
  if (state.id !== 'unassigned') {
    if (isAlbumClosed && album.closed_at) {
      lastActivityText = t('albums.last_closed', { date: formatAlbumDate(album.closed_at) });
    } else if (areAllCompleted && lastCompletedIso) {
      lastActivityText = t('albums.last_completed', { date: formatAlbumDate(lastCompletedIso) });
    } else if (lastUpdatedIso) {
      lastActivityText = t('albums.last_updated', { date: formatAlbumDate(lastUpdatedIso) });
    }
  }

  const visibleTaskIds = [...enProgreso, ...pendientes, ...completadas].map((t) => t.id);
  const isAllSelected =
    visibleTaskIds.length > 0 && visibleTaskIds.every((tid) => state.selectedTaskIds.includes(tid));

  const renderTaskCard = (task: TaskItem, drag?: { panHandlers: any; isActive: boolean }) => (
    <AlbumTaskCard
      key={task.id}
      task={task}
      viewMode={taskViewMode}
      columns={taskGalleryColumns}
      canEdit={state.canEdit}
      copiedIds={state.copiedIds ?? []}
      drag={drag}
      onToggleCompleted={state.toggleTaskCompleted}
      onCopySingleTask={state.handleCopySingleTask}
      isSelectionMode={state.isSelectionMode}
      isSelected={state.selectedTaskIds.includes(task.id)}
      onToggleSelect={(t) => state.toggleSelectTask(t.id)}
      onLongPressTask={(t) => state.startSelection(t.id)}
    />
  );

  return (
    <KeyboardAvoider style={styles.container}>
      <ScrollView
        ref={state.scrollRef}
        style={styles.scroll}
        scrollEnabled={!state.dragging}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{
          paddingBottom:
            insets.bottom +
            (state.isSelectionMode ? 290 : state.id === 'unassigned' ? 150 : 130) +
            (state.keyboardHeight > 0 ? 60 : 0),
        }}
        refreshControl={
          manualDragEnabled || state.dragging ? undefined : (
            <RefreshControl refreshing={state.manualRefreshing} onRefresh={state.handleRefresh} tintColor="#D4B13A" />
          )
        }
      >
        {/* Hero */}
        <View
          style={[
            styles.hero,
            (parsedCover?.aspectRatio === '1:1' ||
              (typeof parsedCover?.aspectRatioValue === 'number' &&
                Math.abs(parsedCover.aspectRatioValue - 1) < 0.25)) && { height: 350 },
          ]}
        >
          {parsedCover?.type === 'image' && parsedCover?.uri ? (
            <Image source={{ uri: parsedCover.uri }} style={StyleSheet.absoluteFill} />
          ) : parsedCover?.type === 'solid' && parsedCover?.colors ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: parsedCover.colors[0] }]} />
          ) : parsedCover?.colors && parsedCover.colors.length >= 2 ? (
            <LinearGradient
              colors={[parsedCover.colors[0], parsedCover.colors[1] || parsedCover.colors[0], theme.colors.background]}
              locations={[0, 0.55, 1]}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <LinearGradient
              colors={heroColors}
              locations={[0, 0.55, 1]}
              style={StyleSheet.absoluteFill}
            />
          )}

          {parsedCover?.type !== 'image' && (
            <LinearGradient
              colors={
                theme.dark
                  ? ['rgba(0,0,0,0.3)', 'rgba(0,0,0,0.6)', theme.colors.background]
                  : ['rgba(0,0,0,0.05)', 'rgba(250,248,243,0.55)', theme.colors.background]
              }
              locations={[0, 0.6, 1]}
              style={StyleSheet.absoluteFill}
            />
          )}

          {/* Nav overlay */}
          <SafeAreaView style={styles.navOverlay} edges={['top']}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('common.back', { defaultValue: 'Volver' })}
              style={styles.heroBtn}
              onPress={() => goBackOrHome(state.router)}
            >
              <ChevronLeft size={22} color="#F3EEE3" strokeWidth={1.8} />
            </Pressable>

            {state.id !== 'unassigned' && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {state.canEdit && state.currentUserId && (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={state.isFav ? t('album_detail.fav_remove_a11y', { defaultValue: 'Quitar de favoritos' }) : t('album_detail.fav_add_a11y', { defaultValue: 'Marcar como favorito' })}
                      style={styles.heroBtn}
                      onPress={() =>
                        state.toggleFavoriteAlbum.mutate({
                          albumId: state.id,
                          currentlyFavorite: state.isFav,
                        })
                      }
                    >
                      <Star
                        size={20}
                        color={state.isFav ? '#D4B13A' : '#F3EEE3'}
                        fill={state.isFav ? '#D4B13A' : 'transparent'}
                        strokeWidth={1.8}
                      />
                    </Pressable>
                    {albumLikesCount > 0 && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('album_detail.view_likes_a11y', { defaultValue: 'Ver me gusta' })}
                        style={styles.heroBtn}
                        onPress={() => setShowLikesModal(true)}
                      >
                        <Heart
                          size={20}
                          color={HEART_COLOR}
                          fill={HEART_COLOR}
                          strokeWidth={1.8}
                        />
                      </Pressable>
                    )}
                  </>
                )}
                {!state.canEdit && state.currentUserId && (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={state.isLiked ? t('album_detail.unlike_a11y', { defaultValue: 'Quitar me gusta' }) : t('album_detail.give_like_a11y', { defaultValue: 'Dar me gusta' })}
                      style={styles.heroBtn}
                      onPress={state.handleToggleLikeAlbum}
                      onLongPress={() => setShowLikesModal(true)}
                    >
                      <Heart
                        size={20}
                        color={state.isLiked ? HEART_COLOR : '#F3EEE3'}
                        fill={state.isLiked ? HEART_COLOR : 'transparent'}
                        strokeWidth={1.8}
                      />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={state.isSaved ? t('album_detail.save_remove_a11y', { defaultValue: 'Quitar de guardados' }) : t('album_detail.save_add_a11y', { defaultValue: 'Guardar álbum' })}
                      style={styles.heroBtn}
                      onPress={state.handleToggleSaveAlbum}
                    >
                      <Bookmark
                        size={20}
                        color={state.isSaved ? '#D4B13A' : '#F3EEE3'}
                        fill={state.isSaved ? '#D4B13A' : 'transparent'}
                        strokeWidth={1.8}
                      />
                    </Pressable>
                  </>
                )}
                {state.currentUserId && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.notifications', { defaultValue: 'Notificaciones' })}
                    style={styles.heroBtn}
                    onPress={() => state.setShowNotificationModal(true)}
                  >
                    <Bell
                      size={20}
                      color={state.subStatus === 'accepted' ? '#D4B13A' : '#F3EEE3'}
                      fill={state.subStatus === 'accepted' ? '#D4B13A' : 'transparent'}
                      strokeWidth={1.8}
                    />
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('common.more_options', { defaultValue: 'Más opciones' })}
                  style={styles.heroBtn}
                  onPress={state.handleMore}
                >
                  <MoreHorizontal size={20} color="#F3EEE3" strokeWidth={1.8} />
                </Pressable>
              </View>
            )}
          </SafeAreaView>
        </View>

        {/* Chips */}
        {state.id !== 'unassigned' && (
          <AlbumHeaderBadges
            album={album}
            canEdit={state.canEdit}
            isAlbumClosed={isAlbumClosed}
            areAllCompleted={areAllCompleted}
            onOpenStatus={() => {
              if (state.canEdit) {
                state.setSheetMode('status');
                state.setSheetVisible(true);
              }
            }}
            onOpenVisibility={() => {
              if (state.canEdit) {
                state.setSheetMode('visibility');
                state.setSheetVisible(true);
              }
            }}
            onOpenPriority={() => {
              if (state.canEdit) {
                state.setSheetMode('priority');
                state.setSheetVisible(true);
              }
            }}
          />
        )}

        {/* Última fecha de actualización / completado / cierre */}
        {lastActivityText && <Text style={styles.lastActivityText}>{lastActivityText}</Text>}

        {/* Título */}
        {state.canEdit && state.id !== 'unassigned' ? (
          <TextInput
            defaultValue={title}
            onChangeText={state.handleTitleChange}
            onBlur={state.flushTitleChange}
            placeholder={t('albums.album_name_placeholder', { defaultValue: 'Nombre del álbum' })}
            placeholderTextColor="#8F8F8F"
            style={styles.titleInput}
            multiline
          />
        ) : (
          <Text style={styles.title}>{title}</Text>
        )}

        {/* Descripción */}
        {state.canEdit && state.id !== 'unassigned' ? (
          <TextInput
            defaultValue={album.description || ''}
            onChangeText={state.handleDescriptionChange}
            onBlur={state.flushDescriptionChange}
            placeholder={t('albums.add_description_placeholder', { defaultValue: 'Añade una descripción...' })}
            placeholderTextColor="#666666"
            style={styles.albumDescriptionInput}
            multiline
          />
        ) : album.description ? (
          <Text style={styles.albumDescription}>{album.description}</Text>
        ) : null}

        {state.isPendingInvitation && (
          <Text style={styles.inviteNotice}>
            {t('album_detail.invite_notice', { name: album.owner?.display_name || album.owner?.username || '' })}
          </Text>
        )}

        {/* Colaboradores y creadores del álbum (círculos consistentes con tareas, sin "Creado por:") */}
        {(album.owner || (state.albumCollaborators && state.albumCollaborators.length > 0) || state.canEdit) && state.id !== 'unassigned' && (
          <View style={styles.collaboratorsSection}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.collaboratorsRow}
            >
              {/* Propietario */}
              {album.owner && (
                <Pressable
                  key={`owner-${album.owner.id}`}
                  onPress={() => state.router.push(`/profile/${album.owner!.id}` as any)}
                  style={[styles.collaboratorCircle, { borderColor: '#D4B13A', borderWidth: 2.5 }]}
                  accessibilityRole="button"
                  accessibilityLabel={t('album_detail.owner_profile_a11y', { name: album.owner.display_name || album.owner.username || '', defaultValue: `Perfil de ${album.owner.display_name || album.owner.username || ''}` })}
                >
                  {album.owner.avatar_url ? (
                    <Image
                      source={{ uri: normalizeStorageUrl(album.owner.avatar_url) }}
                      style={styles.collaboratorAvatarImg}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                    />
                  ) : (
                    <Text style={styles.collaboratorInitials}>
                      {(album.owner.display_name || album.owner.username || '?').slice(0, 2).toUpperCase()}
                    </Text>
                  )}
                </Pressable>
              )}

              {/* Colaboradores */}
              {state.albumCollaborators
                ?.filter((c: any) => c.id !== album.owner?.id)
                .map((collab: any) => {
                  const isPending = collab.status === 'pending';
                  return (
                    <Pressable
                      key={collab.id}
                      onPress={() => {
                        if (isPending && state.canEdit) {
                          state.setShowCollaboratorPicker(true);
                        } else if (collab.id) {
                          state.router.push(`/profile/${collab.id}` as any);
                        }
                      }}
                      style={[
                        styles.collaboratorCircle,
                        { borderColor: isPending ? 'rgba(212, 177, 58, 0.45)' : 'rgba(255, 255, 255, 0.15)', borderWidth: 2 },
                        isPending && styles.collaboratorCirclePending,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={t('album_detail.collab_profile_a11y', { name: collab.display_name || collab.username || '', defaultValue: `Perfil de ${collab.display_name || collab.username || ''}` })}
                    >
                      {collab.avatar_url ? (
                        <Image
                          source={{ uri: normalizeStorageUrl(collab.avatar_url) }}
                          style={[styles.collaboratorAvatarImg, isPending && { opacity: 0.8 }]}
                          contentFit="cover"
                          cachePolicy="memory-disk"
                        />
                      ) : (
                        <Text style={[styles.collaboratorInitials, isPending && { opacity: 0.8 }]}>
                          {(collab.display_name || collab.username || '?').slice(0, 2).toUpperCase()}
                        </Text>
                      )}
                      {isPending && (
                        <View style={styles.pendingCenterOverlay}>
                          <Text style={styles.pendingCenterText}>
                            {t('albums.collaborator_pending', { defaultValue: 'Pendiente' })}
                          </Text>
                        </View>
                      )}
                    </Pressable>
                  );
                })}

              {/* Botón para añadir colaborador si puede editar */}
              {state.canEdit && (
                <Pressable
                  style={styles.addCollaboratorCircle}
                  onPress={() => state.setShowCollaboratorPicker(true)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t('albums.add_collaborator', { defaultValue: 'Añadir colaborador' })}
                >
                  <UserPlus size={22} color="#D4B13A" strokeWidth={1.8} />
                </Pressable>
              )}
            </ScrollView>
          </View>
        )}

        {/* Etiquetas del álbum */}
        {state.albumTags.length > 0 && (
          <View style={{ paddingHorizontal: 12, marginTop: 10, marginBottom: 10 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              {state.albumTags.map((tItem) => (
                <Pressable
                  key={tItem.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 11,
                    paddingVertical: 5,
                    borderRadius: 20,
                    borderWidth: 1,
                    borderColor: tItem.color || '#D4B13A',
                    backgroundColor: hexToRgba(tItem.color || '#D4B13A', 0.15),
                  }}
                  onPress={() => {
                    if (state.canEdit) {
                      state.setShowTagAssignSheet(true);
                    }
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t('album_detail.tag_a11y', { name: tItem.name, defaultValue: `Etiqueta ${tItem.name}` })}
                >
                  {tItem.emoji ? <Text style={{ fontSize: 13 }}>{tItem.emoji}</Text> : null}
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: tItem.color || '#D4B13A' }}>
                    {tItem.name}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}

        {/* Barra de progreso */}
        <View style={styles.progressCard}>
          <Text style={styles.progressPercent}>{progressPercent}%</Text>
          <View style={styles.progressRight}>
            <Text style={styles.progressTitle}>
              {t('albums.progress_completed_of', {
                completed: completedCount,
                total,
                defaultValue: `${completedCount} de ${total} completadas`,
              })}
            </Text>
            <View style={styles.progressBarTrack}>
              <View style={[styles.progressBarFill, { width: `${progressPercent}%` }]} />
            </View>
            <Text style={styles.progressSub}>
              {total === 0
                ? t('albums.progress_empty', { defaultValue: 'Sin tareas en este álbum' })
                : areAllCompleted
                ? t('albums.progress_all_done', { defaultValue: '¡Álbum completado!' })
                : t('albums.progress_keep_going', { defaultValue: 'Sigue sumando momentos' })}
            </Text>
          </View>
        </View>

        {/* Botón rápido marcar todas */}
        {state.canEdit && total > 0 && (
          <Pressable
            style={[styles.toggleAllBtn, areAllCompleted && styles.toggleAllBtnActive]}
            onPress={state.handleToggleAllTasks}
          >
            {areAllCompleted ? (
              <>
                <RotateCcw size={16} color="#D4B13A" />
                <Text style={styles.toggleAllBtnText}>
                  {t('albums.mark_all_pending', { defaultValue: 'Marcar todas como pendientes' })}
                </Text>
              </>
            ) : (
              <>
                <CheckCircle2 size={16} color="#D4B13A" />
                <Text style={styles.toggleAllBtnText}>
                  {t('albums.mark_all_completed', { defaultValue: 'Marcar todas como completadas' })}
                </Text>
              </>
            )}
          </Pressable>
        )}

        {/* Toolbar de tareas (orden y búsqueda) */}
        {total > 0 && (
          <View
            style={styles.tasksToolbarWrap}
            onLayout={(e) => {
              state.toolbarY.current = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.tasksToolbar}>
              <ViewModeSelector
                mode={taskViewMode}
                onChange={setTaskViewMode}
                galleryColumns={taskGalleryColumns}
                onCycleGalleryColumns={handleCycleGalleryColumns}
                style={styles.viewModeWrap}
              />

              <View style={{ flex: 1 }} />

              {state.canEdit && (
                <Pressable
                  style={[
                    styles.toolbarIconBtn,
                    {
                      backgroundColor: state.isSelectionMode ? '#D4B13A' : theme.colors.surface,
                      borderColor: state.isSelectionMode ? '#D4B13A' : theme.colors.border,
                    },
                  ]}
                  onPress={() => (state.isSelectionMode ? state.handleExitSelection() : state.startSelection())}
                  accessibilityLabel={state.isSelectionMode ? t('album_detail.exit_selection_a11y', { defaultValue: 'Salir de la selección' }) : t('album_detail.select_tasks_a11y', { defaultValue: 'Seleccionar tareas' })}
                >
                  <ListChecks size={16} color={state.isSelectionMode ? '#0E0E0E' : '#8F8F8F'} />
                </Pressable>
              )}

              <Pressable
                style={[
                  styles.toolbarIconBtn,
                  {
                    backgroundColor: state.taskSearchOpen ? '#D4B13A' : theme.colors.surface,
                    borderColor: state.taskSearchOpen ? '#D4B13A' : theme.colors.border,
                  },
                ]}
                onPress={() => {
                  if (state.taskSearchOpen) state.setTaskSearch('');
                  state.setTaskSearchOpen(!state.taskSearchOpen);
                }}
              >
                <Search size={16} color={state.taskSearchOpen ? '#0E0E0E' : '#8F8F8F'} />
              </Pressable>

              {/* Botón de ordenar/reordenar consistente con Mi lista */}
              <Pressable
                ref={state.taskSortTriggerRef}
                collapsable={false}
                style={[
                  styles.toolbarIconBtn,
                  {
                    backgroundColor: state.isReorderingTasks ? '#D4B13A' : theme.colors.surface,
                    borderColor: state.isReorderingTasks ? '#D4B13A' : theme.colors.border,
                  },
                ]}
                onPress={openTaskSortMenu}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('my_list.sort_tasks', { defaultValue: 'Ordenar' })}
              >
                {state.taskSortField !== 'manual' && state.taskSortDir ? (
                  state.taskSortDir === 'desc' ? (
                    <ArrowDown size={16} color="#D4B13A" />
                  ) : (
                    <ArrowUp size={16} color="#D4B13A" />
                  )
                ) : (
                  <ArrowUpDown size={16} color={state.isReorderingTasks ? '#0E0E0E' : '#D4B13A'} />
                )}
              </Pressable>

              {(enProgreso.length > 0 || pendientes.length > 0 || completadas.length > 0) && (
                <Pressable
                  style={[
                    styles.toolbarIconBtn,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.border,
                    },
                  ]}
                  onPress={toggleAllSections}
                  accessibilityLabel={t('my_list.collapse_sections', { defaultValue: 'Compactar secciones' })}
                >
                  {allCollapsed ? (
                    <ChevronsUpDown size={16} color="#D4B13A" />
                  ) : (
                    <ChevronsDownUp size={16} color="#8F8F8F" />
                  )}
                </Pressable>
              )}

              {state.isReorderingTasks && (
                <Pressable
                  onPress={() => state.setIsReorderingTasks(false)}
                  hitSlop={8}
                  style={{
                    height: 36,
                    paddingHorizontal: 12,
                    borderRadius: 18,
                    backgroundColor: '#D4B13A',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#0E0E0E' }}>
                    {t('common.done', { defaultValue: 'Listo' })}
                  </Text>
                </Pressable>
              )}
            </View>

            {state.taskSearchOpen && (
              <View style={styles.taskSearchBox}>
                <Search size={16} color="#8F8F8F" />
                <TextInput
                  placeholder={t('albums.search_placeholder', { defaultValue: 'Buscar en el álbum...' })}
                  placeholderTextColor="#8F8F8F"
                  value={state.taskSearch}
                  onChangeText={state.setTaskSearch}
                  onFocus={() => {
                    setTimeout(() => {
                      state.scrollRef.current?.scrollTo({
                        y: Math.max(0, state.toolbarY.current - 20),
                        animated: true,
                      });
                    }, 150);
                  }}
                  autoFocus
                  style={styles.taskSearchInput}
                />
                {state.taskSearch.length > 0 && (
                  <Pressable
                    onPress={() => state.setTaskSearch('')}
                    hitSlop={8}
                    accessibilityLabel={t('common.clear_search', { defaultValue: 'Borrar búsqueda' })}
                  >
                    <X size={16} color="#8F8F8F" />
                  </Pressable>
                )}
              </View>
            )}
          </View>
        )}

        {/* Tareas en progreso */}
        {enProgreso.length > 0 && (
          <View style={[styles.sectionContainer, { marginTop: 8 }]}>
            <View style={{ paddingHorizontal: 12 }}>
              <SectionHeader
                title={t('bucket.status_in_progress', { defaultValue: 'En progreso' }).toUpperCase()}
                count={enProgreso.length}
                collapsed={isEnProgresoCollapsed}
                onToggle={() => toggleSection('en_progreso')}
                theme={theme}
              />
            </View>
            {!isEnProgresoCollapsed && (
              manualDragEnabled ? (
                <View style={styles.taskListDraggable}>
                  <DraggableTaskList
                    items={enProgreso}
                    onReorder={(ids) => handleReorderSection('en_progreso', ids)}
                    onDraggingChange={state.setDragging}
                    renderItem={(item, drag) => renderTaskCard(item, drag)}
                  />
                </View>
              ) : taskViewMode === 'gallery' ? (
                <View
                  style={[
                    styles.taskGalleryGrid,
                    taskGalleryColumns === 3 && styles.taskGalleryGrid3,
                    taskGalleryColumns === 4 && styles.taskGalleryGrid4,
                  ]}
                >
                  {enProgreso.map((task) => renderTaskCard(task))}
                </View>
              ) : (
                <View style={styles.taskList}>
                  {enProgreso.map((task) => renderTaskCard(task))}
                </View>
              )
            )}
          </View>
        )}

        {/* Tareas pendientes */}
        {pendientes.length > 0 && (
          <View style={[styles.sectionContainer, { marginTop: 8 }]}>
            <View style={{ paddingHorizontal: 12 }}>
              <SectionHeader
                title={t('common.pending', { defaultValue: 'Pendientes' }).toUpperCase()}
                count={pendientes.length}
                collapsed={isPendientesCollapsed}
                onToggle={() => toggleSection('pendientes')}
                theme={theme}
              />
            </View>
            {!isPendientesCollapsed && (
              manualDragEnabled ? (
                <View style={styles.taskListDraggable}>
                  <DraggableTaskList
                    items={pendientes}
                    onReorder={(ids) => handleReorderSection('pendientes', ids)}
                    onDraggingChange={state.setDragging}
                    renderItem={(item, drag) => renderTaskCard(item, drag)}
                  />
                </View>
              ) : taskViewMode === 'gallery' ? (
                <View
                  style={[
                    styles.taskGalleryGrid,
                    taskGalleryColumns === 3 && styles.taskGalleryGrid3,
                    taskGalleryColumns === 4 && styles.taskGalleryGrid4,
                  ]}
                >
                  {pendientes.map((task) => renderTaskCard(task))}
                </View>
              ) : (
                <View style={styles.taskList}>
                  {pendientes.map((task) => renderTaskCard(task))}
                </View>
              )
            )}
          </View>
        )}

        {/* Tareas completadas */}
        {completadas.length > 0 && (
          <View style={[styles.sectionContainer, { marginTop: 8 }]}>
            <View style={{ paddingHorizontal: 12 }}>
              <SectionHeader
                title={t('common.completed_plural', { defaultValue: 'Completadas' }).toUpperCase()}
                count={completadas.length}
                collapsed={isCompletadasCollapsed}
                onToggle={() => toggleSection('completadas')}
                theme={theme}
              />
            </View>
            {!isCompletadasCollapsed && (
              manualDragEnabled ? (
                <View style={styles.taskListDraggable}>
                  <DraggableTaskList
                    items={completadas}
                    onReorder={(ids) => handleReorderSection('completadas', ids)}
                    onDraggingChange={state.setDragging}
                    renderItem={(item, drag) => renderTaskCard(item, drag)}
                  />
                </View>
              ) : taskViewMode === 'gallery' ? (
                <View
                  style={[
                    styles.taskGalleryGrid,
                    taskGalleryColumns === 3 && styles.taskGalleryGrid3,
                    taskGalleryColumns === 4 && styles.taskGalleryGrid4,
                  ]}
                >
                  {completadas.map((task) => renderTaskCard(task))}
                </View>
              ) : (
                <View style={styles.taskList}>
                  {completadas.map((task) => renderTaskCard(task))}
                </View>
              )
            )}
          </View>
        )}

        {isSearchingTasks && enProgreso.length === 0 && pendientes.length === 0 && completadas.length === 0 && (
          <Text style={styles.noResultsText}>
            {t('albums.no_tasks_search', { defaultValue: 'No se encontraron tareas con ese nombre' })}
          </Text>
        )}

        {/* Sección de comentarios y me gusta del álbum al final */}
        {state.id !== 'unassigned' && (
          <View style={{ paddingHorizontal: 12, marginTop: 24, marginBottom: 16 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
              <Pressable
                onPress={state.handleToggleLikeAlbum}
                style={{ paddingVertical: 4, paddingRight: 4, justifyContent: 'center', alignItems: 'center' }}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 4 }}
                accessibilityRole="button"
                accessibilityLabel={state.isLiked ? t('album_detail.unlike_a11y', { defaultValue: 'Quitar me gusta' }) : t('album_detail.give_like_a11y', { defaultValue: 'Dar me gusta' })}
              >
                <Heart
                  size={18}
                  color={HEART_COLOR}
                  fill={state.isLiked ? HEART_COLOR : 'transparent'}
                  strokeWidth={1.8}
                />
              </Pressable>
              <Pressable
                onPress={() => {
                  if (albumLikesCount > 0) setShowLikesModal(true);
                }}
                disabled={albumLikesCount === 0}
                style={{ paddingVertical: 4, paddingLeft: 4, paddingRight: 8, justifyContent: 'center' }}
                hitSlop={{ top: 10, bottom: 10, left: 4, right: 14 }}
                accessibilityRole="button"
                accessibilityLabel={t('album_detail.view_likes_a11y', { defaultValue: 'Ver me gusta' })}
              >
                <Text style={{ fontFamily: 'Inter_600SemiBold', fontSize: 13, color: theme.colors.foregroundMuted }}>
                  {albumLikesCount === 1
                    ? t('collections.likes_count_single', { count: 1, defaultValue: '1 like' })
                    : t('collections.likes_count_plural', { count: albumLikesCount, defaultValue: `${albumLikesCount} likes` })}
                </Text>
              </Pressable>
            </View>

            <ItemCommentsSection
              targetId={album.id}
              targetType="album"
              ownerId={album.ownerId}
              title={album.title}
              onOpenModal={(autoFocus, reply) => {
                setCommentsAutoFocus(!!autoFocus);
                setCommentsReply(reply ?? null);
                setShowCommentsModal(true);
              }}
            />
          </View>
        )}
      </ScrollView>

      {/* Selección múltiple: mismo menú inferior que en «Mi lista» */}
      {state.isSelectionMode && state.canEdit && (
        <BulkTaskActionBar
          selectedIds={state.selectedTaskIds.filter((sid) => tasks.some((t) => t.id === sid))}
          totalTasksCount={visibleTaskIds.length}
          onClearSelection={state.handleExitSelection}
          onSelectAll={() => {
            state.setSelectedTaskIds(isAllSelected ? [] : visibleTaskIds);
          }}
          isAllSelected={isAllSelected}
        />
      )}

      {/* Barra inferior */}
      {!state.isSelectionMode && (
      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>
        {state.canEdit ? (
          <>
            {state.id !== 'unassigned' && (
              <Pressable
                style={styles.btnEdit}
                onPress={() => state.router.push(`/(modals)/create-album?id=${state.id}` as any)}
              >
                <Text style={styles.btnEditText}>
                  {t('albums.edit_album', { defaultValue: 'Editar' })}
                </Text>
              </Pressable>
            )}
            <Pressable
              style={styles.btnAdd}
              onPress={() => state.router.push(state.id === 'unassigned' ? '/add-task' : `/add-task?albumId=${state.id}`)}
            >
              <Text style={styles.btnAddText}>
                {t('albums.add_task', { defaultValue: 'Añadir tarea' })}
              </Text>
            </Pressable>
          </>
        ) : state.isPendingInvitation ? (
          <>
            <Pressable
              accessibilityRole="button"
              style={styles.btnEdit}
              onPress={() => void state.handleRespondToInvite(false)}
              disabled={state.respondingInvite !== null}
            >
              {state.respondingInvite === 'decline' ? (
                <ActivityIndicator size="small" color="#D4B13A" />
              ) : (
                <Text style={styles.btnEditText}>{t('bucket.collab_invite_decline')}</Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.btnAdd}
              onPress={() => void state.handleRespondToInvite(true)}
              disabled={state.respondingInvite !== null}
            >
              {state.respondingInvite === 'accept' ? (
                <ActivityIndicator size="small" color="#0D0D0D" />
              ) : (
                <Text style={styles.btnAddText}>{t('album_detail.invite_accept')}</Text>
              )}
            </Pressable>
          </>
        ) : (
          <Pressable
            style={styles.btnCopyAlbum}
            onPress={state.handleCopyEntireAlbum}
            disabled={state.copyingAlbum}
          >
            <FolderPlus size={18} color="#0D0D0D" strokeWidth={2.4} />
            <Text style={styles.btnCopyAlbumText}>
              {state.copyingAlbum
                ? t('albums.copying_album', { defaultValue: 'Copiando álbum…' })
                : t('albums.copy_album_to_list', { defaultValue: 'Copiar álbum a mi lista' })}
            </Text>
          </Pressable>
        )}
      </View>
      )}

      {/* Sheet de opciones */}
      <AlbumOptionsSheet
        onReport={() => setTimeout(() => setReportVisible(true), 250)}
        visible={state.sheetVisible}
        sheetMode={state.sheetMode}
        sheetTranslateY={state.sheetTranslateY}
        isFav={state.isFav}
        isSaved={state.isSaved}
        isOwner={state.isOwner}
        isCollaborator={state.isCollaborator}
        canEdit={state.canEdit}
        areAllCompleted={areAllCompleted}
        isAlbumClosed={isAlbumClosed}
        albumVisibility={album.visibility}
        albumPriority={album.priority}
        albumIsClosed={album.is_closed}
        tasksLength={tasks.length}
        currentUserId={state.currentUserId}
        albumId={state.id}
        hasCustomCover={Boolean(parsedCover?.type === 'image' && parsedCover?.uri)}
        coverAspectRatio={parsedCover?.aspectRatio || '16:9'}
        onClose={() => state.closeSheet()}
        onToggleFavorite={() =>
          state.toggleFavoriteAlbum.mutate({
            albumId: state.id,
            currentlyFavorite: state.isFav,
          })
        }
        onToggleSave={state.handleToggleSaveAlbum}
        onToggleAllTasks={state.handleToggleAllTasks}
        onCopyAlbum={state.handleCopyEntireAlbum}
        onShare={state.handleShare}
        onPickGallery={() => void state.pickAndUploadCover()}
        onTakePhoto={() => void state.takePhotoAndUploadCover()}
        onOpenCoverLink={() => state.setShowCoverLinkModal(true)}
        onRecropCover={() => void state.recropCurrentCover()}
        onChangeCoverShape={(ratio) => void state.handleChangeCoverShape(ratio)}
        onRemoveCover={() => void state.removeCover()}
        onSelectCoverGradient={(colors, id) => void state.handleSelectCoverColors(colors, 'gradient', id)}
        onSelectCoverSolid={(hex) => void state.handleSelectCoverColors([hex, hex], 'solid', null)}
        onToggleClose={state.handleToggleCloseAlbum}
        onChangePriority={state.handleChangePriority}
        onChangeVisibility={state.handleChangeVisibility}
        onSetSheetMode={state.setSheetMode}
        onOpenCollaborators={() => {
          state.closeSheet();
          state.setShowCollaboratorPicker(true);
        }}
        onOpenTags={() => {
          state.closeSheet();
          state.setShowTagAssignSheet(true);
        }}
        isAdmin={isAdmin}
        onPromoteToCollection={handlePromoteToCollection}
        onConfirmDelete={state.confirmDeleteAlbum}
        onConfirmLeave={state.confirmLeaveAlbum}
      />

      {/* Recorte y edición de fotos para portada */}
      <PhotoCropModal
        visible={!!state.cropRequest}
        uri={state.cropRequest?.uri ?? null}
        width={state.cropRequest?.width ?? 0}
        height={state.cropRequest?.height ?? 0}
        index={state.cropRequest?.index ?? 0}
        total={state.cropRequest?.total ?? 1}
        onCancel={() => state.finishPhotoEdit(null)}
        onDone={(uri) => state.finishPhotoEdit(uri)}
      />

      {/* Modal de orden de tareas */}
      <AlbumSortModal
        visible={state.taskSortMenuOpen}
        canEdit={state.canEdit}
        albumId={state.id}
        taskSortField={state.taskSortField}
        taskSortDir={state.taskSortDir}
        isReorderingTasks={state.isReorderingTasks}
        sortMenuPos={state.taskSortMenuPos}
        onClose={() => state.setTaskSortMenuOpen(false)}
        onSelectOption={handleTaskSortOption}
      />

      {/* Colaboradores */}
      <CollaboratorPickerSheet
        visible={state.showCollaboratorPicker}
        selected={[
          ...(state.ownerEntry.id ? [state.ownerEntry] : []),
          ...state.albumCollaborators.filter((c: any) => c.id !== state.ownerEntry.id),
        ]}
        onChange={state.handleCollaboratorsChange}
        onClose={() => state.setShowCollaboratorPicker(false)}
        current={
          state.canEdit
            ? state.albumCollaborators.filter((c: any) => c.id !== state.ownerEntry.id && c.id !== state.user?.id)
            : []
        }
        onRemoveCurrent={state.canEdit ? state.handleRemoveAlbumCollaborator : undefined}
        readOnlyIds={[state.ownerEntry.id]}
        excludeIds={[
          ...(state.ownerEntry.id ? [state.ownerEntry.id] : []),
          ...state.albumCollaborators.map((c: any) => c.id),
        ]}
      />

      {/* Notificaciones */}
      <NotificationSubscribersModal
        visible={state.showNotificationModal}
        onClose={() => state.setShowNotificationModal(false)}
        targetType="album"
        targetId={state.id}
        targetTitle={album.title}
        ownerId={album.ownerId}
        currentUserId={state.currentUserId}
      />

      {/* Modal para añadir portada desde enlace web o Google */}
      <ImageLinkModal
        visible={state.showCoverLinkModal}
        onClose={() => state.setShowCoverLinkModal(false)}
        initialQuery={album.title}
        onApplyImage={(url: string) => void state.handleSaveCoverLink(url)}
      />

      {/* Modal de etiquetas del álbum */}
      <TagAssignSheet
        visible={state.showTagAssignSheet}
        selectedTags={state.albumTags}
        onChange={state.handleSaveAlbumTags}
        onClose={() => state.setShowTagAssignSheet(false)}
      />

      {state.id !== 'unassigned' && (
        <ReportModal
          visible={reportVisible}
          onClose={() => setReportVisible(false)}
          kind="album"
          subject={album.title}
          isLoading={reportContent.isPending}
          onSubmit={async (reason, details) => {
            await reportContent.mutateAsync({
              targetType: 'album',
              targetId: state.id as string,
              reason,
              details,
            });
          }}
        />
      )}

      {/* Modal de comentarios */}
      {state.id !== 'unassigned' && (
        <TaskCommentsModal
          visible={showCommentsModal}
          onClose={() => {
            setShowCommentsModal(false);
            setCommentsAutoFocus(false);
          }}
          albumId={album.id}
          targetType="album"
          albumTitle={album.title}
          albumOwnerId={album.ownerId}
          autoFocus={commentsAutoFocus}
          initialReply={commentsReply}
        />
      )}

      {/* Modal de me gusta */}
      {state.id !== 'unassigned' && (
        <ItemLikesModal
          visible={showLikesModal}
          onClose={() => setShowLikesModal(false)}
          targetId={album.id}
          targetType="album"
          title={album.title}
        />
      )}
    </KeyboardAvoider>
  );
}
