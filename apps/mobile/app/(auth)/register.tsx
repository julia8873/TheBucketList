import React, { useEffect, useRef, useState } from 'react';
import { Text, StyleSheet, Keyboard, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useTheme, fontFamily } from '@bucketlist/ui';
import { supabase } from '../../src/services/supabase';
import { useOnboardingStore } from '../../src/stores/onboarding.store';
import { mapAuthError, EMAIL_RE, USERNAME_RE, sanitizeUsername } from '../../src/utils/authErrors';
import { useGoogleAuth } from '../../src/hooks/useGoogleAuth';
import { afterBrowserReturn } from '../../src/utils/afterBrowserReturn';
import { InlineDialog, type InlineDialogState } from '../../src/components/auth/InlineDialog';
import { VerifyEmailStep } from '../../src/components/auth/VerifyEmailStep';
import {
  AuthScreen, AuthInput, PillButton, GoogleButton, OrDivider, SwitchLink, LegalNote,
} from '../../src/components/auth/AuthParts';

type Status = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';

export default function RegisterScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const { t } = useTranslation();
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);

  const [dialog, setDialog] = useState<InlineDialogState | null>(null);
  const [username, setUsername] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<Status>('idle');
  const [email, setEmail] = useState('');
  const [emailStatus, setEmailStatus] = useState<Status>('idle');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Correo pendiente de verificar con el código (solo si Supabase exige confirmarlo)
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);

  const { signInWithGoogle, loading: googleLoading } = useGoogleAuth('register');

  // Comprobación de disponibilidad de nombre de usuario con debounce
  useEffect(() => {
    const clean = sanitizeUsername(username);
    if (!clean) {
      setUsernameStatus('idle');
      return;
    }
    if (!USERNAME_RE.test(clean)) {
      setUsernameStatus('invalid');
      return;
    }
    setUsernameStatus('checking');
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data: isAvail, error: err } = await supabase.rpc('check_username_available', {
        username_to_check: clean,
      });
      if (cancelled) return;
      if (err) {
        const { data: existing } = await supabase
          .from('profiles')
          .select('id')
          .eq('username', clean)
          .maybeSingle();
        if (cancelled) return;
        setUsernameStatus(existing ? 'taken' : 'available');
        return;
      }
      setUsernameStatus(isAvail ? 'available' : 'taken');
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [username]);

  // Comprobación de disponibilidad de correo electrónico con debounce
  useEffect(() => {
    const clean = email.trim().toLowerCase();
    if (!clean) {
      setEmailStatus('idle');
      return;
    }
    if (!EMAIL_RE.test(clean)) {
      setEmailStatus('invalid');
      return;
    }
    setEmailStatus('checking');
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data: isAvail, error: err } = await supabase.rpc('check_email_available', {
        email_to_check: clean,
      });
      if (cancelled) return;
      if (err) {
        const { data: existing } = await supabase
          .from('profiles')
          .select('id')
          .eq('email', clean)
          .maybeSingle();
        if (cancelled) return;
        setEmailStatus(existing ? 'taken' : 'available');
        return;
      }
      setEmailStatus(isAvail ? 'available' : 'taken');
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [email]);

  const cleanEmail = email.trim().toLowerCase();
  const cleanUsername = sanitizeUsername(username);
  const hasInputs = cleanUsername.length >= 3 && EMAIL_RE.test(cleanEmail) && password.length >= 8;
  // Un correo ya registrado NO deshabilita el botón: al pulsar "Continuar" se muestra
  // el diálogo que ofrece ir a iniciar sesión.
  const isBlocked = usernameStatus === 'taken';
  const canSubmit = hasInputs && !isBlocked && !loading;

  const usernameMessage =
    usernameStatus === 'available' ? t('onboarding.username_available', { u: cleanUsername })
      : usernameStatus === 'taken' ? t('onboarding.username_taken', { u: cleanUsername })
        : usernameStatus === 'invalid' ? t('onboarding.username_invalid')
          : usernameStatus === 'checking' ? t('onboarding.checking')
            : null;

  const usernameTone =
    usernameStatus === 'available' ? 'ok'
      : usernameStatus === 'taken' || usernameStatus === 'invalid' ? 'error'
        : 'muted';

  const emailMessage =
    emailStatus === 'available' ? t('auth.email_available')
      : emailStatus === 'taken' ? t('auth.err_exists')
        : emailStatus === 'invalid' && cleanEmail.length > 0 ? t('auth.err_email_invalid')
          : emailStatus === 'checking' ? t('onboarding.checking')
            : null;

  const emailTone =
    emailStatus === 'available' ? 'ok'
      : emailStatus === 'taken' || (emailStatus === 'invalid' && cleanEmail.length > 0) ? 'error'
        : 'muted';

  const isPasswordShort = password.length > 0 && password.length < 8;
  const passwordMessage = isPasswordShort ? t('auth.err_password_short') : null;
  const passwordTone = isPasswordShort ? 'error' : 'muted';

  /** Diálogo "ya existe una cuenta con este correo" con opción de ir al login. */
  const showAccountExistsDialog = () => {
    setEmailStatus('taken');
    setDialog({
      title: t('auth.google_account_exists_title'),
      message: t('auth.google_account_exists_body', { email: cleanEmail }),
      actions: [
        { label: t('common.cancel'), style: 'cancel' },
        {
          label: t('auth.sign_in'),
          onPress: () => router.replace('/(auth)/login'),
        },
      ],
    });
  };

  const submit = async () => {
    if (!canSubmit || loading) return;
    if (!USERNAME_RE.test(cleanUsername)) {
      setError(t('onboarding.username_invalid'));
      return;
    }
    if (!EMAIL_RE.test(cleanEmail)) {
      setError(t('auth.err_email_invalid'));
      return;
    }
    if (password.length < 8) {
      setError(t('auth.err_password_short'));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const { data: uAvail, error: uErr } = await supabase.rpc('check_username_available', {
        username_to_check: cleanUsername,
      });
      let isUserTaken = false;
      if (!uErr && typeof uAvail === 'boolean') {
        isUserTaken = !uAvail;
      } else {
        const { data: p } = await supabase.from('profiles').select('id').eq('username', cleanUsername).maybeSingle();
        isUserTaken = !!p;
      }
      if (isUserTaken) {
        setUsernameStatus('taken');
        throw new Error(t('onboarding.username_taken', { u: cleanUsername }));
      }

      const { data: eAvail, error: eErr } = await supabase.rpc('check_email_available', {
        email_to_check: cleanEmail,
      });
      let isEmailTaken = false;
      if (!eErr && typeof eAvail === 'boolean') {
        isEmailTaken = !eAvail;
      } else {
        const { data: p } = await supabase.from('profiles').select('id').eq('email', cleanEmail).maybeSingle();
        isEmailTaken = !!p;
      }
      if (isEmailTaken) {
        showAccountExistsDialog();
        return;
      }

      const { data, error: err } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            username: cleanUsername,
            full_name: cleanUsername,
          },
        },
      });
      if (err) throw err;

      // Supabase no devuelve error si el correo ya está confirmado (por seguridad):
      // en ese caso `identities` llega vacío.
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        showAccountExistsDialog();
        return;
      }

      useOnboardingStore.getState().setUsername(cleanUsername);

      if (data.session) return;

      // Sin sesión = hay que confirmar el correo con el código que se acaba de enviar
      setPendingEmail(cleanEmail);
    } catch (e: any) {
      const msg = e?.message ?? '';
      if (msg.includes('already registered') || msg.includes('already been registered') || (msg.includes('duplicate key') && msg.includes('email'))) {
        showAccountExistsDialog();
      } else if ((msg.includes('duplicate key') && msg.includes('username')) || msg.includes('ya está en uso')) {
        setUsernameStatus('taken');
        setError(t('onboarding.username_taken', { u: cleanUsername }));
      } else {
        setError(mapAuthError(msg, t));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleRegister = async () => {
    // Cerramos el teclado antes de abrir el navegador para que no reaparezca al volver
    Keyboard.dismiss();
    const result = await signInWithGoogle();
    switch (result.type) {
      case 'account_exists':
        // Ya existe una cuenta con ese email → preguntar si quiere iniciar sesión
        await afterBrowserReturn();
        setDialog({
          title: t('auth.google_account_exists_title'),
          message: t('auth.google_account_exists_body', { email: result.email ?? '' }),
          actions: [
            { label: t('common.cancel'), style: 'cancel' },
            {
              label: t('auth.sign_in'),
              onPress: () => router.replace('/(auth)/login'),
            },
          ],
        });
        break;
      case 'error':
        setError(result.errorMessage ?? t('auth.err_generic'));
        break;
      case 'cancelled':
        break;
      case 'success':
        // El RootNavigator detecta onboarding_completed=false y redirige al onboarding
        break;
    }
  };

  if (pendingEmail) {
    return (
      <VerifyEmailStep
        email={pendingEmail}
        signup={{ username: cleanUsername, password }}
        onBack={() => setPendingEmail(null)}
      />
    );
  }

  return (
    <>
    <AuthScreen
      title={t('auth.register_title')}
      subtitle={t('auth.register_subtitle')}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/(auth)/welcome'))}
      footer={
        <>
          <PillButton title={t('auth.continue')} onPress={() => void submit()} loading={loading} disabled={!canSubmit} />
          <OrDivider />
          <GoogleButton
            title={t('auth.google_signup')}
            onPress={() => void handleGoogleRegister()}
            loading={googleLoading}
            disabled={loading}
          />
          <SwitchLink
            prompt={t('auth.already_have')}
            action={t('auth.enter')}
            onPress={() => router.replace('/(auth)/login')}
          />
          <LegalNote />
        </>
      }
    >
      <AuthInput
        label={t('onboarding.username_label')}
        prefix="@"
        placeholder="tu_usuario"
        value={username}
        onChangeText={(v) => { setUsername(sanitizeUsername(v)); setError(null); }}
        maxLength={30}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="next"
        onSubmitEditing={() => emailRef.current?.focus()}
        message={usernameMessage}
        messageTone={usernameTone}
      />
      <AuthInput
        ref={emailRef}
        label={t('auth.email_label')}
        placeholder={t('auth.email_placeholder', { defaultValue: 'tu@correo.com' })}
        value={email}
        onChangeText={(v) => { setEmail(v.replace(/\s/g, '')); setError(null); }}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        textContentType="emailAddress"
        autoComplete="email"
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
        message={emailMessage}
        messageTone={emailTone}
      />
      <AuthInput
        ref={passwordRef}
        label={t('auth.password')}
        placeholder={t('auth.password_min')}
        value={password}
        onChangeText={(v) => { setPassword(v); setError(null); }}
        password
        textContentType="newPassword"
        autoComplete="new-password"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        message={passwordMessage}
        messageTone={passwordTone}
        error={error}
      />
    </AuthScreen>
    <InlineDialog dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

const styles = StyleSheet.create({
  body: { fontFamily: fontFamily.regular, fontSize: 15, lineHeight: 22 },
});
