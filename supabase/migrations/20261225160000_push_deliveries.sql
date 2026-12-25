-- 20261225160000_push_deliveries.sql
--
-- APLICAR ANTES de desplegar la Edge Function push-notifications: usa esta tabla.
--
-- PROBLEMA: cualquiera podía llamar a push-notifications con un aviso inventado y la función lo
-- enviaba al móvil de quien quisiera.
--
-- SOLUCIÓN: la función solo acepta el id de una notificación reciente que exista en la base de
-- datos, y apunta aquí las enviadas para que no se puedan repetir.
-- Sin políticas de RLS: solo la usa el servidor.
CREATE TABLE IF NOT EXISTS public.push_deliveries (
  notification_id uuid PRIMARY KEY REFERENCES public.notifications(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.push_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.push_deliveries TO service_role;

NOTIFY pgrst, 'reload schema';
