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

export type ShaderQualityPreset = 'vanilla' | 'high' | 'ultra' | 'custom';
export type ShaderResolutionScale = 50 | 75 | 100;
export type TargetFpsLimit = 30 | 60 | 120;

export interface CustomGraphicsConfig {
  shadows: boolean;
  shadowDarkness: number; // 0..100
  shadowLength: number;   // 50..180
  contactAo: boolean;
  cloudShadows: boolean;
  sunWarmth: number;      // 0..150
  nightDarkness: number;  // 0..100
  moonGlow: number;       // 0..150
  airHaze: number;        // 0..100
  acesGrading: boolean;
  waterCaustics: boolean;
  waterRefl: number;      // 0..150
  leafSss: boolean;
  fireGi: number;         // 0..150
  fireShadows: boolean;
  embers: boolean;
  webglPbr: boolean;
  resScale: ShaderResolutionScale;
}

export const GRAPHICS_PRESET_CONFIGS: Readonly<
  Record<'vanilla' | 'high' | 'ultra', Readonly<CustomGraphicsConfig>>
> = {
  vanilla: {
    shadows: false, shadowDarkness: 0, shadowLength: 100, contactAo: false, cloudShadows: true,
    sunWarmth: 0, moonGlow: 0, nightDarkness: 55, airHaze: 0, acesGrading: false,
    waterCaustics: false, waterRefl: 0, leafSss: false,
    fireGi: 0, fireShadows: false, embers: false, webglPbr: false, resScale: 75
  },
  high: {
    shadows: true, shadowDarkness: 68, shadowLength: 112, contactAo: true, cloudShadows: true,
    sunWarmth: 92, moonGlow: 90, nightDarkness: 85, airHaze: 50, acesGrading: true,
    waterCaustics: true, waterRefl: 85, leafSss: true,
    fireGi: 150, fireShadows: false, embers: true, webglPbr: false, resScale: 75
  },
  ultra: {
    shadows: true, shadowDarkness: 78, shadowLength: 122, contactAo: true, cloudShadows: true,
    sunWarmth: 112, moonGlow: 108, nightDarkness: 85, airHaze: 62, acesGrading: true,
    waterCaustics: true, waterRefl: 120, leafSss: true,
    fireGi: 150, fireShadows: true, embers: true, webglPbr: true, resScale: 100
  }
};

export interface SavedGameSettings {
  v: 1;
  mainVolume: number;
  ambienceVolume: number;
  shaderQuality?: ShaderQualityPreset;
  graphicsConfig?: CustomGraphicsConfig;
  targetFps?: TargetFpsLimit;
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
  shaderQuality: 'high',
  graphicsConfig: { ...GRAPHICS_PRESET_CONFIGS.high },
  targetFps: 60,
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

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(min, Math.min(max, n)));
}

function sanitizeGraphicsConfig(
  raw: unknown,
  fallbackPreset: 'vanilla' | 'high' | 'ultra'
): CustomGraphicsConfig {
  const base = GRAPHICS_PRESET_CONFIGS[fallbackPreset];
  if (!raw || typeof raw !== 'object') return { ...base };
  const o = raw as Record<string, unknown>;
  const rawRes = Number(o.resScale);
  const resScale: ShaderResolutionScale = rawRes === 50 ? 50 : rawRes === 100 ? 100 : rawRes === 75 ? 75 : base.resScale;
  return {
    shadows: typeof o.shadows === 'boolean' ? o.shadows : base.shadows,
    shadowDarkness: clampInt(o.shadowDarkness, base.shadowDarkness, 0, 100),
    shadowLength: clampInt(o.shadowLength, base.shadowLength, 50, 180),
    contactAo: typeof o.contactAo === 'boolean' ? o.contactAo : base.contactAo,
    cloudShadows: typeof o.cloudShadows === 'boolean' ? o.cloudShadows : base.cloudShadows,
    sunWarmth: clampInt(o.sunWarmth, base.sunWarmth, 0, 150),
    nightDarkness: clampInt(o.nightDarkness, base.nightDarkness, 0, 100),
    moonGlow: clampInt(o.moonGlow, base.moonGlow, 0, 150),
    airHaze: clampInt(o.airHaze, base.airHaze, 0, 100),
    acesGrading: typeof o.acesGrading === 'boolean' ? o.acesGrading : base.acesGrading,
    waterCaustics: typeof o.waterCaustics === 'boolean' ? o.waterCaustics : base.waterCaustics,
    waterRefl: clampInt(o.waterRefl, base.waterRefl, 0, 150),
    leafSss: typeof o.leafSss === 'boolean' ? o.leafSss : base.leafSss,
    fireGi: clampInt(o.fireGi, base.fireGi, 0, 150),
    fireShadows: typeof o.fireShadows === 'boolean' ? o.fireShadows : base.fireShadows,
    embers: typeof o.embers === 'boolean' ? o.embers : base.embers,
    webglPbr: typeof o.webglPbr === 'boolean' ? o.webglPbr : base.webglPbr,
    resScale
  };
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
    rawShader === 'vanilla' || rawShader === 'high' || rawShader === 'ultra' || rawShader === 'custom'
      ? rawShader
      : 'high';
  const baseForPreset = shaderQuality === 'custom' ? 'high' : shaderQuality;
  const graphicsConfig =
    shaderQuality === 'custom'
      ? sanitizeGraphicsConfig(obj.graphicsConfig, 'high')
      : { ...GRAPHICS_PRESET_CONFIGS[baseForPreset] };
  const rawFps = Number(obj.targetFps);
  const targetFps: TargetFpsLimit = rawFps === 30 ? 30 : rawFps === 120 ? 120 : 60;

  return { v: 1, mainVolume, ambienceVolume, shaderQuality, graphicsConfig, targetFps, keybinds };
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
