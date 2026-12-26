import React, { useEffect, useRef, useState } from 'react';
import { Text, StyleSheet } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useTheme, fontFamily } from '@bucketlist/ui';
import { supabase } from '../../services/supabase';
import { mapAuthError } from '../../utils/authErrors';
import { AuthScreen, AuthInput, PillButton, SwitchLink } from './AuthParts';

const CODE_LENGTH = 6;
/** Supabase no permite pedir otro correo antes de un minuto. */
const RESEND_SECONDS = 60;

interface VerifyEmailStepProps {
  email: string;
  /** Datos escritos en el registro. Si no llegan, la cuenta ya tenía los suyos (viene del login). */
  signup?: { username: string; password: string };
  /** Pedir un código al abrir (el registro ya envía el primero). */
  sendOnMount?: boolean;
  onBack: () => void;
}

/** Pide el código enviado al correo. Al verificarlo se inicia la sesión y el RootNavigator navega. */
export function VerifyEmailStep({ email, signup, sendOnMount, onBack }: VerifyEmailStepProps) {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(RESEND_SECONDS);
  const sentOnMount = useRef(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    if (!sendOnMount || sentOnMount.current) return;
    sentOnMount.current = true;
    void supabase.auth.resend({ type: 'signup', email }).then(({ error: err }) => {
      // Si se pidió otro hace menos de un minuto, ese código sigue sirviendo
      if (err && err.status !== 429) setError(mapAuthError(err.message, t));
    });
  }, [sendOnMount, email, t]);

  const verify = async (value: string) => {
    if (verifying || value.length !== CODE_LENGTH) return;
    setVerifying(true);
    setError(null);
    setInfo(null);
    try {
      const { error: err } = await supabase.auth.verifyOtp({ email, token: value, type: 'signup' });
      if (err) {
        const wrongCode = err.status === 403 || err.code === 'otp_expired';
        setError(wrongCode ? t('auth.err_code') : mapAuthError(err.message, t));
        if (wrongCode) setCode('');
        return;
      }
      if (!signup) return;

      // Otra persona pudo empezar antes el registro con este correo: manda quien tiene el código.
      const { error: passErr } = await supabase.auth.updateUser({ password: signup.password });
      if (passErr && passErr.code !== 'same_password') {
        // Sin esto podría quedar la contraseña de otra persona: mejor no dejar la sesión abierta
        await supabase.auth.signOut();
        setError(t('auth.err_verify_password'));
        return;
      }
      const { error: nameErr } = await supabase.rpc('claim_signup_username', { p_username: signup.username });
      if (nameErr) console.warn('No se pudo guardar el nombre de usuario:', nameErr.message);
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
    } catch (e) {
      setError(mapAuthError((e as Error)?.message, t));
    } finally {
      setVerifying(false);
    }
  };

  const resend = async () => {
    if (cooldown > 0) return;
    setError(null);
    setInfo(null);
    const { error: err } = await supabase.auth.resend({ type: 'signup', email });
    if (err) {
      setError(mapAuthError(err.message, t));
      return;
    }
    setInfo(t('auth.code_resent'));
    setCooldown(RESEND_SECONDS);
  };

  return (
    <AuthScreen
      title={t('auth.check_email_title')}
      onBack={onBack}
      footer={
        <>
          <PillButton
            title={t('auth.verify')}
            onPress={() => void verify(code)}
            loading={verifying}
            disabled={code.length !== CODE_LENGTH}
          />
          <SwitchLink
            prompt={t('auth.code_not_received')}
            action={cooldown > 0 ? t('auth.resend_in', { s: cooldown }) : t('auth.resend')}
            onPress={() => void resend()}
          />
        </>
      }
    >
      <Text style={[styles.body, { color: theme.colors.foregroundMuted }]}>
        {t('auth.check_email_body', { email })}
      </Text>
      <AuthInput
        label={t('auth.code_label')}
        placeholder="123456"
        value={code}
        onChangeText={(v) => {
          const digits = v.replace(/\D/g, '').slice(0, CODE_LENGTH);
          setCode(digits);
          setError(null);
          if (digits.length === CODE_LENGTH) void verify(digits);
        }}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        autoFocus
        returnKeyType="go"
        onSubmitEditing={() => void verify(code)}
        error={error}
        message={info}
        messageTone="ok"
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  body: { fontFamily: fontFamily.regular, fontSize: 15, lineHeight: 22 },
});
