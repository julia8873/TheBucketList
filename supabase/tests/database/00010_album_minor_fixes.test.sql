-- Invitaciones a álbumes, etiquetas para seguidores y promoción a colección.
begin;
select plan(17);
insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'min-owner@test.local',    '{"username":"min_owner"}'),
  ('a0000000-0000-4000-8000-000000000002', 'min-follower@test.local', '{"username":"min_follower"}'),
  ('a0000000-0000-4000-8000-000000000003', 'min-other@test.local',    '{"username":"min_other"}'),
  ('a0000000-0000-4000-8000-000000000004', 'min-admin@test.local',    '{"username":"min_admin"}');
update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000004';
insert into public.follows (follower_id, following_id, status) values
  ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'accepted');
insert into public.albums (id, owner_id, title, visibility) values
  ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Seguidores', 'followers'),
  ('d0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Público', 'public');
insert into public.buckets (id, user_id, title, visibility) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Tarea pública', 'public'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Tarea privada', 'private'),
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'Tarea seguidores', 'followers');
insert into public.album_items (album_id, bucket_id)
  select 'd0000000-0000-4000-8000-000000000002', id from public.buckets where id::text like 'b0000000-0000-4000-8000-00000000000%';
with t as (insert into public.tags (user_id, name, color) values ('a0000000-0000-4000-8000-000000000001', 'min-etiqueta-test', '#FFFFFF') returning id)
insert into public.album_tags (album_id, tag_id) select 'd0000000-0000-4000-8000-000000000001', id from t;

-- 1. Invitaciones
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select lives_ok($$insert into public.album_members (album_id, user_id, role, status) values ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'owner', 'accepted')$$, 'la dueña invita');
select is((select status || '/' || role from public.album_members where user_id = 'a0000000-0000-4000-8000-000000000003'), 'pending/member', 'queda pendiente y como miembro');
select lives_ok($$insert into public.album_members (album_id, user_id, role, status) values ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'member', 'pending') on conflict (album_id, user_id) do nothing$$, 'invitar otra vez no falla (compartir varios álbumes)');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
update public.album_members set status = 'accepted' where user_id = auth.uid();
select is((select status from public.album_members where user_id = auth.uid()), 'accepted', 'la persona invitada puede aceptar');
select lives_ok($$insert into public.album_members (album_id, user_id, status) values ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000004', 'accepted')$$, 'un miembro también invita');
select is((select status from public.album_members where user_id = 'a0000000-0000-4000-8000-000000000004'), 'pending', 'y también queda pendiente');
reset role;
delete from public.album_members where album_id = 'd0000000-0000-4000-8000-000000000001';

-- 2. Etiquetas
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select is((select count(*) from public.album_tags where album_id = 'd0000000-0000-4000-8000-000000000001'), 1::bigint, 'una seguidora ve las etiquetas');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
select is((select count(*) from public.album_tags where album_id = 'd0000000-0000-4000-8000-000000000001'), 0::bigint, 'quien no la sigue, no');
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is((select count(*) from public.album_tags where album_id = 'd0000000-0000-4000-8000-000000000001'), 0::bigint, 'sin sesión, tampoco');

-- 3. Promoción
select throws_ok($$select public.promote_album_to_collection('d0000000-0000-4000-8000-000000000002')$$, '42501', null, 'sin sesión no se promociona');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_like($$select public.promote_album_to_collection('d0000000-0000-4000-8000-000000000002')$$, '%Solo los administradores%', 'un usuario normal tampoco');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000004","role":"authenticated"}';
select throws_like($$select public.promote_album_to_collection('d0000000-0000-4000-8000-000000000001')$$, '%álbumes públicos%', 'un álbum no público no se promociona');
select is(public.promote_album_to_collection('d0000000-0000-4000-8000-000000000002'), 'col-album-d0000000-0000-4000-8000-000000000002', 'un admin promociona un álbum público');
select is((select user_id from public.collections where source_album_id = 'd0000000-0000-4000-8000-000000000002'), 'a0000000-0000-4000-8000-000000000001'::uuid, 'a nombre de su dueña');
select is((select jsonb_array_length(tasks) from public.collections where source_album_id = 'd0000000-0000-4000-8000-000000000002'), 1, 'solo con las tareas públicas');
select is((select tasks->0->>'title' from public.collections where source_album_id = 'd0000000-0000-4000-8000-000000000002'), 'Tarea pública', 'y es la correcta');
select lives_ok($$select public.promote_album_to_collection('d0000000-0000-4000-8000-000000000002')$$, 'se puede volver a promocionar');
select * from finish();
rollback;
