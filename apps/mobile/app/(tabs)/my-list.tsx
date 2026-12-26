import React, { useCallback, useRef, useEffect, useMemo } from 'react';
import { View, Text, Pressable, ScrollView, RefreshControl, BackHandler, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  KeyboardAvoider,
  useTheme,
  SegmentedControl,
  AlbumCard,
  NoAlbumRow,
  NoAlbumCard,
  FAB,
  PageTitle,
} from '@bucketlist/ui';
import { gold } from '@bucketlist/ui/src/tokens/colors';
import { FlashList } from '@shopify/flash-list';
import { useRouter, useFocusEffect, useNavigation } from 'expo-router';
import { useTranslation } from '@bucketlist/shared';
import { Search, X, ChevronLeft, Sparkles, ChevronRight, SlidersHorizontal } from 'lucide-react-native';
import { DraggableTaskList } from '@/components/DraggableTaskList';
import { BulkTaskActionBar } from '@/components/BulkTaskActionBar';
import { BulkAlbumActionBar } from '@/components/BulkAlbumActionBar';
import { CalendarTab } from '@/components/CalendarTab';
import { TagFilterSheet } from '@/components/TagFilterSheet';
import {
  TaskRowSkeleton,
  TaskCompactSkeleton,
  TaskGallerySkeleton,
  AlbumCardSkeleton,
} from '@/components/TaskSkeletons';

import { useMyListState } from '@/features/my-list/hooks/useMyListState';
import { styles } from '@/features/my-list/styles/my-list.styles';
import { TaskListHeaderControls } from '@/features/my-list/components/TaskListHeaderControls';
import { AlbumListHeaderControls } from '@/features/my-list/components/AlbumListHeaderControls';
import { TaskItemRow } from '@/features/my-list/components/TaskItemRow';
import { TaskCompactItemRow } from '@/features/my-list/components/TaskCompactItemRow';
import { TaskBentoCard, BentoGrid } from '@/features/my-list/components/TaskBentoCard';
import { TaskGalleryItemCard } from '@/features/my-list/components/TaskGalleryItemCard';
import {
  AlbumCompactItemRow,
  AlbumListItemRow,
} from '@/features/my-list/components/AlbumItemComponents';
import { MyListSortModal } from '@/features/my-list/components/MyListSortModal';
import { SectionHeader } from '@/features/my-list/components/ListControls';
import { MyListCustomizeModal } from '@/features/my-list/components/MyListCustomizeModal';
import { useMyListCustomizationStore, type GalleryColumns } from '@/stores/myListCustomization.store';
import {
  ItemParticipantsProvider,
  ParticipantsStack,
  useParticipantsValue,
} from '@/components/ItemParticipants';

// Separación entre tarjetas (8 px) y espacio bajo la cabecera de sección (más ajustado en favoritos).
const TaskSeparator = ({ leadingItem }: any) => (
  <View style={{ height: leadingItem?.id === 'header-favorites' ? 2 : leadingItem?.isHeader ? 6 : 8 }} />
);

