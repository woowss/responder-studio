import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/server/config.js';
import { createAppServer } from '../src/server/index.js';
import { isPrivateOrForbiddenIp, validateAndPinUpstreamUrl } from '../src/server/ssrf.js';
import { validateAiTaskResponse } from '../src/shared/ai-schema.js';
import { redactSecrets } from '../src/shared/redact.js';

describe('AI schema validation & secret redaction', () => {
  it('forces status=draft and rejects malformed JSON or invalid fields', () => {
    const valid = JSON.stringify({
      questions: [
        {
          type: 0,
          level: 2,
          status: 'ready', // 必须被强制覆盖为 draft
          content: '示波器主要观测什么？',
          options: ['电压随时间变化曲线', '电阻值', '质量', '温度'],
          answer: 'a',
          tags: ['电子'],
          notes: '教材第一章',
        },
      ],
    });
    const parsed = validateAiTaskResponse('batch_generate', valid, { type: 0, level: 2 });
    expect(parsed.task).toBe('batch_generate');
    if (parsed.task === 'batch_generate') {
      expect(parsed.questions[0].status).toBe('draft');
      expect(parsed.questions[0].answer).toBe('A');
    }

    // 畸形 JSON / 缺少选项 / 非法答案必须抛错
    expect(() => validateAiTaskResponse('batch_generate', 'not json at all')).toThrow();
    expect(() => validateAiTaskResponse('batch_generate', '{"questions":[]}')).toThrow();
    expect(() =>
      validateAiTaskResponse('distractors', '{"distractors":["only-one"]}'),
    ).toThrow();
    expect(() =>
      validateAiTaskResponse('info_clues', '{"clues":["1","2","3"]}'),
    ).toThrow();
    expect(() =>
      validateAiTaskResponse(
        'batch_generate',
        '{"questions":[{"type":0,"level":2,"content":"x","options":["a","b","c","d"],"answer":"E"}]}',
      ),
    ).toThrow();
  });

  it('redacts Bearer tokens, sk- keys, and explicit secrets', () => {
    const raw =
      'upstream failed Authorization: Bearer abc.def.ghi key=sk-1234567890abcdef custom=mySuperSecret99';
    const clean = redactSecrets(raw, ['mySuperSecret99']);
    expect(clean).not.toContain('abc.def.ghi');
    expect(clean).not.toContain('sk-1234567890abcdef');
    expect(clean).not.toContain('mySuperSecret99');
  });
});

