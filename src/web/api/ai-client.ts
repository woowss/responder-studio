import { aiInput, buildAiMessages, validateAiTaskResponse } from '../../shared/ai-schema.js';
import type {
  AiGenerateRequest,
  AiGenerateResult,
  ClientAiConfig,
  PublicServerConfig,
} from '../../shared/types.js';

export const OFFLINE_BUILD =
  typeof __OFFLINE_BUILD__ !== 'undefined' && Boolean(__OFFLINE_BUILD__);

export async function fetchPublicServerConfig(): Promise<PublicServerConfig> {
  if (OFFLINE_BUILD) {
    return {
      siteName: 'Responder 出题工作台（离线单文件版）',
      aiEnabled: false,
      allowClientAiConfig: true,
      requiresAccessCode: false,
      siteLockUi: false,
    };
  }
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error('config fetch failed');
    return (await res.json()) as PublicServerConfig;
  } catch {
    return {
      siteName: 'Responder 出题工作台',
      aiEnabled: false,
      allowClientAiConfig: false,
      requiresAccessCode: false,
      siteLockUi: false,
    };
  }
}

export async function verifySiteAccessCode(code: string): Promise<boolean> {
  if (OFFLINE_BUILD) return true;
  const res = await fetch('/api/auth/verify', {
    method: 'POST',
    headers: { 'X-Access-Code': code },
  });
  return res.ok;
}

function buildDirectEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  try {
    const u = new URL(trimmed);
    const p = u.pathname.replace(/\/+$/, '');
    u.pathname = p ? `${p}/chat/completions` : '/v1/chat/completions';
    return u.toString();
  } catch {
    return `${trimmed}/chat/completions`;
  }
}

async function readBoundedAiJson(res: Response): Promise<unknown> {
  const stream = res.body?.getReader();
  if (!stream) throw new Error('AI 接口没有返回内容。');
  const decoder = new TextDecoder();
  let size = 0, body = '';
  try {
    for (;;) {
      const {value,done} = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_000_000) {
        await stream.cancel();
        throw new Error('AI 返回内容超过安全上限。');
      }
      body += decoder.decode(value,{stream:true});
    }
    return JSON.parse(body+decoder.decode()) as unknown;
  } finally { stream.releaseLock(); }
}

export async function callAiGenerate(
  request: AiGenerateRequest,
  options: {
    accessCode?: string;
    clientAiConfig?: ClientAiConfig | null;
    preferClientDirect?: boolean;
  },
): Promise<AiGenerateResult> {
  const payload: AiGenerateRequest = {
    task: request.task,
    params: aiInput(request),
    ...(options.clientAiConfig?.endpoint?.trim() && options.clientAiConfig.model?.trim()
      ? { clientConfig: options.clientAiConfig }
      : {}),
  };

  // 离线单文件构建无服务端代理，仅在用户主动填写自定义 AI 配置后直连浏览器 fetch
  if (OFFLINE_BUILD || options.preferClientDirect) {
    const cfg = options.clientAiConfig;
    if (!cfg || !cfg.endpoint.trim() || !cfg.model.trim()) {
      throw new Error('离线模式下请先在「设置」中填入自定义 OpenAI-Compatible AI 接口与模型。');
    }
    let url: URL;
    try { url = new URL(buildDirectEndpoint(cfg.endpoint)); }
    catch { throw new Error('AI 接口地址无效，请在设置中核对。'); }
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('AI 接口必须是无内嵌账号密码的 HTTP(S) 地址。');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.apiKey.trim()) {
      headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
    }
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
      headers,
      body: JSON.stringify({
        model: cfg.model.trim(),
        messages: buildAiMessages(request),
        temperature: 0.2,
      }),
    });
    if (!res.ok) {
      throw new Error(`自定义 AI 接口返回状态 ${res.status}（若为跨域限制请改用 Docker 代理部署）。`);
    }
    const data = (await readBoundedAiJson(res)) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('上游 AI 响应缺少 choices[0].message.content。');
    }
    return validateAiTaskResponse(request, content);
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.accessCode?.trim()) {
    headers['X-Access-Code'] = options.accessCode.trim();
  }

  const res = await fetch('/api/ai/generate', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // ignore
  }

  if (!res.ok) {
    const errMsg =
      (body as { error?: string } | null)?.error || `AI 请求失败（HTTP ${res.status}）`;
    throw new Error(errMsg);
  }

  return body as AiGenerateResult;
}
