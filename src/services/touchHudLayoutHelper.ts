export type TouchHudControlKey = 'atk' | 'sprint' | 'joystick' | 'pickup' | 'hotbar';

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
  hotbar?: TouchHudButtonConfig;
}

export type GameKeybindAction =
  | 'moveUp'
  | 'moveDown'
  | 'moveLeft'
  | 'moveRight'
  | 'sprint'
  | 'pickup'
  | 'inventory'
  | 'drop'
  | 'map'
  | 'chat';

export type GameKeybindMap = Record<GameKeybindAction, string>;

export type ShaderQualityPreset = 'vanilla' | 'high' | 'ultra';

export interface SavedGameSettings {
  v: 1;
  mainVolume: number;
  ambienceVolume: number;
  shaderQuality?: ShaderQualityPreset;
  keybinds: GameKeybindMap;
}

export const DEFAULT_TOUCH_HUD_LAYOUT: Readonly<SavedTouchHudLayout> = {
  v: 1,
  atk: { x: 0.89, y: 0.78, scale: 1.0, opacity: 0.92 },
  sprint: { x: 0.79, y: 0.84, scale: 1.0, opacity: 0.88 },
  joystick: { x: 0.14, y: 0.76, scale: 1.0, opacity: 0.85 },
  pickup: { x: 0.87, y: 0.56, scale: 1.0, opacity: 0.94 },
  hotbar: { x: 0.46, y: 0.89, scale: 1.0, opacity: 0.96 }
};

export const DEFAULT_GAME_KEYBINDS: Readonly<GameKeybindMap> = {
  moveUp: 'KeyW',
  moveDown: 'KeyS',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
  sprint: 'ShiftLeft',
  pickup: 'KeyF',
  inventory: 'KeyE',
  drop: 'KeyG',
  map: 'KeyM',
  chat: 'Slash'
};

export const DEFAULT_GAME_SETTINGS: Readonly<SavedGameSettings> = {
  v: 1,
  mainVolume: 100,
  ambienceVolume: 85,
  shaderQuality: 'vanilla',
  keybinds: { ...DEFAULT_GAME_KEYBINDS }
};

const KEYBIND_ACTIONS: readonly GameKeybindAction[] = [
  'moveUp',
  'moveDown',
  'moveLeft',
  'moveRight',
  'sprint',
  'pickup',
  'inventory',
  'drop',
  'map',
  'chat'
];

const BLOCKED_KEY_CODES = new Set<string>([
  'Escape',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'ContextMenu',
  'PrintScreen',
  'Tab',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Pause',
  'Insert',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'
]);

function clampRound(val: number, min: number, max: number, decimals: number): number {
  const clamped = Math.max(min, Math.min(max, val));
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

function sanitizeSlot(
  raw: unknown,
  minScale = 0.70,
  maxScale = 1.60,
  minX = 0.05,
  maxX = 0.95
): TouchHudButtonConfig | null {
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
    x: clampRound(rx, minX, maxX, 3),
    y: clampRound(ry, 0.10, 0.92, 3),
    scale: clampRound(rs, minScale, maxScale, 2),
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
  const hotbar = obj.hotbar ? sanitizeSlot(obj.hotbar, 0.65, 1.25, 0.10, 0.90) : null;
  return hotbar
    ? { v: 1, atk, sprint, joystick, pickup, hotbar }
    : { v: 1, atk, sprint, joystick, pickup };
}

function isValidKeyCode(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (!/^[A-Za-z0-9]{1,20}$/.test(raw)) return false;
  return !BLOCKED_KEY_CODES.has(raw);
}

export function sanitizeGameSettings(raw: unknown): SavedGameSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawMain = obj.mainVolume === undefined ? DEFAULT_GAME_SETTINGS.mainVolume : Number(obj.mainVolume);
  const rawAmb = obj.ambienceVolume === undefined ? DEFAULT_GAME_SETTINGS.ambienceVolume : Number(obj.ambienceVolume);
  if (!Number.isFinite(rawMain) || !Number.isFinite(rawAmb)) return null;

  const mainVolume = Math.round(Math.max(0, Math.min(100, rawMain)));
  const ambienceVolume = Math.round(Math.max(0, Math.min(100, rawAmb)));

  const kbSrc = (obj.keybinds && typeof obj.keybinds === 'object')
    ? (obj.keybinds as Record<string, unknown>)
    : {};
  const used = new Set<string>();
  const keybinds = { ...DEFAULT_GAME_KEYBINDS };

  for (let i = 0; i < KEYBIND_ACTIONS.length; i++) {
    const act = KEYBIND_ACTIONS[i];
    const candidate = kbSrc[act];
    if (isValidKeyCode(candidate) && !used.has(candidate)) {
      keybinds[act] = candidate;
      used.add(candidate);
    } else if (!used.has(DEFAULT_GAME_KEYBINDS[act])) {
      keybinds[act] = DEFAULT_GAME_KEYBINDS[act];
      used.add(DEFAULT_GAME_KEYBINDS[act]);
    }
  }

  const rawShader = obj.shaderQuality;
  const shaderQuality: ShaderQualityPreset =
    rawShader === 'high' || rawShader === 'ultra' ? rawShader : 'vanilla';

  return { v: 1, mainVolume, ambienceVolume, shaderQuality, keybinds };
}

export function extractTouchHudLayoutFromColumn(raw: unknown): SavedTouchHudLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.touchLayout) return null;
  return sanitizeTouchHudLayout(obj.touchLayout);
}

export function extractGameSettingsFromColumn(raw: unknown): SavedGameSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.gameSettings) return null;
  return sanitizeGameSettings(obj.gameSettings);
}

export function encodePlayerStateColumn<T extends object>(
  playerState: T | null,
  touchLayout: SavedTouchHudLayout | null,
  gameSettings: SavedGameSettings | null = null
): Record<string, unknown> | null {
  if (!playerState && !touchLayout && !gameSettings) return null;
  const base: Record<string, unknown> = playerState ? { ...(playerState as Record<string, unknown>) } : {};
  if (touchLayout) base.touchLayout = touchLayout;
  else delete base.touchLayout;
  if (gameSettings) base.gameSettings = gameSettings;
  else delete base.gameSettings;
  return base;
}
