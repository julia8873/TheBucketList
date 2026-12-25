-- La visibilidad de un álbum no debe dar acceso a las tareas privadas que contiene.
begin;
select plan(12);

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'vis-owner@test.local',    '{"username":"vis_owner"}'),
  ('a0000000-0000-4000-8000-000000000002', 'vis-follower@test.local', '{"username":"vis_follower"}'),
  ('a0000000-0000-4000-8000-000000000003', 'vis-member@test.local',   '{"username":"vis_member"}'),
  ('a0000000-0000-4000-8000-000000000004', 'vis-stranger@test.local', '{"username":"vis_stranger"}');
insert into public.profiles (id, username)
  select id, raw_user_meta_data->>'username' from auth.users where email like 'vis-%@test.local'
  on conflict (id) do nothing;

insert into public.follows (follower_id, following_id) values
  ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001');

insert into public.albums (id, owner_id, title, visibility) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Followers', 'followers'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Public', 'public');
insert into public.album_members (album_id, user_id, status) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'accepted');

insert into public.buckets (id, user_id, title, visibility) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'public', 'public'),
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'followers', 'followers'),
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'private', 'private');
insert into public.album_items (album_id, bucket_id)
  select a.id, b.id from public.albums a, public.buckets b
  where a.id::text like 'b0000000-0000-4000-8000-%' and b.id::text like 'c0000000-0000-4000-8000-%';

create function pg_temp.visible_tasks() returns text language sql as $$
  select coalesce(string_agg(title, ',' order by title), '') from public.buckets
  where id::text like 'c0000000-0000-4000-8000-%'
$$;
create function pg_temp.total(p_album uuid) returns bigint language sql as $$
  select total_tasks from public.album_progress where album_id = p_album
$$;

set local role authenticated;

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select is(pg_temp.visible_tasks(), 'followers,public', 'el seguidor no ve la tarea privada');
select is(public.can_view_bucket('c0000000-0000-4000-8000-000000000003'), false, 'el seguidor no accede a sus comentarios');
select is(public.can_view_bucket('c0000000-0000-4000-8000-000000000002'), true, 'el seguidor accede a la tarea para seguidores');
select is(pg_temp.total('b0000000-0000-4000-8000-000000000001'), 2::bigint, 'el contador del seguidor excluye la privada');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000004","role":"authenticated"}';
select is(pg_temp.visible_tasks(), 'public', 'un desconocido solo ve la tarea pública');
select is(public.can_view_bucket('c0000000-0000-4000-8000-000000000003'), false, 'un desconocido no accede a la privada');
select is(pg_temp.total('b0000000-0000-4000-8000-000000000002'), 1::bigint, 'el contador del desconocido solo cuenta la pública');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
select is(pg_temp.visible_tasks(), 'followers,private,public', 'el colaborador del álbum ve todas');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select is(pg_temp.visible_tasks(), 'followers,private,public', 'el dueño ve todas');
select is(pg_temp.total('b0000000-0000-4000-8000-000000000001'), 3::bigint, 'el contador del dueño las incluye todas');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is(pg_temp.visible_tasks(), 'public', 'un anónimo solo ve la tarea pública');
select is(public.can_view_bucket('c0000000-0000-4000-8000-000000000003'), false, 'un anónimo no accede a la privada');

select * from finish();
rollback;
