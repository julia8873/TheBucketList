-- 20261225150000_secure_photo_files.sql
--
-- PROBLEMA (bucket de Storage "photos"):
--   - Cualquier usuario con sesión podía sobrescribir o borrar portadas y avatares ajenos.
--   - Cualquiera, incluso sin sesión, podía listar todos los archivos: así se descubrían las
--     fotos de tareas privadas.
--
-- SOLUCIÓN:
--   - Subir: solo a rutas propias, o a la portada de una tarea que se puede editar.
--   - Sobrescribir: solo quien subió el archivo.
--   - Listar y borrar: quien subió el archivo o puede editar la tarea de la foto.
--
-- Las URLs públicas siguen funcionando: el bucket es público y no pasan por estas políticas.
--
-- RUTAS QUE USA LA APP:
--   <usuario>/<tarea>/<fecha>.jpg y <fecha>_thumb.jpg
--   covers/<usuario o tarea>_<fecha>.jpg
--   album-covers/<usuario>_<fecha>.jpg
--   avatars/<usuario>_<fecha>.jpg

-- ¿Puede el usuario actual guardar un archivo en esta ruta?
CREATE OR REPLACE FUNCTION public.can_write_photo_path(p_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid text := auth.uid()::text;
  v_folder text := split_part(p_name, '/', 1);
  v_id text;
BEGIN
  IF v_uid IS NULL OR p_name IS NULL THEN
    RETURN false;
  END IF;

  IF v_folder = v_uid THEN
    RETURN true;
  END IF;

  v_id := substring(p_name FROM '^(?:covers|album-covers|avatars)/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_[^/]+$');
  IF v_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN v_id = v_uid
    OR (v_folder = 'covers' AND public.can_edit_bucket(v_id::uuid));
END;
$$;

-- ¿Puede el usuario actual listar y borrar este archivo?
CREATE OR REPLACE FUNCTION public.can_manage_photo_file(p_name text, p_owner_id text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid text := auth.uid()::text;
  v_bucket text;
BEGIN
  IF v_uid IS NULL OR p_name IS NULL THEN
    RETURN false;
  END IF;

  IF p_owner_id = v_uid OR split_part(p_name, '/', 1) = v_uid THEN
    RETURN true;
  END IF;

  -- Fotos de una tarea: también sus editores, igual que en la tabla bucket_photos
  v_bucket := substring(p_name FROM '^[0-9a-f-]{36}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[^/]+$');
  RETURN v_bucket IS NOT NULL AND public.can_edit_bucket(v_bucket::uuid);
END;
$$;

REVOKE ALL ON FUNCTION public.can_write_photo_path(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_manage_photo_file(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_write_photo_path(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_manage_photo_file(text, text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Public photos are viewable by everyone" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload photos" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can update photos" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can delete photos" ON storage.objects;

CREATE POLICY "Photo files listable by uploader or task editors"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'photos' AND public.can_manage_photo_file(name, owner_id));

-- Se mantiene el límite de espacio que ya había
CREATE POLICY "Photo files uploadable to own paths"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'photos'
    AND public.can_write_photo_path(name)
    AND coalesce((SELECT p.storage_used_bytes FROM public.profiles p WHERE p.id = auth.uid()), 0) < 524288000
  );

CREATE POLICY "Photo files replaceable by uploader"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'photos' AND owner_id = auth.uid()::text)
  WITH CHECK (bucket_id = 'photos' AND public.can_write_photo_path(name));

CREATE POLICY "Photo files deletable by uploader or task editors"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'photos' AND public.can_manage_photo_file(name, owner_id));
