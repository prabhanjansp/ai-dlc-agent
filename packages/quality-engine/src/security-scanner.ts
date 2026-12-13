import { redactSensitiveText } from '@ai-dlc/shared';

export type SecuritySeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface SecurityFinding {
  readonly source: 'SECRET_SCAN' | 'SAST' | 'DEPENDENCY_AUDIT';
  readonly ruleId: string;
  readonly severity: SecuritySeverity;
  readonly filePath: string;
  readonly message: string;
  readonly maskedSnippet?: string;
}

const DIFF_SECRET_RULES: ReadonlyArray<{
  readonly ruleId: string;
  readonly regex: RegExp;
}> = [
  { ruleId: 'SECRET_PEM_PRIVATE_KEY', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { ruleId: 'SECRET_GITHUB_TOKEN', regex: /\b(?:ghs|ghp|gho|ghu|ghr)_[A-Za-z0-9]{20,255}\b/ },
  { ruleId: 'SECRET_GITHUB_PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/ },
  { ruleId: 'SECRET_AWS_ACCESS_KEY', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { ruleId: 'SECRET_OPENAI_KEY', regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9\-_]{20,255}\b/ },
  { ruleId: 'SECRET_ANTHROPIC_KEY', regex: /\bsk-ant-[A-Za-z0-9\-_]{16,255}\b/ },
  { ruleId: 'SECRET_GOOGLE_KEY', regex: /\bAIza[0-9A-Za-z\-_]{31,60}\b/ },
  { ruleId: 'SECRET_GROQ_KEY', regex: /\bgsk_[A-Za-z0-9]{20,255}\b/ },
  { ruleId: 'SECRET_JIRA_TOKEN', regex: /\bATATT3x[A-Za-z0-9\-_=]{20,512}/ }
];

const STATIC_SAST_RULES: ReadonlyArray<{
  readonly ruleId: string;
  readonly severity: SecuritySeverity;
  readonly regex: RegExp;
  readonly message: string;
}> = [
  {
    ruleId: 'TS_COMMAND_INJECTION_EXEC',
    severity: 'CRITICAL',
    regex: /\b(?:child_process\.)?exec(?:Sync)?\s*\([^)]*(?:\$\{|req\.|params\.|query\.|body\.)/,
    message: 'Potential OS command injection via shell exec() with dynamic input; use execFile() with allowlisted args.'
  },
  {
    ruleId: 'TS_DYNAMIC_EVAL',
    severity: 'HIGH',
    regex: /\b(?:eval|new\s+Function)\s*\(/,
    message: 'Dynamic code execution via eval()/Function() is prohibited.'
  },
  {
    ruleId: 'REACT_DANGEROUS_INNER_HTML',
    severity: 'HIGH',
    regex: /\bdangerouslySetInnerHTML\b/,
    message: 'Potential XSS sink via dangerouslySetInnerHTML without sanitized allowlist.'
  },
  {
    ruleId: 'SQL_RAW_INTERPOLATION',
    severity: 'CRITICAL',
    regex: /\$(?:queryRawUnsafe|executeRawUnsafe)\s*\(/,
    message: 'Unsafe raw SQL execution detected; use parameterized Prisma queries.'
  }
];

function extractAddedDiffLines(
  unifiedDiff: string
): Array<{ filePath: string; content: string }> {
  const added: Array<{ filePath: string; content: string }> = [];
  let currentFile = 'unknown';

  for (const line of unifiedDiff.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice('+++ b/'.length).trim();
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added.push({ filePath: currentFile, content: line.slice(1) });
    }
  }
  return added;
}

export function scanDiffForSecrets(unifiedDiff: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const { filePath, content } of extractAddedDiffLines(unifiedDiff)) {
    for (const rule of DIFF_SECRET_RULES) {
      if (rule.regex.test(content)) {
        findings.push({
          source: 'SECRET_SCAN',
          ruleId: rule.ruleId,
          severity: 'CRITICAL',
          filePath,
          message: `Hardcoded credential matching ${rule.ruleId} detected in added diff line`,
          maskedSnippet: redactSensitiveText(content).slice(0, 120)
        });
      }
    }
  }
  return findings;
}

export function scanDiffStaticSast(unifiedDiff: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const { filePath, content } of extractAddedDiffLines(unifiedDiff)) {
    for (const rule of STATIC_SAST_RULES) {
      if (rule.regex.test(content)) {
        findings.push({
          source: 'SAST',
          ruleId: rule.ruleId,
          severity: rule.severity,
          filePath,
          message: rule.message,
          maskedSnippet: redactSensitiveText(content.trim()).slice(0, 120)
        });
      }
    }
  }
  return findings;
}

export function parseSemgrepSarif(sarifRaw: unknown): SecurityFinding[] {
  if (!sarifRaw || typeof sarifRaw !== 'object') return [];
  const sarif = sarifRaw as {
    runs?: Array<{
      results?: Array<{
        ruleId?: string;
        level?: string;
        message?: { text?: string };
        locations?: Array<{
          physicalLocation?: { artifactLocation?: { uri?: string } };
        }>;
      }>;
    }>;
  };

  const findings: SecurityFinding[] = [];
  for (const run of sarif.runs ?? []) {
    for (const res of run.results ?? []) {
      const level = (res.level ?? 'warning').toLowerCase();
      const severity: SecuritySeverity =
        level === 'error' ? 'HIGH' : level === 'warning' ? 'MEDIUM' : 'LOW';
      findings.push({
        source: 'SAST',
        ruleId: res.ruleId ?? 'semgrep.rule',
        severity,
        filePath:
          res.locations?.[0]?.physicalLocation?.artifactLocation?.uri ?? 'unknown',
        message: res.message?.text ?? 'Semgrep security finding'
      });
    }
  }
  return findings;
}

export function evaluateDependencyAuditDelta(params: {
  readonly baselineHighOrCriticalIds: ReadonlyArray<string>;
  readonly postChangeHighOrCriticalIds: ReadonlyArray<string>;
}): SecurityFinding[] {
  const baseline = new Set(params.baselineHighOrCriticalIds);
  const findings: SecurityFinding[] = [];
  for (const advisoryId of params.postChangeHighOrCriticalIds) {
    if (!baseline.has(advisoryId)) {
      findings.push({
        source: 'DEPENDENCY_AUDIT',
        ruleId: advisoryId,
        severity: 'HIGH',
        filePath: 'package.json',
        message: `Newly introduced High/Critical dependency advisory '${advisoryId}'`
      });
    }
  }
  return findings;
}

export interface SecurityGateReport {
  readonly sastPassed: boolean;
  readonly dependencyAuditPassed: boolean;
  readonly secretScanPassed: boolean;
  readonly realSecretDetectedInDiff: boolean;
  readonly overallPassed: boolean;
  readonly findings: ReadonlyArray<SecurityFinding>;
}

export function evaluateSecurityGate(params: {
  readonly unifiedDiff: string;
  readonly semgrepSarif?: unknown;
  readonly baselineAuditAdvisories?: ReadonlyArray<string>;
  readonly postChangeAuditAdvisories?: ReadonlyArray<string>;
}): SecurityGateReport {
  const secretFindings = scanDiffForSecrets(params.unifiedDiff);
  const sastFindings = [
    ...scanDiffStaticSast(params.unifiedDiff),
    ...parseSemgrepSarif(params.semgrepSarif)
  ];
  const auditFindings = evaluateDependencyAuditDelta({
    baselineHighOrCriticalIds: params.baselineAuditAdvisories ?? [],
    postChangeHighOrCriticalIds: params.postChangeAuditAdvisories ?? []
  });

  const blockingSast = sastFindings.filter(
    (f) => f.severity === 'CRITICAL' || f.severity === 'HIGH'
  );

  const secretScanPassed = secretFindings.length === 0;
  const sastPassed = blockingSast.length === 0;
  const dependencyAuditPassed = auditFindings.length === 0;

  return {
    sastPassed,
    dependencyAuditPassed,
    secretScanPassed,
    realSecretDetectedInDiff: !secretScanPassed,
    overallPassed: secretScanPassed && sastPassed && dependencyAuditPassed,
    findings: [...secretFindings, ...sastFindings, ...auditFindings]
  };
}
