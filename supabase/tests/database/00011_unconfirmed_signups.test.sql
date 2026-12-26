-- Una cuenta sin confirmar no bloquea el correo ni el nombre de usuario de nadie.
begin;
select plan(16);
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
  ('a0000000-0000-4000-8000-000000000001', 'unc-ok@test.local',   '{"username":"unc_ok"}', now()),
  ('a0000000-0000-4000-8000-000000000002', 'unc-pend@test.local', '{"username":"unc_pend"}', null);

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is(public.check_email_available('UNC-OK@test.local'), false, 'un correo confirmado está ocupado');
select is(public.check_username_available('unc_ok'), false, 'y su usuario también');
select is(public.check_email_available('unc-pend@test.local'), true, 'un correo sin confirmar está libre');
select is(public.check_username_available('unc_pend'), true, 'y su usuario también');
select throws_ok($$select public.is_unconfirmed_account('a0000000-0000-4000-8000-000000000002')$$, '42501', null, 'no se puede consultar quién está sin confirmar');
select throws_ok($$select public.release_unconfirmed_username('unc_pend', null)$$, '42501', null, 'ni quitar nombres directamente');
select throws_ok($$select public.claim_signup_username('unc_pend')$$, '42501', null, 'ni reclamarlos sin sesión');
reset role;

-- Otra persona se registra con el usuario que estaba retenido
select lives_ok($$insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values ('a0000000-0000-4000-8000-000000000003', 'unc-new@test.local', '{"username":"unc_pend"}', now())$$, 'puede usar un nombre retenido');
select is((select username from public.profiles where id = 'a0000000-0000-4000-8000-000000000003'), 'unc_pend', 'y se queda con él');
select matches((select username from public.profiles where id = 'a0000000-0000-4000-8000-000000000002'), '^pendiente_', 'la cuenta sin confirmar pasa a uno provisional');
select throws_like($$insert into auth.users (id, email, raw_user_meta_data) values ('a0000000-0000-4000-8000-000000000004', 'unc-x@test.local', '{"username":"unc_ok"}')$$, '%ya está en uso%', 'el de una cuenta confirmada no se puede quitar');

-- Tras verificar el código
update auth.users set email_confirmed_at = now(), last_sign_in_at = now() where id = 'a0000000-0000-4000-8000-000000000002';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}';
select lives_ok($$select public.claim_signup_username('Unc_Mio')$$, 'quien verifica pone su usuario');
select is((select username || '/' || display_name from public.profiles where id = auth.uid()), 'unc_mio/unc_mio', 'usuario y nombre visibles son los suyos');
select throws_ok($$select public.claim_signup_username('unc_ok')$$, '23505', null, 'no puede quitar el de una cuenta confirmada');
select throws_like($$select public.claim_signup_username('a b')$$, '%no válido%', 'ni usar uno no válido');
reset role;
select is(public.check_email_available('unc-pend@test.local'), false, 'ya confirmado, su correo está ocupado');
select * from finish();
rollback;
