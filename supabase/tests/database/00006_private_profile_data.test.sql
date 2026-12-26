-- El email y los tokens push no se pueden leer desde fuera.
begin;
select plan(13);

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'vis-victim@test.local', '{"username":"vis_victim"}'),
  ('a0000000-0000-4000-8000-000000000002', 'vis-other@test.local',  '{"username":"vis_other"}');

select is((select count(*) from public.profiles where email is not null or push_token is not null), 0::bigint, 'ningún perfil guarda email ni token');
select is((select username from public.profiles where id = 'a0000000-0000-4000-8000-000000000001'), 'vis_victim', 'el registro sigue creando el perfil');

-- Igual que la app: guarda el token en push_tokens y en profiles
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
insert into public.push_tokens (user_id, token, platform, created_at) values (auth.uid(), 'TOKEN-A', 'android', now() - interval '1 day');
select lives_ok($$update public.profiles set push_token = 'TOKEN-B' where id = auth.uid()$$, 'la app puede seguir guardando su token');
select is((select push_token from public.profiles where id = auth.uid()), null, 'pero no queda en el perfil');
select is((select token from public.push_tokens where user_id = auth.uid() order by created_at desc limit 1), 'TOKEN-B', 'queda como token más reciente');
select lives_ok($$update public.profiles set push_token = 'TOKEN-A' where id = auth.uid()$$, 'puede volver a un token anterior');
reset role;
update public.push_tokens set created_at = now() - interval '1 hour' where token = 'TOKEN-B';
select is((select token from public.push_tokens where user_id = 'a0000000-0000-4000-8000-000000000001' order by created_at desc limit 1), 'TOKEN-A', 'el token reactivado pasa a ser el más reciente');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select is((select count(*) from public.push_tokens where user_id = 'a0000000-0000-4000-8000-000000000001'), 0::bigint, 'otro usuario no ve sus tokens');
select throws_ok($$select public.get_user_push_tokens('a0000000-0000-4000-8000-000000000001')$$, '42501', null, 'ni con la función');
select throws_ok($$select public.get_email_by_username('vis_victim')$$, '42501', null, 'un usuario no obtiene emails');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select public.get_email_by_username('vis_victim')$$, '42501', null, 'un anónimo tampoco');

set local role service_role;
select is(public.get_email_by_username('vis_victim'), 'vis-victim@test.local', 'el servidor sí puede resolverlo');
reset role;
update auth.users set email_confirmed_at = now() where id = 'a0000000-0000-4000-8000-000000000001';
select is(public.check_email_available('vis-victim@test.local'), false, 'el email sigue contando como registrado');

select * from finish();
rollback;
