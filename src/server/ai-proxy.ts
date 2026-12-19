import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { validateAiTaskResponse } from '../shared/ai-schema.js';
import { redactSecrets } from '../shared/redact.js';
import type { AiGenerateRequest, AiGenerateResult, AiTaskType } from '../shared/types.js';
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

function buildMessages(req: AiGenerateRequest): Array<{ role: 'system' | 'user'; content: string }> {
  const { task, params } = req;
  const typeName = params.type === 0 ? '选择题' : params.type === 1 ? '填空题' : '信息题';
  const level = params.level ?? 2;
  const topic = (params.topic ?? '').trim();
  const extra = (params.extraInstructions ?? '').trim();

  const systemBase =
    '你是严谨的竞赛出题助手。你只能输出纯 JSON 对象，不要包含解释性文字或额外字段。' +
    '所有生成的题目默认必须设为 draft，请确保事实准确、表述无歧义、答案唯一。';

  if (task === 'batch_generate') {
    const count = Math.min(10, Math.max(1, Number(params.count ?? 3)));
    const schema =
      params.type === 0
        ? '{"questions":[{"type":0,"level":2,"content":"题干","options":["A项","B项","C项","D项"],"answer":"A","tags":["标签"],"notes":"依据或出处说明"}]}'
        : params.type === 1
          ? '{"questions":[{"type":1,"level":2,"content":"题干","answer":"唯一答案","tags":["标签"],"notes":"依据或出处说明"}]}'
          : '{"questions":[{"type":2,"level":2,"content":"请根据以下线索作答","info":["最难线索1","线索2","线索3","最易线索4"],"answer":"答案","tags":["标签"],"notes":"依据或出处说明"}]}';

    return [
      { role: 'system', content: `${systemBase} 严格遵守 JSON Schema：${schema}` },
      {
        role: 'user',
        content: [
          `请生成 ${count} 道「${typeName}」，难度：${level}（1=易,2=中,3=难）。`,
          topic ? `主题/知识点：${topic}` : '',
          extra ? `补充要求：${extra}` : '',
          '选择题 answer 只能是 A/B/C/D 之一；信息题 info 必须有 4 条由难到易递进线索。',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  }

  if (task === 'distractors') {
    return [
      {
        role: 'system',
        content:
          `${systemBase} 严格遵守 JSON Schema：` +
          '{"distractors":["干扰项1","干扰项2","干扰项3"],"explanation":"简要说明设计思路"}',
      },
      {
        role: 'user',
        content: [
          `题干：${(params.content ?? '').trim()}`,
          `正确答案：${(params.answer ?? '').trim()}`,
          extra ? `补充要求：${extra}` : '',
          '请生成 3 个与正确答案词性/量级/风格一致、具备迷惑性但明确错误的干扰项，不要重复正确答案。',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  }

  if (task === 'info_clues') {
    return [
      {
        role: 'system',
        content:
          `${systemBase} 严格遵守 JSON Schema：` +
          '{"clues":["最难线索1","线索2","线索3","最易线索4"],"explanation":"简要说明递进逻辑"}',
      },
      {
        role: 'user',
        content: [
          `目标答案：${(params.answer ?? '').trim()}`,
          topic ? `所属领域/主题：${topic}` : '',
          extra ? `补充要求：${extra}` : '',
          '请生成 4 条信息题线索，严格从难到易递进，前 3 条避免直接泄露答案原词。',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  }

  if (task === 'polish') {
    return [
      {
        role: 'system',
        content:
          `${systemBase} 严格遵守 JSON Schema：` +
          '{"polished_content":"润色后的题干","ambiguity_notes":["潜在歧义点"],"uniqueness_check":"答案唯一性评估","suggested_notes":"内部复核依据建议"}',
      },
      {
        role: 'user',
        content: [
          `题型：${typeName}`,
          `原题干：${(params.content ?? '').trim()}`,
          params.options?.length ? `选项：${params.options.join(' | ')}` : '',
          params.info?.length ? `线索：${params.info.join(' | ')}` : '',
          `答案：${(params.answer ?? '').trim()}`,
          extra ? `补充要求：${extra}` : '',
          '请润色题干表达，检查是否有歧义、语病或答案不唯一问题。',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  }

  // media_shell
  const mediaLabel = params.mediaKind === 'audio' ? '音频' : '图片';
  const schema =
    params.type === 0
      ? '{"question":{"type":0,"level":2,"content":"结合[待补媒体]的标准题干","options":["选项A","选项B","选项C","选项D"],"answer":"A","tags":["标签"],"notes":"请补充对应的图片/音频并核对答案"}}'
      : params.type === 1
        ? '{"question":{"type":1,"level":2,"content":"结合[待补媒体]的标准题干","answer":"参考答案（待核对）","tags":["标签"],"notes":"请补充对应的图片/音频并核对答案"}}'
        : '{"question":{"type":2,"level":2,"content":"结合[待补媒体]的信息题题干","info":["线索1","线索2","线索3","线索4"],"answer":"参考答案（待核对）","tags":["标签"],"notes":"请补充对应的图片/音频并核对答案"}}';

  return [
    { role: 'system', content: `${systemBase} 严格遵守 JSON Schema：${schema}` },
    {
      role: 'user',
      content: [
        `请生成一个「${mediaLabel}」多媒体题文案壳（${typeName}，难度 ${level}）。`,
        topic ? `主题/考察目标：${topic}` : '',
        extra ? `补充要求：${extra}` : '',
        '不要编造虚构文件哈希；在 notes 中明确提醒出题人补传对应媒体并核对事实。',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
}

function isValidTask(task: unknown): task is AiTaskType {
  return (
    task === 'batch_generate' ||
    task === 'distractors' ||
    task === 'info_clues' ||
    task === 'polish' ||
    task === 'media_shell'
  );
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

  const messages = buildMessages(req);
  const payload = JSON.stringify({
    model,
    messages,
    temperature: req.task === 'polish' ? 0.3 : 0.6,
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
      temperature: req.task === 'polish' ? 0.3 : 0.6,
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
    return validateAiTaskResponse(req.task, content, {
      type: req.params.type,
      level: req.params.level,
      mediaKind: req.params.mediaKind,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI 返回结构不合法。';
    throw new AiProxyError(422, redactSecrets(msg, secretsToRedact));
  }
}
