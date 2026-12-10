import { useSyncExternalStore } from 'react';

export type ImageMode = 'automatic' | 'manual';

const KEY = 'waystone:image-mode:v1';

export function parseImageMode(value: unknown): ImageMode {
  return value === 'manual' ? 'manual' : 'automatic';
}

function load(): ImageMode {
  try {
    return parseImageMode(localStorage.getItem(KEY));
  } catch {
    return 'automatic';
  }
}

let mode = load();
const listeners = new Set<() => void>();

export function getImageMode(): ImageMode {
  return mode;
}

export function setImageMode(next: ImageMode): void {
  if (mode === next) return;

  mode = next;

  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Preserve the current session preference.
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useImageMode(): ImageMode {
  return useSyncExternalStore(subscribe, getImageMode);
}

export function canLoadImage(
  mode: ImageMode,
  url: string,
  approvedUrl?: string
): boolean {
  return mode === 'automatic' || approvedUrl === url;
}
