import { describe, expect, it, vi } from 'vitest';
import {
  MissedWebhookReconciler,
  OrphanedSandboxReaper,
  StaleExecutionWatchdog
} from '../src/schedulers/maintenance-watchdogs.js';

describe('@ai-dlc/worker Maintenance Watchdogs (AIDLC-1003)', () => {
  it('reaps orphaned and TTL-expired sandbox containers while preserving active ones', async () => {
    const removed: string[] = [];
    const now = 1_700_000_000_000;

    const reaper = new OrphanedSandboxReaper({
      maxContainerAgeMs: 60_000,
      port: {
        async listManagedContainers() {
          return [
            { containerId: 'c-active', executionId: 'exec-1', createdAtMs: now - 10_000 },
            { containerId: 'c-orphan', executionId: 'exec-dead', createdAtMs: now - 5_000 },
            { containerId: 'c-expired', executionId: 'exec-2', createdAtMs: now - 120_000 }
          ];
        },
        async forceRemoveContainer(id) {
          removed.push(id);
        }
      }
    });

    const result = await reaper.sweep({
      activeExecutionIds: new Set(['exec-1', 'exec-2']),
      nowMs: now
    });

    expect(result.inspectedCount).toBe(3);
    expect(result.reapedContainerIds).toEqual(['c-orphan', 'c-expired']);
    expect(removed).toEqual(['c-orphan', 'c-expired']);
  });

  it('reconciles missed GitHub webhooks for both head SHA drift and approvals', async () => {
    const enqueueSpy = vi.fn(async () => undefined);
    const reconciler = new MissedWebhookReconciler();

    const result = await reconciler.reconcile({
      pendingExecutions: [
        {
          executionId: 'exec-drift',
          owner: 'org',
          repo: 'app',
          prNumber: 1,
          recordedHeadSha: 'aaa'
        },
        {
          executionId: 'exec-approved',
          owner: 'org',
          repo: 'app',
          prNumber: 2,
          recordedHeadSha: 'bbb'
        },
        {
          executionId: 'exec-waiting',
          owner: 'org',
          repo: 'app',
          prNumber: 3,
          recordedHeadSha: 'ccc'
        }
      ],
      fetchLivePrSignal: async (exec) => {
        if (exec.executionId === 'exec-drift') {
          return { liveHeadSha: 'zzz', hasMatchingApproval: false };
        }
        if (exec.executionId === 'exec-approved') {
          return { liveHeadSha: 'bbb', hasMatchingApproval: true };
        }
        return { liveHeadSha: 'ccc', hasMatchingApproval: false };
      },
      enqueueGovernanceRecheck: enqueueSpy
    });

    expect(result.checkedCount).toBe(3);
    expect(result.enqueuedExecutionIds).toEqual(['exec-drift', 'exec-approved']);
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({ executionId: 'exec-drift' }),
      'HEAD_SHA_DRIFT'
    );
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({ executionId: 'exec-approved' }),
      'APPROVAL_DETECTED'
    );
  });

  it('flags stale in-flight executions while ignoring paused human-gate and terminal states', async () => {
    const flagged: string[] = [];
    const now = 1_700_000_000_000;
    const watchdog = new StaleExecutionWatchdog({ staleThresholdMs: 60_000 });

    const res = await watchdog.scan({
      nowMs: now,
      executions: [
        { executionId: 'exec-stuck', status: 'DEVELOPING', updatedAtMs: now - 120_000 },
        { executionId: 'exec-paused', status: 'AWAITING_HUMAN_REVIEW', updatedAtMs: now - 999_999 },
        { executionId: 'exec-clarify', status: 'BLOCKED_CLARIFICATION', updatedAtMs: now - 999_999 },
        { executionId: 'exec-fresh', status: 'TESTING', updatedAtMs: now - 10_000 }
      ],
      onStaleExecution: async (e) => {
        flagged.push(e.executionId);
      }
    });

    expect(res.scannedCount).toBe(4);
    expect(res.staleExecutionIds).toEqual(['exec-stuck']);
    expect(flagged).toEqual(['exec-stuck']);
  });
});
