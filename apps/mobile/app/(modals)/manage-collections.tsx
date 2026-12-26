import { goBackOrHome } from '@/utils/navigation';
import { Alert, HEART_COLOR } from '@bucketlist/ui';
import { themedStyleSheet } from '@bucketlist/ui';
import React, { useState, useMemo, useEffect } from 'react';
import { View, Text, FlatList, ScrollView, Pressable, ActivityIndicator, StyleSheet, RefreshControl, TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ChevronLeft,
  Sparkles,
  Edit3,
  Trash2,
  Plus,
  Search,
  ShieldCheck,
  Layers,
  Heart,
  Copy,
  ArrowUpDown,
  Check,
  ChevronUp,
  ChevronDown,
  GripVertical,
} from 'lucide-react-native';
import { KeyboardAvoider, PageTitle, fontFamily, gold, useTheme } from '@bucketlist/ui';
import { useIsAdmin } from '../../src/hooks/useCurrentUserProfile';
import {
  useCollections,
  useDeleteCollection,
  useReorderCollections,
} from '../../src/features/collections/hooks/useCollections';
import { DraggableTaskList } from '../../src/components/DraggableTaskList';
import type { CollectionItem } from '../../src/features/collections/types';
import { useTranslation } from '@bucketlist/shared';

export default function ManageCollectionsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { t } = useTranslation();
  const isAdmin = useIsAdmin();

  const { data: collections = [], isLoading, refetch, isRefetching } = useCollections();
  const deleteMutation = useDeleteCollection();
  const reorderMutation = useReorderCollections();

  const [searchQuery, setSearchQuery] = useState('');
  const [isReordering, setIsReordering] = useState(false);
  const [localItems, setLocalItems] = useState<CollectionItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (!isReordering) {
      setLocalItems(collections);
    }
  }, [collections, isReordering]);

  const filteredCollections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return collections;
    return collections.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.description && c.description.toLowerCase().includes(q)) ||
        (c.category && c.category.toLowerCase().includes(q)) ||
        (c.badge && c.badge.toLowerCase().includes(q))
    );
  }, [collections, searchQuery]);

  const handleMove = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    const baseList = isReordering ? localItems : collections;
    if (targetIndex < 0 || targetIndex >= baseList.length) return;

    const newItems = [...baseList];
    const [moved] = newItems.splice(index, 1);
    if (!moved) return;
    newItems.splice(targetIndex, 0, moved);
    setLocalItems(newItems);
    reorderMutation.mutate(newItems.map((c) => c.id));
  };

  const handleReorder = (newIds: string[]) => {
    const map = new Map(localItems.map((item) => [item.id, item]));
    const newItems = newIds.map((id) => map.get(id)).filter(Boolean) as CollectionItem[];
    setLocalItems(newItems);
    reorderMutation.mutate(newIds);
  };

  const handleDelete = (item: CollectionItem) => {
    Alert.alert(
      t('collections.delete_confirm_title'),
      t('collections.delete_confirm_msg', { title: item.title }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteMutation.mutateAsync(item.id);
            } catch (err: any) {
              Alert.alert(t('collections.error_title'), err?.message || t('collections.err_delete'));
            }
          },
        },
      ]
    );
  };

  const handleEdit = (item: CollectionItem) => {
    router.push({
      pathname: '/(modals)/create-collection',
      params: { id: item.id },
    } as any);
  };

  if (!isAdmin) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background, paddingTop: insets.top + 40, alignItems: 'center', paddingHorizontal: 24 }]}>
        <ShieldCheck color="#EF4444" size={56} />
        <Text style={[styles.title, { color: theme.colors.foreground, marginTop: 16 }]}>{t('collections.admin_restricted_title')}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, textAlign: 'center', marginTop: 8, marginBottom: 24 }}>
          {t('collections.admin_restricted_manage')}
        </Text>
        <Pressable style={styles.backBtn} onPress={() => goBackOrHome(router)}>
          <Text style={{ color: '#0D0D0D', fontWeight: 'bold' }}>{t('common.back')}</Text>
        </Pressable>
      </View>
    );
  }

  const renderItem = ({ item, index }: { item: CollectionItem; index: number }) => {
    const tasksCount = Array.isArray(item.tasks) ? item.tasks.length : 0;
    const gradient: [string, string, ...string[]] =
      item.gradientColors && item.gradientColors.length >= 2
        ? (item.gradientColors)
        : ['#1E1E1E', '#333333'];
    const totalCount = collections.length;
    const isFirst = index === 0;
    const isLast = index === totalCount - 1;

    return (
      <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
        {/* Cover strip con badge de posición, emoji y badge temático */}
        <View style={styles.cardCover}>
          <LinearGradient
            colors={gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <LinearGradient
            colors={['rgba(0,0,0,0.2)', 'rgba(0,0,0,0.75)']}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.coverRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={styles.indexBadge}>
                <Text style={styles.indexBadgeText}>#{index + 1}</Text>
              </View>
              <View style={styles.badgePill}>
                <Text style={styles.badgePillText}>{item.badge || t('collections.default_badge')}</Text>
              </View>
            </View>
            <Text style={styles.coverEmoji}>{item.emoji || '📁'}</Text>
          </View>
        </View>

        {/* Info */}
        <View style={styles.cardBody}>
          <Text style={[styles.cardTitle, { color: theme.colors.foreground }]} numberOfLines={2}>
            {item.title}
          </Text>
          {item.description ? (
            <Text style={[styles.cardDesc, { color: theme.colors.foregroundMuted }]} numberOfLines={2}>
              {item.description}
            </Text>
          ) : null}

          {/* Stats */}
          <View style={styles.statsRow}>
            <View style={styles.statItem}>
              <Layers size={13} color={theme.colors.foregroundMuted} />
              <Text style={[styles.statText, { color: theme.colors.foregroundMuted }]}>{tasksCount} tareas</Text>
            </View>
            <View style={styles.statItem}>
              <Copy size={13} color={theme.colors.foregroundMuted} />
              <Text style={[styles.statText, { color: theme.colors.foregroundMuted }]}>{item.clonesCount || 0} clones</Text>
            </View>
            <View style={styles.statItem}>
              <Heart size={13} color={HEART_COLOR} />
              <Text style={[styles.statText, { color: theme.colors.foregroundMuted }]}>{item.likesCount || 0} likes</Text>
            </View>
          </View>

          {/* Botones de acción: Flechas de posición + Editar y Borrar */}
          <View style={[styles.actionsRow, { borderTopColor: theme.colors.border }]}>
            <View style={styles.reorderArrowsRow}>
              <Pressable
                style={[styles.arrowMiniBtn, { backgroundColor: theme.colors.background, borderColor: theme.colors.border }, isFirst && styles.arrowMiniBtnDisabled]}
                disabled={isFirst}
                onPress={() => handleMove(index, 'up')}
                accessibilityRole="button"
                accessibilityLabel={t('collections.move_up_a11y')}
                hitSlop={4}
              >
                <ChevronUp size={16} color={isFirst ? theme.colors.border : theme.colors.foreground} />
              </Pressable>
              <Pressable
                style={[styles.arrowMiniBtn, { backgroundColor: theme.colors.background, borderColor: theme.colors.border }, isLast && styles.arrowMiniBtnDisabled]}
                disabled={isLast}
                onPress={() => handleMove(index, 'down')}
                accessibilityRole="button"
                accessibilityLabel={t('collections.move_down_a11y')}
                hitSlop={4}
              >
                <ChevronDown size={16} color={isLast ? theme.colors.border : theme.colors.foreground} />
              </Pressable>
            </View>

            <Pressable
              style={styles.editBtn}
              onPress={() => handleEdit(item)}
              accessibilityRole="button"
              accessibilityLabel={t('collections.edit_a11y', { title: item.title })}
            >
              <Edit3 size={15} color="#000" strokeWidth={2} />
              <Text style={styles.editBtnText}>{t('common.edit')}</Text>
            </Pressable>

            <Pressable
              style={styles.deleteBtn}
              onPress={() => handleDelete(item)}
              accessibilityRole="button"
              accessibilityLabel={t('collections.delete_a11y', { title: item.title })}
            >
              <Trash2 size={15} color="#EF4444" strokeWidth={2} />
              <Text style={styles.deleteBtnText}>{t('common.delete')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  };

  return (
    <KeyboardAvoider style={[styles.container, { backgroundColor: theme.colors.background, paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable
          onPress={() => {
            if (isReordering) {
              setIsReordering(false);
            } else {
              goBackOrHome(router);
            }
          }}
          style={[styles.circleBtn, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('common.back', { defaultValue: 'Volver' })}
        >
          <ChevronLeft size={22} color={theme.colors.foreground} />
        </Pressable>

        <View style={{ flex: 1, marginHorizontal: 12 }}>
          <PageTitle
            gold={isReordering ? t('collections.manage_reorder_title_gold') : t('collections.manage_title_gold')}
            rest={isReordering ? t('collections.manage_reorder_title_rest') : t('collections.manage_title_rest')}
          />
          <Text style={[styles.headerSub, { color: theme.colors.foregroundMuted }]}>
            {collections.length === 1
              ? t('collections.manage_count_single')
              : t('collections.manage_count_plural', { count: collections.length })}
          </Text>
        </View>

        {isReordering ? (
          <Pressable
            style={styles.doneBtn}
            onPress={() => setIsReordering(false)}
            accessibilityRole="button"
            accessibilityLabel={t('collections.manage_reorder_done')}
          >
            <Check size={16} color="#000" strokeWidth={2.5} />
            <Text style={styles.doneBtnText}>{t('collections.manage_reorder_done')}</Text>
          </Pressable>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {collections.length > 1 && (
              <Pressable
                style={[styles.reorderHeaderBtn, { borderColor: theme.colors.border }]}
                onPress={() => {
                  setSearchQuery('');
                  setLocalItems(collections);
                  setIsReordering(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('collections.manage_reorder')}
              >
                <ArrowUpDown size={14} color={gold[400]} />
                <Text style={[styles.reorderHeaderBtnText, { color: gold[400] }]}>
                  {t('collections.manage_reorder')}
                </Text>
              </Pressable>
            )}

            <Pressable
              style={styles.newBtn}
              onPress={() => router.push('/(modals)/create-collection' as any)}
              accessibilityRole="button"
              accessibilityLabel={t('collections.manage_new_a11y')}
            >
              <Plus size={16} color="#000" strokeWidth={2.5} />
              <Text style={styles.newBtnText}>{t('collections.manage_new')}</Text>
            </Pressable>
          </View>
        )}
      </View>

      {/* Modo Reordenar con Drag and Drop y flechas */}
      {isReordering ? (
        <View style={{ flex: 1 }}>
          <View style={[styles.reorderBanner, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <Sparkles size={16} color={gold[400]} />
            <Text style={[styles.reorderBannerText, { color: theme.colors.foregroundMuted }]}>
              {t('collections.manage_reorder_banner')}
            </Text>
          </View>

          <ScrollView
            scrollEnabled={!isDragging}
            contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + 32 }]}
            showsVerticalScrollIndicator={false}
          >
            <DraggableTaskList
              items={localItems}
              gap={10}
              defaultItemHeight={68}
              onDraggingChange={setIsDragging}
              onReorder={handleReorder}
              renderItem={(item, drag) => {
                const idx = localItems.findIndex((c) => c.id === item.id);
                const isFirst = idx === 0;
                const isLast = idx === localItems.length - 1;
                const grad: [string, string, ...string[]] =
                  item.gradientColors && item.gradientColors.length >= 2
                    ? item.gradientColors
                    : ['#1E1E1E', '#333333'];

                return (
                  <View style={[styles.reorderRow, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
                    {/* Asa de arrastre */}
                    <View
                      {...drag.panHandlers}
                      style={styles.dragHandleBtn}
                      accessibilityLabel={t('collections.drag_handle_a11y')}
                    >
                      <GripVertical size={20} color={theme.colors.foregroundMuted} />
                    </View>

                    {/* Número de posición */}
                    <View style={styles.reorderIndexBadge}>
                      <Text style={styles.reorderIndexText}>#{idx + 1}</Text>
                    </View>

                    {/* Mini previsualización */}
                    <View style={styles.reorderThumb}>
                      <LinearGradient
                        colors={grad}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                        style={StyleSheet.absoluteFill}
                      />
                      <Text style={styles.reorderThumbEmoji}>{item.emoji || '📁'}</Text>
                    </View>

                    {/* Título y badge */}
                    <View style={styles.reorderInfo}>
                      <Text style={[styles.reorderTitle, { color: theme.colors.foreground }]} numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Text style={[styles.reorderSub, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
                        {item.badge || item.category || 'General'}
                      </Text>
                    </View>

                    {/* Flechas Arriba / Abajo para cambio rápido */}
                    <View style={styles.reorderArrows}>
                      <Pressable
                        style={[styles.arrowBtn, { backgroundColor: theme.colors.background }, isFirst && styles.arrowBtnDisabled]}
                        disabled={isFirst}
                        onPress={() => handleMove(idx, 'up')}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={t('collections.move_up_a11y')}
                      >
                        <ChevronUp size={18} color={isFirst ? theme.colors.border : theme.colors.foreground} />
                      </Pressable>
                      <Pressable
                        style={[styles.arrowBtn, { backgroundColor: theme.colors.background }, isLast && styles.arrowBtnDisabled]}
                        disabled={isLast}
                        onPress={() => handleMove(idx, 'down')}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={t('collections.move_down_a11y')}
                      >
                        <ChevronDown size={18} color={isLast ? theme.colors.border : theme.colors.foreground} />
                      </Pressable>
                    </View>
                  </View>
                );
              }}
            />
          </ScrollView>
        </View>
      ) : (
        <>
          {/* Barra de búsqueda */}
          <View style={[styles.searchBar, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <Search size={16} color={theme.colors.foregroundMuted} />
            <TextInput
              style={[styles.searchInput, { color: theme.colors.foreground }]}
              placeholder={t('collections.manage_search_placeholder')}
              placeholderTextColor={theme.colors.foregroundMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
              returnKeyType="search"
              clearButtonMode="while-editing"
            />
          </View>

          {/* Lista estándar */}
          {isLoading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator color={gold[400]} size="large" />
              <Text style={[styles.loadingText, { color: theme.colors.foregroundMuted }]}>
                {t('manage_collections.loading', { defaultValue: 'Cargando colecciones...' })}
              </Text>
            </View>
          ) : (
            <FlatList
              data={filteredCollections}
              keyExtractor={(item) => item.id}
              renderItem={renderItem}
              contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + 32 }]}
              refreshControl={
                <RefreshControl
                  refreshing={isRefetching}
                  onRefresh={refetch}
                  tintColor={gold[400]}
                  colors={[gold[400]]}
                />
              }
              ListEmptyComponent={
                <View style={styles.emptyContainer}>
                  <Layers size={44} color={theme.colors.foregroundMuted} />
                  <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
                    {searchQuery ? t('collections.manage_empty_title_search') : t('collections.manage_empty_title')}
                  </Text>
                  <Text style={[styles.emptySub, { color: theme.colors.foregroundMuted }]}>
                    {searchQuery
                      ? t('collections.manage_empty_sub_search')
                      : t('collections.manage_empty_sub')}
                  </Text>
                </View>
              }
            />
          )}
        </>
      )}
    </KeyboardAvoider>
  );
}

const styles = themedStyleSheet({
  container: {
    flex: 1,
    backgroundColor: '#0D0D0D',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 14,
  },
  circleBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#1A1A1A',
    borderWidth: 1,
    borderColor: '#262626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerSub: {
    color: '#8F8F8F',
    fontSize: 12,
    marginTop: 2,
    fontFamily: fontFamily.regular,
  },
  reorderHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(212, 175, 55, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.3)',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 20,
  },
  reorderHeaderBtnText: {
    fontFamily: fontFamily.semibold,
    fontSize: 12,
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#D4AF37',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
  },
  newBtnText: {
    color: '#000',
    fontFamily: fontFamily.bold,
    fontSize: 13,
  },
  doneBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#D4AF37',
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20,
  },
  doneBtnText: {
    color: '#000',
    fontFamily: fontFamily.bold,
    fontSize: 13,
  },
  reorderBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 12,
    marginBottom: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  reorderBannerText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.regular,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#141414',
    marginHorizontal: 12,
    marginBottom: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#222',
  },
  searchInput: {
    flex: 1,
    color: '#F3EEE3',
    fontSize: 14,
    padding: 0,
  },
  listContent: {
    paddingHorizontal: 12,
    gap: 14,
  },
  card: {
    backgroundColor: '#161616',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#262626',
    overflow: 'hidden',
  },
  cardCover: {
    height: 64,
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  coverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  indexBadge: {
    backgroundColor: 'rgba(212, 175, 55, 0.25)',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.6)',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 8,
  },
  indexBadgeText: {
    color: '#D4AF37',
    fontSize: 11,
    fontFamily: fontFamily.bold,
  },
  badgePill: {
    backgroundColor: 'rgba(0,0,0,0.5)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
  },
  badgePillText: {
    color: '#F3EEE3',
    fontSize: 11,
    fontFamily: fontFamily.semibold,
  },
  coverEmoji: {
    fontSize: 24,
  },
  cardBody: {
    padding: 14,
  },
  cardTitle: {
    color: '#F3EEE3',
    fontSize: 16,
    fontFamily: fontFamily.serifBold,
    marginBottom: 4,
  },
  cardDesc: {
    color: '#A0A0A0',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 10,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 14,
    paddingTop: 4,
  },
  statItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  statText: {
    color: '#8F8F8F',
    fontSize: 12,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#262626',
    paddingTop: 12,
  },
  reorderArrowsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginRight: 4,
  },
  arrowMiniBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  arrowMiniBtnDisabled: {
    opacity: 0.3,
  },
  editBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#D4AF37',
    paddingVertical: 10,
    borderRadius: 10,
  },
  editBtnText: {
    color: '#000',
    fontFamily: fontFamily.semibold,
    fontSize: 13,
  },
  deleteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.3)',
    paddingVertical: 10,
    borderRadius: 10,
  },
  deleteBtnText: {
    color: '#EF4444',
    fontFamily: fontFamily.semibold,
    fontSize: 13,
  },
  reorderRow: {
    height: 68,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 10,
    gap: 10,
  },
  dragHandleBtn: {
    paddingVertical: 8,
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  reorderIndexBadge: {
    backgroundColor: 'rgba(212, 175, 55, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(212, 175, 55, 0.4)',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 8,
    minWidth: 32,
    alignItems: 'center',
  },
  reorderIndexText: {
    color: '#D4AF37',
    fontSize: 12,
    fontFamily: fontFamily.bold,
  },
  reorderThumb: {
    width: 42,
    height: 42,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  reorderThumbEmoji: {
    fontSize: 20,
  },
  reorderInfo: {
    flex: 1,
    justifyContent: 'center',
  },
  reorderTitle: {
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
  reorderSub: {
    fontSize: 12,
    marginTop: 2,
    fontFamily: fontFamily.regular,
  },
  reorderArrows: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  arrowBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  arrowBtnDisabled: {
    opacity: 0.25,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 60,
    gap: 12,
  },
  loadingText: {
    color: '#8F8F8F',
    fontSize: 14,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 60,
    paddingHorizontal: 32,
    gap: 10,
  },
  emptyTitle: {
    color: '#F3EEE3',
    fontSize: 16,
    fontFamily: fontFamily.semibold,
    textAlign: 'center',
  },
  emptySub: {
    color: '#8F8F8F',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  backBtn: {
    backgroundColor: '#D4AF37',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 20,
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
  },
});
