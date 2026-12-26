import {
  ELECTRIC_SPIRE_GRANT_KEY,
  MAGMA_SPIRE_GRANT_KEY
} from '../models/obsidianSpireTypes.js';
import { tribeRushAuthService } from '../services/AuthService.js';
import type { WorldRoom } from '../world/WorldRoom.js';
import type { ClientMessage } from './schemas.js';

const PRE_JOIN_ALLOWED_TYPES: ReadonlySet<ClientMessage['type']> = new Set([
  'PING',
  'JOIN_WORLD',
  'LEAVE_WORLD',
  'USE_JSON_SNAPSHOTS'
]);

export function isAllowedBeforeWorldJoin(msgType: ClientMessage['type']): boolean {
  return PRE_JOIN_ALLOWED_TYPES.has(msgType);
}

export async function verifyLivePolearmToggleAsync(
  worldRoom: WorldRoom,
  playerId: string,
  username: string
): Promise<{ ok: boolean; error?: string }> {
  const player = worldRoom.getPlayer(playerId);
  if (!player) return { ok: false, error: 'Player not found.' };
  if (!player.isAdmin && !player.hasFrostPolearm) {
    return { ok: false, error: 'Unauthorized: Cryo Polearm requires an Admin grant.' };
  }
  const fresh = await tribeRushAuthService.getPlayerByIdAsync(playerId, username, true);
  const current = worldRoom.getPlayer(playerId);
  if (!current) return { ok: false, error: 'Player not found.' };
  if (!fresh || fresh.isBanned || !fresh.isAdmin || !fresh.hasFrostPolearm) {
    current.isAdmin = Boolean(fresh?.isAdmin && !fresh?.isBanned);
    current.hasFrostPolearm = false;
    if (current.polearmStanceActive) {
      current.polearmStanceActive = false;
      worldRoom.getRoomContext().emitRosterEvent({
        type: 'PLAYER_POLEARM_STANCE',
        shortId: current.shortId,
        active: false
      });
    }
    return { ok: false, error: 'Unauthorized: Cryo Polearm requires an Admin grant.' };
  }
  current.isAdmin = true;
  current.hasFrostPolearm = true;
  return { ok: true };
}

export async function verifySavedSpireOwnersForLoadAsync(
  worldRoom: WorldRoom,
  playerId: string
): Promise<ReadonlySet<string>> {
  const verified = new Set<string>();
  const player = worldRoom.getPlayer(playerId);
  if (!player || !player.tribeId) return verified;

  const tribe = worldRoom.getTribeSummaries().find((t) => t.id === player.tribeId);
  if (!tribe) return verified;

  const roomCtx = worldRoom.getRoomContext();
  const slot =
    worldRoom.blueprintService.getSlot(player.tribeId) ??
    (roomCtx.tribeManager.isPrimaryChief(player.id, player.tribeId)
      ? worldRoom.blueprintService.getSlot(player.id)
      : null);
  if (!slot || !Array.isArray(slot.obsidianSpires) || slot.obsidianSpires.length === 0) {
    return verified;
  }

  const uniqueChecks = new Map<string, { ownerId: string; variant: 'magma' | 'electric' }>();
  for (const sp of slot.obsidianSpires) {
    const variant = sp.variant === 'electric' ? 'electric' : 'magma';
    const ownerId =
      typeof sp.ownerId === 'string' && sp.ownerId ? sp.ownerId : tribe.leaderId;
    uniqueChecks.set(`${ownerId}:${variant}`, { ownerId, variant });
  }

  await Promise.all(
    Array.from(uniqueChecks.entries()).map(async ([key, { ownerId, variant }]) => {
      const grantKey =
        variant === 'electric' ? ELECTRIC_SPIRE_GRANT_KEY : MAGMA_SPIRE_GRANT_KEY;
      const check = await tribeRushAuthService.verifyAdminGrantAsync(ownerId, grantKey, {
        forceFresh: true
      });
      if (check.allowed) {
        verified.add(key);
      }
    })
  );

  return verified;
}
