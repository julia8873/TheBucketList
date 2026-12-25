-- 20261225180000_album_minor_fixes.sql

-- 1. Invitar a un álbum: la otra persona siempre tiene que aceptar.
--    Antes se la podía añadir ya aceptada, o con el rol "owner".
CREATE OR REPLACE FUNCTION public.album_members_force_pending()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Sin usuario autenticado (seed, servidor, tareas internas) se respeta lo que llega
  IF auth.uid() IS NOT NULL AND NEW.user_id IS DISTINCT FROM auth.uid() THEN
    NEW.status := 'pending';
    NEW.role := 'member';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_album_members_force_pending ON public.album_members;
CREATE TRIGGER trg_album_members_force_pending
  BEFORE INSERT ON public.album_members
  FOR EACH ROW EXECUTE FUNCTION public.album_members_force_pending();

-- 2. Etiquetas de un álbum: las ve quien puede ver el álbum (faltaban los seguidores).
--    La subconsulta ya aplica las políticas de albums.
DROP POLICY IF EXISTS "Users can view album_tags" ON public.album_tags;
CREATE POLICY "Users can view album_tags"
  ON public.album_tags FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.albums a WHERE a.id = album_tags.album_id));

-- 3. Promocionar un álbum a colección: fallaba siempre porque usaba albums.user_id, que no existe.
--    Las colecciones las ve todo el mundo: solo álbumes públicos y solo sus tareas públicas.
CREATE OR REPLACE FUNCTION public.promote_album_to_collection(
  p_album_id uuid,
  p_category text DEFAULT 'general',
  p_badge text DEFAULT '⭐ Destacada',
  p_emoji text DEFAULT '🌟'
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_album public.albums%ROWTYPE;
  v_owner public.profiles%ROWTYPE;
  v_tasks jsonb;
  v_new_id text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Solo los administradores pueden promocionar álbumes a colecciones';
  END IF;

  SELECT * INTO v_album FROM public.albums WHERE id = p_album_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El álbum especificado no existe';
  END IF;
  IF v_album.visibility IS DISTINCT FROM 'public' THEN
    RAISE EXCEPTION 'Solo se pueden promocionar álbumes públicos';
  END IF;

  SELECT * INTO v_owner FROM public.profiles WHERE id = v_album.owner_id;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'title', b.title,
        'description', coalesce(b.description, ''),
        'priority', coalesce(b.priority, 'medium')
      ) ORDER BY ai.position ASC, b.created_at ASC
    ),
    '[]'::jsonb
  ) INTO v_tasks
  FROM public.album_items ai
  JOIN public.buckets b ON b.id = ai.bucket_id
  WHERE ai.album_id = p_album_id
    AND b.visibility = 'public'
    AND NOT public.is_private_profile(b.user_id)
    AND NOT public.is_suspended(b.user_id);

  v_new_id := 'col-album-' || p_album_id::text;

  INSERT INTO public.collections (
    id, title, description, category, badge, emoji, gradient_colors, cover_path,
    author_name, is_official, author_avatar, user_id, tags, tasks, source_album_id
  )
  VALUES (
    v_new_id,
    v_album.title,
    coalesce(v_album.description, 'Colección de la comunidad creada a partir de un álbum compartido.'),
    coalesce(p_category, 'general'),
    coalesce(p_badge, '⭐ Destacada'),
    coalesce(p_emoji, '🌟'),
    '["#1E1E1E", "#333333"]'::jsonb,
    v_album.cover_path,
    coalesce(v_owner.display_name, v_owner.username, 'Comunidad'),
    false,
    v_owner.avatar_url,
    v_album.owner_id,
    ARRAY[]::text[],
    v_tasks,
    p_album_id
  )
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    tasks = EXCLUDED.tasks,
    cover_path = EXCLUDED.cover_path,
    updated_at = now();

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.promote_album_to_collection(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_album_to_collection(uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
