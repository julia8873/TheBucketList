-- 20261225110000_fix_share_preview_and_album_notifications_privacy.sql
--
-- 1. get_share_preview (SECURITY DEFINER, accesible sin sesión) devolvía los datos de cualquier
--    tarea por su ID, aunque fuera privada. Ahora solo devuelve lo que puede ver quien la llama:
--    la web la llama sin sesión, así que solo el contenido público tiene vista previa.
-- 2. Para álbumes fallaba siempre: usaba albums.cover_image, que no existe (es cover_path).
-- 3. Los avisos a suscriptores de un álbum incluían el título de tareas que no pueden ver.

-- ── 1 y 2. Vista previa al compartir ─────────────────────────────────────────

-- URL de la portada de un álbum. cover_path es un JSON {type, uri, ...} o, en datos antiguos, una URL.
CREATE OR REPLACE FUNCTION public.album_cover_url(p_cover_path text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_url text := p_cover_path;
BEGIN
  IF p_cover_path LIKE '{%' THEN
    v_url := CASE WHEN p_cover_path::jsonb->>'type' = 'image' THEN p_cover_path::jsonb->>'uri' END;
  END IF;
  RETURN CASE WHEN v_url ~* '^https?://' THEN v_url END;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_share_preview(p_type text, p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  IF p_type = 'bucket' THEN
    SELECT jsonb_build_object(
      'title', b.title,
      'description', coalesce(b.description, ''),
      'location', coalesce(b.location_text, ''),
      'cover_image', b.cover_image,
      'photo_path', (
        SELECT coalesce(bp.storage_path, bp.thumb_path)
        FROM public.bucket_photos bp
        WHERE bp.bucket_id = b.id
          AND bp.visibility = 'public'
        ORDER BY (bp.id = b.thumbnail_photo_id) DESC NULLS LAST, bp.created_at DESC
        LIMIT 1
      ),
      'creator_username', p.username,
      'creator_name', p.display_name
    ) INTO result
    FROM public.buckets b
    LEFT JOIN public.profiles p ON p.id = b.user_id
    WHERE b.id = p_id
      AND public.can_view_bucket(b.id);

  ELSIF p_type = 'album' THEN
    SELECT jsonb_build_object(
      'title', a.title,
      'description', coalesce(a.description, ''),
      'cover_image', coalesce(
        public.album_cover_url(a.cover_path),
        (
          SELECT bp.storage_path
          FROM public.album_items ai
          JOIN public.bucket_photos bp ON bp.bucket_id = ai.bucket_id
          WHERE ai.album_id = a.id
            AND bp.visibility = 'public'
            AND public.can_view_bucket(ai.bucket_id)
          ORDER BY bp.created_at DESC
          LIMIT 1
        )
      ),
      'creator_username', p.username,
      'creator_name', p.display_name
    ) INTO result
    FROM public.albums a
    LEFT JOIN public.profiles p ON p.id = a.owner_id
    WHERE a.id = p_id
      AND public.can_view_album(a.id)
      AND NOT public.is_suspended(a.owner_id)
      AND (auth.uid() IS NULL OR NOT public.is_blocked_between(a.owner_id, auth.uid()));

  ELSIF p_type = 'profile' THEN
    SELECT jsonb_build_object(
      'title', coalesce(p.display_name, p.username, 'Usuario'),
      'description', coalesce(p.bio, ''),
      'username', p.username,
      'avatar_url', p.avatar_url
    ) INTO result
    FROM public.profiles p
    WHERE p.id = p_id;
  END IF;

  RETURN coalesce(result, '{}'::jsonb);
END;
$$;

-- ── 3. Avisos a suscriptores de álbumes ──────────────────────────────────────

-- Misma regla que can_view_bucket, pero para un usuario cualquiera: en un trigger auth.uid() es
-- quien hace el cambio, no quien recibe el aviso. Si cambia una, hay que cambiar la otra.
CREATE OR REPLACE FUNCTION public.can_user_view_bucket(p_bucket_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.buckets b
    WHERE b.id = p_bucket_id
      AND (
        b.user_id = p_user_id
        OR public.is_admin(p_user_id)
        OR (
          NOT public.is_suspended(b.user_id)
          AND NOT EXISTS (
            SELECT 1 FROM public.blocked_users bu
            WHERE (bu.blocker_id = b.user_id AND bu.blocked_id = p_user_id)
               OR (bu.blocker_id = p_user_id AND bu.blocked_id = b.user_id)
          )
          AND (
            EXISTS (
              SELECT 1 FROM public.bucket_collaborators bc
              WHERE bc.bucket_id = b.id AND bc.user_id = p_user_id
                AND bc.status IN ('pending', 'accepted')
            )
            OR EXISTS (
              SELECT 1 FROM public.album_items ai
              JOIN public.albums a ON a.id = ai.album_id
              WHERE ai.bucket_id = b.id
                AND (
                  a.owner_id = p_user_id
                  OR EXISTS (
                    SELECT 1 FROM public.album_members am
                    WHERE am.album_id = a.id AND am.user_id = p_user_id AND am.status = 'accepted'
                  )
                )
            )
            OR (b.visibility = 'public' AND NOT public.is_private_profile(b.user_id))
            OR (
              b.visibility IN ('public', 'followers')
              AND EXISTS (
                SELECT 1 FROM public.follows f
                WHERE f.follower_id = p_user_id AND f.following_id = b.user_id AND f.status = 'accepted'
              )
            )
          )
        )
      )
  );
$$;

-- Solo para uso interno: permitiría averiguar qué puede ver otra persona
REVOKE ALL ON FUNCTION public.can_user_view_bucket(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_album_subscribers_on_item_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_actor_id uuid;
    v_actor_name text;
    v_album_id uuid;
    v_bucket_id uuid;
    v_album_title text;
    v_bucket_title text;
    v_content text;
    r RECORD;
    v_recent_notif_id uuid;
BEGIN
    v_actor_id := auth.uid();
    
    IF TG_OP = 'INSERT' THEN
        v_album_id := NEW.album_id;
        v_bucket_id := NEW.bucket_id;
    ELSE
        v_album_id := OLD.album_id;
        v_bucket_id := OLD.bucket_id;
    END IF;

    IF v_actor_id IS NULL THEN
        SELECT user_id INTO v_actor_id FROM public.buckets WHERE id = v_bucket_id;
    END IF;

    SELECT COALESCE(display_name, username, 'Alguien') INTO v_actor_name
    FROM public.profiles WHERE id = v_actor_id;

    SELECT title INTO v_album_title FROM public.albums WHERE id = v_album_id;
    SELECT title INTO v_bucket_title FROM public.buckets WHERE id = v_bucket_id;

    -- La tarea se está borrando (cascada): no queda título ni fila a la que enlazar el aviso
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_content := v_actor_name || ' ha añadido la tarea "' || COALESCE(v_bucket_title, '') || '" al álbum "' || COALESCE(v_album_title, '') || '"';
    ELSE
        v_content := v_actor_name || ' ha eliminado la tarea "' || COALESCE(v_bucket_title, '') || '" del álbum "' || COALESCE(v_album_title, '') || '"';
    END IF;

    -- Notify all accepted subscribers of this album (EXCLUDING ACTOR)
    FOR r IN (
        SELECT subscriber_id 
        FROM public.entity_notification_subscribers 
        WHERE album_id = v_album_id 
          AND status = 'accepted'
          AND subscriber_id != v_actor_id
          AND (
            public.can_user_view_bucket(v_bucket_id, subscriber_id)
            -- Al quitarla del álbum, sus miembros ya no la ven a través de él, pero sí la veían
            OR EXISTS (SELECT 1 FROM public.albums a WHERE a.id = v_album_id AND a.owner_id = subscriber_id)
            OR EXISTS (
              SELECT 1 FROM public.album_members am
              WHERE am.album_id = v_album_id AND am.user_id = subscriber_id AND am.status = 'accepted'
            )
          )
    ) LOOP
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r.subscriber_id
          AND album_id = v_album_id
          AND type = 'album_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_content,
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                album_id,
                bucket_id,
                content
            ) VALUES (
                r.subscriber_id,
                v_actor_id,
                'album_update',
                v_album_id,
                v_bucket_id,
                v_content
            );
        END IF;
    END LOOP;

    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_bucket_subscribers_on_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_actor_id uuid;
    v_actor_name text;
    v_content text;
    r RECORD;
    r_alb RECORD;
    v_recent_notif_id uuid;
BEGIN
    v_actor_id := auth.uid();
    IF v_actor_id IS NULL THEN
        v_actor_id := NEW.user_id;
    END IF;

    SELECT COALESCE(display_name, username, 'Alguien') INTO v_actor_name
    FROM public.profiles WHERE id = v_actor_id;

    -- Determine notification message based on what changed
    IF OLD.status != 'completed' AND NEW.status = 'completed' THEN
        v_content := v_actor_name || ' ha completado la tarea: "' || NEW.title || '"';
    ELSIF OLD.status != NEW.status THEN
        v_content := v_actor_name || ' ha cambiado el estado de la tarea "' || NEW.title || '" a: ' || NEW.status;
    ELSIF OLD.title != NEW.title THEN
        v_content := v_actor_name || ' ha renombrado la tarea a: "' || NEW.title || '"';
    ELSIF COALESCE(OLD.description, '') != COALESCE(NEW.description, '') THEN
        v_content := v_actor_name || ' ha actualizado las notas de la tarea: "' || NEW.title || '"';
    ELSIF OLD.deadline IS DISTINCT FROM NEW.deadline THEN
        v_content := v_actor_name || ' ha actualizado la fecha límite de la tarea: "' || NEW.title || '"';
    ELSE
        -- No meaningful user-facing change occurred (e.g. counter, order, internal fields)
        RETURN NEW;
    END IF;

    -- 3a. Send notification to all accepted subscribers of the task (EXCLUDING ACTOR)
    FOR r IN (
        SELECT subscriber_id 
        FROM public.entity_notification_subscribers 
        WHERE bucket_id = NEW.id 
          AND status = 'accepted'
          AND subscriber_id != v_actor_id
    ) LOOP
        -- Check if a recent notification exists for this recipient and bucket (last 2 minutes)
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r.subscriber_id
          AND bucket_id = NEW.id
          AND type = 'bucket_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_content,
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                bucket_id,
                content
            ) VALUES (
                r.subscriber_id,
                v_actor_id,
                'bucket_update',
                NEW.id,
                v_content
            );
        END IF;
    END LOOP;

    -- 3b. Also send notification to all accepted subscribers of any albums containing this task (EXCLUDING ACTOR)
    FOR r_alb IN (
        SELECT DISTINCT ens.subscriber_id, ens.album_id, a.title as album_title
        FROM public.entity_notification_subscribers ens
        JOIN public.album_items ai ON ai.album_id = ens.album_id
        JOIN public.albums a ON a.id = ens.album_id
        WHERE ai.bucket_id = NEW.id
          AND ens.status = 'accepted'
          AND ens.subscriber_id != v_actor_id
          AND public.can_user_view_bucket(NEW.id, ens.subscriber_id)
    ) LOOP
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r_alb.subscriber_id
          AND album_id = r_alb.album_id
          AND bucket_id = NEW.id
          AND type = 'album_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_actor_name || ' ha actualizado la tarea "' || NEW.title || '" en el álbum "' || r_alb.album_title || '"',
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                album_id,
                bucket_id,
                content
            ) VALUES (
                r_alb.subscriber_id,
                v_actor_id,
                'album_update',
                r_alb.album_id,
                NEW.id,
                v_actor_name || ' ha actualizado la tarea "' || NEW.title || '" en el álbum "' || r_alb.album_title || '"'
            );
        END IF;
    END LOOP;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_subscribers_on_photo_added()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_actor_id uuid;
    v_actor_name text;
    v_bucket_title text;
    v_content text;
    r RECORD;
    r_alb RECORD;
    v_recent_notif_id uuid;
