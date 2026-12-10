import waystone from './waystone/theme.json';
import field from './field/theme.json';

const PALETTE_KEYS = [
  'background',
  'surface',
  'surfaceRaised',
  'text',
  'textMuted',
  'primary',
  'border',
  'focus',
  'error',
  'warning'
] as const;

type PaletteKey = typeof PALETTE_KEYS[number];

export interface Theme {
  format: 'waystone-theme';
  version: 1;
  id: string;
  name: string;
  author: string;
  mode: 'dark' | 'light';
  palette: Record<PaletteKey, string>;
}

const STORAGE_KEY = 'waystone:theme:v1';

export function parseTheme(value: unknown): Theme {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid theme');
  }

  const t = value as Record<string, unknown>;

  if (
    t.format !== 'waystone-theme' ||
    t.version !== 1 ||
    typeof t.id !== 'string' ||
    !/^[a-zA-Z0-9._-]{1,80}$/.test(t.id) ||
    typeof t.name !== 'string' ||
    !t.name.trim() ||
    t.name.length > 60 ||
    typeof t.author !== 'string' ||
    t.author.length > 80 ||
    (t.mode !== 'dark' && t.mode !== 'light') ||
    !t.palette ||
    typeof t.palette !== 'object'
  ) {
    throw new Error('Unsupported theme format');
  }

  const source = t.palette as Record<string, unknown>;
  const palette = {} as Theme['palette'];

  for (const key of PALETTE_KEYS) {
    const color = source[key];

    if (
      typeof color !== 'string' ||
      !/^#[0-9a-fA-F]{6}$/.test(color)
    ) {
      throw new Error(`Invalid theme color: ${key}`);
    }

    palette[key] = color.toUpperCase();
  }

  return {
    format: 'waystone-theme',
    version: 1,
    id: t.id,
    name: t.name,
    author: t.author,
    mode: t.mode,
    palette
  };
}

export const BUILTIN_THEMES = [
  parseTheme(waystone),
  parseTheme(field)
];

export function loadTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return parseTheme(JSON.parse(stored));
  } catch {
    // Fall back to the default theme.
  }

  return BUILTIN_THEMES[0];
}

export function applyTheme(value: Theme) {
  const theme = parseTheme(value);
  const root = document.documentElement;

  for (const key of PALETTE_KEYS) {
    const token = '--ws-' + key.replace(
      /[A-Z]/g,
      letter => '-' + letter.toLowerCase()
    );

    root.style.setProperty(token, theme.palette[key]);
  }

  root.style.colorScheme = theme.mode;
}

export function saveTheme(value: Theme) {
  const theme = parseTheme(value);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(theme));
}

export function importTheme(input: string): Theme {
  if (input.length > 32768) {
    throw new Error('Theme exceeds size limit');
  }

  return parseTheme(JSON.parse(input));
}

export function exportTheme(value: Theme) {
  const theme = parseTheme(value);
  const blob = new Blob(
    [JSON.stringify(theme, null, 2)],
    { type: 'application/json' }
  );

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = `${theme.id}.theme.json`;
  link.click();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
