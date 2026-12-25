-- 20261225100000_respect_task_visibility_in_albums.sql
--
-- PROBLEMA:
--   Desde 20261020080000, poder ver un álbum daba acceso a TODAS sus tareas, también a las
--   privadas. Un álbum público o para seguidores filtraba así las tareas privadas que contenía.
--
-- SOLUCIÓN:
--   La visibilidad del álbum ya no amplía la de sus tareas. Una tarea la ven su dueño, sus
--   colaboradores, el dueño y los miembros aceptados del álbum, y quien permita su propia
--   visibilidad (pública / seguidores).

-- 1. buckets: sin la rama "está en un álbum que puedo ver"
DROP POLICY IF EXISTS "Buckets are viewable based on visibility" ON public.buckets;
CREATE POLICY "Buckets are viewable based on visibility" ON public.buckets FOR SELECT USING (
  user_id = auth.uid() OR
  public.is_admin(auth.uid()) OR
  (
    NOT public.is_suspended(user_id)
    AND (auth.uid() IS NULL OR NOT public.is_blocked_between(user_id, auth.uid()))
    AND (
      visibility = 'public' OR
      (visibility = 'followers' AND public.is_following(user_id)) OR
      EXISTS (
        SELECT 1 FROM public.bucket_collaborators bc
        WHERE bc.bucket_id = public.buckets.id
          AND bc.user_id = auth.uid()
          AND bc.status IN ('pending', 'accepted')
      ) OR
      public.is_bucket_in_member_album(public.buckets.id)
    )
  )
);

-- 2. can_view_bucket (comentarios y reacciones): misma regla
CREATE OR REPLACE FUNCTION public.can_view_bucket(p_bucket_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
DECLARE
  v_bucket public.buckets%ROWTYPE;
  v_uid uuid := auth.uid();
BEGIN
  IF p_bucket_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_bucket FROM public.buckets WHERE id = p_bucket_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- 1. Owner can always view
  IF v_uid IS NOT NULL AND v_bucket.user_id = v_uid THEN
    RETURN true;
  END IF;

  -- 2. Admin can always view
  IF v_uid IS NOT NULL AND public.is_admin(v_uid) THEN
    RETURN true;
  END IF;

  -- 3. If owner is suspended or there is mutual block, cannot view
  IF public.is_suspended(v_bucket.user_id) THEN
    RETURN false;
  END IF;

  IF v_uid IS NOT NULL AND public.is_blocked_between(v_bucket.user_id, v_uid) THEN
    RETURN false;
  END IF;

  -- 4. Direct collaborators (accepted or pending)
  IF v_uid IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.bucket_collaborators bc
    WHERE bc.bucket_id = p_bucket_id
      AND bc.user_id = v_uid
      AND bc.status IN ('pending', 'accepted')
  ) THEN
    RETURN true;
  END IF;

  -- 5. Owner or accepted member of an album that contains the bucket
  IF v_uid IS NOT NULL AND public.is_bucket_in_member_album(p_bucket_id) THEN
    RETURN true;
  END IF;

  -- 6. If account is private, only followers can view
  IF public.is_private_profile(v_bucket.user_id) THEN
    RETURN v_uid IS NOT NULL AND public.is_following(v_bucket.user_id);
  END IF;

  -- 7. Public profile account: check task visibility
  IF v_bucket.visibility = 'public' THEN
    RETURN true;
  END IF;

  IF v_bucket.visibility = 'followers' THEN
    RETURN v_uid IS NOT NULL AND public.is_following(v_bucket.user_id);
  END IF;

  RETURN false;
END;
$$;

-- 3. album_progress: contar solo las tareas que el usuario puede ver, para que el total
--    coincida con la lista y no revele cuántas tareas privadas hay
CREATE OR REPLACE VIEW public.album_progress WITH (security_invoker = true) AS
SELECT
  a.id AS album_id,
  COUNT(b.id) AS total_tasks,
  SUM(CASE WHEN b.status = 'completed' THEN 1 ELSE 0 END) AS completed_tasks
FROM public.albums a
LEFT JOIN public.album_items ai ON a.id = ai.album_id
LEFT JOIN public.buckets b ON ai.bucket_id = b.id
GROUP BY a.id;

NOTIFY pgrst, 'reload schema';
