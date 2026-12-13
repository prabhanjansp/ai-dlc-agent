import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PolicyViolationError } from '@ai-dlc/shared';
import {
  assertSafeAgentBranchName,
  buildHardenedDockerCreateArgs,
  DEFAULT_SANDBOX_LIMITS,
  DockerSandboxDriver,
  HostGitBridge
} from '../src/index.js';

describe('@ai-dlc/execution-engine Hardened Docker Sandbox & Git Bridge (TC-501-A)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds hardened non-root Docker arguments with zero Docker socket, offline network, and resource caps', () => {
    const args = buildHardenedDockerCreateArgs(
      {
        executionId: 'exec-sec-1',
        hostWorkspaceDir: '/tmp/ws-1',
        imageTag: 'ai-dlc-sandbox:local'
      },
      DEFAULT_SANDBOX_LIMITS
    );

    const joined = args.join(' ');
    expect(joined).toContain('--user 10001:10001');
    expect(joined).toContain('--cap-drop=ALL');
    expect(joined).toContain('--security-opt=no-new-privileges:true');
    expect(joined).toContain('--read-only');
    expect(joined).toContain('--network none');
    expect(joined).toContain('--pids-limit 256');
    expect(joined).not.toContain('docker.sock');
    expect(joined).not.toContain('GROQ_API_KEY');
    expect(joined).not.toContain('DATABASE_URL');
  });

  it('blocks disallowed commands, protected paths, and symlink escapes outside /workspace', async () => {
    const ws = mkdtempSync(path.join(tmpdir(), 'aidlc-ws-'));
    tempDirs.push(ws);
    writeFileSync(path.join(ws, 'ok.ts'), 'export const x = 1;\n');
    symlinkSync('/etc/hosts', path.join(ws, 'escape-link.txt'));

    const capturedCalls: Array<{ bin: string; args: ReadonlyArray<string> }> = [];
    const driver = new DockerSandboxDriver({
      runner: async (bin, args) => {
        capturedCalls.push({ bin, args });
        return { exitCode: 0, stdout: 'container_abc123\n', stderr: '', timedOut: false };
      }
    });

    const handle = await driver.provision({
      executionId: 'exec-1',
      hostWorkspaceDir: ws,
      imageTag: 'ai-dlc-sandbox:local'
    });
    expect(handle.containerId).toBe('container_abc123');

    // Allowed command succeeds
    const okExec = await driver.execCommand(handle, 'tsc', ['--noEmit']);
    expect(okExec.exitCode).toBe(0);

    // Forbidden binaries blocked BEFORE invoking docker
    await expect(driver.execCommand(handle, 'bash', ['-c', 'id'])).rejects.toBeInstanceOf(
      PolicyViolationError
    );
    await expect(
      driver.execCommand(handle, 'curl', ['https://evil.example'])
    ).rejects.toBeInstanceOf(PolicyViolationError);

    // Protected path write blocked
    await expect(
      driver.writeFile(handle, '.github/workflows/ci.yml', 'name: pwn')
    ).rejects.toBeInstanceOf(PolicyViolationError);

    // Symlink pointing outside workspace blocked
    await expect(driver.readFile(handle, 'escape-link.txt')).rejects.toBeInstanceOf(
      PolicyViolationError
    );

    // Safe workspace read & write succeed
    await driver.writeFile(handle, 'src/hello.ts', 'export const hi = "ok";\n');
    expect(await driver.readFile(handle, 'src/hello.ts')).toContain('hi');

    await driver.destroy(handle);
    expect(capturedCalls[capturedCalls.length - 1]?.args).toEqual([
      'rm',
      '-fv',
      'container_abc123'
    ]);
  });

  it('enforces ai-dlc/<KEY>-<slug> branch naming and creates deterministic commits via HostGitBridge', async () => {
    expect(() => assertSafeAgentBranchName('main')).toThrow(PolicyViolationError);
    expect(() => assertSafeAgentBranchName('release/1.0')).toThrow(PolicyViolationError);
    expect(() => assertSafeAgentBranchName('ai-dlc/PROJ-501-add-filter')).not.toThrow();

    const repoDir = mkdtempSync(path.join(tmpdir(), 'aidlc-git-'));
    tempDirs.push(repoDir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    writeFileSync(path.join(repoDir, 'README.md'), '# Fixture\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
      { cwd: repoDir }
    );

    const bridge = new HostGitBridge(repoDir);
    const { branchName, baseCommitSha } = await bridge.createAgentBranch(
      'PROJ-501',
      'Add Overdue Filter'
    );
    expect(branchName).toBe('ai-dlc/PROJ-501-add-overdue-filter');
    expect(baseCommitSha).toMatch(/^[0-9a-f]{40}$/);

    writeFileSync(path.join(repoDir, 'feature.ts'), 'export const overdue = true;\n');
    const { commitSha } = await bridge.stageAndCommit('feat(PROJ-501): add overdue filter');
    expect(commitSha).not.toBe(baseCommitSha);
    expect(await bridge.getDiffAgainstBase(baseCommitSha)).toContain('overdue = true');
  });
});
