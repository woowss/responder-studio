import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { aiInput, buildAiMessages, isValidTask, validateAiTaskResponse } from '../shared/ai-schema.js';
import { redactSecrets } from '../shared/redact.js';
import type { AiGenerateRequest, AiGenerateResult } from '../shared/types.js';
import type { ServerConfig } from './config.js';
import { SsrfBlockedError, validateAndPinUpstreamUrl } from './ssrf.js';

export class AiProxyError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'AiProxyError';
  }
}

function postJsonPinned(
  target: { url: URL; pinnedAddress: string; pinnedFamily: 4 | 6 },
  body: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const mod = isHttps ? https : http;

    const pinnedLookup: LookupFunction = (_hostname, opts, callback) => {
      if (typeof opts === 'object' && opts !== null && opts.all) {
        callback(null, [{ address: target.pinnedAddress, family: target.pinnedFamily }]);
      } else {
        callback(null, target.pinnedAddress, target.pinnedFamily);
      }
    };

    const req = mod.request(
      {
        protocol: target.url.protocol,
        hostname: target.url.hostname.replace(/^\[|\]$/g, ''),
        port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
        path: `${target.url.pathname}${target.url.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body, 'utf8'),
          ...headers,
        },
        lookup: pinnedLookup,
        timeout: timeoutMs,
        ...(isHttps ? { servername: target.url.hostname.replace(/^\[|\]$/g, '') } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // 严禁跟随 30x 跨主机重定向（防止 SSRF 绕过）
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new AiProxyError(502, `上游 AI 返回了重定向状态 (${status})，已出于安全原因拒绝跟随。`));
          return;
        }

        const chunks: Buffer[] = [];
        let received = 0;

        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > maxBytes) {
            req.destroy(new AiProxyError(502, '上游 AI 响应体积超过安全上限。'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          resolve({
            status,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });

        res.on('error', (err) => {
          reject(err);
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new AiProxyError(504, `请求上游 AI 超时（>${timeoutMs} ms）。`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.write(body);
    req.end();
  });
}

export async function handleAiGenerate(
  rawReq: unknown,
  config: ServerConfig,
): Promise<AiGenerateResult> {
  if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
    throw new AiProxyError(400, '请求体必须是 JSON 对象。');
  }
  const req = rawReq as AiGenerateRequest;
  if (!isValidTask(req.task)) {
    throw new AiProxyError(400, '不支持的 AI 任务类型。');
  }
  if (!req.params || typeof req.params !== 'object') {
    throw new AiProxyError(400, '缺少 params 参数。');
  }

  try { aiInput(req); } catch { throw new AiProxyError(400, 'AI 参数无效或超过安全上限。'); }

  const useClientConfig = Boolean(req.clientConfig?.endpoint?.trim());
  let endpointRaw: string;
  let model: string;
  let apiKey: string;
  let allowPrivate: boolean;

  if (useClientConfig) {
    if (!config.allowClientAiConfig) {
      throw new AiProxyError(403, '当前站点未开启浏览器自定义 AI（ALLOW_CLIENT_AI_CONFIG=false）。');
    }
    endpointRaw = req.clientConfig!.endpoint.trim();
    model = req.clientConfig!.model.trim();
    apiKey = (req.clientConfig!.apiKey ?? '').trim();
    if (!model) {
      throw new AiProxyError(400, '自定义 AI 必须指定模型名称（model）。');
    }
    // 用户自定义 endpoint 始终强制拦截内网/回环/云元数据地址
    allowPrivate = false;
  } else {
    if (!config.aiEnabled) {
      throw new AiProxyError(503, '服务端未启用 AI 辅助出题功能，纯前端出题与导入导出不受影响。');
    }
    endpointRaw = config.aiEndpointRaw;
    model = config.aiModel;
    apiKey = config.aiApiKey;
    allowPrivate = config.allowAdminPrivateUrl;
  }

  const secretsToRedact = [config.aiApiKey, apiKey, config.siteAccessCode].filter(Boolean);

  let target;
  try {
    target = await validateAndPinUpstreamUrl(endpointRaw, {
      allowInsecureHttp: config.allowInsecureHttp,
      allowPrivate,
    });
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      throw new AiProxyError(400, redactSecrets(err.message, secretsToRedact));
    }
    throw new AiProxyError(400, '上游 AI 地址校验失败。');
  }

  const messages = buildAiMessages(req);
  const payload = JSON.stringify({
    model,
    messages,
    temperature: 0.2,
    response_format: { type: 'json_object' },
  });

  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  let upstreamRes: { status: number; body: string };
  try {
    upstreamRes = await postJsonPinned(
      target,
      payload,
      headers,
      config.aiTimeoutMs,
      config.aiMaxResponseBytes,
    );
  } catch (err) {
    if (err instanceof AiProxyError) {
      throw new AiProxyError(err.statusCode, redactSecrets(err.message, secretsToRedact));
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new AiProxyError(502, `连接上游 AI 失败：${redactSecrets(msg, secretsToRedact)}`);
  }

  if (
    upstreamRes.status === 400 &&
    /response_format|json_object/i.test(upstreamRes.body)
  ) {
    // 若上游不支持 response_format=json_object（部分 Ollama/旧兼容接口返回 400），去掉该参数重试一次
    const retryPayload = JSON.stringify({
      model,
      messages,
      temperature: 0.2,
    });
    try {
      upstreamRes = await postJsonPinned(
        target,
        retryPayload,
        headers,
        config.aiTimeoutMs,
        config.aiMaxResponseBytes,
      );
    } catch (err) {
      if (err instanceof AiProxyError) {
        throw new AiProxyError(err.statusCode, redactSecrets(err.message, secretsToRedact));
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new AiProxyError(502, `连接上游 AI 失败：${redactSecrets(msg, secretsToRedact)}`);
    }
  }

  if (upstreamRes.status < 200 || upstreamRes.status >= 300) {
    const safeSnippet = redactSecrets(upstreamRes.body.slice(0, 300), secretsToRedact);
    throw new AiProxyError(
      502,
      `上游 AI 返回错误状态 ${upstreamRes.status}${safeSnippet ? `：${safeSnippet}` : ''}`,
    );
  }

  let parsedEnvelope: unknown;
  try {
    parsedEnvelope = JSON.parse(upstreamRes.body);
  } catch {
    throw new AiProxyError(502, '上游 AI 响应不是合法的 OpenAI ChatCompletions JSON。');
  }

  const content =
    (parsedEnvelope as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]
      ?.message?.content;
  if (typeof content !== 'string') {
    throw new AiProxyError(502, '上游 AI 响应缺少 choices[0].message.content 文本内容。');
  }

  try {
    return validateAiTaskResponse(req, content);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI 返回结构不合法。';
    throw new AiProxyError(422, redactSecrets(msg, secretsToRedact));
  }
}
