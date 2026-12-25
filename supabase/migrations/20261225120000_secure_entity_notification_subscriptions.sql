-- 20261225120000_secure_entity_notification_subscriptions.sql
--
-- PROBLEMA:
--   La política INSERT de entity_notification_subscribers solo exigía requester_id = auth.uid().
--   El cliente decidía status y owner_id, así que cualquiera podía suscribirse como 'accepted' a
--   una tarea o álbum ajenos, o ponerse como dueño y aprobarse. La política UPDATE también dejaba
--   al suscriptor aceptar su propia solicitud. Los avisos revelaban así títulos privados.
--
-- SOLUCIÓN:
--   1. Un trigger BEFORE fija el dueño real y valida quién puede solicitar y aceptar.
--   2. Los avisos a suscriptores de una tarea solo llegan a quien puede verla.

-- ── 1. Validación de suscripciones ───────────────────────────────────────────

-- Filas con un dueño que no es el real: se corrige y vuelven a necesitar aprobación
UPDATE public.entity_notification_subscribers s
SET owner_id = o.owner_id,
    status = CASE WHEN s.status = 'accepted' AND s.subscriber_id <> o.owner_id THEN 'pending' ELSE s.status END
FROM (
  SELECT e.id, COALESCE(b.user_id, a.owner_id) AS owner_id
  FROM public.entity_notification_subscribers e
  LEFT JOIN public.buckets b ON b.id = e.bucket_id
  LEFT JOIN public.albums a ON a.id = e.album_id
) o
WHERE o.id = s.id AND o.owner_id IS NOT NULL AND s.owner_id <> o.owner_id;

CREATE OR REPLACE FUNCTION public.guard_entity_subscription()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_owner uuid;
BEGIN
  IF NEW.bucket_id IS NOT NULL THEN
    SELECT user_id INTO v_owner FROM public.buckets WHERE id = NEW.bucket_id;
  ELSE
    SELECT owner_id INTO v_owner FROM public.albums WHERE id = NEW.album_id;
  END IF;

  -- El dueño sale siempre de la tarea o el álbum, nunca del cliente
  NEW.owner_id := v_owner;

  -- Operaciones internas (migraciones, service_role). A anon ya lo frenan las políticas RLS.
  IF v_uid IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Cada uno pide para sí mismo; solo el dueño puede invitar a otra persona
    IF NEW.requester_id IS DISTINCT FROM v_uid
       OR (NEW.subscriber_id <> v_uid AND v_owner IS DISTINCT FROM v_uid) THEN
      RAISE EXCEPTION 'No puedes crear esta suscripción' USING ERRCODE = '42501';
    END IF;

    -- Mismo error exista o no el contenido, para no revelar nada
    IF NOT COALESCE(
      CASE WHEN NEW.bucket_id IS NOT NULL THEN public.can_view_bucket(NEW.bucket_id)
           ELSE public.can_view_album(NEW.album_id) END, false) THEN
      RAISE EXCEPTION 'No tienes acceso a este contenido' USING ERRCODE = '42501';
    END IF;

    -- Solo el dueño suscribiéndose a lo suyo queda aceptado sin más
    IF NEW.subscriber_id <> v_owner THEN
      NEW.status := 'pending';
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.target_type <> OLD.target_type
     OR NEW.bucket_id IS DISTINCT FROM OLD.bucket_id
     OR NEW.album_id IS DISTINCT FROM OLD.album_id
     OR NEW.subscriber_id <> OLD.subscriber_id
     OR (NEW.requester_id <> OLD.requester_id AND NEW.requester_id <> v_uid) THEN
    RAISE EXCEPTION 'No puedes modificar esta suscripción' USING ERRCODE = '42501';
  END IF;

  -- Acepta siempre la otra parte: el dueño una solicitud, el suscriptor una invitación del dueño
  IF NEW.status = 'accepted' AND OLD.status <> 'accepted' AND NEW.subscriber_id <> v_owner THEN
    IF NOT (
      (NEW.requester_id = NEW.subscriber_id AND v_uid = v_owner)
      OR (NEW.requester_id = v_owner AND v_uid = NEW.subscriber_id)
    ) THEN
      RAISE EXCEPTION 'No puedes aceptar esta suscripción' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_entity_subscription ON public.entity_notification_subscribers;
CREATE TRIGGER trg_guard_entity_subscription
  BEFORE INSERT OR UPDATE ON public.entity_notification_subscribers
  FOR EACH ROW EXECUTE FUNCTION public.guard_entity_subscription();

