export interface ManagedSandboxContainer {
  readonly containerId: string;
  readonly executionId: string;
  readonly createdAtMs: number;
}

export interface SandboxReaperPort {
  listManagedContainers(): Promise<ReadonlyArray<ManagedSandboxContainer>>;
  forceRemoveContainer(containerId: string): Promise<void>;
}

export interface OrphanReaperResult {
  readonly inspectedCount: number;
  readonly reapedContainerIds: ReadonlyArray<string>;
}

/**
 * Reaps orphaned `com.ai-dlc.managed=true` sandbox containers whose execution
 * is no longer active or has exceeded the maximum container TTL.
 */
export class OrphanedSandboxReaper {
  private readonly port: SandboxReaperPort;
  private readonly maxContainerAgeMs: number;

  constructor(deps: {
    readonly port: SandboxReaperPort;
    readonly maxContainerAgeMs?: number;
  }) {
    this.port = deps.port;
    this.maxContainerAgeMs = deps.maxContainerAgeMs ?? 60 * 60 * 1000; // 1 hour
  }

  public async sweep(params: {
    readonly activeExecutionIds: ReadonlySet<string>;
    readonly nowMs?: number;
  }): Promise<OrphanReaperResult> {
    const now = params.nowMs ?? Date.now();
    const containers = await this.port.listManagedContainers();
    const reaped: string[] = [];

    for (const c of containers) {
      const isOrphaned = !params.activeExecutionIds.has(c.executionId);
      const isExpired = now - c.createdAtMs > this.maxContainerAgeMs;
      if (isOrphaned || isExpired) {
        await this.port.forceRemoveContainer(c.containerId);
        reaped.push(c.containerId);
      }
    }

    return {
      inspectedCount: containers.length,
      reapedContainerIds: reaped
    };
  }
}

export interface PendingHumanReviewExecution {
  readonly executionId: string;
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly recordedHeadSha: string;
}

export interface WebhookReconciliationResult {
  readonly checkedCount: number;
  readonly enqueuedExecutionIds: ReadonlyArray<string>;
}

/**
 * Polls open `AWAITING_HUMAN_REVIEW` executions to detect missed GitHub webhooks
 * (new pushes or human approvals) and enqueues governance re-evaluation jobs.
 */
export class MissedWebhookReconciler {
  public async reconcile(params: {
    readonly pendingExecutions: ReadonlyArray<PendingHumanReviewExecution>;
    readonly fetchLivePrSignal: (
      exec: PendingHumanReviewExecution
    ) => Promise<{
      readonly liveHeadSha: string;
      readonly hasMatchingApproval: boolean;
    }>;
    readonly enqueueGovernanceRecheck: (
      exec: PendingHumanReviewExecution,
      reason: 'HEAD_SHA_DRIFT' | 'APPROVAL_DETECTED'
    ) => Promise<void>;
  }): Promise<WebhookReconciliationResult> {
    const enqueued: string[] = [];

    for (const exec of params.pendingExecutions) {
      const live = await params.fetchLivePrSignal(exec);
      if (live.liveHeadSha !== exec.recordedHeadSha) {
        await params.enqueueGovernanceRecheck(exec, 'HEAD_SHA_DRIFT');
        enqueued.push(exec.executionId);
      } else if (live.hasMatchingApproval) {
        await params.enqueueGovernanceRecheck(exec, 'APPROVAL_DETECTED');
        enqueued.push(exec.executionId);
      }
    }

    return {
      checkedCount: params.pendingExecutions.length,
      enqueuedExecutionIds: enqueued
    };
  }
}

export interface ActiveExecutionSnapshot {
  readonly executionId: string;
  readonly status: string;
  readonly updatedAtMs: number;
}

export interface StaleWatchdogResult {
  readonly scannedCount: number;
  readonly staleExecutionIds: ReadonlyArray<string>;
}

const PAUSED_OR_TERMINAL_STATES = new Set([
  'BLOCKED_CLARIFICATION',
  'AWAITING_HUMAN_REVIEW',
  'COMPLETED',
  'FAILED',
  'CANCELLED'
]);

/**
 * Identifies non-paused, non-terminal executions that have stopped heartbeating
 * beyond `staleThresholdMs` (e.g., after a worker OOM or crash).
 */
export class StaleExecutionWatchdog {
  private readonly staleThresholdMs: number;

  constructor(options?: { readonly staleThresholdMs?: number }) {
    this.staleThresholdMs = options?.staleThresholdMs ?? 30 * 60 * 1000; // 30 min
  }

  public async scan(params: {
    readonly executions: ReadonlyArray<ActiveExecutionSnapshot>;
    readonly onStaleExecution: (exec: ActiveExecutionSnapshot) => Promise<void>;
    readonly nowMs?: number;
  }): Promise<StaleWatchdogResult> {
    const now = params.nowMs ?? Date.now();
    const staleIds: string[] = [];

    for (const exec of params.executions) {
      if (PAUSED_OR_TERMINAL_STATES.has(exec.status)) {
        continue;
      }
      if (now - exec.updatedAtMs > this.staleThresholdMs) {
        await params.onStaleExecution(exec);
        staleIds.push(exec.executionId);
      }
    }

    return {
      scannedCount: params.executions.length,
      staleExecutionIds: staleIds
    };
  }
}
