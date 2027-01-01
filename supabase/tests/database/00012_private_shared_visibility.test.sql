-- Lo privado compartido: lo leen quienes han aceptado colaborar y nadie más.
begin;
select plan(11);
insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'psv-owner@test.local',  '{"username":"psv_owner"}'),
  ('a0000000-0000-4000-8000-000000000002', 'psv-collab@test.local', '{"username":"psv_collab"}'),
  ('a0000000-0000-4000-8000-000000000003', 'psv-other@test.local',  '{"username":"psv_other"}');
insert into public.follows (follower_id, following_id, status) values
  ('a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'accepted');
insert into public.albums (id, owner_id, title, visibility) values
  ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Álbum privado', 'private');
insert into public.buckets (id, user_id, title, visibility) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Privada en el álbum', 'private'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Privada compartida', 'private'),
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'Privada sin compartir', 'private');
insert into public.album_items (album_id, bucket_id) values
  ('d0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001');
insert into public.album_members (album_id, user_id, role, status) values
  ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'member', 'accepted');
insert into public.bucket_collaborators (bucket_id, user_id, status) values
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'accepted');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select is((select count(*) from public.album_members where user_id = auth.uid() and status = 'accepted'), 1::bigint, 'la colaboradora ve su participación');
select is((select count(*) from public.albums where owner_id = 'a0000000-0000-4000-8000-000000000001'), 1::bigint, 've el álbum privado');
select is((select total_tasks from public.album_progress where album_id = 'd0000000-0000-4000-8000-000000000001'), 1::bigint, 'y su progreso');
select is((select count(*) from public.album_items where bucket_id = 'b0000000-0000-4000-8000-000000000001'), 1::bigint, 've que la tarea está en el álbum');
select is((select count(*) from public.buckets where id = 'b0000000-0000-4000-8000-000000000001'), 1::bigint, 've la tarea privada del álbum');
select is((select count(*) from public.buckets where id = 'b0000000-0000-4000-8000-000000000002'), 1::bigint, 've la tarea privada en la que colabora');
select is((select count(*) from public.buckets where id = 'b0000000-0000-4000-8000-000000000003'), 0::bigint, 'no ve las demás privadas');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
select is((select count(*) from public.albums where owner_id = 'a0000000-0000-4000-8000-000000000001'), 0::bigint, 'una seguidora no ve el álbum');
select is((select count(*) from public.buckets where user_id = 'a0000000-0000-4000-8000-000000000001'), 0::bigint, 'ni ninguna tarea privada');
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is((select count(*) from public.albums where owner_id = 'a0000000-0000-4000-8000-000000000001'), 0::bigint, 'sin sesión no se ve el álbum');
select is((select count(*) from public.buckets where user_id = 'a0000000-0000-4000-8000-000000000001'), 0::bigint, 'ni las tareas');
select * from finish();
rollback;
