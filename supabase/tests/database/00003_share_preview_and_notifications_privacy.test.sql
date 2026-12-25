-- Ni la vista previa al compartir ni los avisos de álbum deben revelar contenido no visible.
begin;
select plan(20);

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'vis-owner@test.local',    '{"username":"vis_owner"}'),
  ('a0000000-0000-4000-8000-000000000002', 'vis-follower@test.local', '{"username":"vis_follower"}'),
  ('a0000000-0000-4000-8000-000000000003', 'vis-member@test.local',   '{"username":"vis_member"}');
insert into public.profiles (id, username)
  select id, raw_user_meta_data->>'username' from auth.users where email like 'vis-%@test.local'
  on conflict (id) do nothing;
insert into public.follows (follower_id, following_id) values
  ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001');

insert into public.albums (id, owner_id, title, visibility, cover_path) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Portada', 'public', '{"id":"custom-img","type":"image","uri":"https://x.test/c.jpg"}'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Color', 'public', '{"id":"aurora","type":"gradient","colors":["#000","#111"]}'),
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'Privado', 'private', null),
  ('b0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'Seguidores', 'followers', null);
insert into public.album_members (album_id, user_id, status) values
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003', 'accepted');
insert into public.entity_notification_subscribers (target_type, album_id, subscriber_id, requester_id, owner_id, status)
  select 'album', 'b0000000-0000-4000-8000-000000000002', u::uuid, u::uuid, 'a0000000-0000-4000-8000-000000000001', 'accepted'
  from unnest(array['a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003']) u;

insert into public.buckets (id, user_id, title, visibility) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'tpublica', 'public'),
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'tseguidores', 'followers'),
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'tsecreta', 'private');

create function pg_temp.notifs(p_user text, p_text text) returns bigint language sql as $$
  select count(*) from public.notifications
  where recipient_id = p_user::uuid and type = 'album_update' and content like '%' || p_text || '%'
$$;
create function pg_temp.clear() returns void language sql as $$
  delete from public.notifications where type = 'album_update'
$$;

-- Avisos de la tarea privada: el seguidor no recibe ninguno, el miembro del álbum sí
insert into public.album_items (album_id, bucket_id) values
  ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000002', 'tsecreta'), 0::bigint, 'añadir privada: seguidor sin aviso');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000003', 'tsecreta'), 1::bigint, 'añadir privada: miembro con aviso');

select pg_temp.clear();
update public.buckets set description = 'x' where id = 'c0000000-0000-4000-8000-000000000003';
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000002', 'tsecreta'), 0::bigint, 'editar privada: seguidor sin aviso');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000003', 'tsecreta'), 1::bigint, 'editar privada: miembro con aviso');

select pg_temp.clear();
insert into public.item_subtasks (bucket_id, title) values ('c0000000-0000-4000-8000-000000000003', 'paso');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000002', 'tsecreta'), 0::bigint, 'paso en privada: seguidor sin aviso');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000003', 'tsecreta'), 1::bigint, 'paso en privada: miembro con aviso');

select pg_temp.clear();
insert into public.bucket_photos (bucket_id, user_id, storage_path, thumb_path, size_bytes, thumb_size_bytes, visibility) values
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'secreta.jpg', 's_t.jpg', 1, 1, 'public');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000002', 'tsecreta'), 0::bigint, 'foto en privada: seguidor sin aviso');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000003', 'tsecreta'), 1::bigint, 'foto en privada: miembro con aviso');

-- La foto de una tarea privada no sirve de portada
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is(public.get_share_preview('album', 'b0000000-0000-4000-8000-000000000002')->>'cover_image', null, 'la portada no usa fotos de tareas privadas');
reset role;

select pg_temp.clear();
delete from public.album_items where bucket_id = 'c0000000-0000-4000-8000-000000000003';
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000002', 'tsecreta'), 0::bigint, 'quitar privada: seguidor sin aviso');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000003', 'tsecreta'), 1::bigint, 'quitar privada: miembro con aviso');

-- Las visibles siguen avisando
select pg_temp.clear();
insert into public.album_items (album_id, bucket_id) values
  ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000002');
select is(pg_temp.notifs('a0000000-0000-4000-8000-000000000002', 'tseguidores'), 1::bigint, 'el seguidor sí recibe avisos de tareas que puede ver');
select lives_ok($$delete from public.buckets where id = 'c0000000-0000-4000-8000-000000000002'$$, 'se puede borrar una tarea de un álbum con suscriptores');

-- Vista previa
insert into public.buckets (id, user_id, title, visibility) values
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'tseguidores', 'followers');
insert into public.album_items (album_id, bucket_id) values
  ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001');
insert into public.bucket_photos (bucket_id, user_id, storage_path, thumb_path, size_bytes, thumb_size_bytes, visibility) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'publica.jpg', 'p_t.jpg', 1, 1, 'public');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is(public.get_share_preview('bucket', 'c0000000-0000-4000-8000-000000000001')->>'title', 'tpublica', 'tarea pública con vista previa');
select is(public.get_share_preview('bucket', 'c0000000-0000-4000-8000-000000000003'), '{}'::jsonb, 'tarea privada sin vista previa');
select is(public.get_share_preview('bucket', 'c0000000-0000-4000-8000-000000000002'), '{}'::jsonb, 'tarea para seguidores sin vista previa anónima');
select is(public.get_share_preview('album', 'b0000000-0000-4000-8000-000000000001')->>'cover_image', 'https://x.test/c.jpg', 'álbum con su portada');
select is(public.get_share_preview('album', 'b0000000-0000-4000-8000-000000000002')->>'cover_image', 'publica.jpg', 'sin imagen propia usa una foto pública');
select is(public.get_share_preview('album', 'b0000000-0000-4000-8000-000000000003'), '{}'::jsonb, 'álbum privado sin vista previa');
select is(public.get_share_preview('album', 'b0000000-0000-4000-8000-000000000004'), '{}'::jsonb, 'álbum para seguidores sin vista previa anónima');

select * from finish();
rollback;
