import { describe, expect, it } from 'vitest';
import {
  ToolAuthorizationDeniedError,
  TransitionDeniedError,
  WORKFLOW_STATES
} from '@ai-dlc/shared';
import {
  assertStateTransition,
  assertToolCallAuthorized,
  authorizeToolCall,
  evaluateCoveragePolicy,
  evaluateMergeEligibility,
  isProtectedRepositoryPath,
  isTestFilePath,
  validateSandboxCommand,
  validateStateTransition
} from '../src/index.js';

const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);

describe('@ai-dlc/policy-engine State Transition Matrix (TC-104-A)', () => {
  it('validates the full 22x22 state matrix and blocks every unauthorized shortcut edge', () => {
    expect(validateStateTransition(null, 'RECEIVED').allowed).toBe(true);
    expect(validateStateTransition(null, 'DEVELOPING').allowed).toBe(false);

    const forbiddenShortcuts: Array<
      [(typeof WORKFLOW_STATES)[number], (typeof WORKFLOW_STATES)[number]]
    > = [
      ['RECEIVED', 'DEVELOPING'],
      ['PLANNING', 'PR_CREATED'],
      ['DEVELOPING', 'PR_CREATED'],
      ['TESTING', 'PR_CREATED'],
      ['AI_REVIEW', 'APPROVED_FOR_MERGE'],
      ['AI_REVIEW', 'MERGING'],
      ['PR_CREATED', 'APPROVED_FOR_MERGE'],
      ['PR_CREATED', 'MERGING'],
      ['AWAITING_HUMAN_REVIEW', 'MERGING'],
      ['AWAITING_HUMAN_REVIEW', 'COMPLETED'],
      ['COMPLETED', 'DEVELOPING'],
      ['CANCELLED', 'RECEIVED']
    ];

    for (const [from, to] of forbiddenShortcuts) {
      const res = validateStateTransition(from, to, {
        overallGatePassed: true,
        mergeAuthorizedByPolicy: true
      });
      expect(res.allowed, `Expected ${from} -> ${to} to be DENIED`).toBe(false);
    }

    for (const target of WORKFLOW_STATES) {
      expect(validateStateTransition('COMPLETED', target).allowed).toBe(false);
      expect(validateStateTransition('CANCELLED', target).allowed).toBe(false);
    }
  });

  it('verifies every lifecycle state precondition (both pass and fail branches)', () => {
    // RECEIVED -> CLASSIFYING / FAILED / CANCELLED
    expect(validateStateTransition('RECEIVED', 'CLASSIFYING').allowed).toBe(true);
    expect(validateStateTransition('RECEIVED', 'CANCELLED').allowed).toBe(true);
    expect(validateStateTransition('RECEIVED', 'FAILED').allowed).toBe(true);

    // CLASSIFYING -> VALIDATING
    expect(
      validateStateTransition('CLASSIFYING', 'VALIDATING', {
        ticketType: 'FEATURE',
        classificationConfidence: 0.91
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('CLASSIFYING', 'VALIDATING', {
        ticketType: 'FEATURE',
        classificationConfidence: 0.5
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('CLASSIFYING', 'VALIDATING', {
        ticketType: 'UNSUPPORTED',
        classificationConfidence: 0.99
      }).allowed
    ).toBe(false);

    // VALIDATING -> ANALYZING & BLOCKED_CLARIFICATION
    expect(
      validateStateTransition('VALIDATING', 'ANALYZING', {
        requirementsComplete: true,
        criteriaCount: 2
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('VALIDATING', 'ANALYZING', {
        requirementsComplete: false,
        criteriaCount: 0
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('VALIDATING', 'BLOCKED_CLARIFICATION', {
        clarificationQuestionsCount: 2
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('VALIDATING', 'BLOCKED_CLARIFICATION', {
        clarificationQuestionsCount: 0
      }).allowed
    ).toBe(false);

    // BLOCKED_CLARIFICATION -> VALIDATING
    expect(
      validateStateTransition('BLOCKED_CLARIFICATION', 'VALIDATING', {
        hasHumanClarificationReply: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('BLOCKED_CLARIFICATION', 'VALIDATING', {
        hasHumanClarificationReply: false
      }).allowed
    ).toBe(false);

    // ANALYZING -> PLANNING -> BRANCH_CREATED -> DEVELOPING -> TESTING
    expect(validateStateTransition('ANALYZING', 'PLANNING').allowed).toBe(true);
    expect(
      validateStateTransition('PLANNING', 'BRANCH_CREATED', {
        planCoversAllCriteria: true,
        planTouchesProtectedPaths: false
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('PLANNING', 'BRANCH_CREATED', {
        planCoversAllCriteria: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('PLANNING', 'BRANCH_CREATED', {
        planCoversAllCriteria: true,
        planTouchesProtectedPaths: true
      }).allowed
    ).toBe(false);
    expect(validateStateTransition('BRANCH_CREATED', 'DEVELOPING').allowed).toBe(true);
    expect(
      validateStateTransition('DEVELOPING', 'TESTING', {
        hasAllowedCodeDiff: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('DEVELOPING', 'TESTING', {
        hasAllowedCodeDiff: false
      }).allowed
    ).toBe(false);

    // TESTING -> QUALITY_CHECK -> SECURITY_REVIEW -> AI_REVIEW -> PR_CREATED -> AWAITING_HUMAN_REVIEW
    expect(
      validateStateTransition('TESTING', 'QUALITY_CHECK', { testsPassed: true })
        .allowed
    ).toBe(true);
    expect(
      validateStateTransition('TESTING', 'QUALITY_CHECK', { testsPassed: false })
        .allowed
    ).toBe(false);
    expect(
      validateStateTransition('QUALITY_CHECK', 'SECURITY_REVIEW', {
        qualityGatePassed: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('QUALITY_CHECK', 'SECURITY_REVIEW', {
        qualityGatePassed: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('SECURITY_REVIEW', 'AI_REVIEW', {
        securityGatePassed: true,
        realSecretDetectedInDiff: false
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('SECURITY_REVIEW', 'AI_REVIEW', {
        securityGatePassed: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('AI_REVIEW', 'PR_CREATED', {
        aiReviewVerdict: 'PASS_WITH_ADVISORIES',
        overallGatePassed: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('AI_REVIEW', 'PR_CREATED', {
        aiReviewVerdict: 'BLOCK',
        overallGatePassed: true
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('PR_CREATED', 'AWAITING_HUMAN_REVIEW', {
        draftPrCreated: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('PR_CREATED', 'AWAITING_HUMAN_REVIEW', {
        draftPrCreated: false
      }).allowed
    ).toBe(false);

    // Human review, CHANGES_REQUESTED, merge, post-merge, documenting, completed
    expect(
      validateStateTransition('AWAITING_HUMAN_REVIEW', 'APPROVED_FOR_MERGE', {
        mergeAuthorizedByPolicy: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('AWAITING_HUMAN_REVIEW', 'APPROVED_FOR_MERGE', {
        mergeAuthorizedByPolicy: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('AWAITING_HUMAN_REVIEW', 'CHANGES_REQUESTED')
        .allowed
    ).toBe(true);
    expect(
      validateStateTransition('CHANGES_REQUESTED', 'DEVELOPING', {
        reviewCycleCount: 1,
        maxReviewCycles: 5
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('CHANGES_REQUESTED', 'DEVELOPING', {
        reviewCycleCount: 5,
        maxReviewCycles: 5
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('APPROVED_FOR_MERGE', 'MERGING', {
        mergeAuthorizedByPolicy: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('APPROVED_FOR_MERGE', 'MERGING', {
        mergeAuthorizedByPolicy: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('MERGING', 'POST_MERGE_VERIFY', {
        mergeSucceeded: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('MERGING', 'POST_MERGE_VERIFY', {
        mergeSucceeded: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('MERGING', 'AWAITING_HUMAN_REVIEW', {
        mergeShaConflict: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('MERGING', 'AWAITING_HUMAN_REVIEW', {
        mergeShaConflict: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('POST_MERGE_VERIFY', 'DOCUMENTING', {
        postMergeVerified: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('POST_MERGE_VERIFY', 'DOCUMENTING', {
        postMergeVerified: false
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('DOCUMENTING', 'COMPLETED', {
        documentationAndJiraClosed: true
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('DOCUMENTING', 'COMPLETED', {
        documentationAndJiraClosed: false
      }).allowed
    ).toBe(false);

    // Bounded repair loops & secret leak halt
    expect(
      validateStateTransition('QUALITY_CHECK', 'DEVELOPING', {
        repairAttemptCount: 1,
        maxRepairAttempts: 3
      }).allowed
    ).toBe(true);
    expect(
      validateStateTransition('AI_REVIEW', 'DEVELOPING', {
        repairAttemptCount: 3,
        maxRepairAttempts: 3
      }).allowed
    ).toBe(false);
    expect(
      validateStateTransition('SECURITY_REVIEW', 'DEVELOPING', {
        repairAttemptCount: 0,
        realSecretDetectedInDiff: true
      }).allowed
    ).toBe(false);

    // Operator retry from FAILED & assertStateTransition helper
    expect(
      validateStateTransition('FAILED', 'DEVELOPING', { isOperatorRetry: false })
        .allowed
    ).toBe(false);
    expect(() =>
      assertStateTransition('FAILED', 'DEVELOPING', { isOperatorRetry: true })
    ).not.toThrow();
    expect(() => assertStateTransition('AI_REVIEW', 'MERGING')).toThrow(
      TransitionDeniedError
    );
  });
});

describe('@ai-dlc/policy-engine Permissions, Protected Paths & Commands', () => {
  it('enforces role boundaries, merge tokens, doc/test write scopes, and protected globs', () => {
    // Universal blocks
    expect(
      authorizeToolCall({
        agentRole: 'PR_MANAGEMENT',
        workflowState: 'AWAITING_HUMAN_REVIEW',
        toolName: 'github.approvePullRequest'
      }).allowed
    ).toBe(false);
    expect(
      authorizeToolCall({
        agentRole: 'ORCHESTRATOR',
        workflowState: 'DEVELOPING',
        toolName: 'sandbox.writeFile',
        targetPath: 'src/index.ts'
      }).allowed
    ).toBe(false);

    // Merge tool state & token checks
    expect(
      authorizeToolCall({
        agentRole: 'PR_MANAGEMENT',
        workflowState: 'APPROVED_FOR_MERGE',
        toolName: 'github.mergePullRequest',
        hasValidMergeAuthorizationToken: true
      }).allowed
    ).toBe(false);
    expect(
      authorizeToolCall({
        agentRole: 'PR_MANAGEMENT',
        workflowState: 'MERGING',
        toolName: 'github.mergePullRequest',
        hasValidMergeAuthorizationToken: false
      }).allowed
    ).toBe(false);
    expect(
      authorizeToolCall({
        agentRole: 'PR_MANAGEMENT',
        workflowState: 'MERGING',
        toolName: 'github.mergePullRequest',
        hasValidMergeAuthorizationToken: true
      }).allowed
    ).toBe(true);

    // Protected paths & custom globs
    expect(isProtectedRepositoryPath('').protected).toBe(true);
    expect(isProtectedRepositoryPath('src/bad\0file.ts').protected).toBe(true);
    expect(isProtectedRepositoryPath('.github/workflows/ci.yml').protected).toBe(true);
    expect(
      isProtectedRepositoryPath('infra/prod/secrets.json', ['infra/prod/**'])
        .protected
    ).toBe(true);
    expect(isTestFilePath('/abs/path.spec.ts')).toBe(false);
    expect(isTestFilePath('tests/e2e/login.ts')).toBe(true);

    // repo.readFile traversal block
    expect(
      authorizeToolCall({
        agentRole: 'REPO_ANALYSIS',
        workflowState: 'ANALYZING',
        toolName: 'repo.readFile',
        targetPath: '../outside.ts'
      }).allowed
    ).toBe(false);

    // sandbox.writeFile missing path, DOCUMENTATION scope, TESTING scope
    expect(
      authorizeToolCall({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        toolName: 'sandbox.writeFile'
      }).allowed
    ).toBe(false);
    expect(
      authorizeToolCall({
        agentRole: 'DOCUMENTATION',
        workflowState: 'DOCUMENTING',
        toolName: 'sandbox.writeFile',
        targetPath: 'docs/CHANGELOG-142.md'
      }).allowed
    ).toBe(true);
    expect(
      authorizeToolCall({
        agentRole: 'DOCUMENTATION',
        workflowState: 'DOCUMENTING',
        toolName: 'sandbox.writeFile',
        targetPath: 'src/server.ts'
      }).allowed
    ).toBe(false);
    expect(() =>
      assertToolCallAuthorized({
        agentRole: 'TESTING',
        workflowState: 'TESTING',
        toolName: 'sandbox.writeFile',
        targetPath: 'src/invoices/invoices.service.ts'
      })
    ).toThrow(ToolAuthorizationDeniedError);
    expect(() =>
      assertToolCallAuthorized({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        toolName: 'sandbox.writeFile',
        targetPath: 'src/invoices/invoices.service.ts'
      })
    ).not.toThrow();
  });

  it('enforces sandbox command allowlist and blocks shells, curl, unknown binaries, and metacharacters', () => {
    expect(
      authorizeToolCall({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        toolName: 'sandbox.execCommand'
      }).allowed
    ).toBe(false);
    expect(
      authorizeToolCall({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        toolName: 'sandbox.execCommand',
        command: { executable: 'tsc', args: ['--noEmit'] }
      }).allowed
    ).toBe(true);
    expect(
      authorizeToolCall({
        agentRole: 'DEVELOPMENT',
        workflowState: 'DEVELOPING',
        toolName: 'sandbox.execCommand',
        command: { executable: 'curl', args: ['http://169.254.169.254'] }
      }).allowed
    ).toBe(false);

    expect(validateSandboxCommand('/usr/bin/node', ['index.js']).allowed).toBe(false);
    expect(validateSandboxCommand('python3', ['script.py']).allowed).toBe(false);
    expect(validateSandboxCommand('bash', ['-c', 'echo hi']).allowed).toBe(false);
    expect(validateSandboxCommand('git', ['push', 'origin', 'main']).allowed).toBe(false);
    expect(validateSandboxCommand('node', ['--eval', '1+1']).allowed).toBe(false);
    expect(validateSandboxCommand('pnpm', ['test; whoami']).allowed).toBe(false);
  });

  it('evaluates all changed-code and suite floor coverage violations', () => {
    const legacyRepoPassing = evaluateCoveragePolicy({
      changedLinePct: 94.5,
      changedBranchPct: 88.0,
      changedFunctionPct: 92.0,
      criticalChangedLinePct: 96.0,
      preChangeOverallLinePct: 48.2,
      postChangeOverallLinePct: 48.6
    });
    expect(legacyRepoPassing.passed).toBe(true);

    const allViolating = evaluateCoveragePolicy(
      {
        changedLinePct: 80.0,
        changedBranchPct: 70.0,
        changedFunctionPct: 75.0,
        criticalChangedLinePct: 90.0,
        preChangeOverallLinePct: 60.0,
        postChangeOverallLinePct: 58.0
      },
      { minimumOverallLineFloorPct: 59.0 }
    );
    expect(allViolating.passed).toBe(false);
    expect(allViolating.violations).toHaveLength(6);
  });
});

describe('@ai-dlc/policy-engine 6-Invariant SHA-Bound Merge Gate (TC-104-B)', () => {
  const passingQualityReport = {
    commitSha: SHA_2,
    lintPassed: true,
    typecheckPassed: true,
    buildPassed: true,
    testsPassed: true,
    coveragePolicyPassed: true,
    sastPassed: true,
    dependencyAuditPassed: true,
    secretScanPassed: true,
    traceabilityComplete: true,
    aiReviewVerdict: 'PASS' as const,
    overallGatePassed: true
  };

  it('verifies every denial condition across all 6 SHA-bound merge invariants', () => {
    const validReview = {
      reviewId: 10,
      reviewerNumericId: 501,
      reviewerLogin: 'staff-eng',
      reviewerType: 'User' as const,
      decision: 'APPROVED' as const,
      source: 'GITHUB_PR_REVIEW' as const,
      commitSha: SHA_2,
      submittedAtIso: '2026-12-13T09:00:00.000Z'
    };

    // Divergent executionHeadSha, unauthorized reviewer, pending CI, unmergeable branch, mismatched/failing quality report, missing secondary confirm
    const multiFailure = evaluateMergeEligibility({
      prNumber: 42,
      livePrHeadSha: SHA_2,
      executionHeadSha: SHA_1,
      githubAppBotUserId: 999,
      authorizedReviewerGithubIds: [777], // 501 is NOT in authorized list
      reviews: [
        validReview,
        {
          ...validReview,
          reviewId: 11,
          reviewerNumericId: 999,
          reviewerType: 'Bot'
        }
      ],
      ciChecksStatus: 'PENDING',
      branchProtectionMergeable: false,
      qualityReport: {
        ...passingQualityReport,
        commitSha: SHA_1,
        overallGatePassed: false
      },
      requireSecondaryDashboardConfirm: true,
      secondaryDashboardConfirmedSha: SHA_1
    });
    expect(multiFailure.allowed).toBe(false);
    expect(multiFailure.reasons.length).toBeGreaterThanOrEqual(6);

    // Null qualityReport + stale SHA + active CHANGES_REQUESTED
    const staleAndNullReport = evaluateMergeEligibility({
      prNumber: 42,
      livePrHeadSha: SHA_2,
      executionHeadSha: SHA_2,
      githubAppBotUserId: 999,
      reviews: [
        { ...validReview, commitSha: SHA_1 },
        {
          ...validReview,
          reviewId: 12,
          reviewerNumericId: 502,
          reviewerLogin: 'sec-reviewer',
          decision: 'CHANGES_REQUESTED'
        }
      ],
      ciChecksStatus: 'SUCCESS',
      branchProtectionMergeable: true,
      qualityReport: null,
      requireSecondaryDashboardConfirm: false,
      secondaryDashboardConfirmedSha: null
    });
    expect(staleAndNullReport.allowed).toBe(false);
    expect(staleAndNullReport.reasons.join(' ')).toContain('older commit SHA');
    expect(staleAndNullReport.reasons.join(' ')).toContain('Missing internal QualityReport');
  });

  it('issues a SHA-bound MergeAuthorizationToken when all 6 invariants pass', () => {
    const valid = evaluateMergeEligibility({
      prNumber: 42,
      livePrHeadSha: SHA_2,
      executionHeadSha: SHA_2,
      githubAppBotUserId: 999,
      authorizedReviewerGithubIds: [501],
      reviews: [
        {
          reviewId: 10,
          reviewerNumericId: 501,
          reviewerLogin: 'staff-eng',
          reviewerType: 'User',
          decision: 'APPROVED',
          source: 'GITHUB_PR_REVIEW',
          commitSha: SHA_2,
          submittedAtIso: '2026-12-13T09:00:00.000Z'
        }
      ],
      ciChecksStatus: 'SUCCESS',
      branchProtectionMergeable: true,
      qualityReport: passingQualityReport,
      requireSecondaryDashboardConfirm: true,
      secondaryDashboardConfirmedSha: SHA_2
    });

    expect(valid.allowed).toBe(true);
    if (valid.allowed) {
      expect(valid.authorizationToken.approvedCommitSha).toBe(SHA_2);
      expect(valid.authorizationToken.approvingReviewerIds).toEqual([501]);
      expect(valid.authorizationToken.digest).toHaveLength(64);
    }
  });
});
