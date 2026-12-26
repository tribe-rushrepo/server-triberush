import dns from 'node:dns';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { CONFIG } from './config/index.js';

// Prefer IPv4 first on cloud Linux containers (Render + Node 22/24) to avoid IPv6 Happy Eyeballs stalls.
dns.setDefaultResultOrder('ipv4first');
import { getClientCatalogPayload } from './data/items/index.js';
import { tribeRushAuthService } from './services/AuthService.js';
import { playerSaveService, sanitizeGameSettings, sanitizeTouchHudLayout } from './services/PlayerSaveService.js';
import { worldPersistenceService } from './services/WorldPersistenceService.js';
import { webSocketManager } from './websocket/WebSocketManager.js';
import { buildAllowedOriginSet, isOriginAllowed } from './websocket/originAndIpHelper.js';
import { SsoExchangeSchema } from './websocket/schemas.js';

const fastify = Fastify({
  trustProxy:
    CONFIG.TRUST_PROXY === false
      ? false
      : (_address: string, hop: number) => hop < (CONFIG.TRUST_PROXY as number),
  logger: {
    level: CONFIG.NODE_ENV === 'development' ? 'info' : 'warn'
  }
});

async function main() {
  const allowedOrigins = buildAllowedOriginSet(CONFIG.CORS_ORIGINS);
  if (CONFIG.IS_PRODUCTION && allowedOrigins.size === 0) {
    console.warn(
      '[TRIBERUSH-SECURITY] CORS_ORIGINS is empty in production; browser origins will be rejected until CORS_ORIGINS is configured.'
    );
  }
  webSocketManager.setAllowedOrigins(allowedOrigins);

  await fastify.register(cors, {
    origin: (origin, cb) => {
      cb(null, isOriginAllowed(origin, allowedOrigins, CONFIG.IS_PRODUCTION));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false
  });

  await fastify.register(rateLimit, {
    max: 180,
    timeWindow: '1 minute'
  });

  fastify.addHook('onSend', async (_req, reply, payload) => {
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    return payload;
  });

  await fastify.register(websocket, {
    options: {
      perMessageDeflate: false,
      maxPayload: 4 * 1024
    }
  });

  // Minimal public health probe (used by UptimeRobot, Tribe Rush region selector, and Hub card)
  const handleStatusProbe = async () => ({
    status: 'ok',
    onlinePlayers: webSocketManager.getOnlinePlayerCount(),
    maxPlayers: CONFIG.MAX_PLAYERS
  });

  fastify.get('/api/health', { config: { rateLimit: false } }, handleStatusProbe);
  fastify.get('/api/status', { config: { rateLimit: false } }, handleStatusProbe);

  // Authoritative Data-Driven Item & Recipe Catalog Endpoint (100+ items ready)
  fastify.get('/api/catalog', async () => {
    return {
      items: getClientCatalogPayload()
    };
  });

  // Compatibility Lobbies Endpoint for Marble Games Hub Prober
  fastify.get('/api/lobbies', async () => {
    return {
      lobbies: [
        {
          lobbyId: `realm-${CONFIG.REGION_ID}`,
          roomCode: CONFIG.REGION_NAME.toUpperCase(),
          visibility: 'public',
          hostUsername: `${CONFIG.REGION_NAME} Realm`,
          mode: 'OAK_BIOME',
          playerCount: webSocketManager.getOnlinePlayerCount(),
          maxPlayers: CONFIG.MAX_PLAYERS,
          createdAt: Date.now()
        }
      ]
    };
  });

  const resolveLobbyAccountMeta = async (playerId: string) => {
    const tm = webSocketManager.worldRoom.tribeManager;
    const tribeId = tm.findTribeIdForMember(playerId);
    const tribeTag = tribeId ? (tm.getTribeMeta(tribeId)?.tag ?? null) : null;
    const saved = await playerSaveService.loadPlayerSave(playerId);
    return {
      tribeTag,
      touchLayout: saved?.touchLayout ?? null,
      gameSettings: saved?.gameSettings ?? null
    };
  };

  // Federated Cross-Account SSO Exchange
  fastify.post(
    '/api/auth/sso-exchange',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
    const parsed = SsoExchangeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid SSO code format.' });
    }

    try {
      const result = parsed.data.hubToken
        ? await tribeRushAuthService.exchangeHubToken(parsed.data.hubToken)
        : await tribeRushAuthService.exchangeSsoCode(parsed.data.code!);
      const meta = await resolveLobbyAccountMeta(result.player.id);
      return reply.send({
        success: true,
        token: result.token,
        player: {
          ...result.player,
          tribeTag: meta.tribeTag,
          touchLayout: meta.touchLayout,
          gameSettings: meta.gameSettings
        }
      });
    } catch (err: any) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : 401;
      return reply.status(status).send({ error: err?.message || 'SSO handoff failed.' });
    }
  });

  // Authoritative Player Profile Check (supports ?readonly=1 for Hub ELO Status probes)
  fastify.get('/api/auth/me', async (req: any, reply) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.status(401).send({ error: 'Missing Authorization header.' });
    }

    const token = authHeader.slice(7);
    const verified = tribeRushAuthService.verifyToken(token);
    if (!verified) {
      return reply.status(401).send({ error: 'Invalid or expired token.' });
    }

    const isReadOnly = String(req.query?.readonly || '') === '1';
    const player = await tribeRushAuthService.getPlayerByIdAsync(
      verified.playerId,
      isReadOnly ? undefined : verified.username,
      !isReadOnly
    );
    if (!player) {
      return reply.status(404).send({ error: 'Player profile not found.' });
    }
    if (player.isBanned) {
      return reply.status(403).send({
        error: `Your account is suspended. Reason: ${player.banReason || 'Banned by Admin'}`
      });
    }

    const meta = isReadOnly
      ? { tribeTag: null, touchLayout: null, gameSettings: null }
      : await resolveLobbyAccountMeta(player.id);

    return reply.send({
      player: {
        ...player,
        wins: 0,
        losses: 0,
        tribeTag: meta.tribeTag,
        touchLayout: meta.touchLayout,
        gameSettings: meta.gameSettings
      }
    });
  });

  // Account-Synced Mobile Controls Customizer Persistence (JWT-authenticated, strict schema clamp)
  fastify.put(
    '/api/player/controls',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (req: any, reply) => {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({ error: 'Missing Authorization header.' });
      }
      const verified = tribeRushAuthService.verifyToken(authHeader.slice(7));
      if (!verified) {
        return reply.status(401).send({ error: 'Invalid or expired token.' });
      }
      const profile = await tribeRushAuthService.getPlayerByIdAsync(verified.playerId, undefined, false);
      if (profile?.isBanned) {
        return reply.status(403).send({ error: 'Your account is suspended.' });
      }
      const body = req.body as { layout?: unknown } | null | undefined;
      if (!body || typeof body !== 'object' || !('layout' in body)) {
        return reply.status(400).send({ error: 'Missing layout field.' });
      }
      if (body.layout === null) {
        await playerSaveService.saveTouchHudLayout(verified.playerId, null);
        return reply.send({ ok: true, touchLayout: null });
      }
      const clean = sanitizeTouchHudLayout(body.layout);
      if (!clean) {
        return reply.status(400).send({ error: 'Invalid mobile controls layout.' });
      }
      const saved = await playerSaveService.saveTouchHudLayout(verified.playerId, clean);
      return reply.send({ ok: true, touchLayout: saved });
    }
  );

  // Account-Synced Audio & Keybind Game Settings Persistence (JWT-authenticated)
  fastify.put(
    '/api/player/settings',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req: any, reply) => {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.status(401).send({ error: 'Missing Authorization header.' });
      }
      const verified = tribeRushAuthService.verifyToken(authHeader.slice(7));
      if (!verified) {
        return reply.status(401).send({ error: 'Invalid or expired token.' });
      }
      const profile = await tribeRushAuthService.getPlayerByIdAsync(verified.playerId, undefined, false);
      if (profile?.isBanned) {
        return reply.status(403).send({ error: 'Your account is suspended.' });
      }
      const body = req.body as { settings?: unknown } | null | undefined;
      if (!body || typeof body !== 'object' || !('settings' in body)) {
        return reply.status(400).send({ error: 'Missing settings field.' });
      }
      if (body.settings === null) {
        await playerSaveService.saveGameSettings(verified.playerId, null);
        return reply.send({ ok: true, gameSettings: null });
      }
      const clean = sanitizeGameSettings(body.settings);
      if (!clean) {
        return reply.status(400).send({ error: 'Invalid game settings payload.' });
      }
      const saved = await playerSaveService.saveGameSettings(verified.playerId, clean);
      return reply.send({ ok: true, gameSettings: saved });
    }
  );

  // Real-Time Open-World WebSocket Endpoint
  fastify.get('/ws', { websocket: true }, (socket, req: any) => {
    const token = String(req.query?.token || '');
    const guestName = typeof req.query?.guestName === 'string' ? req.query.guestName : undefined;
    webSocketManager.handleConnection(socket as any, token, guestName, req);
  });

  // Tune HTTP keep-alive above typical reverse-proxy idle windows (Render/Cloudflare 60s)
  // to eliminate intermittent 502 connection-reset errors on returning clients.
  fastify.server.keepAliveTimeout = 65_000;
  fastify.server.headersTimeout = 66_000;
  fastify.server.requestTimeout = 30_000;

  // Bind the HTTP/WS port FIRST so /api/health responds immediately on cold boots/restarts
  // while world hydration completes safely in the background (JOIN_WORLD awaits the same lock).
  await fastify.listen({ port: CONFIG.PORT, host: CONFIG.HOST });
  console.log(
    `[TRIBERUSH] Authoritative ${CONFIG.REGION_NAME} server (cap ${CONFIG.MAX_PLAYERS}) listening on ${CONFIG.HOST}:${CONFIG.PORT}`
  );
  void worldPersistenceService.hydrateWorldRoom(
    webSocketManager.worldRoom,
    CONFIG.REGION_ID
  );

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[TRIBERUSH] Received ${signal} — shutting down gracefully...`);
    try {
      await webSocketManager.shutdownAsync();
      await fastify.close();
    } catch {
      // Ignore shutdown errors
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    console.error('[TRIBERUSH] Unhandled promise rejection:', reason);
  });
}

main().catch((err) => {
  console.error('[TRIBERUSH] Fatal startup error:', err);
  process.exit(1);
});
