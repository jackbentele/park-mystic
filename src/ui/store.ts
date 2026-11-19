import type { LonLat } from '../sources/geo.ts';

// Per-device preferences. Browser storage can be missing or throw (private
// mode, cleared data), so every read falls back to defaults.

export interface Settings {
  permit: string;
  radius: number;
  spot: LonLat | null;
  /** Last chosen return time, as an LA civil moment; ignored once it's in the past. */
  end: number | null;
}

const KEY = 'park-mystic:settings:v1';
const DEFAULTS: Settings = { permit: '', radius: 400, spot: null, end: null };

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const s = JSON.parse(raw) as Partial<Settings>;
    return {
      permit: typeof s.permit === 'string' ? s.permit : DEFAULTS.permit,
      radius: typeof s.radius === 'number' && s.radius > 0 ? s.radius : DEFAULTS.radius,
      spot: Array.isArray(s.spot) && s.spot.length === 2 ? (s.spot as LonLat) : null,
      end: typeof s.end === 'number' ? s.end : null,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Not fatal: the app works without remembering.
  }
}
