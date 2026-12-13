const REDACTED_MARKER = '[REDACTED]';

export const PINO_REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-hub-signature-256"]',
  'req.headers["x-hub-signature"]',
  '*.password',
  '*.secret',
  '*.apiKey',
  '*.api_key',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.privateKey',
  '*.private_key',
  '*.webhookSecret',
  '*.sessionSecret'
];

const SENSITIVE_KEY_REGEX =
  /^(?:password|passwd|secret|webhook_?secret|session_?secret|api_?key|access_?token|refresh_?token|auth_?token|private_?key|client_?secret|authorization|cookie|x-hub-signature(?:-256)?)$/i;

interface SecretPattern {
  readonly regex: RegExp;
  readonly replacement: string;
}

const SECRET_PATTERNS: ReadonlyArray<SecretPattern> = [
  // Multi-line PEM private keys
  {
    regex:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PEM_PRIVATE_KEY]'
  },
  // Connection URIs with embedded credentials (postgres://user:pass@host, redis://:pass@host)
  {
    regex: /\b((?:postgres(?:ql)?|redis|rediss|mysql|mongodb(?:\+srv)?|amqp|https?):\/\/[^/\s:@]*):([^@\s/]+)@/gi,
    replacement: '$1:[REDACTED]@'
  },
  // Authorization Bearer / Basic values
  {
    regex: /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: '$1 [REDACTED]'
  },
  // GitHub tokens (App installation, PAT, fine-grained PAT, OAuth, user-to-server)
  {
    regex: /\b(?:ghs|ghp|gho|ghu|ghr)_[A-Za-z0-9]{20,255}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]'
  },
  {
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/g,
    replacement: '[REDACTED_GITHUB_PAT]'
  },
  // Anthropic keys
  {
    regex: /\bsk-ant-[A-Za-z0-9\-_]{16,255}\b/g,
    replacement: '[REDACTED_ANTHROPIC_KEY]'
  },
  // Langfuse keys
  {
    regex: /\b(?:sk|pk)-lf-[A-Za-z0-9\-_]{16,255}\b/g,
    replacement: '[REDACTED_LANGFUSE_KEY]'
  },
  // OpenAI keys
  {
    regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9\-_]{20,255}\b/g,
    replacement: '[REDACTED_OPENAI_KEY]'
  },
  // Google Gemini / GCP API keys
  {
    regex: /\bAIza[0-9A-Za-z\-_]{31,60}\b/g,
    replacement: '[REDACTED_GOOGLE_KEY]'
  },
  // Groq API keys
  {
    regex: /\bgsk_[A-Za-z0-9]{20,255}\b/g,
    replacement: '[REDACTED_GROQ_KEY]'
  },
  // Atlassian / Jira API tokens
  {
    regex: /\bATATT3x[A-Za-z0-9\-_=]{20,512}/g,
    replacement: '[REDACTED_JIRA_TOKEN]'
  },
  // AWS access key IDs
  {
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]'
  },
  // Slack tokens
  {
    regex: /\bxox[baprs]-[0-9A-Za-z-]{16,255}\b/g,
    replacement: '[REDACTED_SLACK_TOKEN]'
  },
  // JWT tokens (3 base64url segments starting with eyJ)
  {
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]'
  },
  // Inline key=value or key: "value" secret assignments
  {
    regex:
      /\b(api[_-]?key|secret|password|private[_-]?key|access[_-]?token|webhook[_-]?secret)\s*([=:])\s*(["']?)([^\s"',;]{8,})\3/gi,
    replacement: '$1$2$3[REDACTED]$3'
  }
];

export function redactSensitiveText(input: string): string {
  if (!input) {
    return input;
  }
  let sanitized = input;
  for (const pattern of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern.regex, pattern.replacement);
  }
  return sanitized;
}

export function redactSensitiveObject<T>(value: T): T {
  const seen = new WeakMap<object, unknown>();

  function visit(current: unknown): unknown {
    if (typeof current === 'string') {
      return redactSensitiveText(current);
    }
    if (
      current === null ||
      current === undefined ||
      typeof current !== 'object'
    ) {
      return current;
    }
    if (current instanceof Date) {
      return new Date(current.getTime());
    }
    if (current instanceof Error) {
      return {
        name: current.name,
        message: redactSensitiveText(current.message),
        stack: current.stack ? redactSensitiveText(current.stack) : undefined
      };
    }

    if (seen.has(current)) {
      return '[Circular]';
    }

    if (Array.isArray(current)) {
      const resultArray: unknown[] = [];
      seen.set(current, resultArray);
      for (const item of current) {
        resultArray.push(visit(item));
      }
      return resultArray;
    }

    const resultRecord: Record<string, unknown> = {};
    seen.set(current, resultRecord);
    for (const [key, entryValue] of Object.entries(
      current as Record<string, unknown>
    )) {
      if (SENSITIVE_KEY_REGEX.test(key)) {
        resultRecord[key] =
          entryValue === undefined || entryValue === null || entryValue === ''
            ? entryValue
            : REDACTED_MARKER;
      } else {
        resultRecord[key] = visit(entryValue);
      }
    }
    return resultRecord;
  }

  return visit(value) as T;
}
