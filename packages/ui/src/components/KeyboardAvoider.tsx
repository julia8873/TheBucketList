import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export interface KeyboardAvoiderProps {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Espacio que se deja arriba con el teclado abierto (p. ej. la barra de estado en una hoja inferior). */
  topInset?: number;
}

/**
 * Contenedor que deja libre el hueco del teclado para que no tape lo que se escribe.
 *
 * En Android la app se dibuja de borde a borde y el sistema ya no encoge la ventana al abrir el
 * teclado, así que se mide cuánto tapa y se reserva solo eso. Si la ventana sí se ha encogido, no
 * hay solape y no se añade nada. Debe ocupar toda la altura disponible (`flex: 1`): si envuelve
 * solo una hoja o una tarjeta, se queda sin sitio para subirla.
 */
export function KeyboardAvoider({ children, style, topInset = 0 }: KeyboardAvoiderProps) {
  if (Platform.OS === 'android') {
    return <AndroidKeyboardAvoider style={style} topInset={topInset}>{children}</AndroidKeyboardAvoider>;
  }
  return (
    <KeyboardAvoidingView style={style} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {children}
    </KeyboardAvoidingView>
  );
}

function AndroidKeyboardAvoider({ children, style, topInset = 0 }: KeyboardAvoiderProps) {
  const ref = useRef<View>(null);
  const keyboardTop = useRef<number | null>(null);
  const [overlap, setOverlap] = useState(0);

  const update = useCallback(() => {
    if (keyboardTop.current === null) {
      setOverlap(0);
      return;
    }
    // `measure` y no `measureInWindow`: este último descuenta la barra de estado y el teclado no.
    ref.current?.measure((_x, _y, _width, height, _pageX, y) => {
      // El teclado puede haberse cerrado mientras se medía
      if (keyboardTop.current === null || y === undefined) return;
      setOverlap(Math.max(0, Math.round(y + height - keyboardTop.current)));
    });
  }, []);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardTop.current = e.endCoordinates.screenY;
      update();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
      update();
    });
    // Montado con el teclado ya abierto
    if (Keyboard.isVisible()) {
      keyboardTop.current = Keyboard.metrics()?.screenY ?? null;
      update();
    }
    return () => {
      show.remove();
      hide.remove();
    };
  }, [update]);

  const base = StyleSheet.flatten(style) ?? {};
  const own = (side: 'paddingBottom' | 'paddingTop') => {
    const value = base[side] ?? base.paddingVertical ?? base.padding;
    return typeof value === 'number' ? value : 0;
  };

  return (
    <View
      ref={ref}
      collapsable={false}
      onLayout={update}
      style={[
        style,
        overlap > 0 && {
          paddingBottom: overlap + own('paddingBottom'),
          paddingTop: Math.max(topInset, own('paddingTop')),
        },
      ]}
    >
      {children}
    </View>
  );
}
