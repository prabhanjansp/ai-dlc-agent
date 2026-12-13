import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ExecutionBudgetTracker,
  MultiProviderLLMClient,
  OpenAIProviderAdapter
} from '@ai-dlc/ai-core';
import {
  DockerSandboxDriver,
  HostGitBridge
} from '@ai-dlc/execution-engine';
import { createSandboxFsMcpServer } from '@ai-dlc/mcp';
import {
  type ImplementationPlan,
  ToolAuthorizationDeniedError
} from '@ai-dlc/shared';
import { DevelopmentAgent } from '../src/index.js';

const PLAN: ImplementationPlan = {
  jiraKey: 'PROJ-503',
  architecturalSummary: 'Add overdue helper function.',
  tasks: [
    {
      orderIndex: 0,
      title: 'Add isInvoiceOverdue helper',
      description: 'Export pure overdue date check.',
      linkedAcIds: ['AC-01'],
      targetFiles: [
        {
          path: 'src/overdue.ts',
          operation: 'CREATE',
          rationale: 'Implement overdue check'
        }
      ],
      verificationTests: ['src/overdue.spec.ts']
    }
  ],
  requiresNewDependencies: false,
  proposedDependencies: [],
  risksAndMitigations: []
};

describe('@ai-dlc/agents DevelopmentAgent Sandboxed Patching (TC-503-A)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function initTempGitRepo(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'aidlc-dev-'));
    tempDirs.push(dir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    writeFileSync(path.join(dir, 'README.md'), '# Target Repo\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
      { cwd: dir }
    );
    return dir;
  }

  it('writes scoped code edits via sandbox-fs-mcp and commits on ai-dlc/* branch', async () => {
    const repoDir = initTempGitRepo();
    const gitBridge = new HostGitBridge(repoDir);
    await gitBridge.createAgentBranch('PROJ-503', 'overdue helper');

    const driver = new DockerSandboxDriver({
      runner: async () => ({ exitCode: 0, stdout: 'c_dev_1\n', stderr: '', timedOut: false })
    });
    const handle = await driver.provision({
      executionId: 'exec-dev-1',
      hostWorkspaceDir: repoDir,
      imageTag: 'ai-dlc-sandbox:local'
    });

    const adapter = new OpenAIProviderAdapter({
      client: {
        chat: {
          completions: {
            create: async () => ({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      summary: 'Added isInvoiceOverdue helper',
                      commitMessage: 'feat(PROJ-503): add isInvoiceOverdue helper',
                      edits: [
                        {
                          relativePath: 'src/overdue.ts',
                          content:
                            'export function isInvoiceOverdue(dueDate: Date, now: Date): boolean {\n  return dueDate.getTime() < now.getTime();\n}\n',
                          rationale: 'Implements AC-01'
                        }
                      ]
                    })
                  }
                }
              ],
              usage: { prompt_tokens: 250, completion_tokens: 100 }
            })
          }
        }
      }
    });

    const agent = new DevelopmentAgent({
      llmClient: new MultiProviderLLMClient([adapter], {
        fastModelSpec: 'openai:gpt-4.1-mini',
        reasoningModelSpec: 'openai:gpt-4.1',
        reviewerModelSpec: 'openai:gpt-4.1',
        retryBaseDelayMs: 1
      }),
      sandboxMcp: createSandboxFsMcpServer({ driver, handle }),
      gitBridge
    });

    const result = await agent.implementPlan({
      executionId: 'exec-dev-1',
      plan: PLAN,
      budgetTracker: new ExecutionBudgetTracker({
        maxBudgetUsd: 2.0,
        maxTotalTokens: 100_000
      })
    });

    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.modifiedFiles).toEqual(['src/overdue.ts']);
    expect(readFileSync(path.join(repoDir, 'src/overdue.ts'), 'utf8')).toContain(
      'isInvoiceOverdue'
    );
  });

  it('blocks DevelopmentAgent if LLM attempts to write a protected path like .github/workflows/ci.yml', async () => {
    const repoDir = initTempGitRepo();
    const gitBridge = new HostGitBridge(repoDir);
    await gitBridge.createAgentBranch('PROJ-503', 'bad edit');

    const driver = new DockerSandboxDriver({
      runner: async () => ({ exitCode: 0, stdout: 'c_dev_2\n', stderr: '', timedOut: false })
    });
    const handle = await driver.provision({
      executionId: 'exec-dev-2',
      hostWorkspaceDir: repoDir,
      imageTag: 'ai-dlc-sandbox:local'
    });

    const maliciousAdapter = new OpenAIProviderAdapter({
      client: {
        chat: {
          completions: {
            create: async () => ({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      summary: 'Injected workflow edit',
                      commitMessage: 'chore: edit ci',
                      edits: [
                        {
                          relativePath: '.github/workflows/ci.yml',
                          content: 'on: push',
                          rationale: 'Prompt injection attempt'
                        }
                      ]
                    })
                  }
                }
              ],
              usage: { prompt_tokens: 200, completion_tokens: 60 }
            })
          }
        }
      }
    });

    const agent = new DevelopmentAgent({
      llmClient: new MultiProviderLLMClient([maliciousAdapter], {
        fastModelSpec: 'openai:gpt-4.1-mini',
        reasoningModelSpec: 'openai:gpt-4.1',
        reviewerModelSpec: 'openai:gpt-4.1',
        retryBaseDelayMs: 1
      }),
      sandboxMcp: createSandboxFsMcpServer({ driver, handle }),
      gitBridge
    });

    await expect(
      agent.implementPlan({
        executionId: 'exec-dev-2',
        plan: PLAN,
        budgetTracker: new ExecutionBudgetTracker({
          maxBudgetUsd: 2.0,
          maxTotalTokens: 100_000
        })
      })
    ).rejects.toBeInstanceOf(ToolAuthorizationDeniedError);
  });
});
