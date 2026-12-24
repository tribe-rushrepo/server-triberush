export const VIPER_GRANT_KEY = 'vehicle_ah1z_viper';
export const VIPER_ITEM_ID = 'ah1z_viper';

export const VIPER_WORLD_SCALE = 1.85;
export const VIPER_MAX_HP = 18000;
export const VIPER_AIRBORNE_IMMUNE_ALT = 0.35;
export const VIPER_ENGINE_SPOOL_UP_RATE = 1 / 5.2;
export const VIPER_ENGINE_SPOOL_DOWN_RATE = 1 / 6.2;
export const VIPER_ALT_CLIMB_RATE = 0.56;
export const VIPER_ALT_DESCEND_RATE = 0.48;
export const VIPER_MAX_SPEED = 460;
export const VIPER_ACCEL = 1350;
export const VIPER_BOOST_MAX_SPEED = 900;
export const VIPER_BOOST_ACCEL = 2200;
export const VIPER_DRAG = 2.6;
export const VIPER_YAW_RATE = 2.15;

// 20mm M197 3-Barrel Gatling Cannon (A/A49E-7 Chin Turret, +/-110 deg slew)
// Crazy high rotary fire rate (~1,333 RPM = 45ms/round), 60 dmg, ~10s continuous fire overheat
export const VIPER_M197_COOLDOWN_MS = 45;
export const VIPER_M197_DAMAGE = 60;
export const VIPER_M197_HEAT_PER_SHOT = 0.45;
export const VIPER_M197_COOL_RATE_IDLE = 28;
export const VIPER_M197_COOL_RATE_OVERHEAT = 32;
export const VIPER_M197_SPEED = 2450;
export const VIPER_M197_MAX_RANGE = 1520;
export const VIPER_TURRET_MAX_OFFSET = (110 * Math.PI) / 180;

// 8x AGM-114 Hellfire (2x4 under-wing M299 quad racks) - 0.18s rapid salvo spam
export const VIPER_HELLFIRE_COUNT = 8;
export const VIPER_HELLFIRE_COOLDOWN_MS = 180;
export const VIPER_HELLFIRE_REARM_MS = 3800;
export const VIPER_HELLFIRE_SPLASH_RADIUS = 235;
export const VIPER_HELLFIRE_MAX_RANGE = 1750;
export const VIPER_HELLFIRE_INIT_SPEED = 880;
export const VIPER_HELLFIRE_MAX_SPEED = 2050;
export const VIPER_HELLFIRE_ACCEL = 2500;
export const VIPER_HELLFIRE_RAIL_MS = 55;

// 2x AIM-9X Sidewinder (outermost wingtip LAU-7 rails) - 0.30s launch, massive mega-blast
export const VIPER_SIDEWINDER_COUNT = 2;
export const VIPER_SIDEWINDER_COOLDOWN_MS = 300;
export const VIPER_SIDEWINDER_REARM_MS = 3600;
export const VIPER_SIDEWINDER_SPLASH_RADIUS = 335;
export const VIPER_SIDEWINDER_MAX_RANGE = 1950;
export const VIPER_SIDEWINDER_INIT_SPEED = 1180;
export const VIPER_SIDEWINDER_MAX_SPEED = 2750;
export const VIPER_SIDEWINDER_ACCEL = 3400;
export const VIPER_SIDEWINDER_RAIL_MS = 45;

export type ViperSeatRole = 'pilot' | 'gunner';
export type ViperMissileKind = 'hellfire' | 'sidewinder';
export type ViperInteractAction =
  | 'board_pilot'
  | 'board_gunner'
  | 'board_auto'
  | 'exit'
  | 'toggle_engine'
  | 'eject_gunner'
  | 'recall';
export type ViperFireAction = 'm197_start' | 'm197_stop' | 'missile' | 'rearm' | 'switch_missile';

export interface WorldPlacedViper {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number;
  angularVel: number;
  turretAngle: number;
  desiredTurretAngle: number;
  engineOn: boolean;
  rpm: number;
  altitude: number;
  rotorAngle: number;
  tailRotorAngle: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  ownerUsername: string;
  tribeId: string | null;
  tribeTag: string | null;
  pilotPlayerId: string | null;
  pilotShortId: number;
  gunnerPlayerId: string | null;
  gunnerShortId: number;
  moveForward: number;
  strafe: number;
  yawInput: number;
  liftInput: number;
  boostHeld: boolean;
  desiredTargetX: number | null;
  desiredTargetY: number | null;
  m197Held: boolean;
  m197Heat: number;
  m197Overheated: boolean;
  m197NextShotAt: number;
  m197BarrelSpin: number;
  selectedMissile: ViperMissileKind;
  hellfireAmmo: number;
  hellfireNextShotAt: number;
  hellfireRearmUntil: number;
  sidewinderAmmo: number;
  sidewinderNextShotAt: number;
  sidewinderRearmUntil: number;
  lastDamagedAt: number;
  createdAt: number;
}

export interface SerializedWorldViper {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number;
  turretAngle: number;
  engineOn: boolean;
  rpm: number;
  altitude: number;
  boosting: boolean;
  hp: number;
  maxHp: number;
  ownerId: string;
  tribeId: string | null;
  tribeTag: string | null;
  pilotShortId: number;
  pilotUsername?: string;
  pilotColorIndex?: number;
  pilotMaskId?: string | null;
  gunnerShortId: number;
  gunnerUsername?: string;
  gunnerColorIndex?: number;
  gunnerMaskId?: string | null;
  m197Heat: number;
  m197Overheated: boolean;
  m197Firing: boolean;
  selectedMissile: ViperMissileKind;
  hellfireAmmo: number;
  hellfireRearmRemainingMs: number;
  sidewinderAmmo: number;
  sidewinderRearmRemainingMs: number;
}

export interface ActiveViperProjectile {
  id: number;
  viperId: number;
  shooterId: string;
  shooterTribeId: string | null;
  kind: 'm197' | 'hellfire' | 'sidewinder';
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  speed: number;
  maxSpeed: number;
  accel: number;
  railAgeMs: number;
  railMs: number;
  targetX: number;
  targetY: number;
  distLeft: number;
}
