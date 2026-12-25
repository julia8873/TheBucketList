-- 20261225130000_close_ownership_and_access_holes.sql
--
-- Las políticas UPDATE comprueban quién edita una fila, pero no qué columnas cambia. Eso permitía
-- mover la propia fila de miembro a un álbum ajeno, apuntar un álbum propio a una tarea ajena o
-- cambiar el dueño de una tarea. Además había lecturas sin control de permisos.

-- ── 1. Columnas de identidad: no se pueden cambiar una vez creada la fila ────

CREATE OR REPLACE FUNCTION public.prevent_identity_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_col text;
BEGIN
  -- Operaciones internas (migraciones, service_role). A anon ya lo frenan las políticas RLS.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  FOREACH v_col IN ARRAY TG_ARGV LOOP
    IF to_jsonb(NEW)->v_col IS DISTINCT FROM to_jsonb(OLD)->v_col THEN
      RAISE EXCEPTION 'No se puede cambiar % en %', v_col, TG_TABLE_NAME USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_identity_change ON public.album_members;
CREATE TRIGGER trg_prevent_identity_change
  BEFORE UPDATE OF album_id, user_id, role ON public.album_members
  FOR EACH ROW EXECUTE FUNCTION public.prevent_identity_change('album_id', 'user_id', 'role');

DROP TRIGGER IF EXISTS trg_prevent_identity_change ON public.album_items;
CREATE TRIGGER trg_prevent_identity_change
  BEFORE UPDATE OF album_id, bucket_id ON public.album_items
  FOR EACH ROW EXECUTE FUNCTION public.prevent_identity_change('album_id', 'bucket_id');

DROP TRIGGER IF EXISTS trg_prevent_identity_change ON public.bucket_collaborators;
CREATE TRIGGER trg_prevent_identity_change
  BEFORE UPDATE OF bucket_id, user_id ON public.bucket_collaborators
  FOR EACH ROW EXECUTE FUNCTION public.prevent_identity_change('bucket_id', 'user_id');

DROP TRIGGER IF EXISTS trg_prevent_identity_change ON public.buckets;
CREATE TRIGGER trg_prevent_identity_change
  BEFORE UPDATE OF user_id ON public.buckets
  FOR EACH ROW EXECUTE FUNCTION public.prevent_identity_change('user_id');

DROP TRIGGER IF EXISTS trg_prevent_identity_change ON public.albums;
CREATE TRIGGER trg_prevent_identity_change
  BEFORE UPDATE OF owner_id ON public.albums
  FOR EACH ROW EXECUTE FUNCTION public.prevent_identity_change('owner_id');

DROP TRIGGER IF EXISTS trg_prevent_identity_change ON public.comments;
CREATE TRIGGER trg_prevent_identity_change
  BEFORE UPDATE OF user_id, bucket_id, album_id ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_identity_change('user_id', 'bucket_id', 'album_id');

-- ── 2. calendar_month: respeta RLS (antes devolvía las tareas de cualquiera) ──

CREATE OR REPLACE FUNCTION public.calendar_month(p_user_id uuid, p_year integer, p_month integer, p_tz text DEFAULT 'UTC'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start_date date;
  v_end_date date;
  v_result jsonb;
BEGIN
  -- First and last day of the month
  v_start_date := make_date(p_year, p_month, 1);
  v_end_date := v_start_date + interval '1 month' - interval '1 day';

  WITH days AS (
    SELECT generate_series(v_start_date, v_end_date, '1 day'::interval)::date AS d
  ),
  month_buckets AS (
    SELECT 
      (deadline AT TIME ZONE p_tz)::date as task_date,
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'title', title,
          'status', status,
          'visibility', visibility,
          'urgency', CASE 
            WHEN status = 'completed' THEN 'none'
            WHEN deadline < now() THEN 'expired'
            WHEN (deadline AT TIME ZONE p_tz)::date = (now() AT TIME ZONE p_tz)::date THEN 'today'
            ELSE 'normal'
          END
        ) ORDER BY created_at
      ) as tasks
    FROM buckets
    WHERE user_id = p_user_id
      AND deadline IS NOT NULL
      AND (deadline AT TIME ZONE p_tz)::date >= v_start_date
      AND (deadline AT TIME ZONE p_tz)::date <= v_end_date
    GROUP BY (deadline AT TIME ZONE p_tz)::date
  )
  SELECT jsonb_agg(
    jsonb_build_object(
      'date', d.d,
      'tasks', COALESCE(mb.tasks, '[]'::jsonb)
    ) ORDER BY d.d
  ) INTO v_result
  FROM days d
  LEFT JOIN month_buckets mb ON d.d = mb.task_date;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

