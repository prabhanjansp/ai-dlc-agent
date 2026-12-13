import path from 'node:path';
import {
  type AgentRole,
  ToolAuthorizationDeniedError,
  type WorkflowState
} from '@ai-dlc/shared';

export const DEFAULT_PROTECTED_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.git(?:\/|$)/i,
  /^\.github(?:\/|$)/i,
  /^\.husky(?:\/|$)/i,
  /^CODEOWNERS$/i,
  /(?:^|\/)\.env(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /(?:^|\/)Dockerfile(?:\..+)?$/i,
  /(?:^|\/)docker-compose(?:\..+)?\.ya?ml$/i
];

const TEST_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:^|\/)(?:tests?|e2e|__tests__)\/.+/i,
  /\.(?:spec|test)\.[cm]?[jt]sx?$/i
];

const DEFAULT_ALLOWED_SANDBOX_BINARIES: ReadonlySet<string> = new Set([
  'pnpm',
  'npm',
  'yarn',
  'npx',
  'node',
  'tsc',
  'eslint',
  'vitest',
  'jest',
  'playwright',
  'rg',
  'semgrep',
  'git'
]);

const FORBIDDEN_SANDBOX_BINARIES: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'curl',
  'wget',
  'nc',
  'netcat',
  'socat',
  'ssh',
  'scp',
  'sftp',
  'sudo',
  'su',
  'docker',
  'kubectl',
  'mount',
  'umount',
  'chown'
]);

const ALLOWED_SANDBOX_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'ls-files',
  'rev-parse',
  'add',
  'commit'
]);

