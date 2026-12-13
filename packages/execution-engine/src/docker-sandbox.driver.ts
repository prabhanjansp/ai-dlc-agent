import { execFile } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  isProtectedRepositoryPath,
  normalizeRepoRelativePath,
  validateSandboxCommand
} from '@ai-dlc/policy-engine';
import { PolicyViolationError } from '@ai-dlc/shared';
import {
  DEFAULT_SANDBOX_LIMITS,
  type SandboxDriver,
  type SandboxExecResult,
  type SandboxProvisionOptions,
  type SandboxResourceLimits,
  type SandboxWorkspaceHandle
} from './sandbox.types.js';

const execFileAsync = promisify(execFile);

export type ProcessRunner = (
  binary: string,
  args: ReadonlyArray<string>,
  options?: { timeoutMs?: number; cwd?: string }
) => Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }>;

export async function defaultProcessRunner(
  binary: string,
  args: ReadonlyArray<string>,
  options?: { timeoutMs?: number; cwd?: string }
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, [...args], {
      cwd: options?.cwd,
      timeout: options?.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      // Explicitly strip sensitive host env vars when spawning docker CLI
      env: {
        PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: process.env['HOME'] ?? '/tmp'
      }
    });
    return { exitCode: 0, stdout, stderr, timedOut: false };
  } catch (err) {
    const e = err as {
      code?: number | string;
      killed?: boolean;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const timedOut = Boolean(e.killed);
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    return {
      exitCode,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? 'Command execution failed',
      timedOut
    };
  }
}

/**
 * Builds the hardened `docker run -d` argument vector obeying SANDBOX-EXECUTION-POLICY.md:
 * - Non-root UID/GID 10001
 * - --cap-drop=ALL & --security-opt=no-new-privileges:true
 * - Read-only rootfs + non-exec /tmp tmpfs
 * - Default --network=none during development/build/test/SAST
 * - CPU, RAM (no swap), and PID caps
 * - ZERO Docker socket mount and ZERO host secret env propagation
 */
export function buildHardenedDockerCreateArgs(
  options: SandboxProvisionOptions,
  limits: SandboxResourceLimits
): string[] {
  const networkMode = options.networkEnabled ? 'bridge' : 'none';
  return [
    'run',
    '-d',
    '--rm',
    '--user',
    '10001:10001',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=512m',
    '--network',
    networkMode,
    '--cpus',
    String(limits.cpuCores),
    '--memory',
    `${limits.memoryMb}m`,
    '--memory-swap',
    `${limits.memoryMb}m`,
    '--pids-limit',
    String(limits.pidsLimit),
    '--workdir',
    '/workspace',
    '--env',
    'CI=true',
    '--env',
    'NODE_ENV=test',
    '--env',
    'HOME=/tmp',
    '--label',
    'com.ai-dlc.managed=true',
    '--label',
    `com.ai-dlc.execution-id=${options.executionId}`,
    '--volume',
    `${path.resolve(options.hostWorkspaceDir)}:/workspace:rw`,
    options.imageTag,
    'sleep',
    '2700'
  ];
}

/**
 * Resolves a workspace-relative path safely, preventing `..`, absolute paths,
 * and symlink escapes outside the workspace root.
 */
export function resolveSafeWorkspaceFilePath(
  hostWorkspaceDir: string,
  relativePath: string,
  mustExist: boolean
): string {
  const norm = normalizeRepoRelativePath(relativePath);
  if (!norm.valid) {
    throw new PolicyViolationError(
      'SANDBOX_PATH_TRAVERSAL_BLOCKED',
      norm.reason ?? `Invalid workspace path '${relativePath}'`
    );
  }

  const realRoot = realpathSync(hostWorkspaceDir);
  const targetAbs = path.resolve(realRoot, norm.normalized);

  if (targetAbs !== realRoot && !targetAbs.startsWith(`${realRoot}${path.sep}`)) {
    throw new PolicyViolationError(
      'SANDBOX_PATH_TRAVERSAL_BLOCKED',
      `Resolved path '${relativePath}' escapes workspace root`
    );
  }

  if (mustExist) {
    const stat = lstatSync(targetAbs);
    if (stat.isSymbolicLink()) {
      const realTarget = realpathSync(targetAbs);
      if (
        realTarget !== realRoot &&
        !realTarget.startsWith(`${realRoot}${path.sep}`)
      ) {
        throw new PolicyViolationError(
          'SANDBOX_SYMLINK_ESCAPE_BLOCKED',
          `Symlink '${relativePath}' points outside workspace root`
        );
      }
    }
  } else {
    // Check nearest existing ancestor for symlink escape before write
    let current = path.dirname(targetAbs);
    while (current.startsWith(realRoot)) {
      try {
        const realAncestor = realpathSync(current);
        if (
          realAncestor !== realRoot &&
          !realAncestor.startsWith(`${realRoot}${path.sep}`)
        ) {
          throw new PolicyViolationError(
            'SANDBOX_SYMLINK_ESCAPE_BLOCKED',
            `Parent directory of '${relativePath}' escapes workspace root via symlink`
          );
        }
        break;
      } catch (err) {
        if (err instanceof PolicyViolationError) throw err;
        current = path.dirname(current);
      }
    }
  }

  return targetAbs;
}

