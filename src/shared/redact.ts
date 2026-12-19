const BEARER_REGEX = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SK_KEY_REGEX = /\bsk-[A-Za-z0-9_-]{8,}\b/g;
const GENERIC_KEY_PARAM_REGEX =
  /((?:api[_-]?key|access[_-]?token|authorization|x-access-code)\s*[:=]\s*["']?)([^"'\s,;]+)/gi;

export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let out = input;

  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }

  out = out.replace(BEARER_REGEX, 'Bearer [REDACTED]');
  out = out.replace(SK_KEY_REGEX, 'sk-[REDACTED]');
  out = out.replace(GENERIC_KEY_PARAM_REGEX, '$1[REDACTED]');

  return out;
}
