import { validateAiTaskResponse } from '../../shared/ai-schema.js';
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

function buildClientDirectMessages(req: AiGenerateRequest) {
  const { task, params } = req;
  const typeName = params.type === 0 ? '选择题' : params.type === 1 ? '填空题' : '信息题';
  const level = params.level ?? 2;
  const sys =
    '你是严谨的竞赛出题助手。只输出纯 JSON 对象，不要包含额外文字。题目默认设为 draft，请确保无歧义、答案唯一。';

  if (task === 'batch_generate') {
    const schema =
      params.type === 0
        ? '{"questions":[{"type":0,"level":2,"content":"题干","options":["A","B","C","D"],"answer":"A","tags":["标签"],"notes":"依据"}]}'
        : params.type === 1
          ? '{"questions":[{"type":1,"level":2,"content":"题干","answer":"唯一答案","tags":["标签"],"notes":"依据"}]}'
          : '{"questions":[{"type":2,"level":2,"content":"题干","info":["线索1","线索2","线索3","线索4"],"answer":"答案","tags":["标签"],"notes":"依据"}]}';
    return [
      { role: 'system', content: `${sys} Schema: ${schema}` },
      {
        role: 'user',
        content: `请生成 ${params.count ?? 3} 道${typeName}（难度 ${level}），主题：${params.topic ?? ''}。${params.extraInstructions ?? ''}`,
      },
    ];
  }
  if (task === 'distractors') {
    return [
      { role: 'system', content: `${sys} Schema: {"distractors":["1","2","3"],"explanation":""}` },
      { role: 'user', content: `题干：${params.content ?? ''}\n正确答案：${params.answer ?? ''}\n${params.extraInstructions ?? ''}` },
    ];
  }
  if (task === 'info_clues') {
    return [
      { role: 'system', content: `${sys} Schema: {"clues":["最难1","2","3","最易4"],"explanation":""}` },
      { role: 'user', content: `答案：${params.answer ?? ''}\n主题：${params.topic ?? ''}\n${params.extraInstructions ?? ''}` },
    ];
  }
  if (task === 'polish') {
    return [
      {
        role: 'system',
        content: `${sys} Schema: {"polished_content":"","ambiguity_notes":[],"uniqueness_check":"","suggested_notes":""}`,
      },
      {
        role: 'user',
        content: `题型：${typeName}\n题干：${params.content ?? ''}\n答案：${params.answer ?? ''}\n${params.extraInstructions ?? ''}`,
      },
    ];
  }
  return [
    {
      role: 'system',
      content: `${sys} Schema: {"question":{"type":${params.type ?? 0},"level":${level},"content":"","answer":"","options":["A","B","C","D"],"tags":[],"notes":"请补充媒体"}}`,
    },
    { role: 'user', content: `生成${params.mediaKind === 'audio' ? '音频' : '图片'}多媒体题文案壳，主题：${params.topic ?? ''}` },
  ];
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
    ...request,
    ...(options.clientAiConfig?.endpoint?.trim()
      ? { clientConfig: options.clientAiConfig }
      : {}),
  };

  // 离线单文件构建无服务端代理，仅在用户主动填写自定义 AI 配置后直连浏览器 fetch
  if (OFFLINE_BUILD || options.preferClientDirect) {
    const cfg = options.clientAiConfig;
    if (!cfg || !cfg.endpoint.trim() || !cfg.model.trim()) {
      throw new Error('离线模式下请先在「设置」中填入自定义 OpenAI-Compatible AI 接口与模型。');
    }
    const url = buildDirectEndpoint(cfg.endpoint);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.apiKey.trim()) {
      headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cfg.model.trim(),
        messages: buildClientDirectMessages(request),
        temperature: request.task === 'polish' ? 0.3 : 0.6,
      }),
    });
    if (!res.ok) {
      throw new Error(`自定义 AI 接口返回状态 ${res.status}（若为跨域限制请改用 Docker 代理部署）。`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('上游 AI 响应缺少 choices[0].message.content。');
    }
    return validateAiTaskResponse(request.task, content, {
      type: request.params.type,
      level: request.params.level,
      mediaKind: request.params.mediaKind,
    });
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
