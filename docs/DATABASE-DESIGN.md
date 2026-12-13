# Database Design (PostgreSQL + Prisma)

## 1. Dual-State Storage Architecture

A critical architectural separation in this system is **Dual-State Persistence**:

1. **Application, Governance & Audit State (Prisma-Managed Domain Tables):**
   - Normalized relational tables for `users`, `projects`, `repositories`, `jira_tickets`, `executions`, `agent_runs`, `workflow_events`, `development_tasks`, `test_runs`, `quality_reports`, `pull_requests`, `approvals`, `artifacts`, and `audit_logs`.
   - Optimized for strict foreign-key integrity, dashboard queries, SHA-bound approval verification, compliance exports, and concurrency locks.
2. **Graph Execution Checkpoint State (LangGraph Checkpointer Tables + `checkpoints` Metadata Bridge):**
   - Stores serialized LangGraph channel snapshots (`@langchain/langgraph-checkpoint-postgres`) keyed by `thread_id = execution.id`, alongside an application `checkpoints` index table linking each graph checkpoint ID to the corresponding `WorkflowState`, `commit_sha`, and `workflow_event_id`.
   - **Rule:** Never query raw LangGraph checkpoint blobs to make governance decisions (like whether a PR is approved). Governance checks **always** query the normalized `pull_requests`, `approvals`, and `quality_reports` tables.

> **Secret Hygiene Invariant:** Secrets (GitHub App private keys, Jira API tokens, LLM API keys, webhook HMAC secrets) are **never stored in PostgreSQL**. Integration tables store only non-secret identifiers (`github_installation_id`, `jira_cloud_id`, `secret_ref_name`) pointing to environment / Secret Manager keys.

---

