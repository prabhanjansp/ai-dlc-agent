# Workflow State Contract

## 1. Formal State Enumeration (21 States)

Every execution in `executions.status` and `workflow_events.to_state` MUST belong to this closed enumeration in `@ai-dlc/shared`:

1. `RECEIVED`
2. `CLASSIFYING`
3. `VALIDATING`
4. `BLOCKED_CLARIFICATION`
5. `ANALYZING`
6. `PLANNING`
7. `BRANCH_CREATED`
8. `DEVELOPING`
9. `TESTING`
10. `QUALITY_CHECK`
11. `SECURITY_REVIEW`
12. `AI_REVIEW`
13. `PR_CREATED`
14. `AWAITING_HUMAN_REVIEW`
15. `CHANGES_REQUESTED`
16. `APPROVED_FOR_MERGE`
17. `MERGING`
18. `POST_MERGE_VERIFY`
19. `DOCUMENTING`
20. `COMPLETED` *(Terminal)*
21. `FAILED` *(Terminal — recoverable via explicit operator `retry` creating/resuming from checkpoint)*
22. `CANCELLED` *(Terminal)*

*(20 active/happy/conditional lifecycle states + `FAILED` and `CANCELLED` = 22 total enum values.)*

---

## 2. Policy-Validated Transition Table

`PolicyEngine.validateTransition(currentState, nextState, context)` rejects any transition not explicitly listed below and records a `workflow_events` entry with `policy_decision = 'DENIED'` + an `audit_logs` alert if an unauthorized edge is attempted.

