import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecrets } from '../shared/redact.js';
import type { PublicServerConfig } from '../shared/types.js';
import { AiProxyError, handleAiGenerate } from './ai-proxy.js';
import { loadServerConfig, type ServerConfig } from './config.js';
import {
  ConcurrencyGuard,
  SlidingWindowRateLimiter,
  getClientIp,
  setSecurityHeaders,
  verifyAccessCode,
} from './security.js';
import { serveStaticOrSpa } from './static.js';

const MAX_API_BODY_BYTES = 128 * 1024; // 128 KB

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  setSecurityHeaders(res, { isApi: true });
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new AiProxyError(413, '请求体超过 128 KB 限制。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        reject(new AiProxyError(400, '请求体不能为空。'));
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new AiProxyError(400, '请求体不是合法的 JSON。'));
      }
    });
    req.on('error', () => {
      reject(new AiProxyError(400, '读取请求体失败。'));
    });
  });
}

function resolveDefaultStaticDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // 编译后路径 dist/server/server/index.js -> dist/web
  const prodCandidate = path.resolve(here, '../../web');
  return prodCandidate;
}

export function createAppServer(config: ServerConfig): http.Server {
  const rateLimiter = new SlidingWindowRateLimiter(config.aiRateLimitPerMin, 60_000);
  const concurrency = new ConcurrencyGuard(
    config.aiMaxConcurrentPerIp,
    config.aiMaxConcurrentGlobal,
  );
  const staticRoot = config.staticDir || resolveDefaultStaticDir();

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'Invalid URL' });
      return;
    }

    const pathname = parsedUrl.pathname;

    if (pathname === '/healthz' && (method === 'GET' || method === 'HEAD')) {
      sendJson(res, 200, { status: 'ok', aiEnabled: config.aiEnabled });
      return;
    }

    if (pathname === '/api/config' && method === 'GET') {
      const publicConfig: PublicServerConfig = {
        siteName: config.siteName,
        aiEnabled: config.aiEnabled,
        allowClientAiConfig: config.allowClientAiConfig,
        requiresAccessCode: Boolean(config.siteAccessCode),
        siteLockUi: config.siteLockUi,
        ...(config.aiEnabled && config.aiModel ? { defaultModelHint: config.aiModel } : {}),
      };
      sendJson(res, 200, publicConfig);
      return;
    }

    if (pathname === '/api/auth/verify' && method === 'POST') {
      const headerCode =
        typeof req.headers['x-access-code'] === 'string'
          ? req.headers['x-access-code'].trim()
          : undefined;
      if (!verifyAccessCode(config.siteAccessCode, headerCode)) {
        sendJson(res, 401, { ok: false, error: '访问口令不正确。' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/ai/generate') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      if (config.siteAccessCode) {
        const provided =
          typeof req.headers['x-access-code'] === 'string'
            ? req.headers['x-access-code'].trim()
            : undefined;
        if (!verifyAccessCode(config.siteAccessCode, provided)) {
          sendJson(res, 401, { error: '需要正确的站点访问口令（X-Access-Code）。' });
          return;
        }
      }

      const ip = getClientIp(req, config.trustProxy);
      const rate = rateLimiter.allow(ip);
      if (!rate.ok) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        sendJson(res, 429, { error: `请求过于频繁，请在 ${rate.retryAfterSec} 秒后重试。` });
        return;
      }

      const release = concurrency.acquire(ip);
      if (!release) {
        sendJson(res, 429, { error: '当前并发 AI 请求已满，请稍候重试。' });
        return;
      }

      try {
        const body = await readJsonBody(req, MAX_API_BODY_BYTES);
        const result = await handleAiGenerate(body, config);
        sendJson(res, 200, result);
      } catch (err) {
        const secrets = [config.aiApiKey, config.siteAccessCode].filter(Boolean);
        if (err instanceof AiProxyError) {
          sendJson(res, err.statusCode, { error: redactSecrets(err.message, secrets) });
        } else {
          const msg = err instanceof Error ? err.message : 'Internal Server Error';
          console.error('[ai-proxy]', redactSecrets(msg, secrets));
          sendJson(res, 500, { error: '服务内部错误，请稍后重试。' });
        }
      } finally {
        release();
      }
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'API Not Found' });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      setSecurityHeaders(res);
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    await serveStaticOrSpa(res, pathname, staticRoot);
  });

  server.requestTimeout = Math.max(60_000, config.aiTimeoutMs + 15_000);
  server.headersTimeout = 15_000;
  return server;
}

const isDirectEntry = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
})();

if (isDirectEntry) {
  const config = loadServerConfig();
  const server = createAppServer(config);

  server.listen(config.port, config.host, () => {
    console.log(
      `[responder-studio] listening on http://${config.host}:${config.port} (aiEnabled=${config.aiEnabled}, allowClientAiConfig=${config.allowClientAiConfig}, accessCode=${Boolean(config.siteAccessCode)})`,
    );
  });

  const shutdown = (signal: string) => {
    console.log(`[responder-studio] received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
