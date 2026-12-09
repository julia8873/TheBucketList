import { goBackOrHome } from '@/utils/navigation';
import { Alert } from '@bucketlist/ui';
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, ScrollView, KeyboardAvoidingView, Platform, ActivityIndicator, Pressable } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { PageTitle, useTheme } from '@bucketlist/ui';
import { useTranslation } from '@bucketlist/shared';
import type { UpdateBucketForm } from '@bucketlist/shared';
import { supabase } from '../../src/services/supabase';
import { useUpdateBucket } from '../../src/hooks/useBuckets';
import { useItemTags, useSyncItemTags } from '../../src/hooks/useTags';
import { useAlbums } from '../../src/hooks/useAlbums';
import { useAuthStore } from '../../src/stores/auth.store';
import { useQueryClient } from '@tanstack/react-query';
import { LocationPickerModal } from '../../src/components/LocationPickerModal';
import type { TagItem } from '../../src/components/TagPickerSheet';
import { CollaboratorPickerSheet, type CollaboratorItem } from '../../src/components/CollaboratorPickerSheet';
import { AlbumPickerSheet } from '../../src/components/AlbumPickerSheet';
import { useAlbumSync, toSyncPriority, type SyncPriority } from '../../src/hooks/useAlbumSync';
import { GoogleDriveModal } from '../../src/components/GoogleDriveModal';

import { styles } from '../../src/features/task-form/styles/task-form.styles';
import { SectionTitle } from '../../src/features/task-form/components/SectionTitle';
import { TaskSettingsCard } from '../../src/features/task-form/components/TaskSettingsCard';
import { TaskCollaboratorsSection } from '../../src/features/task-form/components/TaskCollaboratorsSection';
import { processBucketImage } from '@bucketlist/shared';
import { useIsAdmin } from '../../src/hooks/useCurrentUserProfile';
import {
  TaskCoverBanner,
  TaskPhotoAndColorPicker,
  type TaskFormPhoto,
} from '../../src/features/task-form/components/TaskCoverPicker';
import { storageApi } from '../../src/services/api/storage';
import { applyMoveTasks, settleTaskCaches } from '../../src/utils/optimisticCache';
import { getCharCount, truncateChars } from '../../src/utils/unicodeUtils';

type Visibility = 'public' | 'followers' | 'private';