| From State | Allowed Next State(s) | Required Guard / Precondition (`PolicyEngine`) | Persisted Artifact / Side Effect |
| :--- | :--- | :--- | :--- |
| *(Initial)* | `RECEIVED` | Valid webhook signature or authenticated `OPERATOR` trigger; no active execution lock on `(repo_id, ticket_id)`. | `executions` row + initial `workflow_events` (#1). |
| `RECEIVED` | `CLASSIFYING`, `FAILED`, `CANCELLED` | Jira ticket ID & target repository binding exist. | `jira_tickets` snapshot synced. |
| `CLASSIFYING` | `VALIDATING`, `FAILED`, `CANCELLED` | `classified_type` in `['TASK','BUG','FEATURE','CHORE']` and confidence ≥ threshold (`0.70`). (`UNSUPPORTED` → `FAILED` with clear reason). | `agent_runs` (`CLASSIFYING`). |
| `VALIDATING` | `ANALYZING`, `BLOCKED_CLARIFICATION`, `FAILED`, `CANCELLED` | To `ANALYZING`: `isComplete === true` and `criteria.length >= 1`. To `BLOCKED_CLARIFICATION`: `clarificationQuestions.length >= 1`. | `REQUIREMENT_CONTRACT` artifact or Jira clarification comment + checkpoint interrupt. |
| `BLOCKED_CLARIFICATION` | `VALIDATING`, `CANCELLED`, `FAILED` | Inbound human comment on Jira or `OPERATOR` clarification via Dashboard. | Updated `jira_tickets.comments_snapshot`. |
| `ANALYZING` | `PLANNING`, `FAILED`, `CANCELLED` | Target repo reachable; base branch `base_commit_sha` resolved; `REPO_CONTEXT_MAP` produced. | `REPO_CONTEXT_MAP` artifact. |
| `PLANNING` | `BRANCH_CREATED`, `BLOCKED_CLARIFICATION`, `FAILED`, `CANCELLED` | Plan covers 100% of `AC-*`; zero planned edits hit prohibited `protected_paths`; tasks persisted. | `IMPLEMENTATION_PLAN` artifact + `development_tasks`. |
| `BRANCH_CREATED` | `DEVELOPING`, `FAILED`, `CANCELLED` | Non-root Docker workspace healthy; working branch `ai-dlc/<KEY>-<slug>` created at `base_commit_sha`. | `executions.working_branch` & `base_commit_sha` recorded. |
| `DEVELOPING` | `TESTING`, `FAILED`, `CANCELLED` | At least one non-empty file diff inside allowed paths; diff size within policy bounds; local sandbox commit created. | `GIT_DIFF_PATCH` artifact + `head_commit_sha`. |
| `TESTING` | `QUALITY_CHECK`, `DEVELOPING`, `FAILED`, `CANCELLED` | To `QUALITY_CHECK`: `test_runs` exit code `0` & `failed_tests === 0`. To `DEVELOPING`: test failure AND `repair_attempt_count < maxRepairAttempts (3)`. Else `FAILED`. | `test_runs` rows + `TEST_JUNIT_XML` artifact. |
| `QUALITY_CHECK` | `SECURITY_REVIEW`, `DEVELOPING`, `FAILED`, `CANCELLED` | To `SECURITY_REVIEW`: `lint_passed && typecheck_passed && build_passed && coverage_policy_passed && traceability_complete`. To `DEVELOPING`: failure AND `repair_attempt_count < 3`. | `COVERAGE_LCOV_SUMMARY` + partial `quality_reports`. |
| `SECURITY_REVIEW` | `AI_REVIEW`, `DEVELOPING`, `FAILED`, `CANCELLED` | To `AI_REVIEW`: `sast_passed && dependency_audit_passed && secret_scan_passed`. To `DEVELOPING`: fixable code finding (NOT leaked real secret!) AND `repair_attempt_count < 3`. (Leaked real secret → immediate `FAILED` + quarantine). | `SEMGREP_SARIF` artifact + `quality_reports` security fields. |
| `AI_REVIEW` | `PR_CREATED`, `DEVELOPING`, `FAILED`, `CANCELLED` | To `PR_CREATED`: `ai_review_verdict` in `['PASS', 'PASS_WITH_ADVISORIES']` and `overall_gate_passed === true` for `head_commit_sha`. To `DEVELOPING`: `BLOCK` verdict AND `repair_attempt_count < 3`. | `AI_REVIEW_REPORT` artifact + finalized `quality_reports`. |
| `PR_CREATED` | `AWAITING_HUMAN_REVIEW`, `FAILED`, `CANCELLED` | Branch pushed; GitHub PR exists (`is_draft = true` on initial creation) with `PR_EVIDENCE_MARKDOWN`; `pull_requests` row persisted with `head_sha`. | `pull_requests` row + `PR_EVIDENCE_MARKDOWN` artifact + Jira PR link comment. |
| `AWAITING_HUMAN_REVIEW` | `APPROVED_FOR_MERGE`, `CHANGES_REQUESTED`, `CANCELLED`, `FAILED` | **Strictly webhook/human-event driven.** To `CHANGES_REQUESTED`: human `CHANGES_REQUESTED` review or new unapproved commit pushed. To `APPROVED_FOR_MERGE`: **see Section 3 Merge-Gate Invariants**. | LangGraph interrupt/resume checkpoint; `approvals` record. |
| `CHANGES_REQUESTED` | `DEVELOPING`, `FAILED`, `CANCELLED` | All prior `approvals` marked `is_valid = false`; `review_cycle_count < maxReviewCycles (5)`; `repair_attempt_count` reset to `0`. | Review feedback context attached to execution state. |
| `APPROVED_FOR_MERGE` | `MERGING`, `AWAITING_HUMAN_REVIEW`, `FAILED`, `CANCELLED` | Live re-verification immediately before merge call confirms `approval.approved_commit_sha === githubPr.head.sha` and green CI. If new commit appeared, revert to `AWAITING_HUMAN_REVIEW`. | `audit_logs` (`MERGE_AUTHORIZED`). |
| `MERGING` | `POST_MERGE_VERIFY`, `AWAITING_HUMAN_REVIEW`, `FAILED` | To `POST_MERGE_VERIFY`: GitHub Merge API (`PUT /repos/{owner}/{repo}/pulls/{number}/merge` with `sha: approved_commit_sha`) returned `merged: true` + `merge_commit_sha`. If `409 SHA mismatch`, return to `AWAITING_HUMAN_REVIEW`. | `pull_requests.merged_sha`, `executions.merge_commit_sha`, `audit_logs` (`MERGE_EXECUTED`). |
| `POST_MERGE_VERIFY` | `DOCUMENTING`, `FAILED` | Base branch contains `merge_commit_sha` and post-merge check suite did not immediately fail. | Post-merge verification payload in `workflow_events`. |
| `DOCUMENTING` | `COMPLETED`, `FAILED` | `RELEASE_DOCUMENTATION` artifact saved; Jira closure comment & status transition succeeded; Docker sandbox verified destroyed. | `RELEASE_DOCUMENTATION` artifact. |
| `FAILED` | `CLASSIFYING`..`DOCUMENTING` *(via operator retry only)* | Explicit `OPERATOR` `/retry` invocation resuming from last valid `checkpoints` entry. | `audit_logs` (`EXECUTION_RETRIED`). |
| `COMPLETED` / `CANCELLED` | *(None — Terminal)* | No outgoing transitions permitted. | Final immutable `audit_logs` entry. |

---

## 3. Non-Negotiable Transition Invariants

1. **Transactional Persistence Rule:** No in-memory state transition is valid until a single PostgreSQL ACID transaction atomically updates `executions.status`, appends `workflow_events` (`sequence_no + 1`), and writes `audit_logs`.
2. **Full Re-Verification on Re-Entry to `DEVELOPING`:** Whenever execution loops back to `DEVELOPING` (whether from `TESTING`, `QUALITY_CHECK`, `SECURITY_REVIEW`, `AI_REVIEW`, or `CHANGES_REQUESTED`), it **must** traverse every downstream verification state (`TESTING` → `QUALITY_CHECK` → `SECURITY_REVIEW` → `AI_REVIEW`) again on the new `head_commit_sha`. Skipping gates after a "minor fix" is structurally impossible in the graph topology.
3. **Hard Prohibition of Direct `AI_REVIEW` → `APPROVED_FOR_MERGE` or `PR_CREATED` → `MERGING`:** Neither edge exists in the LangGraph `StateGraph` nor in `PolicyEngine`. Even a compromised prompt cannot ask the orchestrator to take a non-existent graph edge.
