import crypto from 'crypto';
import path from 'path';
import type { WebSocket } from 'ws';
import { CONFIG } from '../config/index.js';
import { tribeRushAuthService } from '../services/AuthService.js';
import { playerSaveService } from '../services/PlayerSaveService.js';
import { worldPersistenceService } from '../services/WorldPersistenceService.js';
import { WorldRoom } from '../world/WorldRoom.js';
import { decodeBinarySnapshotToJson } from '../world/handlers/player/SnapshotHandler.js';
import { dispatchClientMessage } from './messageRouter.js';
import { extractSafeClientIp, isLoopbackIp, isOriginAllowed } from './originAndIpHelper.js';
import { packetRateGuard } from './packetRateGuard.js';
import { ClientMessageSchema } from './schemas.js';

const MAX_BINARY_BUFFERED_BYTES = 128 * 1024;
const ANIMAL_BINARY_PRIORITY_CUTOFF_BYTES = 64 * 1024;
const MAX_JSON_BUFFERED_BYTES = 256 * 1024;
const STALE_SOCKET_BUFFERED_BYTES = 512 * 1024;
const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_MISSED_HEARTBEATS = 3;
const SOFT_MAX_WS_PACKETS_PER_SEC = 100; // Silently drop overflow above this (never kicks real players)
const HARD_DDOS_PACKETS_PER_SEC = 220; // Sustained >220 pkt/s counts 1 strike per second (kicks at 10s)
const MAX_BAD_PACKET_STRIKES = 15;

type TrackedWebSocket = WebSocket & {
  __isAlive?: boolean;
  __missedHeartbeats?: number;
  __useJsonSnapshots?: boolean;
  __lastBinaryErrLogAt?: number;
  __clientIp?: string;
  __hasJoinedWorld?: boolean;
  __joiningInFlight?: boolean;
  __dispatchChain?: Promise<void>;
  __msgWindowStart?: number;
  __msgCountInWindow?: number;
  __struckThisWindow?: boolean;
  __ddosStrikes?: number;
  __badPacketStrikes?: number;
};

export class WebSocketManager {
  public readonly worldRoom: WorldRoom;
  private socketsByPlayer: Map<string, Set<TrackedWebSocket>> = new Map();
  private connectionCountByIp: Map<string, number> = new Map();
  private allowedOrigins: Set<string> = new Set();
  private heartbeatInterval: ReturnType<typeof setInterval>;
  private isShuttingDown = false;

  public setAllowedOrigins(origins: Set<string>): void {
    this.allowedOrigins = origins;
  }

