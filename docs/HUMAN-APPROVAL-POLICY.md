# Human Approval & Merge Governance Policy

## 1. Core Governance Mandate

> **The AI-DLC Agent operates under mandatory human supervision.** It may propose code via branches and Draft Pull Requests backed by automated verification evidence, **but a qualified human reviewer holds exclusive authority to approve code for merge.**

---

## 2. Human Approval & Merge-Gate Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    participant Orch as Orchestrator (Worker)
    participant Policy as Policy Engine
    participant DB as PostgreSQL (PRs, Approvals, Audit)
    participant GH as GitHub (PR + Branch Protection + Actions CI)
    participant Human as Authorized Human Reviewer

    Orch->>GH: Push branch (SHA_1) & create Draft PR with Evidence Report
    Orch->>DB: Save pull_requests(head_sha=SHA_1), transition -> AWAITING_HUMAN_REVIEW
    Note over Orch: LangGraph Interrupt (Worker released, 0 idle compute)

    GH->>GH: Run required GitHub Actions CI checks on SHA_1

    alt Human Requests Changes
        Human->>GH: Submit Review: CHANGES_REQUESTED (on SHA_1)
        GH->>DB: Webhook pull_request_review (HMAC verified)
        DB->>Orch: Enqueue resume job (CHANGES_REQUESTED)
        Orch->>DB: Invalidate any prior approvals; transition -> DEVELOPING
        Orch->>Orch: Fix code -> TESTING -> QUALITY -> SECURITY -> AI_REVIEW
        Orch->>GH: Push new commit (SHA_2) & post updated Evidence comment
        Orch->>DB: Update pull_requests(head_sha=SHA_2), transition -> AWAITING_HUMAN_REVIEW
    end

    Human->>GH: Submit Review: APPROVED (bound to commit_id = SHA_2)
    GH->>DB: Webhook pull_request_review (approved, commit_id=SHA_2, user_id=HumanID)
    DB->>Orch: Enqueue merge-gate evaluation job

    Orch->>GH: Live fetch PR state, head.sha, Reviews, and Check Suites
    Orch->>Policy: evaluateMergeEligibility(livePR, reviews, checkSuites, qualityReport)

    Note over Policy: Verify ALL 6 Invariants:<br/>1. Reviewer is authorized human (not App/bot)<br/>2. review.state == APPROVED (not dismissed/superseded)<br/>3. review.commit_id == livePR.head.sha (SHA_2 == SHA_2)<br/>4. All required GitHub CI checks on SHA_2 == SUCCESS<br/>5. Internal QualityReport for SHA_2 == overall_gate_passed<br/>6. Optional secondary Dashboard confirmation (if enabled)

    alt Any Invariant Fails (e.g., new SHA_3 pushed or CI still running)
        Policy-->>Orch: DENIED (Reason logged in audit_logs)
        Orch->>DB: Remain in AWAITING_HUMAN_REVIEW
    else All 6 Invariants Satisfied
        Policy-->>Orch: Issue single-use MergeAuthorization(prNumber, expectedSha=SHA_2)
        Orch->>DB: Record approval & transition -> APPROVED_FOR_MERGE -> MERGING
        Orch->>GH: Mark PR ready_for_review + PUT /pulls/{num}/merge (sha: SHA_2)
        alt GitHub returns 409 (branch head moved after check)
            GH-->>Orch: 409 Conflict (SHA mismatch)
            Orch->>DB: Invalidate approval, audit SHA_RACE_BLOCKED, revert -> AWAITING_HUMAN_REVIEW
        else GitHub returns 200 Merged (merge_commit_sha)
            GH-->>Orch: 200 OK (merge_commit_sha)
            Orch->>DB: Persist merge_commit_sha, audit MERGE_EXECUTED
            Orch->>Orch: POST_MERGE_VERIFY -> DOCUMENTING -> COMPLETED
        end
    end
