import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PolicyViolationError } from '@ai-dlc/shared';

const execFileAsync = promisify(execFile);

export const AGENT_BRANCH_REGEX = /^ai-dlc\/[A-Z][A-Z0-9_]*-\d+-[a-z0-9-]+$/;

const PROTECTED_BRANCH_REGEX =
  /^(?:main|master|develop|production|release\/.+)$/i;

export function buildAgentBranchName(jiraKey: string, slugSource: string): string {
  const safeSlug = slugSource
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'change';
  return `ai-dlc/${jiraKey.toUpperCase()}-${safeSlug}`;
}

export function assertSafeAgentBranchName(branchName: string): void {
  if (PROTECTED_BRANCH_REGEX.test(branchName)) {
    throw new PolicyViolationError(
      'PROTECTED_BRANCH_PUSH_DENIED',
      `Branch '${branchName}' is a protected branch and cannot be mutated by the agent`
    );
  }
  if (!AGENT_BRANCH_REGEX.test(branchName)) {
    throw new PolicyViolationError(
      'INVALID_AGENT_BRANCH_NAME',
      `Branch '${branchName}' does not match required pattern ai-dlc/<JIRA-KEY>-<slug>`
    );
  }
}

export class HostGitBridge {
  private readonly workspaceDir: string;

  constructor(workspaceDir: string) {
    this.workspaceDir = workspaceDir;
  }

  public async getHeadSha(): Promise<string> {
    const { stdout } = await this.git(['rev-parse', 'HEAD']);
    return stdout.trim();
  }

  public async createAgentBranch(
    jiraKey: string,
    slugSource: string
  ): Promise<{ branchName: string; baseCommitSha: string }> {
    const branchName = buildAgentBranchName(jiraKey, slugSource);
    assertSafeAgentBranchName(branchName);
    const baseCommitSha = await this.getHeadSha();
    await this.git(['checkout', '-b', branchName]);
    return { branchName, baseCommitSha };
  }

  public async stageAndCommit(
    message: string
  ): Promise<{ commitSha: string; diffStat: string }> {
    await this.git(['add', '-A']);
    await this.git([
      '-c',
      'user.name=AI-DLC Agent',
      '-c',
      'user.email=ai-dlc-bot@users.noreply.github.com',
      'commit',
      '-m',
      message
    ]);
    const commitSha = await this.getHeadSha();
    const { stdout: diffStat } = await this.git(['show', '--stat', '--format=', commitSha]);
    return { commitSha, diffStat: diffStat.trim() };
  }

  public async getDiffAgainstBase(baseCommitSha: string): Promise<string> {
    const { stdout } = await this.git(['diff', `${baseCommitSha}...HEAD`]);
    return stdout;
  }

  private async git(args: ReadonlyArray<string>): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync('git', [...args], {
      cwd: this.workspaceDir,
      maxBuffer: 4 * 1024 * 1024
    });
  }
}
