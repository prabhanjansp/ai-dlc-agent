import type {
  SandboxDriver,
  SandboxWorkspaceHandle
} from '@ai-dlc/execution-engine';
import { evaluateCoveragePolicy } from '@ai-dlc/policy-engine';
import type { CoverageMetrics, CoveragePolicyConfig } from '@ai-dlc/shared';
import { computeChangedCodeCoverage } from './lcov-diff-coverage.js';

export interface QualityGateRunResult {
  readonly lintPassed: boolean;
  readonly typecheckPassed: boolean;
  readonly buildPassed: boolean;
  readonly testsPassed: boolean;
  readonly coveragePolicyPassed: boolean;
  readonly coverageMetrics: CoverageMetrics | null;
  readonly overallPassed: boolean;
  readonly diagnostics: ReadonlyArray<string>;
}

export class QualityGateRunner {
  private readonly driver: SandboxDriver;

  constructor(deps: { readonly driver: SandboxDriver }) {
    this.driver = deps.driver;
  }

  public async runQualityChecks(params: {
    readonly handle: SandboxWorkspaceHandle;
    readonly unifiedDiff: string;
    readonly lcovRelativePath?: string;
    readonly coverageConfig?: Partial<CoveragePolicyConfig>;
    readonly preChangeOverallLinePct?: number | null;
  }): Promise<QualityGateRunResult> {
    const diagnostics: string[] = [];

    const typecheckRes = await this.driver.execCommand(params.handle, 'pnpm', [
      'typecheck'
    ]);
    const typecheckPassed = typecheckRes.exitCode === 0;
    if (!typecheckPassed) {
      diagnostics.push(
        `Typecheck failed:\n${(typecheckRes.stderr || typecheckRes.stdout).slice(0, 1500)}`
      );
    }

    const lintRes = await this.driver.execCommand(params.handle, 'pnpm', [
      'lint'
    ]);
    const lintPassed = lintRes.exitCode === 0;
    if (!lintPassed) {
      diagnostics.push(
        `ESLint failed:\n${(lintRes.stderr || lintRes.stdout).slice(0, 1500)}`
      );
    }

    const buildRes = await this.driver.execCommand(params.handle, 'pnpm', [
      'build'
    ]);
    const buildPassed = buildRes.exitCode === 0;
    if (!buildPassed) {
      diagnostics.push(
        `Build failed:\n${(buildRes.stderr || buildRes.stdout).slice(0, 1500)}`
      );
    }

    const testRes = await this.driver.execCommand(params.handle, 'pnpm', [
      'test:coverage'
    ]);
    const testsPassed = testRes.exitCode === 0;
    if (!testsPassed) {
      diagnostics.push(
        `Tests failed:\n${(testRes.stderr || testRes.stdout).slice(0, 1500)}`
      );
    }

    let coverageMetrics: CoverageMetrics | null = null;
    let coveragePolicyPassed = false;

    if (testsPassed) {
      try {
        const lcovText = await this.driver.readFile(
          params.handle,
          params.lcovRelativePath ?? 'coverage/lcov.info'
        );
        coverageMetrics = computeChangedCodeCoverage({
          unifiedDiff: params.unifiedDiff,
          lcovText,
          criticalPathGlobs: params.coverageConfig?.criticalPathGlobs,
          preChangeOverallLinePct: params.preChangeOverallLinePct
        });
        const evalRes = evaluateCoveragePolicy(
          coverageMetrics,
          params.coverageConfig
        );
        coveragePolicyPassed = evalRes.passed;
        if (!evalRes.passed) {
          diagnostics.push(...evalRes.violations);
        }
      } catch (err) {
        coveragePolicyPassed = false;
        diagnostics.push(
          `Coverage report unavailable: ${err instanceof Error ? err.message : 'unknown error'}`
        );
      }
    }

    const overallPassed =
      lintPassed &&
      typecheckPassed &&
      buildPassed &&
      testsPassed &&
      coveragePolicyPassed;

    return {
      lintPassed,
      typecheckPassed,
      buildPassed,
      testsPassed,
      coveragePolicyPassed,
      coverageMetrics,
      overallPassed,
      diagnostics
    };
  }
}
