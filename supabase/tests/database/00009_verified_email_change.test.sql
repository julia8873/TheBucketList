-- El correo solo se cambia con el flujo de confirmación de Supabase Auth.
begin;
select plan(4);
insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000001', 'mail-a@test.local', '{"username":"mail_a"}');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_like($$select public.update_user_email('victima@test.local')$$, '%Actualiza la app%', 'la función antigua ya no cambia el correo');
select throws_ok($$update auth.users set email = 'victima@test.local' where id = auth.uid()$$, '42501', null, 'ni se puede cambiar a mano');
set local role anon;
select throws_ok($$select public.update_user_email('victima@test.local')$$, '42501', null, 'sin sesión no se puede llamar');
reset role;
select is((select email::text from auth.users where id = 'a0000000-0000-4000-8000-000000000001'), 'mail-a@test.local', 'el correo no ha cambiado');
select * from finish();
rollback;
