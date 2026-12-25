-- Nadie puede suscribirse a contenido ajeno sin la aprobación de su dueño.
begin;
select plan(18);

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'vis-owner@test.local',    '{"username":"vis_owner"}'),
  ('a0000000-0000-4000-8000-000000000002', 'vis-user@test.local',     '{"username":"vis_user"}'),
  ('a0000000-0000-4000-8000-000000000003', 'vis-friend@test.local',   '{"username":"vis_friend"}');
insert into public.profiles (id, username)
  select id, raw_user_meta_data->>'username' from auth.users where email like 'vis-%@test.local'
  on conflict (id) do nothing;
insert into public.buckets (id, user_id, title, visibility) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'tpublica', 'public'),
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'tsecreta', 'private');
insert into public.albums (id, owner_id, title, visibility) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Privado', 'private');

-- Igual que la app: upsert con el estado y el dueño que diga el cliente
create function pg_temp.subscribe(p_bucket text, p_owner text, p_sub text, p_status text) returns void language sql as $$
  insert into public.entity_notification_subscribers (target_type, bucket_id, owner_id, subscriber_id, requester_id, status)
  values ('bucket', p_bucket::uuid, p_owner::uuid, p_sub::uuid, auth.uid(), p_status)
  on conflict (bucket_id, subscriber_id) do update
    set owner_id = excluded.owner_id, requester_id = excluded.requester_id, status = excluded.status
$$;
create function pg_temp.st(p_sub text) returns text language sql as $$
  select status from public.entity_notification_subscribers
  where bucket_id = 'c0000000-0000-4000-8000-000000000001' and subscriber_id = p_sub::uuid
$$;

set local role authenticated;

-- Atacante
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select throws_ok($$select pg_temp.subscribe('c0000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002','accepted')$$, '42501', null, 'no se suscribe a una tarea privada');
select throws_ok($$select pg_temp.subscribe('c0000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000002','accepted')$$, '42501', null, 'tampoco haciéndose pasar por el dueño');
select throws_ok($$select pg_temp.subscribe('c0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000003','pending')$$, '42501', null, 'no invita a terceros a una tarea ajena');
select throws_ok($$insert into public.entity_notification_subscribers (target_type, album_id, owner_id, subscriber_id, requester_id, status)
  values ('album','b0000000-0000-4000-8000-000000000001', auth.uid(), auth.uid(), auth.uid(), 'accepted')$$, '42501', null, 'no se suscribe a un álbum privado');

-- Solicitud normal de una tarea visible: queda pendiente aunque pida 'accepted'
select lives_ok($$select pg_temp.subscribe('c0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000002','accepted')$$, 'puede solicitar una tarea visible');
select is(pg_temp.st('a0000000-0000-4000-8000-000000000002'), 'pending', 'la solicitud queda pendiente');
select is((select owner_id from public.entity_notification_subscribers where subscriber_id = auth.uid()), 'a0000000-0000-4000-8000-000000000001'::uuid, 'se guarda el dueño real');
select throws_ok($$update public.entity_notification_subscribers set status = 'accepted' where subscriber_id = auth.uid()$$, '42501', null, 'no acepta su propia solicitud');
select throws_ok($$update public.entity_notification_subscribers set status = 'accepted', requester_id = 'a0000000-0000-4000-8000-000000000001' where subscriber_id = auth.uid()$$, '42501', null, 'no la disfraza de invitación');
select throws_ok($$update public.entity_notification_subscribers set bucket_id = 'c0000000-0000-4000-8000-000000000003' where subscriber_id = auth.uid()$$, '42501', null, 'no la mueve a otra tarea');

-- Dueño
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select lives_ok($$update public.entity_notification_subscribers set status = 'accepted' where requester_id = 'a0000000-0000-4000-8000-000000000002'$$, 'el dueño acepta la solicitud');
select is(pg_temp.st('a0000000-0000-4000-8000-000000000002'), 'accepted', 'queda aceptada');
select lives_ok($$select pg_temp.subscribe('c0000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001','accepted')$$, 'el dueño se suscribe a su tarea privada');
select pg_temp.subscribe('c0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000003','accepted');
select is(pg_temp.st('a0000000-0000-4000-8000-000000000003'), 'pending', 'la invitación del dueño queda pendiente');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}';
select lives_ok($$update public.entity_notification_subscribers set status = 'accepted' where subscriber_id = auth.uid()$$, 'el invitado acepta la invitación');

-- Avisos
reset role;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
delete from public.notifications;
update public.buckets set description = 'x' where id = 'c0000000-0000-4000-8000-000000000001';
select is((select count(*) from public.notifications where type = 'bucket_update'), 2::bigint, 'los suscriptores aceptados reciben avisos');

update public.buckets set visibility = 'private' where id = 'c0000000-0000-4000-8000-000000000001';
delete from public.notifications;
update public.buckets set title = 'ahora secreta' where id = 'c0000000-0000-4000-8000-000000000001';
insert into public.item_subtasks (bucket_id, title) values ('c0000000-0000-4000-8000-000000000001', 'paso');
insert into public.bucket_photos (bucket_id, user_id, storage_path, thumb_path, size_bytes, thumb_size_bytes) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'x.jpg', 'x_t.jpg', 1, 1);
select is((select count(*) from public.notifications), 0::bigint, 'si pasa a privada dejan de recibirlos');
insert into public.comments (bucket_id, user_id, body) values ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'hola');
select is((select count(*) from public.notifications), 0::bigint, 'tampoco por comentarios');

select * from finish();
rollback;
