export interface ServerConfig {
  port: number;
  host: string;
  siteName: string;
  siteAccessCode: string;
  siteLockUi: boolean;
  trustProxy: boolean;
  aiEnabled: boolean;
  aiEndpointRaw: string;
  aiModel: string;
  aiApiKey: string;
  aiTimeoutMs: number;
  aiMaxResponseBytes: number;
  allowClientAiConfig: boolean;
  allowInsecureHttp: boolean;
  allowAdminPrivateUrl: boolean;
  aiRateLimitPerMin: number;
  aiMaxConcurrentPerIp: number;
  aiMaxConcurrentGlobal: number;
  staticDir: string;
}

function parseBool(value: string | undefined, fallback = false): boolean {
  if (!value) return fallback;
  const v = value.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'on';
}

function parseIntClamped(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!value) return fallback;
  const n = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const aiEndpointRaw = (env.AI_ENDPOINT || env.AI_BASE_URL || '').trim();
  const aiModel = (env.AI_MODEL || '').trim();
  const aiEnabled = parseBool(env.AI_ENABLED, false) && Boolean(aiEndpointRaw) && Boolean(aiModel);

  const siteAccessCode = (env.SITE_ACCESS_CODE || '').trim();

  return {
    port: parseIntClamped(env.PORT, 8080, 1, 65535),
    host: (env.HOST || '0.0.0.0').trim() || '0.0.0.0',
    siteName: (env.SITE_NAME || 'Responder 出题工作台').trim() || 'Responder 出题工作台',
    siteAccessCode,
    siteLockUi: Boolean(siteAccessCode) && parseBool(env.SITE_LOCK_UI, false),
    trustProxy: parseBool(env.TRUST_PROXY, false),
    aiEnabled,
    aiEndpointRaw,
    aiModel,
    aiApiKey: (env.AI_API_KEY || '').trim(),
    aiTimeoutMs: parseIntClamped(env.AI_TIMEOUT_MS, 45000, 1000, 180000),
    aiMaxResponseBytes: parseIntClamped(env.AI_MAX_RESPONSE_BYTES, 512 * 1024, 16384, 4 * 1024 * 1024),
    allowClientAiConfig: parseBool(env.ALLOW_CLIENT_AI_CONFIG, false),
    allowInsecureHttp: parseBool(env.ALLOW_INSECURE_HTTP, false),
    allowAdminPrivateUrl: parseBool(env.ALLOW_ADMIN_PRIVATE_URL, false),
    aiRateLimitPerMin: parseIntClamped(env.AI_RATE_LIMIT_PER_MIN, 12, 1, 600),
    aiMaxConcurrentPerIp: parseIntClamped(env.AI_MAX_CONCURRENT_PER_IP, 2, 1, 50),
    aiMaxConcurrentGlobal: parseIntClamped(env.AI_MAX_CONCURRENT_GLOBAL, 10, 1, 200),
    staticDir: (env.STATIC_DIR || '').trim(),
  };
}
