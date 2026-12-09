import type { Router } from 'expo-router';

/** Pantalla de inicio de la app (la que se abre al entrar con sesión). */
export const HOME_ROUTE = '/(tabs)/my-list';

/**
 * Vuelve a la pantalla anterior si existe en el historial. Tras recargar la web (o abrir un enlace
 * directo) no hay historial y `router.back()` no hace nada: en ese caso se va al inicio.
 */
export function goBackOrHome(router: Router, fallback: string = HOME_ROUTE) {
  if (router.canGoBack()) router.back();
  else router.replace(fallback as any);
}
