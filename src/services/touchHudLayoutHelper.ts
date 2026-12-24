export type TouchHudControlKey = 'atk' | 'sprint' | 'joystick' | 'pickup';

export interface TouchHudButtonConfig {
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

export interface SavedTouchHudLayout {
  v: 1;
  atk: TouchHudButtonConfig;
  sprint: TouchHudButtonConfig;
  joystick: TouchHudButtonConfig;
  pickup: TouchHudButtonConfig;
}

export const DEFAULT_TOUCH_HUD_LAYOUT: Readonly<SavedTouchHudLayout> = {
  v: 1,
  atk: { x: 0.89, y: 0.78, scale: 1.0, opacity: 0.92 },
  sprint: { x: 0.79, y: 0.84, scale: 1.0, opacity: 0.88 },
  joystick: { x: 0.14, y: 0.76, scale: 1.0, opacity: 0.85 },
  pickup: { x: 0.87, y: 0.56, scale: 1.0, opacity: 0.94 }
};

function clampRound(val: number, min: number, max: number, decimals: number): number {
  const clamped = Math.max(min, Math.min(max, val));
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

function sanitizeSlot(raw: unknown): TouchHudButtonConfig | null {
  if (!raw) return null;
  let rx: number;
  let ry: number;
  let rs: number;
  let ro: number;

  if (Array.isArray(raw) && raw.length >= 3) {
    rx = Number(raw[0]);
    ry = Number(raw[1]);
    rs = Number(raw[2]);
    ro = raw.length >= 4 ? Number(raw[3]) : 0.9;
  } else if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    rx = Number(o.x);
    ry = Number(o.y);
    rs = Number(o.scale);
    ro = o.opacity === undefined ? 0.9 : Number(o.opacity);
  } else {
    return null;
  }

  if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rs) || !Number.isFinite(ro)) {
    return null;
  }
  return {
    x: clampRound(rx, 0.05, 0.95, 3),
    y: clampRound(ry, 0.10, 0.92, 3),
    scale: clampRound(rs, 0.70, 1.60, 2),
    opacity: clampRound(ro, 0.45, 1.00, 2)
  };
}

export function sanitizeTouchHudLayout(raw: unknown): SavedTouchHudLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const atk = sanitizeSlot(obj.atk);
  const sprint = sanitizeSlot(obj.sprint);
  const joystick = sanitizeSlot(obj.joystick);
  const pickup = sanitizeSlot(obj.pickup) ?? { ...DEFAULT_TOUCH_HUD_LAYOUT.pickup };
  if (!atk || !sprint || !joystick) return null;
  return { v: 1, atk, sprint, joystick, pickup };
}

export function extractTouchHudLayoutFromColumn(raw: unknown): SavedTouchHudLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.touchLayout) return null;
  return sanitizeTouchHudLayout(obj.touchLayout);
}

export function encodePlayerStateColumn<T extends object>(
  playerState: T | null,
  touchLayout: SavedTouchHudLayout | null
): Record<string, unknown> | null {
  if (!playerState && !touchLayout) return null;
  if (!playerState && touchLayout) {
    return { touchLayout };
  }
  const base = { ...(playerState as Record<string, unknown>) };
  if (touchLayout) {
    base.touchLayout = touchLayout;
  } else {
    delete base.touchLayout;
  }
  return base;
}
