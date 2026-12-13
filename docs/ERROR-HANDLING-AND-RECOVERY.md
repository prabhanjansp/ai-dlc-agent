# Error Handling, Idempotency & Disaster Recovery

## 1. Failure Taxonomy & Automated Recovery Matrix

Long-running workflows spanning Jira APIs, three LLM providers, Docker containers, and GitHub webhooks must treat transient outages as routine events rather than fatal crashes.

| Failure Category | Examples | Retryable Automatically? | Recovery Mechanism |
| :--- | :--- | :--- | :--- |
| **1. Transient External Network / Rate Limit** | LLM `429 Too Many Requests` / `503 Overloaded`, GitHub/Jira `502`/`504`, `ETIMEDOUT` | **Yes** | Exponential backoff with full jitter (`1s, 2s, 4s, 8s` + `Retry-After` header respect); LLM provider fallback in `packages/ai-core` if primary vendor circuit breaker trips. |
| **2. Malformed LLM Structured Output** | Model returns truncated JSON or violates a Zod schema constraint | **Yes (Bounded: 2 retries)** | Feed exact Zod validation error paths back into a targeted schema-repair retry; fail node cleanly if still invalid after 2 attempts. |
| **3. Target Code Compile / Lint / Test / Review Failure** | `tsc` error, failing Vitest spec, diff coverage 82% (< 90%), Semgrep finding, AI Review `BLOCK` | **Yes (Bounded Self-Repair: max 3)** | Orchestrator routes structured diagnostics back to `DEVELOPING` and increments `repair_attempt_count`. At `>= 3`, transitions to `FAILED` and preserves patch/logs as artifacts for human inspection. |
| **4. Sandbox Infrastructure Fault** | Container OOM-killed (`exit 137`), command timeout (`ETIMEDOUT`), Docker daemon hiccup | **Conditional (1 infra retry for daemon transient; OOM/timeout routed with diagnostic)** | Command timeout kills process group cleanly; if OOM/timeout came from generated infinite loop during `TESTING`, pass timeout diagnostic to `DEVELOPING` repair (counts toward `repair_attempt_count`); always reap container. |
| **5. Worker Process Crash / Restart (`SIGTERM`)** | Host deploy, worker OOM, power loss mid-execution | **Yes (Checkpoint Resume)** | BullMQ stalled-job recovery re-delivers job; worker loads latest LangGraph Postgres checkpoint (`thread_id = execution.id`), provisions a fresh sandbox checked out at persisted `head_commit_sha` (or `base_commit_sha`), and resumes from the interrupted node. |
| **6. Governance / Security Policy Violation** | Attempted write to `.github/workflows`, real secret detected in diff, stale `head.sha` on merge (`409`), unauthorized reviewer | **No (Fail-Closed)** | Immediately block action, write `audit_logs` alert, revert to `AWAITING_HUMAN_REVIEW` (for stale SHA) or transition to `FAILED` (for secret leak / unrecoverable policy breach). |
| **7. Cost / Token Budget Exhaustion** | Execution exceeds `MAX_EXECUTION_BUDGET_USD` | **No** | `ai-core` throws `BudgetExceededError`; orchestrator tears down sandbox, transitions to `FAILED` (`failure_code = BUDGET_EXCEEDED`), and notifies operator. |

---

## 2. Idempotency Guarantees Across External Side Effects

Because a worker can crash *right after* calling an external API (Jira or GitHub) and *right before* committing its next Postgres checkpoint, every external mutation is designed to be **idempotent on replay**:

1. **Inbound Webhooks:** Deduplicated via `UNIQUE (provider, delivery_id)` in `webhook_deliveries`.
2. **Active Execution Creation:** Protected by Postgres partial unique index `UNIQUE (repository_id, jira_ticket_id) WHERE status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')`.
3. **Jira Clarification & Status Comments:** Every outbound Jira comment embeds a deterministic hidden correlation marker (`[ai-dlc:exec=<id>:step=<state>:seq=<n>]`). Before posting on retry, `JiraAgent` checks recent issue comments for that marker—preventing duplicate comment spam.
4. **Git Branch Push & Draft PR Creation:**
   - Branch name is deterministic per execution (`ai-dlc/PROJ-142-<shortExecId>`).
   - Before calling `pulls.create`, `PullRequestAgent` queries `pulls.list({ head: "${owner}:${workingBranch}", state: "open" })`. If the PR already exists from a pre-crash attempt, it adopts and updates that PR rather than failing with `422 Validation Failed (A pull request already exists)`.
5. **Merge Execution:** `PUT /pulls/{number}/merge` with `{ sha: approved_commit_sha }` is naturally idempotent/safe: if already merged at that SHA, `PullRequestAgent` observes `pr.merged === true` & matching `merge_commit_sha` and advances cleanly to `POST_MERGE_VERIFY`.

---

## 3. Scheduled Maintenance & Watchdog Jobs (`apps/worker/src/schedulers`)

Three lightweight BullMQ cron jobs keep the system self-healing:

1. **Orphaned Sandbox Reaper (Every 5 minutes):**
   - Lists all Docker containers bearing label `com.ai-dlc.managed=true`.
   - Force-removes (`docker rm -fv`) any container whose `com.ai-dlc.execution-id` belongs to a terminal/paused execution (`AWAITING_HUMAN_REVIEW`, `BLOCKED_CLARIFICATION`, `COMPLETED`, `FAILED`, `CANCELLED`) or whose age exceeds `MAX_SANDBOX_TTL_MINUTES` (default `45m`), and deletes temporary workspace directories.
2. **Webhook Reconciliation Poller (Every 10 minutes):**
   - For executions paused in `BLOCKED_CLARIFICATION` or `AWAITING_HUMAN_REVIEW` longer than 10 minutes without webhook activity, polls Jira comments / GitHub PR reviews & check suites so a dropped webhook during local tunnel downtime or transient network blip never leaves an execution permanently stranded.
3. **Stale Active Execution Watchdog (Every 5 minutes):**
   - Detects executions stuck in a non-interrupt active state (`CLASSIFYING`..`PR_CREATED`, `MERGING`..`DOCUMENTING`) with no `workflow_events` heartbeat and no active BullMQ lock, safely recovering via checkpoint resume or marking `FAILED` (`STALE_WORKER_ABORT`) after max recovery retries.