-- ── 3. Administradores: solo por rol, nunca por nombre de usuario ────────────

-- La cuenta principal conserva sus permisos
UPDATE public.profiles SET role = 'admin'
WHERE lower(trim(username)) = 'juliamiralles8873' AND role IS DISTINCT FROM 'admin';

CREATE OR REPLACE FUNCTION public.is_admin(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id AND role = 'admin');
$$;

CREATE OR REPLACE FUNCTION public.notify_admins_on_user_report()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_admin record;
  v_reported_username text;
  v_reporter_username text;
  v_what text;
  v_type text;
BEGIN
  SELECT username INTO v_reported_username FROM public.profiles WHERE id = NEW.reported_user_id;
  SELECT username INTO v_reporter_username FROM public.profiles WHERE id = NEW.reporter_id;

  IF NEW.target_type = 'bucket' THEN
    v_what := 'la tarea "' || COALESCE(NEW.target_title, 'sin título') || '" de @' || COALESCE(v_reported_username, 'alguien');
    v_type := 'content_reported';
  ELSIF NEW.target_type = 'album' THEN
    v_what := 'el álbum "' || COALESCE(NEW.target_title, 'sin título') || '" de @' || COALESCE(v_reported_username, 'alguien');
    v_type := 'content_reported';
  ELSIF NEW.target_type = 'comment' THEN
    v_what := 'un comentario de @' || COALESCE(v_reported_username, 'alguien');
    v_type := 'content_reported';
  ELSE
    v_what := '@' || COALESCE(v_reported_username, 'alguien');
    v_type := 'user_reported';
  END IF;

  FOR v_admin IN
    SELECT id FROM public.profiles
    WHERE role = 'admin'
  LOOP
    -- No notificar al propio administrador que reporta
    CONTINUE WHEN v_admin.id = NEW.reporter_id;

    INSERT INTO public.notifications (recipient_id, actor_id, type, content, is_read)
    VALUES (
      v_admin.id,
      NEW.reporter_id,
      v_type,
      COALESCE('@' || v_reporter_username, 'Un usuario') || ' ha reportado ' || v_what || ': ' || NEW.reason,
      false
    );
  END LOOP;

  RETURN NEW;
END;
$function$;

-- ── 4. Comentarios de álbum: solo para quien puede ver el álbum ──────────────

DROP POLICY IF EXISTS "Comments on albums viewable by everyone" ON public.comments;
DROP POLICY IF EXISTS "Comments viewable by those who can view the bucket" ON public.comments;
DROP POLICY IF EXISTS "Comments viewable by those who can view the content" ON public.comments;
CREATE POLICY "Comments viewable by those who can view the content" ON public.comments
  FOR SELECT USING (
    (bucket_id IS NOT NULL AND public.can_view_bucket(bucket_id))
    OR (album_id IS NOT NULL AND (public.can_view_album(album_id) OR public.is_admin(auth.uid())))
  );

-- Cada política exige un único destino: si no, un comentario con los dos se colaría por la otra
DROP POLICY IF EXISTS "Users can comment on albums" ON public.comments;
CREATE POLICY "Users can comment on albums" ON public.comments
  FOR INSERT WITH CHECK (
    auth.uid() = user_id
    AND album_id IS NOT NULL
    AND bucket_id IS NULL
    AND public.can_view_album(album_id)
  );

DROP POLICY IF EXISTS "Users can comment on visible buckets" ON public.comments;
CREATE POLICY "Users can comment on visible buckets" ON public.comments
  FOR INSERT WITH CHECK (
    auth.uid() = user_id
    AND bucket_id IS NOT NULL
    AND album_id IS NULL
    AND public.can_view_bucket(bucket_id)
  );

-- ── 5. Guardar o marcar como favorito un álbum no da acceso a él ─────────────
-- Los propios, compartidos, públicos y de seguidores ya los cubren sus propias políticas.

DROP POLICY IF EXISTS "Saved albums are viewable by who saved them" ON public.albums;
DROP POLICY IF EXISTS "Favorited albums are viewable by who favorited them" ON public.albums;

NOTIFY pgrst, 'reload schema';