export default function MyListScreen() {
  const { theme } = useTheme();
  const router = useRouter();
  const navigation = useNavigation();
  const { t } = useTranslation();
  const state = useMyListState();
  const [goldTitle, ...restTitle] = t('nav.my_list', { defaultValue: 'Mi lista' }).split(' ');
  const [customizeModalVisible, setCustomizeModalVisible] = React.useState(false);
  const {
    taskViews,
    albumViews,
    taskFavoritesAsGrid,
    albumFavoritesAsGrid,
    taskGalleryColumns,
    albumGalleryColumns,
    setTaskGalleryColumns,
    setAlbumGalleryColumns,
  } = useMyListCustomizationStore();
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const toggleSection = useCallback(
    (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );
  const sectionKeys: string[] = (state.activeTab === 'albums' ? state.albumSections : state.taskSections)
    .filter((sec: any) => sec.items.length > 0)
    .map((sec: any) => sec.key);
  const allCollapsed = sectionKeys.length > 0 && sectionKeys.every((k) => collapsed[k]);
  const toggleAllSections = useCallback(() => {
    setCollapsed((prev) => {
      const next = !(sectionKeys.length > 0 && sectionKeys.every((k) => prev[k]));
      const out = { ...prev };
      sectionKeys.forEach((k) => {
        out[k] = next;
      });
      return out;
    });
  }, [sectionKeys.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const visibleItems = (sec: any): any[] => (collapsed[sec.key] ? [] : sec.items);
  const toggleSearchBar = () => {
    if (searchOpen || state.searchQuery.length > 0) {
      state.setSearchQuery('');
      state.setIsSearching(false);
      setSearchOpen(false);
    } else {
      setSearchOpen(true);
    }
  };
  const sectionHeaderEl = (key: string, title: string, count: number) => (
    <SectionHeader
      key={`sec-h-${key}`}
      title={title}
      count={count}
      collapsed={!!collapsed[key]}
      isFavorites={key === 'favorites'}
      onToggle={() => toggleSection(key)}
      theme={theme}
    />
  );
  // Favoritas en 2 columnas (solo vista Lista, con secciones): se agrupan en un único bloque de rejilla.
  const favGridOn = taskFavoritesAsGrid && state.taskViewMode === 'list' && state.taskSections.length > 0;
  // Lista plana (FlashList): oculta los elementos de las secciones plegadas
  const flatListData = useMemo(() => {
    const out: any[] = [];
    let skip = false;
    let favBucket: any[] | null = null;
    const flushFav = () => {
      if (favBucket && favBucket.length > 0) out.push({ id: 'fav-grid', isFavGrid: true, items: favBucket });
      favBucket = null;
    };
    for (const it of state.listData) {
      if (it.isHeader) {
        flushFav();
        const key = String(it.id).replace('header-', '');
        skip = !!collapsed[key];
        out.push(it);
        if (!skip && key === 'favorites' && favGridOn) favBucket = [];
      } else if (!skip) {
        if (favBucket) favBucket.push(it);
        else out.push(it);
      }
    }
    flushFav();
    return out;
  }, [state.listData, collapsed, favGridOn]);

  const taskListScrollRef = useRef<ScrollView>(null);
  const taskFlashListRef = useRef<any>(null);
  const albumsScrollRef = useRef<ScrollView>(null);
  const calendarScrollRef = useRef<ScrollView>(null);

  // Al pulsar el icono de pestaña en la barra inferior, vuelve al principio de la vista
  useEffect(() => {
    const unsubscribe = navigation.addListener('tabPress' as any, () => {
      if (state.activeTab === 'list') {
        if (state.taskViewMode === 'list' && !state.isReordering) {
          if (taskFlashListRef.current?.scrollToOffset) {
            taskFlashListRef.current.scrollToOffset({ offset: 0, animated: true });
          } else if (taskFlashListRef.current?.scrollToIndex) {
            taskFlashListRef.current.scrollToIndex({ index: 0, animated: true });
          }
        } else {
          taskListScrollRef.current?.scrollTo({ y: 0, animated: true });
        }
      } else if (state.activeTab === 'albums') {
        albumsScrollRef.current?.scrollTo({ y: 0, animated: true });
      } else if (state.activeTab === 'calendar') {
        calendarScrollRef.current?.scrollTo({ y: 0, animated: true });
      }
    });
    return unsubscribe;
  }, [navigation, state.activeTab, state.taskViewMode, state.isReordering]);

  // Colaboradores (fotos de perfil): solo se cargan si la vista actual los muestra.
  const participantTaskSources = useMemo(
    () => (state.buckets ?? []).map((b: any) => ({ id: b.id as string, ownerId: (b.user_id as string | undefined) ?? null })),
    [state.buckets],
  );
  const participantAlbumSources = useMemo(
    () => (state.albums ?? []).map((a: any) => ({ id: a.id as string, ownerId: (a.owner_id as string | undefined) ?? null })),
    [state.albums],
  );
  const participantsValue = useParticipantsValue({
    taskSources: participantTaskSources,
    albumSources: participantAlbumSources,
    tasksEnabled: state.activeTab === 'list',
    albumsEnabled: state.activeTab === 'albums',
  });

  const handlePressTag = useCallback(
    (tagId: string) => {
      if (state.isSelectionMode) return;
      state.setSelectedTagIds((prev) => (prev.includes(tagId) ? [] : [tagId]));
    },
    [state.isSelectionMode, state.setSelectedTagIds],
  );

  const handleLongPressTag = useCallback(
    (_tagId: string) => {
      if (state.isSelectionMode) return;
      router.push('/tags' as any);
    },
    [state.isSelectionMode, router],
  );

  const handleOpenTagSheet = useCallback(() => {
    if (state.isSelectionMode) return;
    state.setTagSheetOpen(true);
  }, [state.isSelectionMode, state.setTagSheetOpen]);

  /** Tarjeta de 2 columnas (galería y favoritas en rejilla). */
  const renderBento = useCallback(
    (item: any, customization: any) => {
      const tagIds = state.tagUsage?.byItem[item.id] ?? (Array.isArray(item.tags) ? item.tags : []);
      const itemTagObjs = tagIds.map((tid: string) => state.tagsById.get(tid)).filter(Boolean);
      return (
        <TaskBentoCard
          key={item.id}
          item={item}
          isSelected={state.selectedTaskIds.includes(item.id)}
          isSelectionMode={state.isSelectionMode}
          isFav={state.isBucketFavorite(item.id)}
          itemTags={itemTagObjs}
          customization={customization}
          onPress={() => {
            if (state.isSelectionMode) state.toggleSelectTask(item.id);
            else {
              if (Date.now() - state.lastExitTaskSelectionTimeRef.current < 450) return;
              router.push(`/bucket/${item.id}` as any);
            }
          }}
          onLongPress={() => {
            if (!state.isSelectionMode) {
              state.setIsSelectionMode(true);
              state.setSelectedTaskIds([item.id]);
            }
          }}
          onToggleFavorite={() =>
            state.toggleFavoriteBucket.mutate({
              bucketId: item.id,
              currentlyFavorite: state.isBucketFavorite(item.id),
            })
          }
          onPressTag={handlePressTag}
          onLongPressTag={handleLongPressTag}
          onManageTags={handleOpenTagSheet}
        />
      );
    },
    [
      state.tagUsage,
      state.tagsById,
      state.selectedTaskIds,
      state.isSelectionMode,
      state.isBucketFavorite,
      state.toggleSelectTask,
      state.setIsSelectionMode,
      state.setSelectedTaskIds,
      state.toggleFavoriteBucket,
      handlePressTag,
      handleLongPressTag,
      handleOpenTagSheet,
      router,
    ],
  );

  const renderTaskItem = useCallback(
    ({ item, drag, index }: { item: any; drag?: any; index?: number }) => {
      if (item.isFavGrid) {
        return <BentoGrid>{item.items.map((b: any) => renderBento(b, taskViews.list))}</BentoGrid>;
      }
      if (item.isHeader) {
        const isFirst = index === 0 || item.id === state.listData[0]?.id;
        const secKey = String(item.id).replace('header-', '');
        const secCount = state.taskSections.find((sc: any) => sc.key === secKey)?.items.length ?? 0;
        return (
          <View key={item.id} style={{ marginTop: isFirst ? 0 : 0 }}>
            {sectionHeaderEl(secKey, item.title, secCount)}
          </View>
        );
      }
      const isOwner = !item.user_id || item.user_id === state.user?.id;
      const isExpired = item.status === 'expired';
      const isFav = state.isBucketFavorite(item.id);
      const isSel = state.selectedTaskIds.includes(item.id);
      const tagIds = state.tagUsage?.byItem[item.id] ?? (Array.isArray(item.tags) ? item.tags : []);
      const itemTagObjs = tagIds.map((tid: string) => state.tagsById.get(tid)).filter(Boolean);

      return (
        <TaskItemRow
          key={item.id}
          item={item}
          drag={drag}
          isItemOwner={isOwner}
          isItemExpired={isExpired}
          daysAgo={0}
          itemTags={itemTagObjs}
          isFav={isFav}
          isSelected={isSel}
          isSelectionMode={state.isSelectionMode}
          customization={taskViews.list}
          onDelete={(id) => state.deleteBucket.mutate(id)}
          onComplete={(id) => {
            const next = item.status === 'completed' ? 'in_progress' : 'completed';
            state.updateBucket.mutate({ id, data: { status: next } });
          }}
          onPress={() => {
            if (state.isSelectionMode) state.toggleSelectTask(item.id);
            else {
              if (Date.now() - state.lastExitTaskSelectionTimeRef.current < 450) return;
              router.push(`/bucket/${item.id}` as any);
            }
          }}
          onLongPress={() => {
            if (!state.isSelectionMode) {
              state.setIsSelectionMode(true);
              state.setSelectedTaskIds([item.id]);
            }
          }}
          onToggleSelect={() => state.toggleSelectTask(item.id)}
          onToggleFavorite={() =>
            state.toggleFavoriteBucket.mutate({ bucketId: item.id, currentlyFavorite: isFav })
          }
          onPressTag={handlePressTag}
          onLongPressTag={handleLongPressTag}
          onManageTags={handleOpenTagSheet}
          swipeableRefSetter={(ref) => {
            if (ref) state.swipeableRefs.current.set(item.id, ref);
            else state.swipeableRefs.current.delete(item.id);
          }}
          theme={theme}
        />
      );
    },
    [
      state.listData,
      state.taskSections,
      collapsed,
      theme,
      state.user?.id,
      state.isBucketFavorite,
      state.selectedTaskIds,
      state.tagsById,
      state.tagUsage,
      state.isSelectionMode,
      state.deleteBucket,
      state.updateBucket,
      state.toggleSelectTask,
      state.setIsSelectionMode,
      state.setSelectedTaskIds,
      state.toggleFavoriteBucket,
      handlePressTag,
      handleLongPressTag,
      handleOpenTagSheet,
      state.swipeableRefs,
      router,
      theme,
      taskViews.list,
      renderBento,
    ]
  );

  const renderCompactTask = useCallback(
    ({ item, drag }: { item: any; drag?: any }) => {
      if (item.isHeader) {
        const secKey = String(item.id).replace('header-', '');
        const secCount = state.taskSections.find((sc: any) => sc.key === secKey)?.items.length ?? 0;
        return (
          <View key={item.id} style={{ marginTop: 0 }}>
            {sectionHeaderEl(secKey, item.title, secCount)}
          </View>
        );
      }
      const tagIds = state.tagUsage?.byItem[item.id] ?? (Array.isArray(item.tags) ? item.tags : []);
      const itemTagObjs = tagIds.map((tid: string) => state.tagsById.get(tid)).filter(Boolean);

      return (
        <TaskCompactItemRow
          key={item.id}
          item={item}
          drag={drag}
          isSelected={state.selectedTaskIds.includes(item.id)}
          isSelectionMode={state.isSelectionMode}
          isFav={state.isBucketFavorite(item.id)}
          itemTags={itemTagObjs}
          customization={taskViews.compact}
          onPress={() => {
            if (state.isSelectionMode) state.toggleSelectTask(item.id);
            else {
              if (Date.now() - state.lastExitTaskSelectionTimeRef.current < 450) return;
              router.push(`/bucket/${item.id}` as any);
            }
          }}
          onLongPress={() => {
            if (!state.isSelectionMode) {
              state.setIsSelectionMode(true);
              state.setSelectedTaskIds([item.id]);
            }
          }}
          onToggleSelect={() => state.toggleSelectTask(item.id)}
          onToggleComplete={() => {
            const next = item.status === 'completed' ? 'in_progress' : 'completed';
            state.updateBucket.mutate({ id: item.id, data: { status: next } });
          }}
          onToggleFavorite={() =>
            state.toggleFavoriteBucket.mutate({
              bucketId: item.id,
              currentlyFavorite: state.isBucketFavorite(item.id),
            })
          }
          onPressTag={handlePressTag}
          onLongPressTag={handleLongPressTag}
          onManageTags={handleOpenTagSheet}
          isItemOwner={!item.user_id || item.user_id === state.user?.id}
          onDelete={() => state.deleteBucket.mutate(item.id)}
          swipeableRefSetter={(ref) => {
            if (ref) state.swipeableRefs.current.set(item.id, ref);
            else state.swipeableRefs.current.delete(item.id);
          }}
        />
      );
    },
    [
      state.selectedTaskIds,
      state.tagsById,
      state.tagUsage,
      state.isSelectionMode,
      state.isBucketFavorite,
      state.toggleSelectTask,
      state.setIsSelectionMode,
      state.setSelectedTaskIds,
      state.updateBucket,
      state.deleteBucket,
      state.user?.id,
      state.toggleFavoriteBucket,
      handlePressTag,
      handleLongPressTag,
      handleOpenTagSheet,
      state.swipeableRefs,
      router,
      taskViews.compact,
    ]
  );

  const renderCompactAlbum = useCallback(
    ({ item, drag }: { item: any; drag?: any }) => (
      <AlbumCompactItemRow
        key={item.id}
        item={item}
        drag={drag}
        isFav={state.isAlbumFavorite(item.id)}
        isSelected={state.selectedAlbumIds.includes(item.id)}
        isSelectionMode={state.isAlbumSelectionMode}
        customization={albumViews.compact}
        onPress={() => {
          if (state.isAlbumSelectionMode) state.toggleSelectAlbum(item.id);
          else {
            if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
            router.push(`/album/${item.id}` as any);
          }
        }}
        onLongPress={() => {
          if (!state.isAlbumSelectionMode) {
            state.setIsAlbumSelectionMode(true);
            state.setSelectedAlbumIds([item.id]);
          }
        }}
        onToggleSelect={() => state.toggleSelectAlbum(item.id)}
      />
    ),
    [
      state.isAlbumFavorite,
      state.selectedAlbumIds,
      state.isAlbumSelectionMode,
      state.toggleSelectAlbum,
      state.setIsAlbumSelectionMode,
      state.setSelectedAlbumIds,
      router,
      albumViews.compact,
    ]
  );

  const renderListAlbum = useCallback(
    ({ item, drag, index = 0 }: { item: any; drag?: any; index?: number }) => (
      <AlbumListItemRow
        key={item.id}
        item={item}
        drag={drag}
        index={index}
        isFav={state.isAlbumFavorite(item.id)}
        isSelected={state.selectedAlbumIds.includes(item.id)}
        isSelectionMode={state.isAlbumSelectionMode}
        customization={albumViews.list}
        onPress={() => {
          if (state.isAlbumSelectionMode) state.toggleSelectAlbum(item.id);
          else {
            if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
            router.push(`/album/${item.id}` as any);
          }
        }}
        onLongPress={() => {
          if (!state.isAlbumSelectionMode) {
            state.setIsAlbumSelectionMode(true);
            state.setSelectedAlbumIds([item.id]);
          }
        }}
        onToggleSelect={() => state.toggleSelectAlbum(item.id)}
        onToggleFavorite={() =>
          state.toggleFavoriteAlbum.mutate({
            albumId: item.id,
            currentlyFavorite: state.isAlbumFavorite(item.id),
          })
        }
      />
    ),
    [
      state.isAlbumFavorite,
      state.selectedAlbumIds,
      state.isAlbumSelectionMode,
      state.toggleSelectAlbum,
      state.setIsAlbumSelectionMode,
      state.setSelectedAlbumIds,
      state.toggleFavoriteAlbum,
      router,
      albumViews.list,
    ]
  );

  const renderGalleryAlbum = useCallback(
    ({ item, index = 0, columns = albumGalleryColumns }: { item: any; index?: number; columns?: GalleryColumns }) => {
      const albumParticipants = participantsValue?.album?.[item.id];
      return (
        <AlbumCard
          key={item.id}
          title={item.title}
          totalTasks={item.total_tasks ?? 0}
          completedTasks={item.completed_tasks ?? 0}
          coverUri={item.cover_path}
          isShared={item.is_shared}
          isFavorite={state.isAlbumFavorite(item.id)}
          isSelected={state.selectedAlbumIds.includes(item.id)}
          isSelectionMode={state.isAlbumSelectionMode}
          onToggleFavorite={() =>
            state.toggleFavoriteAlbum.mutate({
              albumId: item.id,
              currentlyFavorite: state.isAlbumFavorite(item.id),
            })
          }
          visibility={item.visibility}
          showVisibility={albumViews.gallery.showVisibility}
          priority={item.priority}
          isClosed={item.is_closed}
          colorIndex={index}
          columns={columns}
          showPriority={albumViews.gallery.showPriority}
          showTaskCount={albumViews.gallery.showTaskCount}
          showProgress={albumViews.gallery.showProgress}
          showBadges={albumViews.gallery.showBadges}
          showDate={albumViews.gallery.showDate}
          showDescription={albumViews.gallery.showDescription}
          createdAt={item.created_at}
          deadline={item.deadline}
          description={item.description}
          participantsElement={
            albumViews.gallery.showCollaborators && albumParticipants && albumParticipants.length > 0 ? (
              <ParticipantsStack
                participants={albumParticipants}
                max={albumParticipants.length > 2 ? 1 : 2}
                bubbleSize={columns === 4 ? 18 : columns === 3 ? 20 : 22}
                size="xs"
                ringColor="rgba(0,0,0,0.55)"
                disabled={state.isAlbumSelectionMode}
              />
            ) : undefined
          }
          onPress={() => {
            if (state.isAlbumSelectionMode) state.toggleSelectAlbum(item.id);
            else {
              if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
              router.push(`/album/${item.id}` as any);
            }
          }}
          onLongPress={() => {
            if (!state.isAlbumSelectionMode) {
              state.setIsAlbumSelectionMode(true);
              state.setSelectedAlbumIds([item.id]);
            }
          }}
        />
      );
    },
    [
      albumGalleryColumns,
      state.isAlbumFavorite,
      state.selectedAlbumIds,
      state.isAlbumSelectionMode,
      state.toggleSelectAlbum,
      state.setIsAlbumSelectionMode,
      state.setSelectedAlbumIds,
      state.toggleFavoriteAlbum,
      albumViews.gallery,
      participantsValue,
      router,
    ]
  );

  const isFromProfile = state.from === 'profile';
  const handleGoBackToProfile = useCallback(() => {
    router.navigate('/(tabs)/profile');
  }, [router]);

  useFocusEffect(
    useCallback(() => {
      if (!isFromProfile) return;
      const onBackPress = () => {
        handleGoBackToProfile();
        return true;
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => sub.remove();
    }, [isFromProfile, handleGoBackToProfile])
  );

  const renderTopHeader = (inListContent = true) => (
    <View style={inListContent ? { marginHorizontal: -12 } : undefined}>
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 10 }}>
          {isFromProfile && (
            <Pressable
              onPress={handleGoBackToProfile}
              hitSlop={12}
              style={{
                width: 38,
                height: 38,
                borderRadius: 19,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.colors.surface,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
              accessibilityRole="button"
              accessibilityLabel={t('my_list.back_to_profile')}
            >
              <ChevronLeft size={22} color={theme.colors.foreground} strokeWidth={2} />
            </Pressable>
          )}
          <PageTitle gold={goldTitle} rest={restTitle.join(' ')} />
        </View>
        <Pressable
          onPress={() => setCustomizeModalVisible(true)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('my_list.customize_view')}
          style={({ pressed }) => ({
            width: 34,
            height: 34,
            borderRadius: 12,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.dark ? '#151519' : theme.colors.surface,
            borderWidth: 1,
            borderColor: theme.dark ? '#26262E' : theme.colors.border,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <SlidersHorizontal size={17} color={theme.colors.primary} />
        </Pressable>
      </View>

      {/* Tabs */}
      <View style={styles.tabsContainer}>
        <SegmentedControl
          options={[
            { key: 'list', label: t('my_list.tab_tasks') },
            { key: 'albums', label: t('my_list.tab_albums') },
            { key: 'calendar', label: t('my_list.tab_calendar') },
          ]}
          selected={state.activeTab}
          onChange={state.setActiveTab}
        />
      </View>
    </View>
  );

  const renderSearchBar = () => {
    if (state.activeTab === 'calendar' || (!searchOpen && state.searchQuery.length === 0)) {
      return null;
    }
    return (
      <View
        style={[
          styles.exploreSearchContainer,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
            marginTop: 4,
            marginBottom: 10,
          },
        ]}
      >
        <Search size={18} color={theme.colors.foregroundMuted} strokeWidth={1.8} />
        <TextInput
          placeholder={
            state.activeTab === 'albums'
              ? t('my_list.search_albums_placeholder', { defaultValue: 'Buscar en tus álbumes...' })
              : t('my_list.search_placeholder', { defaultValue: 'Buscar en tu lista...' })
          }
          placeholderTextColor={theme.colors.foregroundMuted}
          value={state.searchQuery}
          onChangeText={(text) => {
            state.setSearchQuery(text);
            state.setIsSearching(text.trim().length > 0);
          }}
          style={[styles.exploreSearchInput, { color: theme.colors.foreground }]}
          returnKeyType="search"
          autoFocus={searchOpen && state.searchQuery.length === 0}
        />
        <Pressable
          onPress={() => {
            state.setSearchQuery('');
            state.setIsSearching(false);
            setSearchOpen(false);
          }}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('common.close', { defaultValue: 'Cerrar' })}
        >
          <X size={18} color={theme.colors.foregroundMuted} strokeWidth={2} />
        </Pressable>
      </View>
    );
  };

  const handleCycleGalleryColumns = useCallback(() => {
    setTaskGalleryColumns(taskGalleryColumns === 2 ? 3 : taskGalleryColumns === 3 ? 4 : 2);
  }, [taskGalleryColumns, setTaskGalleryColumns]);

  const handleCycleAlbumGalleryColumns = useCallback(() => {
    setAlbumGalleryColumns(albumGalleryColumns === 2 ? 3 : albumGalleryColumns === 3 ? 4 : 2);
  }, [albumGalleryColumns, setAlbumGalleryColumns]);

  const taskListHeaderElement = (
    <View style={{ marginBottom: 12 }}>
      {renderTopHeader(true)}
      <TaskListHeaderControls
        filter={state.filter}
        setFilter={state.setFilter}
        priorityFilter={state.priorityFilter}
        setPriorityFilter={state.setPriorityFilter}
        onOpenTagFilterSheet={() => state.setTagSheetOpen(true)}
        selectedTagIds={state.selectedTagIds}
        selectedTags={state.selectedTags}
        onRemoveTagFilter={(id) =>
          state.setSelectedTagIds(state.selectedTagIds.filter((tid) => tid !== id))
        }
        selectedCollaboratorIds={state.selectedCollaboratorIds}
        availableCollaborators={state.availableCollaborators}
        selectedCollaborators={state.selectedCollaborators}
        onToggleCollaboratorId={state.toggleCollaboratorFilter}
        onRemoveCollaboratorFilter={state.removeCollaboratorFilter}
        isSelectionMode={state.isSelectionMode}
        onToggleSelectionMode={() => {
          if (state.isSelectionMode) state.handleExitSelection();
          else state.setIsSelectionMode(true);
        }}
        taskViewMode={state.taskViewMode}
        setTaskViewMode={state.setTaskViewMode}
        tasksCount={state.filteredBuckets.length}
        totalTasksCount={state.totalCount}
        sortField={state.sortField}
        sortDir={state.sortDir}
        isReordering={state.isReordering}
        setIsReordering={state.setIsReordering}
        isSearching={state.isSearching}
        sortTriggerRef={state.sortTriggerRef}
        openSortMenu={state.openSortMenu}
        searchOpen={searchOpen}
        onToggleSearch={toggleSearchBar}
        allCollapsed={allCollapsed}
        onToggleAllCollapsed={toggleAllSections}
        galleryColumns={taskGalleryColumns}
        onCycleGalleryColumns={handleCycleGalleryColumns}
        theme={theme}
      />
      {renderSearchBar()}
    </View>
  );

  // En modo selección la barra inferior tapa el final de la lista: más margen para poder hacer scroll.
  const listContentStyle = state.isSelectionMode
    ? { paddingHorizontal: 12, paddingBottom: 280 }
    : styles.listContent;
  const albumsContentStyle = state.isAlbumSelectionMode
    ? { paddingHorizontal: 12, paddingBottom: 280 }
    : styles.albumsContent;

  return (
    <ItemParticipantsProvider value={participantsValue}>
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]} edges={['top']}>
      <KeyboardAvoider style={{ flex: 1 }}>
      {/* Tab: Tareas */}
      {state.activeTab === 'list' && (
        <View style={{ flex: 1 }}>
          {state.isLoading ? (
            <ScrollView ref={taskListScrollRef} contentContainerStyle={listContentStyle}>
              {taskListHeaderElement}
              <View style={{ paddingTop: 10 }}>
                {state.taskViewMode === 'gallery' ? (
                  <View style={[styles.galleryGrid, taskGalleryColumns === 3 && styles.galleryGrid3, taskGalleryColumns === 4 && styles.galleryGrid4]}>
                    {Array.from({ length: taskGalleryColumns * 2 }).map((_, i) => (
                      <TaskGallerySkeleton key={i} columns={taskGalleryColumns} />
                    ))}
                  </View>
                ) : state.taskViewMode === 'compact' ? (
                  <View style={{ gap: 8 }}>
                    <TaskCompactSkeleton />
                    <TaskCompactSkeleton />
                    <TaskCompactSkeleton />
                  </View>
                ) : (
                  <View style={{ gap: 12 }}>
                    <TaskRowSkeleton />
                    <TaskRowSkeleton />
                  </View>
                )}
              </View>
            </ScrollView>
          ) : state.filteredBuckets.length === 0 ? (
            <ScrollView
              ref={taskListScrollRef}
              contentContainerStyle={listContentStyle}
              refreshControl={
                <RefreshControl refreshing={state.refreshing} onRefresh={state.onRefresh} tintColor={gold[400]} />
              }
            >
              {taskListHeaderElement}
              <View style={styles.empty}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>
                  {state.searchQuery ? t('my_list.no_tasks_search', { defaultValue: 'No se encontraron tareas' }) : t('my_list.empty_tasks', { defaultValue: 'No tienes tareas en esta vista' })}
                </Text>
              </View>
            </ScrollView>
          ) : state.isReordering ? (
            <ScrollView
              ref={taskListScrollRef}
              contentContainerStyle={listContentStyle}
              scrollEnabled={!state.dragging}
            >
              {taskListHeaderElement}
              {state.taskSections.length > 0 ? (
                state.taskSections.map((sec) => {
                  if (sec.items.length === 0) return null;
                  return (
                    <View key={sec.key} style={styles.sectionBlock}>
                      {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                      <DraggableTaskList
                        items={visibleItems(sec)}
                        gap={state.taskViewMode === 'compact' ? 6 : 10}
                        renderItem={(item, drag) =>
                          state.taskViewMode === 'compact'
                            ? renderCompactTask({ item, drag })
                            : renderTaskItem({ item, drag })
                        }
                        onReorder={(ids) => state.handleReorderSection(sec.key, ids)}
                        onDraggingChange={state.setDragging}
                      />
                    </View>
                  );
                })
              ) : (
                <DraggableTaskList
                  items={state.sortedFlatBuckets}
                  gap={state.taskViewMode === 'compact' ? 6 : 10}
                  renderItem={(item, drag) =>
                    state.taskViewMode === 'compact'
                      ? renderCompactTask({ item, drag })
                      : renderTaskItem({ item, drag })
                  }
                  onReorder={(ids) => void state.persistTaskOrder(ids)}
                  onDraggingChange={state.setDragging}
                />
              )}
            </ScrollView>
          ) : state.taskViewMode === 'gallery' ? (
            <ScrollView
              ref={taskListScrollRef}
              contentContainerStyle={listContentStyle}
              refreshControl={
                <RefreshControl refreshing={state.refreshing} onRefresh={state.onRefresh} tintColor={gold[400]} />
              }
            >
              {taskListHeaderElement}
              {state.taskSections.length > 0 ? (
                state.taskSections.map((sec) => {
                  if (sec.items.length === 0) return null;
                  return (
                    <View key={sec.key} style={styles.sectionBlock}>
                      {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                      <View style={[styles.galleryGrid, taskGalleryColumns === 3 && styles.galleryGrid3, taskGalleryColumns === 4 && styles.galleryGrid4]}>
                        {visibleItems(sec).map((item: any) => {
                          const tagIds = state.tagUsage?.byItem[item.id] ?? (Array.isArray(item.tags) ? item.tags : []);
                          const itemTagObjs = tagIds.map((tid: string) => state.tagsById.get(tid)).filter(Boolean);
                          return (
                            <TaskGalleryItemCard
                              key={item.id}
                              item={item}
                              isSingle={taskGalleryColumns === 2 && sec.items.length === 1}
                              isSelected={state.selectedTaskIds.includes(item.id)}
                              isSelectionMode={state.isSelectionMode}
                              isFav={state.isBucketFavorite(item.id)}
                              itemTags={itemTagObjs}
                              customization={taskViews.gallery}
                              columns={taskGalleryColumns}
                              onPress={() => {
                                if (state.isSelectionMode) state.toggleSelectTask(item.id);
                                else {
                                  if (Date.now() - state.lastExitTaskSelectionTimeRef.current < 450) return;
                                  router.push(`/bucket/${item.id}` as any);
                                }
                              }}
                              onLongPress={() => {
                                if (!state.isSelectionMode) {
                                  state.setIsSelectionMode(true);
                                  state.setSelectedTaskIds([item.id]);
                                }
                              }}
                            />
                          );
                        })}
                      </View>
                    </View>
                  );
                })
              ) : (
                <View style={[styles.galleryGrid, taskGalleryColumns === 3 && styles.galleryGrid3, taskGalleryColumns === 4 && styles.galleryGrid4]}>
                  {state.sortedFlatBuckets.map((item: any) => {
                    const tagIds = state.tagUsage?.byItem[item.id] ?? (Array.isArray(item.tags) ? item.tags : []);
                    const itemTagObjs = tagIds.map((tid: string) => state.tagsById.get(tid)).filter(Boolean);
                    return (
                      <TaskGalleryItemCard
                        key={item.id}
                        item={item}
                        isSingle={taskGalleryColumns === 2 && state.sortedFlatBuckets.length === 1}
                        isSelected={state.selectedTaskIds.includes(item.id)}
                        isSelectionMode={state.isSelectionMode}
                        isFav={state.isBucketFavorite(item.id)}
                        itemTags={itemTagObjs}
                        customization={taskViews.gallery}
                        columns={taskGalleryColumns}
                        onPress={() => {
                          if (state.isSelectionMode) state.toggleSelectTask(item.id);
                          else {
                            if (Date.now() - state.lastExitTaskSelectionTimeRef.current < 450) return;
                            router.push(`/bucket/${item.id}` as any);
                          }
                        }}
                        onLongPress={() => {
                          if (!state.isSelectionMode) {
                            state.setIsSelectionMode(true);
                            state.setSelectedTaskIds([item.id]);
                          }
                        }}
                      />
                    );
                  })}
                </View>
              )}
            </ScrollView>
          ) : state.taskViewMode === 'compact' ? (
            <ScrollView
              ref={taskListScrollRef}
              contentContainerStyle={listContentStyle}
              refreshControl={
                <RefreshControl refreshing={state.refreshing} onRefresh={state.onRefresh} tintColor={gold[400]} />
              }
            >
              {taskListHeaderElement}
              {state.taskSections.length > 0 ? (
                state.taskSections.map((sec) => {
                  if (sec.items.length === 0) return null;
                  return (
                    <View key={sec.key} style={styles.sectionBlock}>
                      {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                      <View style={styles.compactList}>
                        {visibleItems(sec).map((item: any) => renderCompactTask({ item }))}
                      </View>
                    </View>
                  );
                })
              ) : (
                <View style={styles.compactList}>
                  {state.sortedFlatBuckets.map((item: any) => renderCompactTask({ item }))}
                </View>
              )}
            </ScrollView>
          ) : (
            <FlashList
              ref={taskFlashListRef}
              data={flatListData}
              extraData={collapsed}
              renderItem={renderTaskItem}
              keyExtractor={(item) => item.id}
              getItemType={(item: any) => (item.isHeader ? 'header' : item.isFavGrid ? 'grid' : 'row')}
              ItemSeparatorComponent={TaskSeparator}
              contentContainerStyle={listContentStyle}
              ListHeaderComponent={taskListHeaderElement}
              refreshControl={
                <RefreshControl refreshing={state.refreshing} onRefresh={state.onRefresh} tintColor={gold[400]} />
              }
            />
          )}

          {!state.isSelectionMode && (
            <FAB
              onPress={() => router.push('/(modals)/create-bucket')}
              bottomOffset={24}
              accessibilityLabel={t('bucket.new', { defaultValue: 'Nueva tarea' })}
            />
          )}

          {state.isSelectionMode && (
            <BulkTaskActionBar
              selectedIds={state.selectedTaskIds}
              totalTasksCount={state.filteredBuckets.length}
              onClearSelection={state.handleExitSelection}
              onSelectAll={() => {
                if (state.selectedTaskIds.length === state.filteredBuckets.length) {
                  state.handleExitSelection();
                } else {
                  state.setSelectedTaskIds(state.filteredBuckets.map((b: any) => b.id));
                }
              }}
              isAllSelected={
                state.selectedTaskIds.length > 0 &&
                state.selectedTaskIds.length === state.filteredBuckets.length
              }
            />
          )}
        </View>
      )}

      {/* Tab: Álbumes */}
      {state.activeTab === 'albums' && (
        <View style={{ flex: 1 }}>
          <ScrollView
            ref={albumsScrollRef}
            contentContainerStyle={albumsContentStyle}
            refreshControl={
              <RefreshControl refreshing={state.refreshing} onRefresh={state.onRefresh} tintColor={gold[400]} />
            }
          >
            {renderTopHeader(true)}
            <AlbumListHeaderControls
              albumFilter={state.albumFilter}
              setAlbumFilter={state.setAlbumFilter}
              albumPriorityFilter={state.albumPriorityFilter}
              setAlbumPriorityFilter={state.setAlbumPriorityFilter}
              onOpenTagFilterSheet={() => state.setTagSheetOpen(true)}
              selectedTagIds={state.selectedTagIds}
              selectedTags={state.selectedTags}
              onRemoveTagFilter={(id) =>
                state.setSelectedTagIds((prev) => prev.filter((x) => x !== id))
              }
              selectedCollaboratorIds={state.selectedAlbumCollaboratorIds}
              availableCollaborators={state.availableAlbumCollaborators}
              selectedCollaborators={state.selectedAlbumCollaborators}
              onToggleCollaboratorId={state.toggleAlbumCollaboratorFilter}
              onRemoveCollaboratorFilter={state.removeAlbumCollaboratorFilter}
              isSelectionMode={state.isAlbumSelectionMode}
              onToggleSelectionMode={() => {
                if (state.isAlbumSelectionMode) state.handleExitAlbumSelection();
                else state.setIsAlbumSelectionMode(true);
              }}
              albumViewMode={state.albumViewMode}
              setAlbumViewMode={state.setAlbumViewMode}
              albumsCount={state.filteredAlbums.length}
              albumSortField={state.albumSortField}
              albumSortDir={state.albumSortDir}
              isAlbumReordering={state.isAlbumReordering}
              setIsAlbumReordering={state.setIsAlbumReordering}
              isSearching={state.isSearching}
              albumSortTriggerRef={state.albumSortTriggerRef}
              openSortMenu={state.openSortMenu}
              searchOpen={searchOpen}
              onToggleSearch={toggleSearchBar}
              allCollapsed={allCollapsed}
              onToggleAllCollapsed={toggleAllSections}
              galleryColumns={albumGalleryColumns}
              onCycleGalleryColumns={handleCycleAlbumGalleryColumns}
              theme={theme}
            />
            {renderSearchBar()}

            {state.isLoadingAlbums ? (
              <View style={[styles.albumGrid, albumGalleryColumns === 3 && styles.albumGrid3, albumGalleryColumns === 4 && styles.albumGrid4]}>
                {Array.from({ length: albumGalleryColumns * 2 }).map((_, i) => (
                  <AlbumCardSkeleton key={i} columns={albumGalleryColumns} />
                ))}
              </View>
            ) : state.filteredAlbums.length === 0 ? (
              state.albumViewMode === 'gallery' ? (
                <View style={[styles.albumGrid, albumGalleryColumns === 3 && styles.albumGrid3, albumGalleryColumns === 4 && styles.albumGrid4]}>
                  <NoAlbumCard
                    count={state.unassignedCount}
                    columns={albumGalleryColumns}
                    onPress={() => {
                      if (state.isAlbumSelectionMode) return;
                      if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
                      router.push('/album/unassigned');
                    }}
                  />
                </View>
              ) : (
                <View style={[styles.empty, { gap: 14 }]}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>
                    {state.searchQuery ? t('my_list.no_albums_search', { defaultValue: 'No se encontraron álbumes' }) : t('my_list.empty_albums', { defaultValue: 'No tienes álbumes' })}
                  </Text>
                  <NoAlbumRow
                    count={state.unassignedCount}
                    onPress={() => {
                      if (state.isAlbumSelectionMode) return;
                      if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
                      router.push('/album/unassigned');
                    }}
                  />
                </View>
              )
            ) : state.isAlbumReordering ? (
              <View>
                {state.albumSections.length > 0 ? (
                  state.albumSections.map((sec) => {
                    if (sec.items.length === 0) return null;
                    return (
                      <View key={sec.key} style={styles.sectionBlock}>
                        {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                        <DraggableTaskList
                          items={visibleItems(sec)}
                          gap={state.albumViewMode === 'compact' ? 6 : 10}
                          renderItem={(item, drag) =>
                            state.albumViewMode === 'compact'
                              ? renderCompactAlbum({ item, drag })
                              : renderListAlbum({ item, drag })
                          }
                          onReorder={(ids) => state.handleReorderAlbumSection(sec.key, ids)}
                          onDraggingChange={state.setAlbumDragging}
                        />
                      </View>
                    );
                  })
                ) : (
                  <DraggableTaskList
                    items={state.sortedAlbumsList}
                    gap={state.albumViewMode === 'compact' ? 6 : 10}
                    renderItem={(item, drag) =>
                      state.albumViewMode === 'compact'
                        ? renderCompactAlbum({ item, drag })
                        : renderListAlbum({ item, drag })
                    }
                    onReorder={(ids) => void state.persistAlbumOrder(ids)}
                    onDraggingChange={state.setAlbumDragging}
                  />
                )}
              </View>
            ) : state.albumViewMode === 'compact' ? (
              <>
                {state.albumSections.length > 0 ? (
                  state.albumSections.map((sec) => {
                    if (sec.items.length === 0) return null;
                    return (
                      <View key={sec.key} style={styles.sectionBlock}>
                        {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                        <View style={styles.compactList}>
                          {visibleItems(sec).map((item: any) => renderCompactAlbum({ item }))}
                        </View>
                      </View>
                    );
                  })
                ) : (
                  <View style={[styles.compactList, { marginBottom: 16 }]}>
                    {state.sortedAlbumsList.map((item: any) => renderCompactAlbum({ item }))}
                  </View>
                )}
                <NoAlbumRow
                  count={state.unassignedCount}
                  onPress={() => {
                    if (state.isAlbumSelectionMode) return;
                    if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
                    router.push('/album/unassigned');
                  }}
                />
              </>
            ) : state.albumViewMode === 'list' ? (
              <>
                {state.albumSections.length > 0 ? (
                  state.albumSections.map((sec) => {
                    if (sec.items.length === 0) return null;
                    return (
                      <View key={sec.key} style={styles.sectionBlock}>
                        {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                        {sec.key === 'favorites' && albumFavoritesAsGrid ? (
                          <View style={styles.albumGrid}>
                            {visibleItems(sec).map((item: any, index: number) =>
                              renderGalleryAlbum({ item, index, columns: 2 })
                            )}
                          </View>
                        ) : (
                          visibleItems(sec).map((item: any, idx: number) =>
                            renderListAlbum({ item, index: idx })
                          )
                        )}
                      </View>
                    );
                  })
                ) : (
                  state.sortedAlbumsList.map((item: any, idx: number) =>
                    renderListAlbum({ item, index: idx })
                  )
                )}
                <NoAlbumRow
                  count={state.unassignedCount}
                  onPress={() => {
                    if (state.isAlbumSelectionMode) return;
                    if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
                    router.push('/album/unassigned');
                  }}
                />
              </>
            ) : (
              <>
                {state.albumSections.length > 0 ? (
                  <>
                    {state.albumSections.map((sec) => {
                      if (sec.items.length === 0) return null;
                      return (
                        <View key={sec.key} style={styles.sectionBlock}>
                          {sectionHeaderEl(sec.key, sec.title, sec.items.length)}
                          <View style={[styles.albumGrid, albumGalleryColumns === 3 && styles.albumGrid3, albumGalleryColumns === 4 && styles.albumGrid4]}>
                            {visibleItems(sec).map((item: any, index: number) =>
                              renderGalleryAlbum({ item, index, columns: albumGalleryColumns })
                            )}
                          </View>
                        </View>
                      );
                    })}
                    <View style={[styles.albumGrid, albumGalleryColumns === 3 && styles.albumGrid3, albumGalleryColumns === 4 && styles.albumGrid4]}>
                      <NoAlbumCard
                        count={state.unassignedCount}
                        columns={albumGalleryColumns}
                        onPress={() => {
                          if (state.isAlbumSelectionMode) return;
                          if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
                          router.push('/album/unassigned');
                        }}
                      />
                    </View>
                  </>
                ) : (
                  <View style={[styles.albumGrid, albumGalleryColumns === 3 && styles.albumGrid3, albumGalleryColumns === 4 && styles.albumGrid4]}>
                    {state.sortedAlbumsList.map((item: any, index: number) =>
                      renderGalleryAlbum({ item, index, columns: albumGalleryColumns })
                    )}
                    <NoAlbumCard
                      count={state.unassignedCount}
                      columns={albumGalleryColumns}
                      onPress={() => {
                        if (state.isAlbumSelectionMode) return;
                        if (Date.now() - state.lastExitAlbumSelectionTimeRef.current < 450) return;
                        router.push('/album/unassigned');
                      }}
                    />
                  </View>
                )}
              </>
            )}

            {/* Botón para descubrir colecciones prediseñadas en Explorar */}
            <Pressable
              style={({ pressed }) => [
                styles.exploreCollectionsBanner,
                {
                  backgroundColor: theme.dark ? '#181818' : theme.colors.surfaceSunken,
                  borderColor: theme.dark ? 'rgba(212, 177, 58,0.25)' : 'rgba(212, 177, 58,0.35)',
                },
                pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] },
              ]}
              onPress={() => {
                router.push({
                  pathname: '/(tabs)/feed',
                  params: { tab: 'explore', filter: 'colecciones' },
                } as any);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('albums.explore_collections_a11y', { defaultValue: 'Explorar colecciones prediseñadas' })}
            >
              <View
                style={[
                  styles.exploreCollectionsIconWrap,
                  { backgroundColor: theme.dark ? 'rgba(212, 177, 58,0.15)' : 'rgba(212, 177, 58,0.18)' },
                ]}
              >
                <Sparkles size={20} color={gold[400]} />
              </View>
              <View style={styles.exploreCollectionsTextWrap}>
                <Text
                  style={[
                    styles.exploreCollectionsTitle,
                    { color: theme.colors.foreground },
                  ]}
                >
                  {t('albums.featured_collections_title', { defaultValue: 'Colecciones prediseñadas' })}
                </Text>
                <Text
                  style={[
                    styles.exploreCollectionsSubtitle,
                    { color: theme.colors.foregroundMuted },
                  ]}
                >
                  {t('albums.featured_collections_subtitle', { defaultValue: 'Descubre ideas y clona álbumes temáticos' })}
                </Text>
              </View>
              <ChevronRight size={18} color={gold[400]} />
            </Pressable>
          </ScrollView>

          {!state.isAlbumSelectionMode && (
            <FAB onPress={() => router.push('/(modals)/create-album')} bottomOffset={24} />
          )}

          {state.isAlbumSelectionMode && (
            <BulkAlbumActionBar
              selectedIds={state.selectedAlbumIds}
              totalAlbumsCount={state.filteredAlbums.length}
              onClearSelection={state.handleExitAlbumSelection}
              onSelectAll={() => {
                if (state.selectedAlbumIds.length === state.filteredAlbums.length) {
                  state.handleExitAlbumSelection();
                } else {
                  state.setSelectedAlbumIds(state.filteredAlbums.map((a: any) => a.id));
                }
              }}
              isAllSelected={
                state.selectedAlbumIds.length > 0 &&
                state.selectedAlbumIds.length === state.filteredAlbums.length
              }
            />
          )}
        </View>
      )}

      {/* Tab: Calendario */}
      {state.activeTab === 'calendar' && <CalendarTab ref={calendarScrollRef} headerComponent={renderTopHeader(false)} />}

      {/* Sheets & Modales */}
      <TagFilterSheet
        visible={state.tagSheetOpen}
        selectedIds={state.selectedTagIds}
        onChange={state.setSelectedTagIds}
        matchCount={state.activeTab === 'albums' ? state.filteredAlbums.length : state.filteredBuckets.length}
        totalCount={state.activeTab === 'albums' ? (state.albums?.length || 0) : state.totalCount}
        itemType={state.activeTab === 'albums' ? 'album' : 'task'}
        onClose={() => state.setTagSheetOpen(false)}
        onManage={() => {
          state.setTagSheetOpen(false);
          router.push('/tags' as any);
        }}
      />

      <MyListSortModal
        visible={state.sortMenuOpen}
        onClose={() => state.setSortMenuOpen(false)}
        position={state.sortMenuPos}
        activeTab={state.activeTab}
        sortField={state.sortField}
        sortDir={state.sortDir}
        isReordering={state.isReordering}
        albumSortField={state.albumSortField}
        albumSortDir={state.albumSortDir}
        isAlbumReordering={state.isAlbumReordering}
        theme={theme}
        onSelectOption={state.handleSortOption}
      />

      <MyListCustomizeModal
        visible={customizeModalVisible}
        onClose={() => setCustomizeModalVisible(false)}
        initialTab={state.activeTab === 'albums' ? 'albums' : 'tasks'}
        initialMode={state.activeTab === 'albums' ? state.albumViewMode : state.taskViewMode}
      />
      </KeyboardAvoider>
    </SafeAreaView>
    </ItemParticipantsProvider>
  );
}
