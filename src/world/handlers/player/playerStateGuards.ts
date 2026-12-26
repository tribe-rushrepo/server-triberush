import type { ActiveWorldPlayer } from '../../../models/types.js';

export function isPlayerOnSurfaceLayer(player: Pick<ActiveWorldPlayer, 'worldLayer'>): boolean {
  return !player.worldLayer || player.worldLayer === 'surface';
}

export function isPlayerInAnyVehicle(
  player: Pick<ActiveWorldPlayer, 'aboardBoatId' | 'aboardTankId' | 'aboardViperId'>
): boolean {
  return Boolean(player.aboardBoatId || player.aboardTankId || player.aboardViperId);
}

export function isPlayerGrabbedOrParalyzed(
  player: Pick<ActiveWorldPlayer, 'grabbedByAnimalId' | 'domainParalyzedUntil'>,
  now: number = Date.now()
): boolean {
  return typeof player.grabbedByAnimalId === 'number' || now < (player.domainParalyzedUntil || 0);
}

export function canPlayerPerformFootAction(
  player: Pick<
    ActiveWorldPlayer,
    'isDead' | 'aboardBoatId' | 'aboardTankId' | 'aboardViperId' | 'grabbedByAnimalId' | 'domainParalyzedUntil'
  >,
  now: number = Date.now(),
  opts?: { allowBoat?: boolean }
): boolean {
  if (player.isDead) return false;
  if (player.aboardTankId || player.aboardViperId) return false;
  if (!opts?.allowBoat && player.aboardBoatId) return false;
  if (isPlayerGrabbedOrParalyzed(player, now)) return false;
  return true;
}

export function checkSurfaceFootActionGate(
  player: ActiveWorldPlayer,
  now: number = Date.now(),
  actionLabel: string = 'do that'
): { ok: true } | { ok: false; error: string } {
  if (player.isDead) return { ok: false, error: 'Player not available.' };
  if (!isPlayerOnSurfaceLayer(player)) {
    return { ok: false, error: `Return to the surface before attempting to ${actionLabel}.` };
  }
  if (player.aboardTankId || player.aboardViperId || player.aboardBoatId) {
    return { ok: false, error: `Exit your vehicle first to ${actionLabel}.` };
  }
  if (isPlayerGrabbedOrParalyzed(player, now)) {
    return { ok: false, error: 'Cannot do that right now.' };
  }
  return { ok: true };
}
