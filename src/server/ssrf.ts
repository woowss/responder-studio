import dns from 'node:dns/promises';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export interface ValidatedUpstreamTarget {
  url: URL;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
}

export interface ValidateUpstreamOptions {
  allowInsecureHttp: boolean;
  allowPrivate: boolean;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

export function isPrivateOrForbiddenIpv4(ip: string): boolean {
  const oct = parseIpv4Octets(ip);
  if (!oct) return true;
  const [a, b] = oct;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && oct[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && oct[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && oct[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && oct[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved & broadcast

  return false;
}

function expandIpv6(raw: string): number[] | null {
  const clean = raw.toLowerCase().split('%')[0];
  let work = clean;

  // 若包含嵌入式 IPv4（例如 ::ffff:127.0.0.1），转换为两组 16 位 hex
  const lastColon = work.lastIndexOf(':');
  if (lastColon >= 0 && work.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Octets(work.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = work.split('::');
  if (dblParts.length > 2) return null;

  const parseGroups = (seg: string): number[] | null => {
    if (!seg) return [];
    const items = seg.split(':');
    const out: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
      out.push(Number.parseInt(item, 16));
    }
    return out;
  };

  const left = parseGroups(dblParts[0]);
  if (!left) return null;

  if (dblParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseGroups(dblParts[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(g6: number, g7: number): string {
  return `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`;
}

export function isPrivateOrForbiddenIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    return isPrivateOrForbiddenIpv4(ip);
  }
  if (family === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;

    const allZeroExceptLast =
      g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    // :: 与 ::1
    if (allZeroExceptLast && (g[6] === 0 && (g[7] === 0 || g[7] === 1))) return true;
    // IPv4-compatible ::a.b.c.d
    if (allZeroExceptLast) return isPrivateOrForbiddenIpv4(groupsToIpv4(g[6], g[7]));
    // IPv4-mapped ::ffff:a.b.c.d
    if (
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0xffff
    ) {
      return isPrivateOrForbiddenIpv4(groupsToIpv4(g[6], g[7]));
    }
    // NAT64 64:ff9b::/96
    if (
      g[0] === 0x0064 &&
      g[1] === 0xff9b &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0
    ) {
      return isPrivateOrForbiddenIpv4(groupsToIpv4(g[6], g[7]));
    }
    // 6to4 2002::/16
    if (g[0] === 0x2002) {
      return isPrivateOrForbiddenIpv4(groupsToIpv4(g[1], g[2]));
    }
    // ULA fc00::/7
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // link-local fe80::/10
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // multicast ff00::/8
    if ((g[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

export function resolveChatCompletionsUrl(rawEndpoint: string): URL {
  const trimmed = rawEndpoint.trim();
  if (!trimmed) {
    throw new SsrfBlockedError('AI 接口地址不能为空。');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfBlockedError('AI 接口地址格式非法。');
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('AI 接口地址严禁包含内嵌用户名或密码。');
  }
  if (parsed.hash) {
    parsed.hash = '';
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions')) {
    parsed.pathname = cleanPath;
  } else if (!cleanPath || cleanPath === '') {
    parsed.pathname = '/v1/chat/completions';
  } else {
    parsed.pathname = `${cleanPath}/chat/completions`;
  }

  return parsed;
}

function isLoopbackIpOrHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export async function validateAndPinUpstreamUrl(
  rawEndpoint: string,
  options: ValidateUpstreamOptions,
): Promise<ValidatedUpstreamTarget> {
  const url = resolveChatCompletionsUrl(rawEndpoint);

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new SsrfBlockedError(`仅支持 https:// 协议（当前为 ${url.protocol}）。`);
  }

  const rawHost = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!rawHost) {
    throw new SsrfBlockedError('AI 接口主机名不能为空。');
  }

  if (url.protocol === 'http:') {
    // 仅允许在 ALLOW_INSECURE_HTTP=true 时使用非回环 http://；回环 http:// 也必须受 allowPrivate 控制
    if (!options.allowInsecureHttp) {
      throw new SsrfBlockedError('默认仅允许 https:// 上游地址；如需 http:// 请由管理员显式开启 ALLOW_INSECURE_HTTP=true。');
    }
    if (isLoopbackIpOrHost(rawHost) && !options.allowPrivate) {
      throw new SsrfBlockedError('已拦截指向回环地址的自定义 AI 接口。');
    }
  }

  // 直接拦截常见云元数据域名或 localhost
  if (!options.allowPrivate) {
    if (
      rawHost === 'localhost' ||
      rawHost.endsWith('.localhost') ||
      rawHost === 'metadata.google.internal' ||
      rawHost === 'metadata'
    ) {
      throw new SsrfBlockedError(`已拦截受保护的内网或元数据主机名：${rawHost}`);
    }
  }

  const ipFamily = net.isIP(rawHost);
  if (ipFamily === 4 || ipFamily === 6) {
    if (!options.allowPrivate && isPrivateOrForbiddenIp(rawHost)) {
      throw new SsrfBlockedError(`已拦截指向内网、回环或保留地址的 AI 请求：${rawHost}`);
    }
    return {
      url,
      pinnedAddress: rawHost,
      pinnedFamily: ipFamily,
    };
  }

  const lookupFn =
    options.dnsLookup ??
    (async (hostname: string) => dns.lookup(hostname, { all: true, verbatim: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(rawHost);
  } catch {
    throw new SsrfBlockedError(`无法解析 AI 上游域名：${rawHost}`);
  }

  if (!records || records.length === 0) {
    throw new SsrfBlockedError(`域名未返回任何有效 IP 地址：${rawHost}`);
  }

  for (const rec of records) {
    if (!options.allowPrivate && isPrivateOrForbiddenIp(rec.address)) {
      throw new SsrfBlockedError(`域名 ${rawHost} 解析到了被禁止的内网/保留地址。`);
    }
  }

  const chosen = records[0];
  return {
    url,
    pinnedAddress: chosen.address,
    pinnedFamily: chosen.family === 6 ? 6 : 4,
  };
}
