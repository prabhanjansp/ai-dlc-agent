import {
  type CoverageMetrics,
  type CoveragePolicyConfig,
  CoveragePolicyConfigSchema
} from '@ai-dlc/shared';

export interface CoverageEvaluationResult {
  readonly passed: boolean;
  readonly violations: ReadonlyArray<string>;
}

export function evaluateCoveragePolicy(
  metrics: CoverageMetrics,
  rawConfig?: Partial<CoveragePolicyConfig>
): CoverageEvaluationResult {
  const config = CoveragePolicyConfigSchema.parse(rawConfig ?? {});
  const violations: string[] = [];

  if (config.enforceOnChangedCode) {
    if (metrics.changedLinePct < config.lineTargetPct) {
      violations.push(
        `Changed-code line coverage ${metrics.changedLinePct.toFixed(1)}% is below target ${config.lineTargetPct}%`
      );
    }
    if (metrics.changedBranchPct < config.branchTargetPct) {
      violations.push(
        `Changed-code branch coverage ${metrics.changedBranchPct.toFixed(1)}% is below target ${config.branchTargetPct}%`
      );
    }
    if (metrics.changedFunctionPct < config.functionTargetPct) {
      violations.push(
        `Changed-code function coverage ${metrics.changedFunctionPct.toFixed(1)}% is below target ${config.functionTargetPct}%`
      );
    }
    if (
      metrics.criticalChangedLinePct !== null &&
      metrics.criticalChangedLinePct < config.criticalLogicTargetPct
    ) {
      violations.push(
        `Critical business logic changed-line coverage ${metrics.criticalChangedLinePct.toFixed(1)}% is below target ${config.criticalLogicTargetPct}%`
      );
    }
  }

  if (
    config.preventOverallSuiteRegression &&
    metrics.preChangeOverallLinePct !== null &&
    metrics.postChangeOverallLinePct + 0.05 < metrics.preChangeOverallLinePct
  ) {
    violations.push(
      `Overall suite line coverage regressed from ${metrics.preChangeOverallLinePct.toFixed(2)}% to ${metrics.postChangeOverallLinePct.toFixed(2)}%`
    );
  }

  if (
    config.minimumOverallLineFloorPct !== undefined &&
    metrics.postChangeOverallLinePct < config.minimumOverallLineFloorPct
  ) {
    violations.push(
      `Overall suite line coverage ${metrics.postChangeOverallLinePct.toFixed(2)}% is below repository floor ${config.minimumOverallLineFloorPct}%`
    );
  }

  return {
    passed: violations.length === 0,
    violations
  };
}
