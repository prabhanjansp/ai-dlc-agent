import { describe, expect, it } from 'vitest';
import { evaluateSecurityGate } from '../src/index.js';

describe('@ai-dlc/quality-engine Security Gate Scanners (TC-701-A, TC-701-B)', () => {
  it('blocks OS command injection and newly introduced High/Critical dependency CVEs (TC-701-A)', () => {
    const unsafeDiff = [
      '+++ b/apps/api/src/export.service.ts',
      '@@ -1,0 +1,2 @@',
      '+import { exec } from "node:child_process";',
      '+exec(`ls ${req.query.dir}`);'
    ].join('\n');

    const report = evaluateSecurityGate({
      unifiedDiff: unsafeDiff,
      baselineAuditAdvisories: ['GHSA-old-0001'],
      postChangeAuditAdvisories: ['GHSA-old-0001', 'GHSA-new-9999']
    });

    expect(report.sastPassed).toBe(false);
    expect(report.dependencyAuditPassed).toBe(false);
    expect(report.secretScanPassed).toBe(true);
    expect(report.overallPassed).toBe(false);
    expect(report.findings.some((f) => f.ruleId === 'TS_COMMAND_INJECTION_EXEC')).toBe(
      true
    );
    expect(report.findings.some((f) => f.ruleId === 'GHSA-new-9999')).toBe(true);
  });

  it('flags realSecretDetectedInDiff=true and redacts snippet when a hardcoded key appears in diff (TC-701-B)', () => {
    const leakedKey = 'AKIAIOSFODNN7EXAMPLE';
    const secretDiff = [
      '+++ b/apps/api/src/config.ts',
      '@@ -1,0 +1,1 @@',
      `+export const awsKey = "${leakedKey}";`
    ].join('\n');

    const report = evaluateSecurityGate({ unifiedDiff: secretDiff });
    expect(report.secretScanPassed).toBe(false);
    expect(report.realSecretDetectedInDiff).toBe(true);
    expect(report.overallPassed).toBe(false);
    expect(report.findings[0]?.maskedSnippet).not.toContain(leakedKey);
    expect(report.findings[0]?.maskedSnippet).toContain('[REDACTED_AWS_KEY]');
  });

  it('passes cleanly on safe TypeScript diff with zero secrets and zero new advisories', () => {
    const cleanDiff = [
      '+++ b/src/overdue.ts',
      '@@ -1,0 +1,3 @@',
      '+export function isOverdue(due: Date, now: Date): boolean {',
      '+  return due.getTime() < now.getTime();',
      '+}'
    ].join('\n');

    const report = evaluateSecurityGate({ unifiedDiff: cleanDiff });
    expect(report.overallPassed).toBe(true);
    expect(report.findings).toHaveLength(0);
  });
});
