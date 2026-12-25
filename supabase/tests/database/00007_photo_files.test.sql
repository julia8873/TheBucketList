-- Los archivos de fotos, portadas y avatares solo los gestiona quien debe.
begin;
select plan(22);

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'file-victim@test.local', '{"username":"file_victim"}'),
  ('a0000000-0000-4000-8000-000000000002', 'file-other@test.local',  '{"username":"file_other"}'),
  ('a0000000-0000-4000-8000-000000000003', 'file-collab@test.local', '{"username":"file_collab"}');
insert into public.buckets (id, user_id, title, visibility) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Privada', 'private');
insert into public.bucket_collaborators (bucket_id, user_id, status) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000003', 'accepted');

create temp table f (name text);
grant select on f to authenticated, anon;
insert into f values
  ('a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/1.jpg'),
  ('covers/a0000000-0000-4000-8000-000000000001_1.jpg'),
  ('covers/b0000000-0000-4000-8000-000000000001_1.jpg'),
  ('album-covers/a0000000-0000-4000-8000-000000000001_1.jpg'),
  ('avatars/a0000000-0000-4000-8000-000000000001_1.jpg');

-- La dueña sube con todas las rutas que usa la app
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select lives_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) select 'photos', name, auth.uid(), auth.uid()::text from f$$, 'la dueña sube fotos, portadas y avatar');
select is((select count(*) from storage.objects where name in (select name from f)), 5::bigint, 'y ve sus archivos');

-- Otra persona con sesión
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select is((select count(*) from storage.objects where name in (select name from f)), 0::bigint, 'otra persona no lista los archivos');
with u as (update storage.objects set metadata = '{}' where name in (select name from f) returning 1)
select is((select count(*) from u), 0::bigint, 'ni los sobrescribe');
set local storage.allow_delete_query = 'true';
with d as (delete from storage.objects where name in (select name from f) returning 1)
select is((select count(*) from d), 0::bigint, 'ni los borra');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'avatars/a0000000-0000-4000-8000-000000000001_2.jpg', auth.uid(), auth.uid()::text)$$, '42501', null, 'no sube avatares a nombre de otra');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'album-covers/a0000000-0000-4000-8000-000000000001_2.jpg', auth.uid(), auth.uid()::text)$$, '42501', null, 'ni portadas de álbum');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'covers/b0000000-0000-4000-8000-000000000001_2.jpg', auth.uid(), auth.uid()::text)$$, '42501', null, 'ni portadas de una tarea ajena');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'a0000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000001/2.jpg', auth.uid(), auth.uid()::text)$$, '42501', null, 'ni fotos en la carpeta de otra');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'otra-carpeta/x.jpg', auth.uid(), auth.uid()::text)$$, '42501', null, 'ni en rutas desconocidas');
select lives_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'covers/a0000000-0000-4000-8000-000000000002_1.jpg', auth.uid(), auth.uid()::text)$$, 'sí sube lo suyo');
select throws_ok($$update storage.objects set name = 'avatars/a0000000-0000-4000-8000-000000000001_3.jpg' where name = 'covers/a0000000-0000-4000-8000-000000000002_1.jpg'$$, '42501', null, 'no mueve lo suyo a una ruta ajena');

-- Colaborador de la tarea
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
select is((select count(*) from storage.objects where name in (select name from f)), 1::bigint, 'un colaborador solo ve la foto de la tarea');
with u as (update storage.objects set metadata = '{}' where name in (select name from f) returning 1)
select is((select count(*) from u), 0::bigint, 'no la sobrescribe');
select lives_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'covers/b0000000-0000-4000-8000-000000000001_3.jpg', auth.uid(), auth.uid()::text)$$, 'cambia la portada de la tarea');
select lives_ok($$insert into storage.objects (bucket_id, name, owner, owner_id) values ('photos', 'a0000000-0000-4000-8000-000000000003/b0000000-0000-4000-8000-000000000001/3.jpg', auth.uid(), auth.uid()::text)$$, 'añade sus fotos');
with d as (delete from storage.objects where name in (select name from f) returning 1)
select is((select count(*) from d), 1::bigint, 'y borra la foto de la tarea, como en la app');

-- La dueña de la tarea borra las fotos que añadió el colaborador
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
with d as (delete from storage.objects where name = 'a0000000-0000-4000-8000-000000000003/b0000000-0000-4000-8000-000000000001/3.jpg' returning 1)
select is((select count(*) from d), 1::bigint, 'la dueña borra fotos del colaborador');

-- Sin sesión
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is((select count(*) from storage.objects where bucket_id = 'photos'), 0::bigint, 'sin sesión no se lista nada');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('photos', 'covers/x.jpg')$$, '42501', null, 'ni se sube nada');
reset role;
select is((select public from storage.buckets where id = 'photos'), true, 'las URLs públicas siguen activas para la app instalada');
select is((select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and roles && '{public,anon}'::name[]), 0::bigint, 'ninguna política de Storage incluye a anónimos');

select * from finish();
rollback;