  constructor() {
    const blueprintFile = path.resolve(process.cwd(), 'data', 'saved_blueprints.json');
    this.worldRoom = new WorldRoom(CONFIG.WORLD_SEED, blueprintFile, {
      deferInitialWorldGen: worldPersistenceService.isSupabaseConfigured()
    });
    this.worldRoom.blueprintService.onPersistOwnerState = (
      ownerId,
      slot,
      lastDeployAt,
      storedBuilds
    ) => {
      void playerSaveService.saveBlueprintState(ownerId, slot, lastDeployAt, storedBuilds);
    };
    this.worldRoom.onPersistPlayerInventory = (ownerId, compact, playerState) => {
      void playerSaveService.savePlayerInventory(ownerId, compact, playerState);
    };
    this.worldRoom.onClearPlayerInventory = (ownerId) => {
      void playerSaveService.clearPlayerInventory(ownerId, true);
    };
    this.worldRoom.onMarkWorldDirty = () => {
      worldPersistenceService.scheduleSave(this.worldRoom, CONFIG.REGION_ID);
    };
    worldPersistenceService.startPeriodicSync(this.worldRoom, CONFIG.REGION_ID);
    this.worldRoom.setCallbacks({
      onBinarySnapshot: (playerId, frame) => {
        this.sendBinaryToPlayer(playerId, frame);
      },
      onRosterEvent: (payload) => {
        this.broadcastJson(payload);
      },
      onPlayerEvent: (playerId, payload) => {
        this.sendJsonToPlayer(playerId, payload);
      },
      onProximityEvent: (recipientIds, payload) => {
        this.sendJsonToPlayers(recipientIds, payload);
      }
    });
    this.worldRoom.startSimulationLoop();

    // 25s keepalive ping + 3-strike zombie reaper (75s silence tolerance for Alt-Tab / background throttling)
    this.heartbeatInterval = setInterval(() => {
      for (const set of this.socketsByPlayer.values()) {
        for (const ws of set) {
          if (ws.readyState === 1) {
            if (ws.__isAlive === false) {
              ws.__missedHeartbeats = (ws.__missedHeartbeats || 0) + 1;
              if (ws.__missedHeartbeats >= MAX_MISSED_HEARTBEATS) {
                try {
                  ws.terminate?.();
                } catch {
                  // Ignore terminate errors
                }
                continue;
              }
            }
            ws.__isAlive = false;
            try {
              ws.ping();
            } catch {
              // Ignore ping errors
            }
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatInterval.unref?.();
  }

  public shutdown(): void {
    this.isShuttingDown = true;
    clearInterval(this.heartbeatInterval);
    worldPersistenceService.stopTimers();
    this.worldRoom.stopSimulationLoop();
    this.worldRoom.blueprintService.flushPendingDiskWriteSync();
    for (const set of this.socketsByPlayer.values()) {
      for (const ws of set) {
        try {
          ws.close(1001, 'Server restarting');
        } catch {
          // Ignore close errors
        }
      }
    }
    this.socketsByPlayer.clear();
    this.connectionCountByIp.clear();
  }

  public async shutdownAsync(): Promise<void> {
    this.isShuttingDown = true;
    clearInterval(this.heartbeatInterval);
    worldPersistenceService.stopTimers();
    this.worldRoom.stopSimulationLoop();

    // Pause client auto-reconnects while the retiring instance flushes saves to Supabase
    this.broadcastJson({
      type: 'SERVER_RESTARTING',
      reconnectDelayMs: 2800
    });

    const snapshots = this.worldRoom.getAllSafePlayerInventorySnapshots(Date.now(), true);
    for (const snap of snapshots) {
      void playerSaveService.savePlayerInventory(snap.ownerId, snap.compact, snap.playerState);
    }
    void worldPersistenceService.saveWorldRoomNow(this.worldRoom, CONFIG.REGION_ID, true);

    await Promise.allSettled([
      playerSaveService.flushAllPendingWrites(4500),
      worldPersistenceService.flushPendingWrites(4500),
      this.worldRoom.blueprintService.flushPendingDiskWrite()
    ]);

    for (const set of this.socketsByPlayer.values()) {
      for (const ws of set) {
        try {
          ws.close(1012, 'Server restarting');
        } catch {
          // Ignore close errors
        }
      }
    }
    this.socketsByPlayer.clear();
    this.connectionCountByIp.clear();
  }

  public getOnlinePlayerCount(): number {
    let count = 0;
    for (const set of this.socketsByPlayer.values()) {
      for (const ws of set) {
        if (ws.readyState === 1) {
          count += 1;
          break;
        }
      }
    }
    return Math.max(count, this.worldRoom.getPlayerCount());
  }

  private safeSendJsonFrame(ws: TrackedWebSocket, raw: string): void {
    if (ws.readyState !== 1) return;
    if (typeof ws.bufferedAmount === 'number') {
      if (ws.bufferedAmount > STALE_SOCKET_BUFFERED_BYTES) {
        try {
          ws.terminate?.();
        } catch {
          // Ignore terminate error
        }
        return;
      }
      if (ws.bufferedAmount > MAX_JSON_BUFFERED_BYTES) {
        return;
      }
    }
    try {
      ws.send(raw);
    } catch {
      // Ignore send failure
    }
  }

  public sendJsonToPlayer(playerId: string, payload: Record<string, unknown>): void {
    const set = this.socketsByPlayer.get(playerId);
    if (!set || set.size === 0) return;
    const raw = JSON.stringify(payload);
    for (const ws of set) {
      this.safeSendJsonFrame(ws, raw);
    }
  }

  public sendJsonToPlayers(
    playerIds: ReadonlyArray<string>,
    payload: Record<string, unknown>
  ): void {
    if (playerIds.length === 0) return;
    const raw = JSON.stringify(payload);
    for (let i = 0; i < playerIds.length; i++) {
      const set = this.socketsByPlayer.get(playerIds[i]);
      if (!set || set.size === 0) continue;
      for (const ws of set) {
        this.safeSendJsonFrame(ws, raw);
      }
    }
  }

  public sendBinaryToPlayer(playerId: string, frame: Buffer): void {
    const set = this.socketsByPlayer.get(playerId);
    if (!set || set.size === 0) return;
    const pType = frame.length > 0 ? frame.readUInt8(0) : 0;
    let cachedJsonRaw: string | null = null;
    for (const ws of set) {
      if (ws.readyState !== 1) continue;
      if (ws.__useJsonSnapshots) {
        if (
          pType === 2 &&
          typeof ws.bufferedAmount === 'number' &&
          ws.bufferedAmount > ANIMAL_BINARY_PRIORITY_CUTOFF_BYTES
        ) {
          continue;
        }
        if (cachedJsonRaw === null) {
          const fallbackPayload = decodeBinarySnapshotToJson(frame);
          cachedJsonRaw = fallbackPayload ? JSON.stringify(fallbackPayload) : '';
        }
        if (cachedJsonRaw) this.safeSendJsonFrame(ws, cachedJsonRaw);
        continue;
      }
      if (typeof ws.bufferedAmount === 'number') {
        const limit =
          pType === 2 ? ANIMAL_BINARY_PRIORITY_CUTOFF_BYTES : MAX_BINARY_BUFFERED_BYTES;
        if (ws.bufferedAmount > limit) {
          continue;
        }
      }
      try {
        ws.send(frame, { binary: true });
      } catch (err) {
        const now = Date.now();
        if (!ws.__lastBinaryErrLogAt || now - ws.__lastBinaryErrLogAt >= 15_000) {
          ws.__lastBinaryErrLogAt = now;
          console.warn(
            `[TRIBERUSH-WS] Binary frame send failed (pType=${pType}, player=${playerId}):`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    }
  }

  public broadcastJson(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const set of this.socketsByPlayer.values()) {
      for (const ws of set) {
        this.safeSendJsonFrame(ws, raw);
      }
    }
  }

  /**
   * Immediately kicks/disconnects all active WebSocket connections for a target player
   * (used by authoritative /ban and /kick admin commands).
   */
  public forceDisconnectPlayer(
    playerId: string,
    code: number,
    reason: string,
    errorMessage?: string
  ): void {
    if (errorMessage) {
      this.sendJsonToPlayer(playerId, { type: 'ERROR', message: errorMessage });
    }
    this.worldRoom.removePlayer(playerId);
    const set = this.socketsByPlayer.get(playerId);
    if (set) {
      for (const ws of set) {
        try {
          ws.close(code, reason);
        } catch {
          // Ignore close errors
        }
      }
      set.clear();
      this.socketsByPlayer.delete(playerId);
    }
    packetRateGuard.clearPlayer(playerId);
  }

  public handleConnection(
    socket: TrackedWebSocket,
    token: string,
    guestName?: string,
    req?: { ip?: string; headers?: { origin?: string }; socket?: { remoteAddress?: string } }
  ): void {
    const originHeader = typeof req?.headers?.origin === 'string' ? req.headers.origin : undefined;
    if (!isOriginAllowed(originHeader, this.allowedOrigins, CONFIG.IS_PRODUCTION)) {
      socket.send(JSON.stringify({ type: 'ERROR', message: 'Origin not allowed.' }));
      socket.close(4003, 'Origin not allowed');
      return;
    }

    let verified = token ? tribeRushAuthService.verifyToken(token) : null;

    if (!verified && CONFIG.NODE_ENV === 'development') {
      const cleanName = (guestName || `Survivor_${Math.floor(100 + Math.random() * 899)}`)
        .trim()
        .replace(/[^a-zA-Z0-9_\- ]/g, '')
        .slice(0, 20);
      verified = {
        playerId: `dev-${crypto.randomUUID()}`,
        username: cleanName || 'LocalSurvivor'
      };
    }

    if (!verified) {
      socket.send(JSON.stringify({ type: 'ERROR', message: 'Invalid or expired session token.' }));
      socket.close(4001, 'Unauthorized');
      return;
    }

    const rawIp = req ? extractSafeClientIp(req) : String((socket as any)?._socket?.remoteAddress || '127.0.0.1');
    const isLocalIp = isLoopbackIp(rawIp);
    const isProd = CONFIG.IS_PRODUCTION;

    if (!packetRateGuard.allowIpConnect(rawIp, isProd, isLocalIp)) {
      socket.send(
        JSON.stringify({ type: 'ERROR', message: 'Too many reconnect attempts. Please wait briefly.' })
      );
      socket.close(4008, 'Connect rate limit exceeded');
      return;
    }

    const maxPerIp = isProd && !isLocalIp ? 6 : 32;
    const currentIpCount = this.connectionCountByIp.get(rawIp) || 0;
    if (currentIpCount >= maxPerIp) {
      socket.send(JSON.stringify({ type: 'ERROR', message: 'Too many active connections from this IP.' }));
      socket.close(4008, 'Connection limit exceeded');
      return;
    }
    this.connectionCountByIp.set(rawIp, currentIpCount + 1);

    socket.__isAlive = true;
    socket.__missedHeartbeats = 0;
    socket.__useJsonSnapshots = false;
    socket.__clientIp = rawIp;
    socket.__hasJoinedWorld = false;
    socket.__joiningInFlight = false;
    socket.__dispatchChain = Promise.resolve();
    socket.__msgWindowStart = Date.now();
    socket.__msgCountInWindow = 0;
    socket.__struckThisWindow = false;
    socket.__ddosStrikes = 0;
    socket.__badPacketStrikes = 0;

    socket.on('pong', () => {
      socket.__isAlive = true;
      socket.__missedHeartbeats = 0;
    });

    try {
      (socket as any)?._socket?.setNoDelay?.(true);
    } catch {
      // Non-critical
    }

    const playerId = verified.playerId;
    const username = verified.username;

    let set = this.socketsByPlayer.get(playerId);
    if (!set) {
      set = new Set();
      this.socketsByPlayer.set(playerId, set);
    } else if (set.size > 0) {
      for (const oldWs of set) {
        if (oldWs !== socket && oldWs.readyState === 1) {
          try {
            oldWs.close(4000, 'Session opened in another tab');
          } catch {
            // Ignore close error
          }
        }
      }
      set.clear();
    }
    set.add(socket);

    socket.__dispatchChain = (async () => {
      if (!playerId.startsWith('dev-')) {
        const profile = await tribeRushAuthService.getPlayerByIdAsync(playerId, username, true);
        if (socket.readyState !== 1) return;
        if (profile?.isBanned) {
          socket.send(
            JSON.stringify({
              type: 'ERROR',
              message: `Your account is banned. Reason: ${profile.banReason || 'Banned by Admin'}`
            })
          );
          socket.close(4003, 'Account banned');
          return;
        }
      }
      if (socket.readyState === 1) {
        socket.send(
          JSON.stringify({
            type: 'WORLD_WELCOME',
            regionId: CONFIG.REGION_ID,
            regionName: CONFIG.REGION_NAME,
            worldSeed: this.worldRoom.world.seed,
            worldSize: CONFIG.WORLD_SIZE,
            maxPlayers: CONFIG.MAX_PLAYERS,
            onlinePlayers: this.getOnlinePlayerCount(),
            roster: this.worldRoom.getAllPlayersMeta(),
            tribes: this.worldRoom.getTribeSummaries(),
            serverNow: Date.now()
          })
        );
      }
    })().catch(() => {});

    socket.on('message', async (raw) => {
      try {
        socket.__isAlive = true;
        socket.__missedHeartbeats = 0;

        const nowMs = Date.now();
        if (!socket.__msgWindowStart || nowMs - socket.__msgWindowStart >= 1000) {
          if (!socket.__struckThisWindow && socket.__ddosStrikes && socket.__ddosStrikes > 0) {
            socket.__ddosStrikes -= 1;
          }
          socket.__msgWindowStart = nowMs;
          socket.__msgCountInWindow = 1;
          socket.__struckThisWindow = false;
        } else {
          socket.__msgCountInWindow = (socket.__msgCountInWindow || 0) + 1;
          if (socket.__msgCountInWindow > HARD_DDOS_PACKETS_PER_SEC) {
            if (!socket.__struckThisWindow) {
              socket.__struckThisWindow = true;
              socket.__ddosStrikes = (socket.__ddosStrikes || 0) + 1;
              if (socket.__ddosStrikes >= 10) {
                try {
                  socket.terminate?.();
                } catch {
                  socket.close(4008, 'Sustained flood detected');
                }
              }
            }
            return;
          }
          // Soft-throttle: discard excess packets before JSON.parse() without kicking real players
          if (socket.__msgCountInWindow > SOFT_MAX_WS_PACKETS_PER_SEC) {
            return;
          }
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(String(raw));
        } catch {
          socket.__badPacketStrikes = (socket.__badPacketStrikes || 0) + 1;
          if (socket.__badPacketStrikes >= MAX_BAD_PACKET_STRIKES) {
            socket.close(4008, 'Too many malformed packets');
          }
          return;
        }

        const validated = ClientMessageSchema.safeParse(parsedJson);
        if (!validated.success) {
          socket.__badPacketStrikes = (socket.__badPacketStrikes || 0) + 1;
          if (socket.__badPacketStrikes >= MAX_BAD_PACKET_STRIKES) {
            socket.close(4008, 'Too many invalid packets');
            return;
          }
          this.sendJsonToPlayer(playerId, {
            type: 'ERROR',
            message: validated.error.issues[0]?.message || 'Malformed packet.'
          });
          return;
        }

        const prevChain = socket.__dispatchChain || Promise.resolve();
        const nextTask = prevChain
          .catch(() => {})
          .then(async () => {
            if (socket.readyState !== 1) return;
            await dispatchClientMessage(
              {
                worldRoom: this.worldRoom,
                playerId,
                username,
                socket,
                hasJoinedWorld: () => Boolean(socket.__hasJoinedWorld),
                markJoinedWorld: () => {
                  socket.__hasJoinedWorld = true;
                },
                isJoiningInFlight: () => Boolean(socket.__joiningInFlight),
                setJoiningInFlight: (v: boolean) => {
                  socket.__joiningInFlight = v;
                },
                isConnectionActive: () =>
                  !this.isShuttingDown &&
                  socket.readyState === 1 &&
                  Boolean(this.socketsByPlayer.get(playerId)?.has(socket)),
                getOnlinePlayerCount: () => this.getOnlinePlayerCount(),
                sendJsonToPlayer: (pid, payload) => this.sendJsonToPlayer(pid, payload),
                forceDisconnectPlayer: (pid, code, reason, errMsg) =>
                  this.forceDisconnectPlayer(pid, code, reason, errMsg),
                setUseJsonSnapshots: (enabled) => {
                  socket.__useJsonSnapshots = enabled;
                }
              },
              validated.data
            );
          })
          .catch(() => {});
        socket.__dispatchChain = nextTask;
        await nextTask;
      } catch {
        // Ignore unexpected frame error
      }
    });

    socket.on('close', () => {
      if (socket.__clientIp) {
        const prev = this.connectionCountByIp.get(socket.__clientIp) || 0;
        if (prev <= 1) {
          this.connectionCountByIp.delete(socket.__clientIp);
        } else {
          this.connectionCountByIp.set(socket.__clientIp, prev - 1);
        }
      }
      const playerSet = this.socketsByPlayer.get(playerId);
      if (playerSet) {
        playerSet.delete(socket);
        if (playerSet.size === 0) {
          this.socketsByPlayer.delete(playerId);
          packetRateGuard.clearPlayer(playerId);
          if (!this.isShuttingDown) {
            this.worldRoom.removePlayer(playerId);
          }
        }
      }
    });
  }
}

export const webSocketManager = new WebSocketManager();