BEGIN
    v_actor_id := auth.uid();
    IF v_actor_id IS NULL THEN
        v_actor_id := NEW.user_id;
    END IF;

    SELECT COALESCE(display_name, username, 'Alguien') INTO v_actor_name
    FROM public.profiles WHERE id = v_actor_id;

    SELECT title INTO v_bucket_title FROM public.buckets WHERE id = NEW.bucket_id;

    v_content := v_actor_name || ' ha añadido fotos a la tarea: "' || COALESCE(v_bucket_title, '') || '"';

    -- Notify task subscribers (EXCLUDING ACTOR)
    FOR r IN (
        SELECT subscriber_id 
        FROM public.entity_notification_subscribers 
        WHERE bucket_id = NEW.bucket_id 
          AND status = 'accepted'
          AND subscriber_id != v_actor_id
    ) LOOP
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r.subscriber_id
          AND bucket_id = NEW.bucket_id
          AND type = 'bucket_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_content,
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                bucket_id,
                content
            ) VALUES (
                r.subscriber_id,
                v_actor_id,
                'bucket_update',
                NEW.bucket_id,
                v_content
            );
        END IF;
    END LOOP;

    -- Notify containing album subscribers (EXCLUDING ACTOR)
    FOR r_alb IN (
        SELECT DISTINCT ens.subscriber_id, ens.album_id, a.title as album_title
        FROM public.entity_notification_subscribers ens
        JOIN public.album_items ai ON ai.album_id = ens.album_id
        JOIN public.albums a ON a.id = ens.album_id
        WHERE ai.bucket_id = NEW.bucket_id
          AND ens.status = 'accepted'
          AND ens.subscriber_id != v_actor_id
          AND public.can_user_view_bucket(NEW.bucket_id, ens.subscriber_id)
    ) LOOP
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r_alb.subscriber_id
          AND album_id = r_alb.album_id
          AND bucket_id = NEW.bucket_id
          AND type = 'album_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_actor_name || ' ha añadido fotos a la tarea "' || COALESCE(v_bucket_title, '') || '" en el álbum "' || r_alb.album_title || '"',
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                album_id,
                bucket_id,
                content
            ) VALUES (
                r_alb.subscriber_id,
                v_actor_id,
                'album_update',
                r_alb.album_id,
                NEW.bucket_id,
                v_actor_name || ' ha añadido fotos a la tarea "' || COALESCE(v_bucket_title, '') || '" en el álbum "' || r_alb.album_title || '"'
            );
        END IF;
    END LOOP;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_subscribers_on_subtask_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_actor_id uuid;
    v_actor_name text;
    v_bucket_title text;
    v_content text;
    r RECORD;
    r_alb RECORD;
    v_recent_notif_id uuid;
