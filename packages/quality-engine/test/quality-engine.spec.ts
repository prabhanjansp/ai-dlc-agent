import { describe, expect, it } from 'vitest';
import { evaluateCoveragePolicy } from '@ai-dlc/policy-engine';
import { computeChangedCodeCoverage } from '../src/index.js';

describe('@ai-dlc/quality-engine Changed-Code Diff Coverage (TC-601-A)', () => {
  it('passes a legacy file (40% overall) when changed lines/branches/functions meet 90/85/90 targets without regression', () => {
    const unifiedDiff = [
      'diff --git a/src/legacy/invoices.ts b/src/legacy/invoices.ts',
      '--- a/src/legacy/invoices.ts',
      '+++ b/src/legacy/invoices.ts',
      '@@ -20,0 +21,4 @@',
      '+export function isOverdue(days: number) {',
      '+  if (days > 0) return true;',
      '+  return false;',
      '+}'
    ].join('\n');

    // Legacy file: lines 1..10 uncovered (40% overall), but newly added lines 21..24 are 100% covered!
    const lcov = [
      'SF:src/legacy/invoices.ts',
      'FN:21,isOverdue',
      'FNDA:4,isOverdue',
      'DA:1,0',
      'DA:2,0',
      'DA:3,0',
      'DA:4,0',
      'DA:5,0',
      'DA:6,0',
      'DA:21,4',
      'DA:22,4',
      'DA:23,2',
      'DA:24,2',
      'BRDA:22,0,0,2',
      'BRDA:22,0,1,2',
      'LF:10',
      'LH:4',
      'end_of_record'
    ].join('\n');

    const metrics = computeChangedCodeCoverage({
      unifiedDiff,
      lcovText: lcov,
      preChangeOverallLinePct: 35.0
    });

    expect(metrics.changedLinePct).toBe(100);
    expect(metrics.changedBranchPct).toBe(100);
    expect(metrics.changedFunctionPct).toBe(100);
    expect(metrics.postChangeOverallLinePct).toBe(40);

    const policyEval = evaluateCoveragePolicy(metrics);
    expect(policyEval.passed).toBe(true);
  });

  it('fails when critical business logic changed lines fall below 95%', () => {
    const unifiedDiff = [
      '+++ b/src/billing/charge.ts',
      '@@ -1,0 +1,4 @@',
      '+a',
      '+b',
      '+c',
      '+d'
    ].join('\n');

    const lcov = [
      'SF:src/billing/charge.ts',
      'DA:1,1',
      'DA:2,1',
      'DA:3,1',
      'DA:4,0',
      'LF:4',
      'LH:3',
      'end_of_record'
    ].join('\n');

    const metrics = computeChangedCodeCoverage({
      unifiedDiff,
      lcovText: lcov
    });
    expect(metrics.criticalChangedLinePct).toBe(75);
    expect(evaluateCoveragePolicy(metrics).passed).toBe(false);
  });
});
