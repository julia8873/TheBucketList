-- El registro de avisos enviados es solo del servidor.
begin;
select plan(7);
insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'push-a@test.local', '{"username":"push_a"}');
insert into public.notifications (id, recipient_id, type) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'follow');

set local role service_role;
select lives_ok($$insert into public.push_deliveries (notification_id) values ('c0000000-0000-4000-8000-000000000001')$$, 'el servidor apunta un envío');
select throws_ok($$insert into public.push_deliveries (notification_id) values ('c0000000-0000-4000-8000-000000000001')$$, '23505', null, 'no se puede enviar dos veces');
select throws_ok($$insert into public.push_deliveries (notification_id) values ('c0000000-0000-4000-8000-000000000009')$$, '23503', null, 'ni un aviso que no existe');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_ok($$select * from public.push_deliveries$$, '42501', null, 'un usuario no lo lee');
select throws_ok($$delete from public.push_deliveries$$, '42501', null, 'ni lo borra para repetir un envío');
select throws_ok($$insert into public.notifications (recipient_id, type) values ('a0000000-0000-4000-8000-000000000001', 'follow')$$, '42501', null, 'ni crea notificaciones a mano');
reset role;
delete from public.notifications where id = 'c0000000-0000-4000-8000-000000000001';
select is((select count(*) from public.push_deliveries where notification_id = 'c0000000-0000-4000-8000-000000000001'), 0::bigint, 'se limpia al borrar la notificación');
select * from finish();
rollback;
