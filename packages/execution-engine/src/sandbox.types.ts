export interface SandboxResourceLimits {
  readonly cpuCores: number;
  readonly memoryMb: number;
  readonly pidsLimit: number;
  readonly commandTimeoutMs: number;
}

export interface SandboxProvisionOptions {
  readonly executionId: string;
  readonly hostWorkspaceDir: string;
  readonly imageTag: string;
  readonly networkEnabled?: boolean;
  readonly limits?: Partial<SandboxResourceLimits>;
  readonly extraProtectedGlobs?: ReadonlyArray<string>;
  readonly extraAllowedBinaries?: ReadonlyArray<string>;
}

export interface SandboxWorkspaceHandle {
  readonly containerId: string;
  readonly executionId: string;
  readonly hostWorkspaceDir: string;
  readonly imageTag: string;
  readonly networkMode: 'none' | 'bridge';
  readonly limits: SandboxResourceLimits;
  readonly extraProtectedGlobs: ReadonlyArray<string>;
  readonly extraAllowedBinaries: ReadonlyArray<string>;
}

export interface SandboxExecResult {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

export interface SandboxDriver {
  provision(options: SandboxProvisionOptions): Promise<SandboxWorkspaceHandle>;
  execCommand(
    handle: SandboxWorkspaceHandle,
    executable: string,
    args: ReadonlyArray<string>,
    timeoutMs?: number
  ): Promise<SandboxExecResult>;
  readFile(
    handle: SandboxWorkspaceHandle,
    relativePath: string
  ): Promise<string>;
  writeFile(
    handle: SandboxWorkspaceHandle,
    relativePath: string,
    content: string
  ): Promise<void>;
  destroy(handle: SandboxWorkspaceHandle): Promise<void>;
}

export const DEFAULT_SANDBOX_LIMITS: SandboxResourceLimits = {
  cpuCores: 2,
  memoryMb: 4096,
  pidsLimit: 256,
  commandTimeoutMs: 300_000
};