export default function EditBucketModal() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const updateBucket = useUpdateBucket();
  const syncTags = useSyncItemTags();

  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('public');
  // La prioridad no se edita en este formulario; solo cambia si el usuario acepta igualarla a la del álbum.
  const [priority, setPriority] = useState<SyncPriority>('medium');
  const initialPriority = useRef<SyncPriority>('medium');
  const [locationText, setLocationText] = useState('');
  const [locationLat, setLocationLat] = useState<number | null>(null);
  const [locationLng, setLocationLng] = useState<number | null>(null);
  const [deadline, setDeadline] = useState<Date | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [isEditingLocation, setIsEditingLocation] = useState(false);
  const [isTitleFocused, setIsTitleFocused] = useState(false);
  const [isDescFocused, setIsDescFocused] = useState(false);
  const [driveUrl, setDriveUrl] = useState<string | null>(null);
  const [showDriveModal, setShowDriveModal] = useState(false);

  // Etiquetas
  const [selectedTags, setSelectedTags] = useState<TagItem[]>([]);
  const { data: itemTagsData } = useItemTags(id);
  const tagsInitialized = useRef(false);

  // Colaboradores
  const [selectedCollaborators, setSelectedCollaborators] = useState<CollaboratorItem[]>([]);
  const [showCollaboratorPicker, setShowCollaboratorPicker] = useState(false);
  const collaboratorsInitialized = useRef(false);

  // Portada y Fotos
  const isAdmin = useIsAdmin();
  const [coverColor, setCoverColor] = useState<string>('preset:aurora');
  const [taskPhotos, setTaskPhotos] = useState<TaskFormPhoto[]>([]);
  const [selectedCoverIndex, setSelectedCoverIndex] = useState(0);
  const [isSquare, setIsSquare] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const deletedPhotoIds = useRef<string[]>([]);

  // Álbum
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const { data: albums = [] } = useAlbums(user?.id);
  const { askAlbumSync, albumSyncSheet } = useAlbumSync();
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [showAlbumPicker, setShowAlbumPicker] = useState(false);
  const initialAlbumId = useRef<string | null>(null);
  // Colaboradores ya existentes (aceptados o con invitación pendiente): no se vuelven a ofrecer al buscar.
  const [existingCollaboratorIds, setExistingCollaboratorIds] = useState<string[]>([]);

  useEffect(() => {
    if (!id || collaboratorsInitialized.current) return;
    supabase
      .from('bucket_collaborators')
      .select('user_id, profiles!inner(id, username, display_name, avatar_url)')
      .eq('bucket_id', id)
      .then(({ data }) => {
        if (data && data.length > 0) {
          setExistingCollaboratorIds(data.map((c: any) => c.profiles.id as string));
          setSelectedCollaborators(
            data.map((c: any) => ({
              id: c.profiles.id,
              username: c.profiles.username,
              display_name: c.profiles.display_name,
              avatar_url: c.profiles.avatar_url,
            }))
          );
          collaboratorsInitialized.current = true;
        }
      });
  }, [id]);

  useEffect(() => {
    if (itemTagsData && !tagsInitialized.current) {
      setSelectedTags(
        itemTagsData
          .map((it: any) => it.tag)
          .filter(Boolean)
          .map((t: any) => ({ id: t.id, name: t.name, color: t.color }))
      );
      tagsInitialized.current = true;
    }
  }, [itemTagsData]);

  useEffect(() => {
    if (!id) return;

    supabase
      .from('buckets')
      .select('title, description, visibility, priority, location_text, location_lat, location_lng, deadline, cover_image, drive_url, thumbnail_mode, thumbnail_photo_id, bucket_photos(id, storage_path, thumb_path, position, created_at)')
      .eq('id', id)
      .single()
      .then(({ data, error }) => {
        if (error || !data) {
          Alert.alert(t('task_form.alert_load_error_title'), error?.message || t('task_form.alert_task_not_found'));
          goBackOrHome(router);
          return;
        }

        setTitle(data.title || '');
        setDescription(data.description || '');
        setVisibility((data.visibility as Visibility) || 'public');
        const loadedPriority = toSyncPriority((data as any).priority) ?? 'medium';
        setPriority(loadedPriority);
        initialPriority.current = loadedPriority;
        setLocationText(data.location_text || '');
        setLocationLat(data.location_lat ?? null);
        setLocationLng(data.location_lng ?? null);
        setDeadline(data.deadline ? new Date(data.deadline) : null);

        const loadedCover = (data as any).cover_image;
        if (loadedCover && (loadedCover.startsWith('preset:') || loadedCover.startsWith('#'))) {
          setCoverColor(loadedCover);
        }

        const photosFromDb: TaskFormPhoto[] = ((data as any).bucket_photos || [])
          .filter((p: any) => !!p.storage_path)
          .sort((a: any, b: any) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
          .map((p: any) => ({
            id: p.id,
            uri: storageApi.getPublicUrl(p.thumb_path || p.storage_path),
            storage_path: p.storage_path,
            thumb_path: p.thumb_path,
          }));
        setTaskPhotos(photosFromDb);

        const thumbPhotoId = (data as any).thumbnail_photo_id;
        if (thumbPhotoId) {
          const idx = photosFromDb.findIndex((p) => p.id === thumbPhotoId);
          if (idx !== -1) setSelectedCoverIndex(idx);
          else setSelectedCoverIndex(0);
        } else {
          setSelectedCoverIndex(0);
        }

        if ((data as any).drive_url) {
          setDriveUrl((data as any).drive_url);
        }
        setLoading(false);
      });

    supabase
      .from('album_items')
      .select('album_id')
      .eq('bucket_id', id)
      .maybeSingle()
      .then(({ data }) => {
        if (data?.album_id) {
          setAlbumId(data.album_id);
          initialAlbumId.current = data.album_id;
        }
      });
  }, [id, router]);

  const activeCoverPhotoUri = taskPhotos[selectedCoverIndex]?.uri ?? null;
  const activeCoverValue = activeCoverPhotoUri || coverColor;

  const handleAddPhotos = (newUris: string[]) => {
    setTaskPhotos((prev) => [...prev, ...newUris.map((u) => ({ uri: u }))]);
  };

  const handleRemovePhoto = (index: number) => {
    const photo = taskPhotos[index];
    if (photo?.id) {
      deletedPhotoIds.current.push(photo.id);
    }
    setTaskPhotos((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (selectedCoverIndex >= next.length) {
        setSelectedCoverIndex(Math.max(0, next.length - 1));
      }
      return next;
    });
  };

  const isSaving = updateBucket.isPending || syncTags.isPending || isUploading;

  const handleSave = async () => {
    if (!id || !title.trim()) {
      Alert.alert(t('task_form.alert_missing_title'), t('task_form.alert_missing_msg'));
      return;
    }

    setIsUploading(true);
    try {
      // 1. Eliminar fotos de la BD que se hayan borrado
      if (deletedPhotoIds.current.length > 0) {
        await supabase.from('bucket_photos').delete().in('id', deletedPhotoIds.current);
      }

      // 2. Subir fotos nuevas (sin id)
      const photoListWithIds: TaskFormPhoto[] = [...taskPhotos];
      for (let i = 0; i < photoListWithIds.length; i++) {
        const item = photoListWithIds[i];
        if (!item || !item.uri) continue;
        if (!item.id && user?.id) {
          try {
            const processed = await processBucketImage(item.uri);
            const paths = await storageApi.uploadPhoto(
              user.id,
              id,
              processed.original.uri,
              processed.thumbnail.uri,
            );
            const { data: inserted, error: photoErr } = await supabase
              .from('bucket_photos')
              .insert({
                bucket_id: id,
                user_id: user.id,
                storage_path: paths.photoPath,
                thumb_path: paths.thumbPath,
                width: processed.original.width,
                height: processed.original.height,
                size_bytes: processed.original.sizeBytes,
                thumb_size_bytes: processed.thumbnail.sizeBytes,
                position: i,
                visibility,
              })
              .select('id')
              .single();

            if (!photoErr && inserted) {
              photoListWithIds[i] = { ...item, id: inserted.id, uri: item.uri };
            }
          } catch (uploadErr) {
            console.error('Failed to upload task photo in edit:', uploadErr);
          }
        }
      }

      let chosenPhotoId: string | null = null;
      if (photoListWithIds[selectedCoverIndex]?.id) {
        chosenPhotoId = photoListWithIds[selectedCoverIndex].id;
      } else if (photoListWithIds[0]?.id) {
        chosenPhotoId = photoListWithIds[0].id;
      }

      const data: UpdateBucketForm = {
        title: title.trim(),
        description: description.trim() || undefined,
        visibility,
        location_text: locationText.trim() || null,
        location_lat: locationText.trim() ? locationLat : null,
        location_lng: locationText.trim() ? locationLng : null,
        deadline,
        cover_image: coverColor,
        drive_url: driveUrl,
        thumbnail_mode: photoListWithIds.length > 0 ? 'photo' : 'auto',
        thumbnail_photo_id: chosenPhotoId,
        // Solo se envía si cambió (al igualarla a la del álbum): así no se pisa un cambio hecho en otro sitio.
        ...(priority !== initialPriority.current ? { priority } : {}),
      } as any;

      // Todo lo independiente se envía a la vez (antes eran 5-6 esperas seguidas).
      const saveCollaborators = async () => {
        const { data: existingCollabs } = await supabase
          .from('bucket_collaborators')
          .select('user_id')
          .eq('bucket_id', id);
        const existingIds = new Set((existingCollabs ?? []).map((c: any) => c.user_id));
        const newIds = new Set(selectedCollaborators.map((c) => c.id));

        const toAdd = selectedCollaborators.filter((c) => !existingIds.has(c.id));
        const toRemoveIds = [...existingIds].filter((uid) => !newIds.has(uid));
        await Promise.all([
          toAdd.length > 0
            ? supabase
                .from('bucket_collaborators')
                .insert(toAdd.map((c) => ({ bucket_id: id, user_id: c.id, status: 'pending' })))
            : null,
          toRemoveIds.length > 0
            ? supabase.from('bucket_collaborators').delete().eq('bucket_id', id).in('user_id', toRemoveIds)
            : null,
        ]);
      };

      const saveAlbum = async () => {
        if (albumId === initialAlbumId.current) return;
        // Optimista: la tarea cambia de álbum al instante en listas y álbumes.
        applyMoveTasks(queryClient, [id], albumId);
        await supabase.from('album_items').delete().eq('bucket_id', id);
        if (albumId) {
          await supabase
            .from('album_items')
            .insert({ bucket_id: id, album_id: albumId, position: 0 });
        }
        settleTaskCaches(queryClient);
      };

      await Promise.all([
        updateBucket.mutateAsync({ id, data }),
        syncTags.mutateAsync({
          bucketId: id,
          selectedTagIds: selectedTags.map((t) => t.id),
        }),
        saveCollaborators(),
        saveAlbum(),
      ]);

      goBackOrHome(router);
    } catch (error: any) {
      settleTaskCaches(queryClient); // deshace lo optimista recargando el estado real
      Alert.alert(
        t('task_form.alert_save_error_title', { defaultValue: 'No se pudo guardar la tarea' }),
        error?.message ?? t('common.retry', { defaultValue: 'Inténtalo de nuevo.' })
      );
    } finally {
      setIsUploading(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator size="large" color="#D4B13A" />
      </View>
    );
  }

  /**
   * Al elegir un álbum en el selector se pregunta si la tarea adopta su visibilidad y prioridad.
   * Los cambios se aplican en el formulario y se guardan al pulsar «Guardar». Si el usuario cierra
   * la pregunta, se mantiene el álbum anterior.
   */
  const handleSelectAlbum = async (newAlbumId: string | null) => {
    const album = newAlbumId && newAlbumId !== albumId ? albums.find((a) => a.id === newAlbumId) : undefined;
    if (!album) {
      setAlbumId(newAlbumId);
      return;
    }
    const answer = await askAlbumSync(album, [{ visibility, priority }], {
      // En iOS el selector aún se está cerrando: se espera a que termine para abrir la pregunta.
      delayMs: Platform.OS === 'ios' ? 450 : 0,
    });
    if (answer === null) return;
    setAlbumId(album.id);
    if (answer.visibility) setVisibility(answer.visibility);
    if (answer.priority) setPriority(answer.priority);
  };

  const selectedAlbumTitle = albumId
    ? albums.find((a) => a.id === albumId)?.title || t('task_form.album_selected_fallback')
    : null;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]} edges={['top']}>
      <KeyboardAvoidingView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          {/* CABECERA */}
          <View style={styles.header}>
            <Pressable
              style={[
                styles.backButton,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
              onPress={() => goBackOrHome(router)}
              accessibilityLabel={t('common.back', { defaultValue: 'Volver' })}
            >
              <ChevronLeft color={theme.colors.foreground} size={22} strokeWidth={2} />
            </Pressable>
            <PageTitle
              gold={t('task_form.edit_task_gold', { defaultValue: 'Editar' })}
              rest={t('task_form.edit_task_rest', { defaultValue: 'tarea' })}
            />
          </View>

          {/* PORTADA */}
          <View style={styles.section}>
            <SectionTitle
              highlight={t('task_form.section_cover_gold', { defaultValue: 'TU' })}
              rest={t('task_form.section_cover_rest', { defaultValue: 'PORTADA' })}
            />
            <TaskCoverBanner
              coverImage={activeCoverValue}
              taskTitle={title}
              isSquare={isSquare}
              onToggleSquare={() => setIsSquare(!isSquare)}
              onRecrop={(croppedUri) => {
                if (taskPhotos.length > 0) {
                  setTaskPhotos((prev) =>
                    prev.map((p, i) => (i === selectedCoverIndex ? { ...p, uri: croppedUri } : p))
                  );
                }
              }}
              onRemovePhoto={
                taskPhotos.length > 0 ? () => handleRemovePhoto(selectedCoverIndex) : undefined
              }
            />
          </View>

          {/* QUÉ QUIERES LOGRAR */}
          <View style={styles.section}>
            <SectionTitle
              highlight={t('task_form.section_what_gold', { defaultValue: 'QUÉ' })}
              rest={t('task_form.section_what_rest', { defaultValue: 'QUIERES LOGRAR' })}
            />
            <TextInput
              style={[
                styles.titleInput,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  color: theme.colors.foreground,
                },
                isTitleFocused && { borderColor: '#D4B13A' },
              ]}
              placeholder={t('task_form.title_placeholder', { defaultValue: 'Ej. Ver auroras boreales' })}
              placeholderTextColor={theme.colors.foregroundMuted}
              value={title}
              onChangeText={(text) => setTitle(truncateChars(text, 200))}
              onFocus={() => setIsTitleFocused(true)}
              onBlur={() => setIsTitleFocused(false)}
              accessibilityLabel={t('task_form.title_placeholder', { defaultValue: 'Título de la tarea' })}
            />
            {title && getCharCount(title) > 150 ? (
              <Text style={{ alignSelf: 'flex-end', fontSize: 12, color: theme.colors.foregroundMuted, marginTop: 4 }}>
                {getCharCount(title)}/200
              </Text>
            ) : null}
          </View>

          {/* PERSONALIZACIÓN DE COLOR Y FOTOS */}
          <View style={styles.section}>
            <SectionTitle
              highlight={t('task_form.section_color_photos_gold', { defaultValue: 'COLOR Y' })}
              rest={t('task_form.section_color_photos_rest', { defaultValue: 'FOTOS' })}
            />
            <TaskPhotoAndColorPicker
              coverColor={coverColor}
              onChangeColor={setCoverColor}
              photos={taskPhotos}
              selectedCoverIndex={selectedCoverIndex}
              onSelectCoverPhoto={setSelectedCoverIndex}
              onAddPhotos={handleAddPhotos}
              onRemovePhoto={handleRemovePhoto}
              isAdmin={isAdmin}
              taskTitle={title}
            />
          </View>

          {/* DESCRIPCIÓN */}
          <View style={[styles.section, { marginBottom: 4 }]}>
            <SectionTitle
              highlight={t('task_form.section_desc_gold', { defaultValue: 'DESCRIPCIÓN' })}
              rest={t('task_form.section_desc_rest', { defaultValue: 'DE LA TAREA' })}
            />
            <TextInput
              style={[
                styles.descInput,
                {
                  minHeight: 88,
                  textAlignVertical: 'top',
                  fontSize: 16,
                  fontFamily: 'Inter_400Regular',
                  paddingTop: 16,
                  paddingBottom: 16,
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  color: theme.colors.foreground,
                },
                isDescFocused && { borderColor: '#D4B13A' },
              ]}
              placeholder={t('task_form.desc_placeholder', { defaultValue: 'Cuéntanos más sobre esta tarea…' })}
              placeholderTextColor={theme.colors.foregroundMuted}
              value={description}
              onChangeText={(text) => setDescription(truncateChars(text, 1000))}
              onFocus={() => setIsDescFocused(true)}
              onBlur={() => setIsDescFocused(false)}
              multiline
              accessibilityLabel={t('task_form.desc_placeholder', { defaultValue: 'Descripción de la tarea' })}
            />
          </View>

          {/* AJUSTES */}
          <TaskSettingsCard
            locationText={locationText}
            onOpenLocationPicker={() => setIsEditingLocation(true)}
            onClearLocation={() => {
              setLocationText('');
              setLocationLat(null);
              setLocationLng(null);
            }}
            deadline={deadline}
            showDatePicker={showDatePicker}
            onOpenDatePicker={() => setShowDatePicker(true)}
            onDateChange={(date) => {
              setShowDatePicker(Platform.OS === 'ios');
              if (date) setDeadline(date);
            }}
            onClearDate={() => setDeadline(null)}
            albumTitle={selectedAlbumTitle}
            onOpenAlbumPicker={() => setShowAlbumPicker(true)}
            selectedTags={selectedTags}
            onChangeTags={setSelectedTags}
            driveUrl={driveUrl}
            onOpenDriveModal={() => setShowDriveModal(true)}
            onClearDriveUrl={() => setDriveUrl(null)}
            visibilityMode="chips"
            visibilityValue={visibility}
            onChangeVisibilityValue={setVisibility}
          />

          {/* COLABORADORES */}
          <Text style={styles.sectionLabel}>
            <Text style={{ color: '#D4B13A' }}>{t('task_form.section_collaborators', { defaultValue: 'COLABORADORES' })}</Text>
            {selectedCollaborators.length > 0 ? ` · ${selectedCollaborators.length}` : ''}
          </Text>
          <TaskCollaboratorsSection
            selectedCollaborators={selectedCollaborators}
            onOpenPicker={() => setShowCollaboratorPicker(true)}
            onRemoveCollaborator={(collabId) =>
              setSelectedCollaborators((prev) => prev.filter((x) => x.id !== collabId))
            }
          />
        </ScrollView>

        <CollaboratorPickerSheet
          visible={showCollaboratorPicker}
          selected={selectedCollaborators}
          onChange={setSelectedCollaborators}
          onClose={() => setShowCollaboratorPicker(false)}
          excludeIds={existingCollaboratorIds}
        />

        <AlbumPickerSheet
          visible={showAlbumPicker}
          selectedAlbumId={albumId}
          onSelectAlbum={(id) => void handleSelectAlbum(id)}
          onClose={() => setShowAlbumPicker(false)}
        />

        {albumSyncSheet}

        <LocationPickerModal
          visible={isEditingLocation}
          value={locationText}
          onChangeLocation={(loc) => {
            setLocationText(loc?.text ?? '');
            setLocationLat(loc ? loc.lat : null);
            setLocationLng(loc ? loc.lng : null);
          }}
          onClose={() => setIsEditingLocation(false)}
        />

        <GoogleDriveModal
          visible={showDriveModal}
          onClose={() => setShowDriveModal(false)}
          currentUrl={driveUrl}
          onSave={(u) => setDriveUrl(u)}
          canEdit={true}
        />

        {/* BOTTOM BAR */}
        <View
          style={[
            styles.bottomBar,
            {
              backgroundColor: theme.colors.surface,
              borderTopColor: theme.colors.border,
              paddingBottom: Math.max(insets.bottom, 16),
            },
          ]}
        >
          <Pressable
            style={[styles.submitButton, (!title.trim() || isSaving) && { opacity: 0.5 }]}
            onPress={() => void handleSave()}
            disabled={!title.trim() || isSaving}
          >
            {isSaving ? (
              <ActivityIndicator color="#111" />
            ) : (
              <Text style={styles.submitText}>{t('task_form.btn_save_changes', { defaultValue: 'Guardar cambios' })}</Text>
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}