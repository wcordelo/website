import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const RELOAD_KEY = 'page-chunk-reload-at';
const RELOAD_COOLDOWN_MS = 60_000;

function reloadOnce(): boolean {
  if (!navigator.onLine) return false;
  try {
    const raw = sessionStorage.getItem(RELOAD_KEY);
    const last = raw == null ? Number.NaN : Number(raw);
    if (Number.isFinite(last) && Date.now() - last < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

export function lazyPage<T extends ComponentType<object>>(
  factory: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await factory();
    } catch (error) {
      if (reloadOnce()) return new Promise<never>(() => {});
      throw error;
    }
  });
}
