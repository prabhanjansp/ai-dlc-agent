import { describe, expect, it, vi } from 'vitest';
import {
  buildGVisorDockerCreateArgs,
  DEFAULT_SANDBOX_LIMITS,
  GVisorSandboxDriver,
  type ProcessRunner
} from '../src/index.js';

describe('@ai-dlc/execution-engine GVisorSandboxDriver (AIDLC-1002)', () => {
  it('adds --runtime runsc and an isolation label while keeping every hardened Docker flag', () => {
    const args = buildGVisorDockerCreateArgs(
      {
        executionId: 'exec-gvisor-1',
        hostWorkspaceDir: '/tmp/ws',
        imageTag: 'ai-dlc-sandbox:latest',
        networkEnabled: false
      },
      DEFAULT_SANDBOX_LIMITS
    );

    expect(args.slice(0, 3)).toEqual(['run', '--runtime', 'runsc']);
    expect(args).toContain('com.ai-dlc.isolation=gvisor-runsc');
    expect(args).toContain('--cap-drop=ALL');
    expect(args).toContain('--security-opt=no-new-privileges:true');
    expect(args).toContain('--read-only');
    expect(args[args.indexOf('--network') + 1]).toBe('none');
    expect(args[args.indexOf('--user') + 1]).toBe('10001:10001');
  });

  it('detects the runtime from docker info and provisions the container through runsc', async () => {
    const runner = vi.fn<ProcessRunner>(async (_binary, args) => {
      if (args[0] === 'info') {
        return {
          exitCode: 0,
          stdout: '{"runc":{"path":"runc"},"runsc":{"path":"/usr/bin/runsc"}}',
          stderr: '',
          timedOut: false
        };
      }
      return {
        exitCode: 0,
        stdout: 'gvisor-container-999\n',
        stderr: '',
        timedOut: false
      };
    });

    const driver = new GVisorSandboxDriver({ runner });
    expect(await driver.isRuntimeAvailable()).toBe(true);

    const handle = await driver.provision({
      executionId: 'exec-gvisor-2',
      hostWorkspaceDir: '/tmp/ws',
      imageTag: 'ai-dlc-sandbox:latest'
    });
    expect(handle.containerId).toBe('gvisor-container-999');
    expect(handle.networkMode).toBe('none');
    expect(runner).toHaveBeenCalledWith(
      'docker',
      expect.arrayContaining(['--runtime', 'runsc']),
      expect.any(Object)
    );
  });

  it('reports the runtime as unavailable when runsc is not registered', async () => {
    const runner: ProcessRunner = async () => ({
      exitCode: 0,
      stdout: '{"runc":{"path":"runc"}}',
      stderr: '',
      timedOut: false
    });
    const driver = new GVisorSandboxDriver({ runner });
    expect(await driver.isRuntimeAvailable()).toBe(false);
  });
});
