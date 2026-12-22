const REDACTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    label: "AWS_ACCESS_KEY",
    regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    label: "ANTHROPIC_KEY",
    regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    label: "OPENAI_KEY",
    regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    label: "GITHUB_TOKEN",
    regex: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  },
  {
    label: "MEMONIX_TOKEN",
    regex: /\b(?:mnx|mymem)_[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    label: "SLACK_TOKEN",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
  },
  {
    label: "PADDLE_KEY",
    regex: /\bpdl_(?:live|sdbx|ntfset)_[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    label: "RESEND_KEY",
    regex: /\bre_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    label: "GOOGLE_API_KEY",
    regex: /\bAIza[0-9A-Za-z_-]{35,}\b/g,
  },
  {
    label: "BEARER_TOKEN",
    regex: /(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi,
  },
  {
    label: "JWT",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    label: "DB_URL_PASSWORD",
    regex: /((?:postgres|postgresql|mysql|mongodb|redis)(?:\+srv)?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi,
  },
];

export interface RedactionResult {
  text: string;
  redacted: boolean;
  findings: string[];
}

export function redactSecrets(input: string): RedactionResult {
  let text = input;
  const findings = new Set<string>();

  for (const { label, regex } of REDACTION_PATTERNS) {
    regex.lastIndex = 0;
    if (label === "DB_URL_PASSWORD") {
      text = text.replace(regex, (_match, prefix, _secret, at) => {
        findings.add(label);
        return `${prefix}[REDACTED:${label}]${at}`;
      });
    } else if (label === "BEARER_TOKEN") {
      text = text.replace(regex, (_match, prefix) => {
        findings.add(label);
        return `${prefix}[REDACTED:${label}]`;
      });
    } else {
      text = text.replace(regex, () => {
        findings.add(label);
        return `[REDACTED:${label}]`;
      });
    }
  }

  return {
    text,
    redacted: findings.size > 0,
    findings: Array.from(findings),
  };
}
