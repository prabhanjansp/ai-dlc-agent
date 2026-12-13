import { describe, expect, it } from 'vitest';
import {
  AiDlcError,
  ApprovalShaMismatchError,
  CoveragePolicyConfigSchema,
  parseEnvConfig,
  parseModelSpec,
  RequirementContractSchema,
  TransitionDeniedError,
  WORKFLOW_STATES
} from '../src/index.js';

describe('@ai-dlc/shared contracts & errors (TC-101-A)', () => {
  it('defines all 22 formal workflow states', () => {
    expect(WORKFLOW_STATES).toHaveLength(22);
    expect(WORKFLOW_STATES[0]).toBe('RECEIVED');
    expect(WORKFLOW_STATES).toContain('BLOCKED_CLARIFICATION');
    expect(WORKFLOW_STATES).toContain('AWAITING_HUMAN_REVIEW');
    expect(WORKFLOW_STATES).toContain('CHANGES_REQUESTED');
    expect(WORKFLOW_STATES).toContain('APPROVED_FOR_MERGE');
    expect(WORKFLOW_STATES).toContain('POST_MERGE_VERIFY');
    expect(WORKFLOW_STATES).toContain('COMPLETED');
    expect(WORKFLOW_STATES).toContain('FAILED');
    expect(WORKFLOW_STATES).toContain('CANCELLED');
  });

  it('fails fast with field-specific diagnostics when DATABASE_URL or SESSION_SECRET is missing', () => {
    const result = parseEnvConfig({
      NODE_ENV: 'development',
      SESSION_SECRET: 'too-short'
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.issues.map((i) => i.path);
      expect(paths).toContain('DATABASE_URL');
      expect(paths).toContain('REDIS_URL');
      expect(paths).toContain('SESSION_SECRET');
    }
  });

  it('parses valid environment configuration with safe defaults', () => {
    const result = parseEnvConfig({
      SESSION_SECRET: 'a'.repeat(64),
      DATABASE_URL: 'postgresql://aidlc:pass@localhost:5432/aidlc',
      REDIS_URL: 'redis://localhost:6379',
      OPENAI_API_KEY: 'sk-test-placeholder'
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.MAX_REPAIR_ATTEMPTS).toBe(3);
      expect(result.data.MAX_EXECUTION_BUDGET_USD).toBe(2.5);
      expect(result.data.REQUIRE_SECONDARY_DASHBOARD_CONFIRM).toBe(false);
    }
  });

  it('validates RequirementContract and CoveragePolicyConfig defaults', () => {
    const contract = RequirementContractSchema.parse({
      jiraKey: 'PROJ-142',
      ticketType: 'FEATURE',
      classificationConfidence: 0.94,
      isComplete: true,
      summary: 'Filter invoices by overdue status',
      criteria: [
        {
          id: 'AC-01',
          statement: 'GET /api/v1/invoices?status=OVERDUE returns matching invoices'
        }
      ],
      clarificationQuestions: []
    });
    expect(contract.criteria[0]?.priority).toBe('MUST');

    const coverageDefaults = CoveragePolicyConfigSchema.parse({});
    expect(coverageDefaults.lineTargetPct).toBe(90);
    expect(coverageDefaults.branchTargetPct).toBe(85);
    expect(coverageDefaults.functionTargetPct).toBe(90);
    expect(coverageDefaults.criticalLogicTargetPct).toBe(95);
  });

  it('parses provider:model specifications and constructs typed errors', () => {
    expect(parseModelSpec('anthropic:claude-sonnet-4-20250514')).toEqual({
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-20250514'
    });
    expect(() => parseModelSpec('invalid-spec')).toThrow(/Invalid model specification/);

    const err = new ApprovalShaMismatchError('a'.repeat(40), 'b'.repeat(40));
    expect(err).toBeInstanceOf(AiDlcError);
    expect(err.httpStatus).toBe(409);
    expect(err.code).toBe('APPROVAL_SHA_MISMATCH');

    const transErr = new TransitionDeniedError('AI_REVIEW', 'MERGING', 'Human review required');
    expect(transErr.httpStatus).toBe(403);
    expect(transErr.code).toBe('WORKFLOW_TRANSITION_DENIED');
  });
});