-- ── 2. Avisos a suscriptores de una tarea: solo si pueden verla ──────────────
-- Cubre suscripciones anteriores a esta validación y tareas que pasan a ser privadas.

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
          AND public.can_user_view_bucket(NEW.id, subscriber_id)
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
          AND public.can_user_view_bucket(NEW.bucket_id, subscriber_id)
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
          AND public.can_user_view_bucket(NEW.bucket_id, subscriber_id)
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

CREATE OR REPLACE FUNCTION public.handle_new_comment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_owner uuid;
  v_title text;
  v_actor_name text;
  v_is_album boolean := NEW.album_id IS NOT NULL AND NEW.bucket_id IS NULL;
  v_noun text;
  v_notified uuid[] := ARRAY[]::uuid[];
  v_mentioned_id uuid;
  r_mention RECORD;
  r RECORD;
BEGIN
  SELECT COALESCE(display_name, username, 'Alguien') INTO v_actor_name
  FROM public.profiles WHERE id = NEW.user_id;

  IF v_is_album THEN
    SELECT owner_id, title INTO v_owner, v_title FROM public.albums WHERE id = NEW.album_id;
    v_noun := 'álbum';
  ELSIF NEW.bucket_id IS NOT NULL THEN
    SELECT user_id, title INTO v_owner, v_title FROM public.buckets WHERE id = NEW.bucket_id;
    v_noun := 'tarea';
  ELSE
    RETURN NEW;
  END IF;

  -- 1. Menciones (@usuario)
  IF NEW.body ~ '@[a-zA-Z0-9_.-]+' THEN
    FOR r_mention IN (
      SELECT DISTINCT m[1] AS mentioned_username
      FROM regexp_matches(NEW.body, '@([a-zA-Z0-9_.-]+)', 'g') AS m
    ) LOOP
      v_mentioned_id := NULL;
      SELECT id INTO v_mentioned_id
      FROM public.profiles
      WHERE lower(username) = lower(r_mention.mentioned_username);

      IF v_mentioned_id IS NOT NULL
         AND v_mentioned_id != NEW.user_id
         AND NOT (v_mentioned_id = ANY(v_notified)) THEN
        INSERT INTO public.notifications (recipient_id, type, actor_id, bucket_id, album_id, comment_id, content)
        VALUES (
          v_mentioned_id, 'mention', NEW.user_id,
          CASE WHEN v_is_album THEN NULL ELSE NEW.bucket_id END,
          CASE WHEN v_is_album THEN NEW.album_id ELSE NULL END,
          NEW.id,
          v_actor_name || ' te ha mencionado en un comentario en el ' || v_noun || ' "' || COALESCE(v_title, '') || '"'
        );
        v_notified := array_append(v_notified, v_mentioned_id);
      END IF;
    END LOOP;
  END IF;

  -- 2. Dueño de la tarea / álbum
  IF v_owner IS NOT NULL AND v_owner != NEW.user_id AND NOT (v_owner = ANY(v_notified)) THEN
    INSERT INTO public.notifications (recipient_id, type, actor_id, bucket_id, album_id, comment_id, content)
    VALUES (
      v_owner, 'comment', NEW.user_id,
      CASE WHEN v_is_album THEN NULL ELSE NEW.bucket_id END,
      CASE WHEN v_is_album THEN NEW.album_id ELSE NULL END,
      NEW.id,
      v_actor_name || ' ha dejado un comentario en tu ' || v_noun || ' "' || COALESCE(v_title, '') || '"'
    );
    v_notified := array_append(v_notified, v_owner);
  END IF;

  -- 3. Suscriptores aceptados (excluye al autor, al dueño y a los mencionados)
  FOR r IN (
    SELECT subscriber_id
    FROM public.entity_notification_subscribers
    WHERE status = 'accepted'
      AND subscriber_id != NEW.user_id
      AND ((v_is_album AND album_id = NEW.album_id) OR (NOT v_is_album AND bucket_id = NEW.bucket_id))
      AND NOT (subscriber_id = ANY(v_notified))
      AND (v_is_album OR public.can_user_view_bucket(NEW.bucket_id, subscriber_id))
  ) LOOP
    INSERT INTO public.notifications (recipient_id, type, actor_id, bucket_id, album_id, comment_id, content)
    VALUES (
      r.subscriber_id, 'comment', NEW.user_id,
      CASE WHEN v_is_album THEN NULL ELSE NEW.bucket_id END,
      CASE WHEN v_is_album THEN NEW.album_id ELSE NULL END,
      NEW.id,
      v_actor_name || ' ha dejado un comentario en el ' || v_noun || ' "' || COALESCE(v_title, '') || '"'
    );
  END LOOP;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Una notificación fallida nunca debe impedir publicar el comentario
  RAISE WARNING 'handle_new_comment: %', SQLERRM;
  RETURN NEW;
END;
$function$;

NOTIFY pgrst, 'reload schema';