export class DockerSandboxDriver implements SandboxDriver {
  private readonly runner: ProcessRunner;

  constructor(deps: { readonly runner?: ProcessRunner } = {}) {
    this.runner = deps.runner ?? defaultProcessRunner;
  }

  public async provision(
    options: SandboxProvisionOptions
  ): Promise<SandboxWorkspaceHandle> {
    const limits: SandboxResourceLimits = {
      ...DEFAULT_SANDBOX_LIMITS,
      ...options.limits
    };
    const dockerArgs = buildHardenedDockerCreateArgs(options, limits);
    const res = await this.runner('docker', dockerArgs, { timeoutMs: 30_000 });
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to provision Docker sandbox container: ${res.stderr.trim()}`
      );
    }

    return {
      containerId: res.stdout.trim(),
      executionId: options.executionId,
      hostWorkspaceDir: path.resolve(options.hostWorkspaceDir),
      imageTag: options.imageTag,
      networkMode: options.networkEnabled ? 'bridge' : 'none',
      limits,
      extraProtectedGlobs: options.extraProtectedGlobs ?? [],
      extraAllowedBinaries: options.extraAllowedBinaries ?? []
    };
  }

  public async execCommand(
    handle: SandboxWorkspaceHandle,
    executable: string,
    args: ReadonlyArray<string>,
    timeoutMs?: number
  ): Promise<SandboxExecResult> {
    const check = validateSandboxCommand(
      executable,
      args,
      handle.extraAllowedBinaries
    );
    if (!check.allowed) {
      throw new PolicyViolationError(
        'SANDBOX_COMMAND_BLOCKED',
        check.reason ?? `Command '${executable}' blocked by allowlist`,
        { executable, args }
      );
    }

    const start = Date.now();
    const res = await this.runner(
      'docker',
      ['exec', '--user', '10001:10001', handle.containerId, executable, ...args],
      { timeoutMs: timeoutMs ?? handle.limits.commandTimeoutMs }
    );

    return {
      executable,
      args,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: Date.now() - start,
      timedOut: res.timedOut
    };
  }

  public async readFile(
    handle: SandboxWorkspaceHandle,
    relativePath: string
  ): Promise<string> {
    const safeAbs = resolveSafeWorkspaceFilePath(
      handle.hostWorkspaceDir,
      relativePath,
      true
    );
    return readFileSync(safeAbs, 'utf8');
  }

  public async writeFile(
    handle: SandboxWorkspaceHandle,
    relativePath: string,
    content: string
  ): Promise<void> {
    const prot = isProtectedRepositoryPath(
      relativePath,
      handle.extraProtectedGlobs
    );
    if (prot.protected) {
      throw new PolicyViolationError(
        'SANDBOX_PROTECTED_PATH_BLOCKED',
        prot.reason ?? `Write to protected path '${relativePath}' is denied`,
        { relativePath }
      );
    }

    const safeAbs = resolveSafeWorkspaceFilePath(
      handle.hostWorkspaceDir,
      relativePath,
      false
    );
    mkdirSync(path.dirname(safeAbs), { recursive: true });
    writeFileSync(safeAbs, content, 'utf8');
  }

  public async destroy(handle: SandboxWorkspaceHandle): Promise<void> {
    await this.runner('docker', ['rm', '-fv', handle.containerId], {
      timeoutMs: 15_000
    });
  }
}