const SHELL_METACHAR_REGEX = /[;&|`$<>\\\n\r]/;

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___DOUBLE_STAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/___DOUBLE_STAR___/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function normalizeRepoRelativePath(rawPath: string): {
  readonly valid: boolean;
  readonly normalized: string;
  readonly reason?: string;
} {
  if (!rawPath || rawPath.includes('\0')) {
    return { valid: false, normalized: '', reason: 'Empty or null-byte path' };
  }
  const slashNormalized = rawPath.replace(/\\/g, '/').trim();
  if (slashNormalized.startsWith('/')) {
    return {
      valid: false,
      normalized: slashNormalized,
      reason: 'Absolute paths are forbidden; use workspace-relative paths'
    };
  }
  const posixNormalized = path.posix.normalize(slashNormalized);
  if (
    posixNormalized === '..' ||
    posixNormalized.startsWith('../') ||
    posixNormalized.includes('/../')
  ) {
    return {
      valid: false,
      normalized: posixNormalized,
      reason: 'Path traversal outside /workspace is forbidden'
    };
  }
  return { valid: true, normalized: posixNormalized };
}

export function isProtectedRepositoryPath(
  rawPath: string,
  extraProtectedGlobs: ReadonlyArray<string> = []
): { readonly protected: boolean; readonly reason?: string } {
  const norm = normalizeRepoRelativePath(rawPath);
  if (!norm.valid) {
    return { protected: true, reason: norm.reason };
  }

  for (const pattern of DEFAULT_PROTECTED_PATH_PATTERNS) {
    if (pattern.test(norm.normalized)) {
      return {
        protected: true,
        reason: `Path '${norm.normalized}' matches built-in protected governance path policy`
      };
    }
  }

  for (const glob of extraProtectedGlobs) {
    if (globToRegExp(glob).test(norm.normalized)) {
      return {
        protected: true,
        reason: `Path '${norm.normalized}' matches repository protected glob '${glob}'`
      };
    }
  }

  return { protected: false };
}

export function isTestFilePath(rawPath: string): boolean {
  const norm = normalizeRepoRelativePath(rawPath);
  if (!norm.valid) {
    return false;
  }
  return TEST_FILE_PATTERNS.some((re) => re.test(norm.normalized));
}

export interface CommandValidationResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

export function validateSandboxCommand(
  executable: string,
  args: ReadonlyArray<string>,
  extraAllowedBinaries: ReadonlyArray<string> = []
): CommandValidationResult {
  const trimmedExec = executable.trim();
  if (!trimmedExec || trimmedExec.includes('/') || trimmedExec.includes('\\')) {
    return {
      allowed: false,
      reason: `Executable '${executable}' must be a bare binary name without path separators`
    };
  }

  if (FORBIDDEN_SANDBOX_BINARIES.has(trimmedExec)) {
    return {
      allowed: false,
      reason: `Executable '${trimmedExec}' is explicitly prohibited inside sandbox containers`
    };
  }

  const allowedSet = new Set([
    ...DEFAULT_ALLOWED_SANDBOX_BINARIES,
    ...extraAllowedBinaries
  ]);
  if (!allowedSet.has(trimmedExec)) {
    return {
      allowed: false,
      reason: `Executable '${trimmedExec}' is not in the sandbox command allowlist`
    };
  }

  for (const arg of args) {
    if (arg.includes('\0') || SHELL_METACHAR_REGEX.test(arg)) {
      return {
        allowed: false,
        reason: `Command argument '${arg}' contains prohibited control or shell metacharacters`
      };
    }
  }

  if (trimmedExec === 'node') {
    const blockedFlags = new Set(['-e', '--eval', '-p', '--print']);
    if (args.some((a) => blockedFlags.has(a))) {
      return {
        allowed: false,
        reason: 'Inline node --eval / --print execution is prohibited in sandbox'
      };
    }
  }

  if (trimmedExec === 'git') {
    const subcommand = args[0] ?? '';
    if (!ALLOWED_SANDBOX_GIT_SUBCOMMANDS.has(subcommand)) {
      return {
        allowed: false,
        reason: `Git subcommand '${subcommand}' is not permitted inside sandbox (remote/push handled by host bridge)`
      };
    }
  }

  return { allowed: true };
}

export type CanonicalToolName =
  | 'jira.readIssue'
  | 'jira.postComment'
  | 'jira.transitionIssue'
  | 'repo.readFile'
  | 'repo.searchRipgrep'
  | 'repo.analyzeAst'
  | 'repo.gitRead'
  | 'sandbox.writeFile'
  | 'sandbox.execCommand'
  | 'sandbox.gitCommitLocal'
  | 'github.readMetadata'
  | 'github.createOrUpdateDraftPr'
  | 'github.mergePullRequest'
  | 'github.approvePullRequest'
  | 'github.updateBranchProtection';

const UNIVERSALLY_PROHIBITED_TOOLS: ReadonlySet<string> = new Set([
  'github.approvePullRequest',
  'github.updateBranchProtection'
]);

const ROLE_ALLOWED_TOOLS: Readonly<
  Record<AgentRole, ReadonlySet<CanonicalToolName>>
> = {
  ORCHESTRATOR: new Set(),
  JIRA: new Set([
    'jira.readIssue',
    'jira.postComment',
    'jira.transitionIssue'
  ]),
  REQUIREMENT_ANALYSIS: new Set(['jira.readIssue']),
  REPO_ANALYSIS: new Set([
    'repo.readFile',
    'repo.searchRipgrep',
    'repo.analyzeAst',
    'repo.gitRead',
    'github.readMetadata'
  ]),
  ARCHITECTURE: new Set([
    'repo.readFile',
    'repo.searchRipgrep',
    'repo.analyzeAst',
    'repo.gitRead',
    'github.readMetadata'
  ]),
  DEVELOPMENT: new Set([
    'repo.readFile',
    'repo.searchRipgrep',
    'repo.analyzeAst',
    'repo.gitRead',
    'sandbox.writeFile',
    'sandbox.execCommand',
    'sandbox.gitCommitLocal'
  ]),
  TESTING: new Set([
    'repo.readFile',
    'repo.searchRipgrep',
    'repo.gitRead',
    'sandbox.writeFile',
    'sandbox.execCommand',
    'sandbox.gitCommitLocal'
  ]),
  SECURITY_QA: new Set([
    'repo.readFile',
    'repo.searchRipgrep',
    'repo.gitRead',
    'sandbox.execCommand'
  ]),
  CODE_REVIEW: new Set([
    'repo.readFile',
    'repo.searchRipgrep',
    'repo.analyzeAst',
    'repo.gitRead'
  ]),
  PR_MANAGEMENT: new Set([
    'jira.postComment',
    'github.readMetadata',
    'github.createOrUpdateDraftPr',
    'github.mergePullRequest'
  ]),
  DOCUMENTATION: new Set([
    'jira.postComment',
    'jira.transitionIssue',
    'repo.readFile',
    'repo.gitRead',
    'github.readMetadata',
    'sandbox.writeFile'
  ])
};

export interface ToolAuthorizationRequest {
  readonly agentRole: AgentRole;
  readonly workflowState: WorkflowState;
  readonly toolName: string;
  readonly targetPath?: string;
  readonly command?: {
    readonly executable: string;
    readonly args: ReadonlyArray<string>;
  };
  readonly hasValidMergeAuthorizationToken?: boolean;
  readonly extraProtectedGlobs?: ReadonlyArray<string>;
  readonly extraAllowedBinaries?: ReadonlyArray<string>;
}

export interface ToolAuthorizationResult {
  readonly allowed: boolean;
  readonly reason: string;
}

export function authorizeToolCall(
  req: ToolAuthorizationRequest
): ToolAuthorizationResult {
  if (UNIVERSALLY_PROHIBITED_TOOLS.has(req.toolName)) {
    return {
      allowed: false,
      reason: `Tool '${req.toolName}' is universally prohibited by governance policy`
    };
  }

  const roleTools = ROLE_ALLOWED_TOOLS[req.agentRole];
  if (!roleTools.has(req.toolName as CanonicalToolName)) {
    return {
      allowed: false,
      reason: `Role ${req.agentRole} is not granted permission for tool '${req.toolName}'`
    };
  }

  // Merge tool requires MERGING state + cryptographic/PolicyEngine SHA token
  if (req.toolName === 'github.mergePullRequest') {
    if (req.workflowState !== 'MERGING') {
      return {
        allowed: false,
        reason: `github.mergePullRequest is restricted to MERGING state (current: ${req.workflowState})`
      };
    }
    if (!req.hasValidMergeAuthorizationToken) {
      return {
        allowed: false,
        reason:
          'github.mergePullRequest requires a single-use SHA-bound PolicyEngine MergeAuthorizationToken'
      };
    }
  }

  // File read/write path checks
  if (req.toolName === 'repo.readFile' && req.targetPath !== undefined) {
    const norm = normalizeRepoRelativePath(req.targetPath);
    if (!norm.valid) {
      return { allowed: false, reason: norm.reason ?? 'Invalid file path' };
    }
  }

  if (req.toolName === 'sandbox.writeFile') {
    if (!req.targetPath) {
      return {
        allowed: false,
        reason: 'sandbox.writeFile requires an explicit targetPath'
      };
    }
    const prot = isProtectedRepositoryPath(
      req.targetPath,
      req.extraProtectedGlobs
    );
    if (prot.protected) {
      return {
        allowed: false,
        reason: prot.reason ?? 'Target path is protected'
      };
    }

    if (req.agentRole === 'TESTING' && !isTestFilePath(req.targetPath)) {
      return {
        allowed: false,
        reason: `TESTING agent may only write test files; blocked write to '${req.targetPath}'`
      };
    }

    if (req.agentRole === 'DOCUMENTATION') {
      const norm = normalizeRepoRelativePath(req.targetPath).normalized;
      const isDocFile =
        norm.startsWith('docs/') ||
        norm === 'CHANGELOG.md' ||
        norm === 'README.md';
      if (!isDocFile) {
        return {
          allowed: false,
          reason: `DOCUMENTATION agent may only write docs/**, README.md, or CHANGELOG.md; blocked '${req.targetPath}'`
        };
      }
    }
  }

  // Sandbox command allowlist validation
  if (req.toolName === 'sandbox.execCommand') {
    if (!req.command) {
      return {
        allowed: false,
        reason: 'sandbox.execCommand requires structured command { executable, args }'
      };
    }
    const cmdCheck = validateSandboxCommand(
      req.command.executable,
      req.command.args,
      req.extraAllowedBinaries
    );
    if (!cmdCheck.allowed) {
      return {
        allowed: false,
        reason: cmdCheck.reason ?? 'Command blocked by sandbox allowlist'
      };
    }
  }

  return { allowed: true, reason: 'Authorized by agent permission matrix' };
}

export function assertToolCallAuthorized(req: ToolAuthorizationRequest): void {
  const res = authorizeToolCall(req);
  if (!res.allowed) {
    throw new ToolAuthorizationDeniedError(
      req.agentRole,
      req.workflowState,
      req.toolName,
      res.reason
    );
  }
}
