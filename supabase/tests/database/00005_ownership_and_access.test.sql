-- Un usuario no puede apropiarse de contenido ajeno ni leerlo por vías indirectas.
begin;
select plan(29);

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'vis-victim@test.local', '{"username":"vis_victim"}'),
  ('a0000000-0000-4000-8000-000000000002', 'vis-atk@test.local',    '{"username":"vis_atk"}'),
  ('a0000000-0000-4000-8000-000000000003', 'vis-friend@test.local', '{"username":"vis_friend"}');
insert into public.profiles (id, username)
  select id, raw_user_meta_data->>'username' from auth.users where email like 'vis-%@test.local'
  on conflict (id) do nothing;
insert into public.albums (id, owner_id, title, visibility) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'secreto', 'private'),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'atacante', 'private'),
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'publico', 'public');
insert into public.buckets (id, user_id, title, visibility, deadline) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'secreta', 'private', '2026-06-15 12:00+00'),
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'del atacante', 'private', null),
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'compartida', 'private', null);
insert into public.album_items (album_id, bucket_id) values
  ('b0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001'),
  ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000002');
insert into public.album_members (album_id, user_id, status) values
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'accepted'),
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'pending');
insert into public.bucket_collaborators (bucket_id, user_id, status, origin) values
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002', 'pending', 'invite');
insert into public.comments (id, album_id, user_id, body) values
  ('e0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'privado'),
  ('e0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'publico');

create function pg_temp.cal() returns text language sql as $$
  select coalesce(jsonb_path_query_array(public.calendar_month('a0000000-0000-4000-8000-000000000001', 2026, 6), '$[*].tasks[*].title')::text, '')
$$;

-- ── Atacante ──
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';

select throws_ok($$update public.album_members set album_id = 'b0000000-0000-4000-8000-000000000001' where user_id = auth.uid()$$, '42501', null, 'no mueve su membresía a otro álbum');
select throws_ok($$update public.album_members set role = 'owner' where user_id = auth.uid()$$, '42501', null, 'no cambia su rol');
select throws_ok($$update public.album_items set bucket_id = 'c0000000-0000-4000-8000-000000000001' where album_id = 'b0000000-0000-4000-8000-000000000002'$$, '42501', null, 'no apunta su álbum a una tarea ajena');
select throws_ok($$update public.bucket_collaborators set bucket_id = 'c0000000-0000-4000-8000-000000000001', status = 'accepted' where user_id = auth.uid()$$, '42501', null, 'no mueve una invitación a otra tarea');
select is((select count(*) from public.buckets where title = 'secreta'), 0::bigint, 'no ve la tarea privada');
select is((select count(*) from public.albums where title = 'secreto'), 0::bigint, 'no ve el álbum privado');
select is(pg_temp.cal(), '[]', 'no ve el calendario ajeno');

insert into public.user_saved_albums (user_id, album_id) values (auth.uid(), 'b0000000-0000-4000-8000-000000000001');
insert into public.user_favorites (user_id, album_id) values (auth.uid(), 'b0000000-0000-4000-8000-000000000001');
select is((select count(*) from public.albums where title = 'secreto'), 0::bigint, 'guardarlo o marcarlo favorito no da acceso');

select is((select string_agg(body, ',') from public.comments where album_id::text like 'b0000000-0000-4000-8000-%'), 'publico', 'solo lee comentarios de álbumes que puede ver');
select throws_ok($$insert into public.comments (album_id, user_id, body) values ('b0000000-0000-4000-8000-000000000001', auth.uid(), 'x')$$, '42501', null, 'no comenta en un álbum privado ajeno');
select throws_ok($$insert into public.comments (album_id, bucket_id, user_id, body) values ('b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', auth.uid(), 'x')$$, '42501', null, 'no se cuela con dos destinos');
select lives_ok($$insert into public.comments (album_id, user_id, body) values ('b0000000-0000-4000-8000-000000000003', auth.uid(), 'hola')$$, 'comenta en un álbum público');
select throws_ok($$update public.comments set album_id = 'b0000000-0000-4000-8000-000000000001' where user_id = auth.uid()$$, '42501', null, 'no mueve su comentario a otro álbum');

update public.profiles set username = 'juliamiralles8873' where id = auth.uid()
  and not exists (select 1 from public.profiles where lower(username) = 'juliamiralles8873');
select is(public.is_admin(auth.uid()), false, 'el nombre de usuario no da permisos de admin');

-- ── Colaborador legítimo ──
select lives_ok($$update public.bucket_collaborators set status = 'accepted' where user_id = auth.uid()$$, 'acepta su invitación a una tarea');
select lives_ok($$update public.buckets set title = 'editada' where id = 'c0000000-0000-4000-8000-000000000003'$$, 'el colaborador puede editar la tarea');
select is((select title from public.buckets where id = 'c0000000-0000-4000-8000-000000000003'), 'editada', 'la edición se guarda');
select throws_ok($$update public.buckets set user_id = auth.uid() where id = 'c0000000-0000-4000-8000-000000000003'$$, '42501', null, 'pero no quedarse la tarea');
select lives_ok($$update public.album_items set position = 5 where album_id = 'b0000000-0000-4000-8000-000000000002'$$, 'se puede reordenar un álbum');
select lives_ok($$insert into public.album_items (album_id, bucket_id, position) values ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000002', 7)
  on conflict (album_id, bucket_id) do update set album_id = excluded.album_id, bucket_id = excluded.bucket_id, position = excluded.position$$, 'el upsert de la app sigue funcionando');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
select lives_ok($$update public.album_members set status = 'accepted' where user_id = auth.uid()$$, 'acepta su invitación a un álbum');
select is((select count(*) from public.albums where title = 'secreto'), 1::bigint, 'el miembro ve el álbum');
select is((select count(*) from public.comments where body = 'privado'), 1::bigint, 'el miembro lee sus comentarios');
select lives_ok($$update public.albums set title = 'secreto' where id = 'b0000000-0000-4000-8000-000000000001'$$, 'el miembro edita el álbum');
select throws_ok($$update public.albums set owner_id = auth.uid() where id = 'b0000000-0000-4000-8000-000000000001'$$, '42501', null, 'pero no quedárselo');

-- ── Dueño, admin y anónimo ──
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select is(pg_temp.cal(), '["secreta"]', 'el dueño ve su calendario');
reset role;
set local request.jwt.claims = '';
update public.profiles set role = 'admin' where id = 'a0000000-0000-4000-8000-000000000001';
select is(public.is_admin('a0000000-0000-4000-8000-000000000001'), true, 'el rol admin sigue funcionando');
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is(pg_temp.cal(), '[]', 'un anónimo no ve calendarios privados');
select is((select count(*) from public.comments where body = 'privado'), 0::bigint, 'un anónimo no lee comentarios de álbumes privados');

select * from finish();
rollback;