```

---

## 3. Six Mandatory Merge-Gate Invariants

`PolicyEngine.evaluateMergeEligibility()` evaluates six deterministic conditions using **live state re-fetched directly from the GitHub API** (never trusting cached webhook payloads alone):

1. **Authorized Human Identity Verification:**
   - `review.user.type === 'User'` (rejects `'Bot'`).
   - `review.user.id !== githubAppBotUserId`.
   - Reviewer belongs to the repository's authorized reviewer list / GitHub team or holds `APPROVER` / `ADMIN` mapping in `users` (matched by immutable numeric `github_user_id`, not mutable username string).
2. **Active Non-Superseded Approval:**
   - The reviewer's latest non-comment review state on the PR is `APPROVED` (a subsequent `CHANGES_REQUESTED` or `DISMISSED` event from that reviewer or another required CODEOWNER blocks merge).
3. **Strict Commit-SHA Binding (`review.commit_id === pr.head.sha`):**
   - The commit SHA attached to the GitHub `APPROVED` review event **must match character-for-character** the current `pr.head.sha` on GitHub **and** `executions.head_commit_sha`.
4. **Passing External CI & Branch Protection Status:**
   - GitHub combined status / check runs on `pr.head.sha` are complete and passing (`conclusion === 'success'` or `'neutral'`/`'skipped'` per required check rules), and `pr.mergeable_state` satisfies GitHub protected-branch rules.
5. **Passing Internal Quality & Security Report on `pr.head.sha`:**
   - A persisted `quality_reports` row exists in PostgreSQL for `(execution_id, commit_sha = pr.head.sha)` with `overall_gate_passed = true` (preventing an out-of-band unverified human commit pushed onto the agent's branch from being auto-merged by the agent without passing internal scans, unless an Admin merges manually in GitHub).
6. **Atomic SHA Assertion at Merge Execution:**
   - The GitHub REST call `PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge` explicitly includes `{ "sha": approvedCommitSha }`. GitHub atomically verifies `head.sha === sha` on its server before advancing the base branch ref, eliminating Time-of-Check to Time-of-Use (TOCTOU) race conditions.

---

## 4. Automatic Approval Invalidation Rules

An active `approvals` record (`is_valid = true`) is **immediately invalidated** (`is_valid = false`, `invalidated_at = NOW()`, `audit_logs` event `APPROVAL_INVALIDATED`) whenever **any** of the following occurs:

| Trigger Event | Invalidation Reason Code | System Action |
| :--- | :--- | :--- |
| Any new commit is pushed to `head_branch` (`pull_request.synchronize` webhook or internal push) | `NEW_COMMIT_PUSHED` | Update `pull_requests.head_sha`; mark all prior `approvals` for old SHAs `is_valid = false`; post PR comment noting re-approval is required for new SHA. |
| Base branch requirement forces rebase/merge commit updating `head_sha` | `BRANCH_REBASED_OR_UPDATED` | Same as above — changed tree/commit SHA requires fresh human sign-off. |
| Reviewer dismisses their review on GitHub (`pull_request_review.dismissed`) | `REVIEW_DISMISSED` | Flip `approvals.is_valid = false`; remain in / revert to `AWAITING_HUMAN_REVIEW`. |
| Any authorized reviewer submits `CHANGES_REQUESTED` | `SUPERSEDED_BY_CHANGES_REQUESTED` | Transition execution to `CHANGES_REQUESTED` and enter remediation pipeline. |
| Target base branch of the PR is changed (`pull_request.edited` changing `base.ref`) | `TARGET_BASE_BRANCH_CHANGED` | Invalidate approvals and block execution for operator inspection. |

---

## 5. Required GitHub Repository Branch Protection Baseline

During repository onboarding (`POST /api/v1/repositories`), the system inspects and recommends (or enforces verification of) the following GitHub Branch Protection / Ruleset settings on `default_branch`:
- Require a pull request before merging (`required_approving_review_count >= 1`).
- **Dismiss stale pull request approvals when new commits are pushed** (`dismiss_stale_reviews = true`) — providing defense-in-depth at GitHub's layer alongside our own Policy Engine SHA binding.
- Require status checks to pass before merging.
- Do not allow bypassing the above settings (and ensure the AI-DLC GitHub App is **not** added to any bypass list).
