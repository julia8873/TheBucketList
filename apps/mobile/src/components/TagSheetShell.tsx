import { useTranslation } from '@bucketlist/shared';
import { themedStyleSheet } from '@bucketlist/ui';
import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardAvoider, useTheme } from '@bucketlist/ui';

const SCREEN_H = Dimensions.get('window').height;
/** Altura de las hojas de etiquetas (igual que el diseño: ~690 en 844). */
export const TAG_SHEET_H = Math.min(690, SCREEN_H * 0.88);
const MAX_H = Math.min(740, SCREEN_H * 0.92);

interface TagSheetShellProps {
  visible: boolean;
  onClose: () => void;
  /** Altura fija (hoja de filtros). Si no se indica, se ajusta al contenido hasta MAX_H. */
  fixedHeight?: number;
  children: React.ReactNode;
}

/**
 * Hoja inferior animada (fondo oscuro, asa, arrastrar hacia abajo para cerrar).
 * Se monta mientras `visible` o mientras dura la animación de salida.
 */
export function TagSheetShell({
 visible, onClose, fixedHeight, children }: TagSheetShellProps) {
  const { theme } = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);

  if (visible && !mounted) {
    setMounted(true);
  }

  const initialOffset = fixedHeight ?? 380;
  const [measuredHeight, setMeasuredHeight] = useState(initialOffset);
  const translateY = useRef(new Animated.Value(initialOffset)).current;
  const backdrop = useRef(new Animated.Value(0)).current;

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (visible) {
      translateY.setValue(measuredHeight || initialOffset);
      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          useNativeDriver: true,
          damping: 28,
          stiffness: 320,
          mass: 0.8,
        }),
        Animated.timing(backdrop, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(translateY, {
          toValue: measuredHeight || initialOffset,
          duration: 180,
          useNativeDriver: true,
        }),
        Animated.timing(backdrop, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
      onPanResponderMove: (_, g) => {
        if (g.dy > 0) translateY.setValue(g.dy);
      },
      onPanResponderRelease: (_, g) => {
        if (g.dy > 120 || g.vy > 1.2) closeRef.current();
        else {
          Animated.spring(translateY, {
            toValue: 0,
            useNativeDriver: true,
            damping: 28,
            stiffness: 320,
            mass: 0.8,
          }).start();
        }
      },
    }),
  ).current;

  if (!mounted) return null;

  return (
    <Modal visible transparent animationType="none" onRequestClose={() => closeRef.current()} statusBarTranslucent>
      <KeyboardAvoider style={styles.overlay} topInset={insets.top}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdrop }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => closeRef.current()} accessibilityLabel={t('tags.close_label', { defaultValue: 'Cerrar' })} />
        </Animated.View>

        <Animated.View
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            if (h > 60 && Math.abs(h - measuredHeight) > 20) {
              setMeasuredHeight(h);
            }
          }}
          style={[
            styles.sheet,
            { backgroundColor: theme.colors.surfaceElevated ?? theme.colors.surface, borderColor: theme.dark ? '#2C2C35' : theme.colors.border },
            fixedHeight ? { height: fixedHeight } : { maxHeight: MAX_H },
            { flexShrink: 1 },
            { transform: [{ translateY }] },
          ]}
        >
          <View {...pan.panHandlers} style={styles.handleArea}>
            <View style={[styles.handle, { backgroundColor: theme.colors.border }]} />
          </View>
          <View style={fixedHeight ? styles.fill : styles.shrink}>{children}</View>
        </Animated.View>
      </KeyboardAvoider>
    </Modal>
  );
}

const styles = themedStyleSheet({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    ...Platform.select({
      web: {
        alignItems: 'center',
      },
    }),
  },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.7)' },
  sheet: {
    backgroundColor: '#16161B',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: '#2A2A2A',
    overflow: 'hidden',
    width: '100%',
    ...Platform.select({
      web: {
        maxWidth: 620,
        alignSelf: 'center',
        borderLeftWidth: 1,
        borderRightWidth: 1,
      },
    }),
  },
  handleArea: { paddingTop: 10, paddingBottom: 14, alignItems: 'center' },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#444444' },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
});
