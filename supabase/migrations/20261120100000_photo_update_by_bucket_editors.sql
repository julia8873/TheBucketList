-- 20261120100000_photo_update_by_bucket_editors.sql
-- Cualquiera que pueda editar la tarea (propietario, colaborador aceptado o miembro de un álbum
-- que la contiene) puede editar sus fotos: título, fechas, visibilidad y recorte.
-- can_edit_bucket() ya cubre esos tres casos.

DROP POLICY IF EXISTS "Users can update own photos" ON public.bucket_photos;

CREATE POLICY "Editors can update bucket photos" ON public.bucket_photos
  FOR UPDATE
  USING (auth.uid() = user_id OR public.can_edit_bucket(bucket_id))
  WITH CHECK (auth.uid() = user_id OR public.can_edit_bucket(bucket_id));

-- Un editor no puede reasignar la foto a otra persona ni moverla a otra tarea.
CREATE OR REPLACE FUNCTION public.keep_bucket_photo_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'No se puede cambiar el autor de una foto';
  END IF;
  IF NEW.bucket_id IS DISTINCT FROM OLD.bucket_id THEN
    RAISE EXCEPTION 'No se puede mover una foto a otra tarea';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_keep_bucket_photo_owner ON public.bucket_photos;
CREATE TRIGGER trg_keep_bucket_photo_owner
  BEFORE UPDATE ON public.bucket_photos
  FOR EACH ROW EXECUTE FUNCTION public.keep_bucket_photo_owner();