describe('SSRF protection', () => {
  it('blocks private, loopback, metadata, ULA, and IPv4-mapped IPv6 addresses', async () => {
    const blockedIps = [
      '127.0.0.1',
      '127.255.255.1',
      '10.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '0.0.0.0',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrForbiddenIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
    expect(isPrivateOrForbiddenIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrForbiddenIp('1.1.1.1')).toBe(false);

    // 默认拦截 HTTP
    await expect(
      validateAndPinUpstreamUrl('http://api.example.com/v1', {
        allowInsecureHttp: false,
        allowPrivate: false,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
    ).rejects.toThrow(/https/);

    // 域名解析到内网 IP 时拦截
    await expect(
      validateAndPinUpstreamUrl('https://evil.example.com/v1', {
        allowInsecureHttp: false,
        allowPrivate: false,
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    ).rejects.toThrow();

    // 自动补全 /chat/completions
    const ok = await validateAndPinUpstreamUrl('https://api.example.com/v1', {
      allowInsecureHttp: false,
      allowPrivate: false,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(ok.url.pathname).toBe('/v1/chat/completions');
    expect(ok.pinnedAddress).toBe('93.184.216.34');
  });
});

describe('HTTP server & mock OpenAI-compatible proxy', () => {
  let mockMode: 'ok' | 'malformed' | 'redirect' | 'leak' = 'ok';
  let mockServer: http.Server;
  let mockUrl = '';
  let appServer: http.Server;
  let appUrl = '';

  const SECRET_KEY = 'sk-mock-admin-secret-987654321';
  const ACCESS_CODE = 'team-pass-2026';

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (mockMode === 'redirect') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
          res.end();
          return;
        }
        if (mockMode === 'leak') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Invalid key Bearer ${SECRET_KEY}` }));
          return;
        }
        if (mockMode === 'malformed') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: 'Sure! Here is a quiz not in JSON.' } }],
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    questions: [
                      {
                        type: 1,
                        level: 2,
                        status: 'ready',
                        content: '国际单位制中电阻的单位是？',
                        answer: '欧姆',
                        tags: ['物理'],
                        notes: 'mock',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        );
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const mockPort = (mockServer.address() as AddressInfo).port;
    mockUrl = `http://127.0.0.1:${mockPort}/v1`;

    const cfg = loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      AI_ENABLED: 'true',
      AI_BASE_URL: mockUrl,
      AI_MODEL: 'mock-model',
      AI_API_KEY: SECRET_KEY,
      ALLOW_INSECURE_HTTP: 'true',
      ALLOW_ADMIN_PRIVATE_URL: 'true',
      ALLOW_CLIENT_AI_CONFIG: 'true',
      SITE_ACCESS_CODE: ACCESS_CODE,
      AI_RATE_LIMIT_PER_MIN: '5',
    });

    appServer = createAppServer(cfg);
    await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', resolve));
    const appPort = (appServer.address() as AddressInfo).port;
    appUrl = `http://127.0.0.1:${appPort}`;
  });

  afterAll(async () => {
    await Promise.all([
      new Promise<void>((resolve) => mockServer.close(() => resolve())),
      new Promise<void>((resolve) => appServer.close(() => resolve())),
    ]);
  });

  it('serves /healthz, /robots.txt, security headers, and redacted /api/config', async () => {
    const hz = await fetch(`${appUrl}/healthz`);
    expect(hz.status).toBe(200);
    expect(hz.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(hz.headers.get('x-content-type-options')).toBe('nosniff');
    expect(hz.headers.get('x-frame-options')).toBe('DENY');
    expect(hz.headers.get('referrer-policy')).toBe('no-referrer');

    const robots = await fetch(`${appUrl}/robots.txt`);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toContain('Disallow: /');

    const cfgText = await (await fetch(`${appUrl}/api/config`)).text();
    expect(cfgText).not.toContain(SECRET_KEY);
    expect(cfgText).not.toContain(ACCESS_CODE);
  });

  it('enforces access code, validates mock AI output, blocks redirects/BYOK SSRF, redacts secrets, and rate-limits', async () => {
    const reqBody = JSON.stringify({
      task: 'batch_generate',
      params: { type: 1, level: 2, topic: '电学', count: 1 },
    });

    // 1. 缺口令 -> 401
    const unauth = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: reqBody,
    });
    expect(unauth.status).toBe(401);

    // 2. 正常 mock -> 200 且强制 draft
    mockMode = 'ok';
    const okRes = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { questions: Array<{ status: string }> };
    expect(okJson.questions[0].status).toBe('draft');

    // 3. 畸形输出 -> 422
    mockMode = 'malformed';
    const badRes = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(badRes.status).toBe(422);

    // 4. 上游 302 重定向 -> 502 拦截
    mockMode = 'redirect';
    const redirRes = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(redirRes.status).toBe(502);

    // 5. 错误信息严格脱敏
    mockMode = 'leak';
    const leakText = await (
      await fetch(`${appUrl}/api/ai/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
        body: reqBody,
      })
    ).text();
    expect(leakText).not.toContain(SECRET_KEY);

    // 6. BYOK 用户自定义回环地址即使在 ALLOW_INSECURE_HTTP=true 时仍被拦截 (400)
    const byokSsrf = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: JSON.stringify({
        task: 'batch_generate',
        params: { type: 1, level: 1, topic: 'x', count: 1 },
        clientConfig: { endpoint: mockUrl, model: 'test', apiKey: 'sk-user-key-123456' },
      }),
    });
    expect(byokSsrf.status).toBe(400);

    // 7. 超出每分钟 5 次限制 -> 429
    const limited = await fetch(`${appUrl}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Code': ACCESS_CODE },
      body: reqBody,
    });
    expect(limited.status).toBe(429);
  });
});
