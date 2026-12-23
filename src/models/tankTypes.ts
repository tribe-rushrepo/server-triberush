export const TANK_GRANT_KEY = 'vehicle_m1_abrams';
export const TANK_ITEM_ID = 'm1_abrams_tank';

export const TANK_HULL_HALF_LEN = 148;
export const TANK_HULL_HALF_W = 86;
export const TANK_CANNON_RELOAD_MS = 4000;
export const TANK_CANNON_SPEED = 2650;
export const TANK_CANNON_MAX_RANGE = 1420;
export const TANK_CANNON_SPLASH_RADIUS = 205;
export const TANK_COAX_COOLDOWN_MS = 115;
export const TANK_COAX_SPEED = 1650;
export const TANK_COAX_MAX_RANGE = 960;
export const TANK_50CAL_COOLDOWN_MS = 155;
export const TANK_50CAL_SPEED = 1950;
export const TANK_50CAL_MAX_RANGE = 1120;
export const TANK_50CAL_MAG_SIZE = 30;
export const TANK_50CAL_RELOAD_MS = 1450;

export type TankSeatRole = 'driver' | 'gunner';
export type TankInteractAction =
  | 'board_driver'
  | 'board_gunner'
  | 'board_auto'
  | 'exit'
  | 'toggle_lights'
  | 'eject_gunner'
  | 'recall';
export type TankFireAction = 'cannon' | 'coax_start' | 'coax_stop' | '50cal_start' | '50cal_stop' | '50cal_reload';

export interface WorldPlacedTank {
  id: number;
  x: number;
  y: number;
  hullAngle: number;
  turretAngle: number;
  turretAngularVel: number;
  gunnerAngle: number;
  speed: number;
  angularVel: number;
  leftTrackDist: number;
  rightTrackDist: number;
  hp: number;
  maxHp: number;
  headlightsOn: boolean;
  ownerId: string;
  ownerUsername: string;
  tribeId: string | null;
  tribeTag: string | null;
  driverPlayerId: string | null;
  driverShortId: number;
  gunnerPlayerId: string | null;
  gunnerShortId: number;
  throttle: number;
  steer: number;
  desiredTurretAngle: number;
  coaxHeld: boolean;
  desiredGunnerAngle: number;
  gunnerFireHeld: boolean;
  cannonReloadUntil: number;
  coaxNextShotAt: number;
  coaxHeat: number;
  coaxOverheated: boolean;
  gunnerAmmo: number;
  gunnerReloadUntil: number;
  gunnerNextShotAt: number;
  lastCannonVariant: number;
  lastDamagedAt: number;
  createdAt: number;
}

export interface SerializedWorldTank {
  id: number;
  x: number;
  y: number;
  hullAngle: number;
  turretAngle: number;
  gunnerAngle: number;
  speed: number;
  angularVel: number;
  leftTrackDist: number;
  rightTrackDist: number;
  hp: number;
  maxHp: number;
  headlightsOn: boolean;
  ownerId: string;
  tribeId: string | null;
  tribeTag: string | null;
  driverShortId: number;
  gunnerShortId: number;
  gunnerUsername?: string;
  gunnerColorIndex?: number;
  gunnerMaskId?: string | null;
  cannonReloadRemainingMs: number;
  coaxHeat: number;
  coaxOverheated: boolean;
  gunnerAmmo: number;
  gunnerReloadRemainingMs: number;
}

export interface ActiveTankProjectile {
  id: number;
  tankId: number;
  shooterId: string;
  shooterTribeId: string | null;
  kind: 'cannon' | 'coax' | '50cal';
  x: number;
  y: number;
  vx: number;
  vy: number;
  distLeft: number;
}
