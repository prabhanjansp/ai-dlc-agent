import path from 'node:path';
import {
  buildHardenedDockerCreateArgs,
  defaultProcessRunner,
  DockerSandboxDriver,
  type ProcessRunner
} from './docker-sandbox.driver.js';
import {
  DEFAULT_SANDBOX_LIMITS,
  type SandboxProvisionOptions,
  type SandboxResourceLimits,
  type SandboxWorkspaceHandle
} from './sandbox.types.js';

/**
 * Builds the hardened `docker run` vector and adds `--runtime <runsc>` so the
 * container runs under the gVisor user-space kernel. Every DockerSandboxDriver
 * control (non-root, cap-drop ALL, read-only rootfs, network=none, limits) is kept.
 */
export function buildGVisorDockerCreateArgs(
  options: SandboxProvisionOptions,
  limits: SandboxResourceLimits,
  runtimeName = 'runsc'
): string[] {
  const baseArgs = buildHardenedDockerCreateArgs(options, limits);
  const [runSubcommand, ...rest] = baseArgs;
  return [
    runSubcommand ?? 'run',
    '--runtime',
    runtimeName,
    '--label',
    `com.ai-dlc.isolation=gvisor-${runtimeName}`,
    ...rest
  ];
}

/**
 * Stronger-isolation SandboxDriver for production hosts with gVisor installed.
 * Exec/read/write/destroy are inherited unchanged; only provisioning differs.
 */
export class GVisorSandboxDriver extends DockerSandboxDriver {
  private readonly runtimeName: string;
  private readonly gvisorRunner: ProcessRunner;

  constructor(deps: {
    readonly runtimeName?: string;
    readonly runner?: ProcessRunner;
  } = {}) {
    super({ runner: deps.runner });
    this.runtimeName = deps.runtimeName ?? 'runsc';
    this.gvisorRunner = deps.runner ?? defaultProcessRunner;
  }

  /** Returns true only if the Docker daemon lists the configured gVisor runtime. */
  public async isRuntimeAvailable(): Promise<boolean> {
    const res = await this.gvisorRunner(
      'docker',
      ['info', '--format', '{{json .Runtimes}}'],
      { timeoutMs: 10_000 }
    );
    if (res.exitCode !== 0) {
      return false;
    }
    try {
      const runtimes = JSON.parse(res.stdout) as Record<string, unknown>;
      return Object.prototype.hasOwnProperty.call(runtimes, this.runtimeName);
    } catch {
      return false;
    }
  }

  public override async provision(
    options: SandboxProvisionOptions
  ): Promise<SandboxWorkspaceHandle> {
    const limits: SandboxResourceLimits = {
      ...DEFAULT_SANDBOX_LIMITS,
      ...options.limits
    };
    const args = buildGVisorDockerCreateArgs(options, limits, this.runtimeName);
    const res = await this.gvisorRunner('docker', args, { timeoutMs: 30_000 });
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed to provision gVisor (${this.runtimeName}) sandbox container: ${res.stderr.trim()}`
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
}
