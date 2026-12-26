export function buildAllowedOriginSet(rawOrigins: string): Set<string> {
  const set = new Set<string>();
  for (const part of (rawOrigins || '').split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        set.add(parsed.origin);
      }
    } catch {
      // Skip malformed configured origin
    }
  }
  return set;
}

export function isOriginAllowed(
  rawOrigin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
  isProduction: boolean,
  opts?: { allowEmptyOrigin?: boolean }
): boolean {
  if (!rawOrigin || rawOrigin.trim() === '') {
    return opts?.allowEmptyOrigin !== false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    return false;
  }
  if (!isProduction) {
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    if (allowedOrigins.size === 0) return true;
  }
  if (allowedOrigins.size === 0) {
    return false;
  }
  return allowedOrigins.has(parsed.origin);
}

export function extractSafeClientIp(req: { ip?: string; socket?: { remoteAddress?: string } } | undefined): string {
  const fromFastify = typeof req?.ip === 'string' ? req.ip.trim() : '';
  if (fromFastify) return fromFastify;
  const fromSocket = typeof req?.socket?.remoteAddress === 'string' ? req.socket.remoteAddress.trim() : '';
  return fromSocket || '127.0.0.1';
}

export function isLoopbackIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1';
}