## 2. Entity-Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ APPROVALS : "grants/rejects"
    USERS ||--o{ AUDIT_LOGS : "triggers"
    PROJECTS ||--o{ REPOSITORIES : "binds"
    PROJECTS ||--o{ JIRA_TICKETS : "contains"ß
    PROJECTS ||--|| PROJECT_POLICIES : "governed_by"
    REPOSITORIES ||--o{ EXECUTIONS : "targets"
    JIRA_TICKETS ||--o{ EXECUTIONS : "spawns"

    EXECUTIONS ||--o{ AGENT_RUNS : "executes"
    EXECUTIONS ||--o{ WORKFLOW_EVENTS : "records"
    EXECUTIONS ||--o{ DEVELOPMENT_TASKS : "plans"
    EXECUTIONS ||--o{ TEST_RUNS : "runs"
    EXECUTIONS ||--o{ QUALITY_REPORTS : "evaluates"
    EXECUTIONS ||--o| PULL_REQUESTS : "opens"
    EXECUTIONS ||--o{ CHECKPOINTS : "snapshots"
    EXECUTIONS ||--o{ ARTIFACTS : "produces"
    EXECUTIONS ||--o{ AUDIT_LOGS : "audits"

    PULL_REQUESTS ||--o{ APPROVALS : "requires_sha_bound"
```

---

## 3. Core Entities & Schema Specification

### 3.1 Identity, Tenancy & Configuration

#### `users`
Operator and reviewer identities mapped across Dashboard login, GitHub login, and Jira account ID.
- `id` (`UUID`, PK)
- `email` (`VARCHAR(255)`, unique)
- `display_name` (`VARCHAR(120)`)
- `role` (`ENUM`: `ADMIN`, `APPROVER`, `OPERATOR`, `VIEWER`)
- `github_username` (`VARCHAR(100)`, unique, nullable — required for GitHub PR review authorization matching)
- `github_user_id` (`BIGINT`, unique, nullable — immutable GitHub numeric ID to prevent username-rename spoofing)
- `jira_account_id` (`VARCHAR(128)`, nullable)
- `is_active` (`BOOLEAN`, default `true`)
- `created_at`, `updated_at` (`TIMESTAMPTZ`)

#### `projects`
Links a Jira project key to governance settings (no secrets stored).
- `id` (`UUID`, PK)
- `name` (`VARCHAR(120)`)
- `jira_project_key` (`VARCHAR(32)`, unique in MVP)
- `jira_base_url` (`VARCHAR(255)`)
- `jira_credential_ref` (`VARCHAR(128)` — env/secret-manager reference name, never the token itself)
- `is_enabled` (`BOOLEAN`, default `true`)
- `created_at`, `updated_at` (`TIMESTAMPTZ`)

#### `repositories`
Target GitHub repository metadata and sandbox execution profile.
- `id` (`UUID`, PK)
- `project_id` (`UUID`, FK → `projects.id`)
- `owner` (`VARCHAR(120)`)
- `name` (`VARCHAR(120)`)
- `default_branch` (`VARCHAR(120)`, default `'main'`)
- `github_installation_id` (`BIGINT` — GitHub App installation ID)
- `package_manager` (`ENUM`: `PNPM`, `NPM`, `YARN`, default `PNPM`)
- `sandbox_image_tag` (`VARCHAR(255)`)
- `protected_paths` (`JSONB` — glob list, e.g., `[".github/**", "CODEOWNERS"]`)
- `allowed_commands` (`JSONB` — repository-specific command allowlist overrides)
- `policy_config` (`JSONB` — coverage targets: `{ line: 90, branch: 85, function: 90, criticalLogic: 95, enforceOnChangedCode: true }`)
- `created_at`, `updated_at` (`TIMESTAMPTZ`)
- **Unique Index:** `(owner, name)`

---

### 3.2 Intake & Execution Lifecycle

#### `jira_tickets`
Normalized snapshot of the Jira issue (versioned on each sync).
- `id` (`UUID`, PK)
- `project_id` (`UUID`, FK → `projects.id`)
- `jira_issue_id` (`VARCHAR(64)`, unique)
- `jira_key` (`VARCHAR(32)`, unique, e.g., `PROJ-142`)
- `title` (`TEXT`)
- `raw_description_adf` (`JSONB`)
- `normalized_markdown` (`TEXT`)
- `classified_type` (`ENUM`: `UNCLASSIFIED`, `TASK`, `BUG`, `FEATURE`, `CHORE`, `UNSUPPORTED`)
- `classification_confidence` (`DECIMAL(4,3)`, nullable)
- `acceptance_criteria` (`JSONB` — structured array of `{ id, statement, priority }`)
- `test_cases_spec` (`JSONB`)
- `uat_points` (`JSONB`)
- `attachments_meta` (`JSONB`)
- `comments_snapshot` (`JSONB`)
- `jira_status` (`VARCHAR(64)`)
- `last_synced_at`, `created_at`, `updated_at` (`TIMESTAMPTZ`)

#### `executions`
Top-level workflow instance representing one supervised attempt to deliver a Jira ticket.
- `id` (`UUID`, PK — also used as LangGraph `thread_id`)
- `jira_ticket_id` (`UUID`, FK → `jira_tickets.id`)
- `repository_id` (`UUID`, FK → `repositories.id`)
- `status` (`ENUM`: all 21 formal workflow states from `RECEIVED` to `COMPLETED` / `FAILED` / `CANCELLED`)
- `trigger_source` (`ENUM`: `JIRA_WEBHOOK`, `MANUAL_OPERATOR`, `POLL_RECONCILE`)
- `base_branch` (`VARCHAR(120)`)
- `base_commit_sha` (`CHAR(40)`, nullable)
- `working_branch` (`VARCHAR(160)`, nullable)
- `head_commit_sha` (`CHAR(40)`, nullable)
- `merge_commit_sha` (`CHAR(40)`, nullable)
- `repair_attempt_count` (`INT`, default `0`)
- `review_cycle_count` (`INT`, default `0`)
- `total_prompt_tokens` (`INT`, default `0`)
- `total_completion_tokens` (`INT`, default `0`)
- `estimated_cost_usd` (`DECIMAL(10,5)`, default `0`)
- `trace_id` (`VARCHAR(64)` — root OpenTelemetry trace ID)
- `failure_code` (`VARCHAR(64)`, nullable)
- `failure_reason` (`TEXT`, nullable)
- `started_at`, `paused_at`, `completed_at`, `updated_at` (`TIMESTAMPTZ`)
- **Partial Unique Index (Concurrency Guard):** `UNIQUE (repository_id, jira_ticket_id) WHERE status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')`

#### `workflow_events`
Append-only ledger of every state transition and policy validation outcome.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `sequence_no` (`INT`)
- `from_state` (`WorkflowState`, nullable for initial `RECEIVED`)
- `to_state` (`WorkflowState`)
- `actor_type` (`ENUM`: `ORCHESTRATOR`, `AGENT`, `HUMAN`, `WEBHOOK`, `SYSTEM_WATCHDOG`)
- `actor_id` (`VARCHAR(128)`)
- `policy_decision` (`ENUM`: `ALLOWED`, `DENIED`)
- `policy_rule_version` (`VARCHAR(32)`)
- `payload` (`JSONB` — structured metadata & evidence pointers)
- `created_at` (`TIMESTAMPTZ`)
- **Unique Index:** `(execution_id, sequence_no)`

#### `checkpoints`
Application index bridging domain events to LangGraph Postgres checkpoint IDs.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `langgraph_checkpoint_id` (`VARCHAR(128)`, index)
- `langgraph_parent_checkpoint_id` (`VARCHAR(128)`, nullable)
- `node_name` (`VARCHAR(64)`)
- `workflow_state` (`WorkflowState`)
- `git_commit_sha` (`CHAR(40)`, nullable)
- `is_interrupt` (`BOOLEAN`, default `false`)
- `interrupt_reason` (`VARCHAR(64)`, nullable — e.g., `CLARIFICATION_REQUIRED`, `HUMAN_PR_APPROVAL_REQUIRED`)
- `created_at` (`TIMESTAMPTZ`)

---

### 3.3 Agent Runs, Tasks, Testing & Quality

#### `agent_runs`
Records every invocation of a specialized agent including exact model and prompt version.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `agent_role` (`ENUM`: `ORCHESTRATOR`, `JIRA`, `REQUIREMENT_ANALYSIS`, `REPO_ANALYSIS`, `ARCHITECTURE`, `DEVELOPMENT`, `TESTING`, `SECURITY_QA`, `CODE_REVIEW`, `PR_MANAGEMENT`, `DOCUMENTATION`)
- `workflow_state` (`WorkflowState`)
- `llm_provider` (`VARCHAR(32)` — `openai`, `anthropic`, `google`)
- `model_id` (`VARCHAR(64)` — e.g., `claude-sonnet-4-20250514`, `gpt-4.1`, `gemini-2.5-pro`)
- `prompt_template_id` (`VARCHAR(64)`)
- `prompt_version` (`VARCHAR(32)` — semantic hash/version of prompt template)
- `input_tokens` (`INT`)
- `output_tokens` (`INT`)
- `latency_ms` (`INT`)
- `tool_calls_summary` (`JSONB` — tool names, policy allow/deny, durations)
- `structured_output` (`JSONB`)
- `langfuse_observation_id` (`VARCHAR(128)`, nullable)
- `status` (`ENUM`: `SUCCEEDED`, `FAILED`, `BUDGET_EXCEEDED`)
- `created_at` (`TIMESTAMPTZ`)

#### `development_tasks`
Granular sub-tasks generated during `PLANNING` and tracked through `DEVELOPING`.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `order_index` (`INT`)
- `title` (`VARCHAR(255)`)
- `description` (`TEXT`)
- `linked_ac_ids` (`JSONB` — e.g., `["AC-01", "AC-02"]`)
- `target_files` (`JSONB`)
- `status` (`ENUM`: `PLANNED`, `IN_PROGRESS`, `COMPLETED`, `FAILED`)
- `commit_sha` (`CHAR(40)`, nullable)
- `created_at`, `updated_at` (`TIMESTAMPTZ`)

#### `test_runs`
Structured record of every sandbox test execution.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `commit_sha` (`CHAR(40)`)
- `suite_type` (`ENUM`: `UNIT`, `INTEGRATION`, `E2E_PLAYWRIGHT`)
- `command_executed` (`VARCHAR(255)`)
- `exit_code` (`INT`)
- `total_tests` (`INT`)
- `passed_tests` (`INT`)
- `failed_tests` (`INT`)
- `skipped_tests` (`INT`)
- `duration_ms` (`INT`)
- `line_coverage_pct` (`DECIMAL(5,2)`, nullable)
- `branch_coverage_pct` (`DECIMAL(5,2)`, nullable)
- `function_coverage_pct` (`DECIMAL(5,2)`, nullable)
- `changed_lines_coverage_pct` (`DECIMAL(5,2)`, nullable)
- `failure_diagnostics` (`JSONB`, nullable)
- `report_artifact_id` (`UUID`, FK → `artifacts.id`, nullable)
- `created_at` (`TIMESTAMPTZ`)

#### `quality_reports`
Aggregated static analysis, coverage policy evaluation, SAST, dependency audit, and AI review results for a specific `commit_sha`.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `commit_sha` (`CHAR(40)`)
- `lint_passed` (`BOOLEAN`)
- `typecheck_passed` (`BOOLEAN`)
- `build_passed` (`BOOLEAN`)
- `coverage_policy_passed` (`BOOLEAN`)
- `sast_passed` (`BOOLEAN`)
- `dependency_audit_passed` (`BOOLEAN`)
- `secret_scan_passed` (`BOOLEAN`)
- `ai_review_verdict` (`ENUM`: `PENDING`, `PASS`, `PASS_WITH_ADVISORIES`, `BLOCK`)
- `traceability_complete` (`BOOLEAN`)
- `findings_summary` (`JSONB` — structured counts & finding details)
- `overall_gate_passed` (`BOOLEAN`)
- `created_at` (`TIMESTAMPTZ`)

---

### 3.4 Governance, Pull Requests, Artifacts & Audit

#### `pull_requests`
Tracks the GitHub Pull Request lifecycle and current SHA state.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, unique FK → `executions.id`)
- `repository_id` (`UUID`, FK → `repositories.id`)
- `github_pr_id` (`BIGINT`, unique)
- `pr_number` (`INT`)
- `url` (`VARCHAR(512)`)
- `title` (`VARCHAR(255)`)
- `is_draft` (`BOOLEAN`, default `true`)
- `base_branch` (`VARCHAR(120)`)
- `head_branch` (`VARCHAR(160)`)
- `head_sha` (`CHAR(40)` — updated on every push; **source of truth for SHA-bound approval matching**)
- `ci_checks_status` (`ENUM`: `PENDING`, `SUCCESS`, `FAILURE`)
- `github_state` (`ENUM`: `OPEN`, `MERGED`, `CLOSED`)
- `merged_sha` (`CHAR(40)`, nullable)
- `merged_at` (`TIMESTAMPTZ`, nullable)
- `created_at`, `updated_at` (`TIMESTAMPTZ`)

#### `approvals`
Cryptographically/SHA-bound human review records.
- `id` (`UUID`, PK)
- `pull_request_id` (`UUID`, FK → `pull_requests.id`)
- `execution_id` (`UUID`, FK → `executions.id`)
- `reviewer_user_id` (`UUID`, FK → `users.id`, nullable if external GitHub org reviewer mapped dynamically)
- `github_review_id` (`BIGINT`, unique)
- `github_reviewer_id` (`BIGINT` — immutable numeric GitHub user ID)
- `github_reviewer_login` (`VARCHAR(100)`)
- `source` (`ENUM`: `GITHUB_PR_REVIEW`, `DASHBOARD_CONFIRMATION`)
- `decision` (`ENUM`: `APPROVED`, `CHANGES_REQUESTED`, `DISMISSED`)
- `approved_commit_sha` (`CHAR(40)` — **exact commit SHA reviewed**)
- `is_valid` (`BOOLEAN` — automatically flipped to `false` by DB/Policy transaction whenever `pull_requests.head_sha` changes or review is dismissed)
- `invalidation_reason` (`VARCHAR(128)`, nullable — e.g., `NEW_COMMIT_PUSHED`, `REVIEW_DISMISSED`, `SUPERSEDED_BY_CHANGES_REQUESTED`)
- `comments` (`TEXT`, nullable)
- `reviewed_at` (`TIMESTAMPTZ`)
- `invalidated_at` (`TIMESTAMPTZ`, nullable)

#### `artifacts`
Versioned structured outputs produced across the workflow.
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`)
- `artifact_type` (`ENUM`: `REQUIREMENT_CONTRACT`, `REPO_CONTEXT_MAP`, `IMPLEMENTATION_PLAN`, `GIT_DIFF_PATCH`, `TEST_JUNIT_XML`, `COVERAGE_LCOV_SUMMARY`, `SEMGREP_SARIF`, `AI_REVIEW_REPORT`, `PR_EVIDENCE_MARKDOWN`, `RELEASE_DOCUMENTATION`)
- `commit_sha` (`CHAR(40)`, nullable)
- `content_type` (`VARCHAR(64)` — `application/json`, `text/markdown`, `text/x-diff`)
- `content_json` (`JSONB`, nullable)
- `content_text` (`TEXT`, nullable)
- `sha256_digest` (`CHAR(64)` — integrity hash of artifact content)
- `created_at` (`TIMESTAMPTZ`)

#### `audit_logs`
Immutable security and governance audit trail (enforced append-only via DB permissions/triggers).
- `id` (`UUID`, PK)
- `execution_id` (`UUID`, FK → `executions.id`, nullable for global policy edits)
- `user_id` (`UUID`, FK → `users.id`, nullable for system/webhook events)
- `actor_type` (`ENUM`: `HUMAN_USER`, `GITHUB_WEBHOOK`, `JIRA_WEBHOOK`, `AGENT_ROLE`, `POLICY_ENGINE`, `SYSTEM`)
- `actor_identifier` (`VARCHAR(128)`)
- `action` (`VARCHAR(96)` — e.g., `EXECUTION_STARTED`, `SANDBOX_COMMAND_BLOCKED`, `PR_APPROVAL_RECORDED`, `APPROVAL_INVALIDATED_SHA_MISMATCH`, `MERGE_EXECUTED`, `POLICY_UPDATED`)
- `target_type` (`VARCHAR(64)`)
- `target_id` (`VARCHAR(128)`)
- `commit_sha` (`CHAR(40)`, nullable)
- `ip_address` (`VARCHAR(64)`, nullable)
- `metadata` (`JSONB` — redacted context)
- `prev_record_hash` (`CHAR(64)`, nullable — optional hash-chain integrity link)
- `record_hash` (`CHAR(64)`)
- `created_at` (`TIMESTAMPTZ`)

#### `webhook_deliveries` (Operational Support Table)
Ensures strict webhook idempotency.
- `id` (`UUID`, PK)
- `provider` (`ENUM`: `JIRA`, `GITHUB`)
- `delivery_id` (`VARCHAR(128)`, unique per provider)
- `event_type` (`VARCHAR(96)`)
- `signature_verified` (`BOOLEAN`)
- `processed_status` (`ENUM`: `RECEIVED`, `ENQUEUED`, `PROCESSED`, `IGNORED`, `FAILED`)
- `received_at` (`TIMESTAMPTZ`)