BEGIN
    v_actor_id := auth.uid();
    IF v_actor_id IS NULL THEN
        SELECT user_id INTO v_actor_id FROM public.buckets WHERE id = NEW.bucket_id;
    END IF;

    SELECT COALESCE(display_name, username, 'Alguien') INTO v_actor_name
    FROM public.profiles WHERE id = v_actor_id;

    SELECT title INTO v_bucket_title FROM public.buckets WHERE id = NEW.bucket_id;

    IF TG_OP = 'INSERT' THEN
        v_content := v_actor_name || ' ha añadido un paso a la tarea "' || COALESCE(v_bucket_title, '') || '": "' || NEW.title || '"';
    ELSIF OLD.done = false AND NEW.done = true THEN
        v_content := v_actor_name || ' ha completado un paso en la tarea "' || COALESCE(v_bucket_title, '') || '": "' || NEW.title || '"';
    ELSE
        RETURN NEW;
    END IF;

    -- Notify task subscribers (EXCLUDING ACTOR)
    FOR r IN (
        SELECT subscriber_id 
        FROM public.entity_notification_subscribers 
        WHERE bucket_id = NEW.bucket_id 
          AND status = 'accepted'
          AND subscriber_id != v_actor_id
    ) LOOP
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r.subscriber_id
          AND bucket_id = NEW.bucket_id
          AND type = 'bucket_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_content,
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                bucket_id,
                content
            ) VALUES (
                r.subscriber_id,
                v_actor_id,
                'bucket_update',
                NEW.bucket_id,
                v_content
            );
        END IF;
    END LOOP;

    -- Notify containing album subscribers (EXCLUDING ACTOR)
    FOR r_alb IN (
        SELECT DISTINCT ens.subscriber_id, ens.album_id, a.title as album_title
        FROM public.entity_notification_subscribers ens
        JOIN public.album_items ai ON ai.album_id = ens.album_id
        JOIN public.albums a ON a.id = ens.album_id
        WHERE ai.bucket_id = NEW.bucket_id
          AND ens.status = 'accepted'
          AND ens.subscriber_id != v_actor_id
          AND public.can_user_view_bucket(NEW.bucket_id, ens.subscriber_id)
    ) LOOP
        SELECT id INTO v_recent_notif_id
        FROM public.notifications
        WHERE recipient_id = r_alb.subscriber_id
          AND album_id = r_alb.album_id
          AND bucket_id = NEW.bucket_id
          AND type = 'album_update'
          AND created_at > (now() - interval '2 minutes')
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_recent_notif_id IS NOT NULL THEN
            UPDATE public.notifications
            SET content = v_content,
                actor_id = v_actor_id,
                created_at = now()
            WHERE id = v_recent_notif_id;
        ELSE
            INSERT INTO public.notifications (
                recipient_id,
                actor_id,
                type,
                album_id,
                bucket_id,
                content
            ) VALUES (
                r_alb.subscriber_id,
                v_actor_id,
                'album_update',
                r_alb.album_id,
                NEW.bucket_id,
                v_content
            );
        END IF;
    END LOOP;

    RETURN NEW;
END;
$function$;

NOTIFY pgrst, 'reload schema';
