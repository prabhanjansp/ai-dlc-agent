# Observability, Telemetry & Secure Logging

## 1. Two-Pillar Observability Architecture

Debugging a multi-agent workflow requires correlating **system infrastructure spans** (HTTP webhooks, BullMQ queues, Postgres queries, Docker container execs) with **AI reasoning artifacts** (prompt versions, structured outputs, tool arguments, token usage, and dollar cost). We combine:

1. **OpenTelemetry (OTel):** Vendor-neutral distributed tracing and operational metrics across `apps/api`, `apps/worker`, `packages/orchestrator`, and `packages/execution-engine`.
2. **Langfuse (Self-Hosted via Docker Compose in Local Dev / Cloud in Prod):** Purpose-built LLM observability capturing hierarchical agent traces, prompt template versions, model latencies, token counts, cost breakdowns, and evaluation scores—linked 1:1 via `trace_id` (`executions.trace_id`).

---

## 2. Distributed Trace Hierarchy

Every execution establishes a single W3C `traceparent` persisted on `executions.trace_id` so multi-day paused workflows (across Jira clarification or GitHub human review interrupts) stitch cleanly under a single logical session/trace in Langfuse and OTel:

```text
Trace / Session: execution_id (e.g., exec_82f1... | Jira: PROJ-142)
 ├── Span: webhook.jira.intake (apps/api) [42ms]
 ├── Span: workflow.segment.initial (apps/worker)
 │    ├── Span: state.CLASSIFYING (RequirementAnalysisAgent)
 │    │    └── Generation (Langfuse): anthropic/claude-3-5-haiku [prompt v1.2.0 | 1,120 in / 240 out | $0.0018]
 │    ├── Span: state.VALIDATING (RequirementAnalysisAgent)
 │    ├── Span: state.ANALYZING (RepositoryAnalysisAgent)
 │    │    ├── ToolSpan: repo.scanManifests [18ms]
 │    │    ├── ToolSpan: repo.ripgrepSearch [35ms]
 │    │    └── ToolSpan: repo.tsMorphDependencySlice [410ms]
 │    ├── Span: state.PLANNING (ArchitectureAgent)
 │    ├── Span: state.BRANCH_CREATED -> DEVELOPING -> TESTING (Docker Sandbox c_91ab)
 │    │    ├── ContainerSpan: docker.exec ["pnpm", "vitest", "run", "--coverage"] [6,420ms | exit=0]
 │    ├── Span: state.QUALITY_CHECK & SECURITY_REVIEW
 │    │    ├── ContainerSpan: docker.exec ["semgrep", "scan", "--sarif"] [3,110ms | findings=0]
 │    ├── Span: state.AI_REVIEW (CodeReviewAgent — cross-provider)
 │    └── Span: state.PR_CREATED -> AWAITING_HUMAN_REVIEW (Interrupt saved)
 └── Span: workflow.segment.post_human_approval (resumed 18h later via GitHub webhook)
      ├── Span: policy.evaluateMergeEligibility [SHA match: true | CI: green]
      ├── Span: state.MERGING -> POST_MERGE_VERIFY -> DOCUMENTING -> COMPLETED
```

---

## 3. Structured Redacted Logging (`Pino`)

All services emit structured JSON logs via `pino` with mandatory contextual fields:

```json
{
  "level": "info",
  "time": "2026-12-13T09:14:22.418Z",
  "service": "ai-dlc-worker",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "executionId": "c8d8e712-4a2b-4d1c-91f2-88a1203b9c44",
  "jiraKey": "PROJ-142",
  "workflowState": "QUALITY_CHECK",
  "agentRole": "SECURITY_QA",
  "commitSha": "a94f3c1e72b09c8d1123456789abcdef01234567",
  "msg": "Changed-code coverage policy passed",
  "metrics": { "changedLinePct": 94.2, "changedBranchPct": 88.9 }
}
```

### Mandatory Log & Telemetry Redaction Policy
Before any payload reaches `stdout`, PostgreSQL `artifacts`/`audit_logs`, OpenTelemetry attributes, or Langfuse:
1. Pino `redact` paths strip `req.headers.authorization`, `req.headers.cookie`, `req.headers["x-hub-signature-256"]`, `*.token`, `*.apiKey`, `*.secret`, `*.privateKey`, `*.password`.
2. Deep string scanning (`redactSensitiveText()` in `@ai-dlc/shared`) masks pattern matches for `ghs_*`, `ghp_*`, `github_pat_*`, `sk-*`, `sk-ant-*`, `AIza*`, `ATATT3x*` (Atlassian tokens), `-----BEGIN * PRIVATE KEY-----`, and URI user:password segments (`postgres://user:***@host`).
3. Raw repository source files are **not** dumped wholesale into info logs; only file paths, line counts, and content SHA-256 digests are logged.

---

## 4. Key Operational Metrics & Alert Thresholds

| Metric Name (OTel / Prometheus) | Type | Description & Recommended Alert Trigger |
| :--- | :--- | :--- |
| `aidlc_executions_total{status, ticket_type}` | Counter | Throughput by terminal outcome; alert if `FAILED` rate > 25% over 1h window. |
| `aidlc_state_duration_seconds{state}` | Histogram | Time spent per state (excluding human wait interrupts); alert if p95 `TESTING` or `ANALYZING` > 10m. |
| `aidlc_repair_iterations_total{reason}` | Counter | Tracks self-repair loops triggered by `test_fail`, `typecheck`, `coverage`, `sast`, or `ai_review_block`. |
| `aidlc_llm_tokens_total{provider, model, role, direction}` | Counter | Prompt/completion token burn; alert on anomalous per-execution spike approaching budget cap. |
| `aidlc_llm_cost_usd_total{provider, role}` | Counter | Real-time estimated LLM spend. |
| `aidlc_sandbox_active_containers` | Gauge | Active Docker sandboxes; alert if approaching worker memory ceiling or > `concurrency + 1` (leak indicator). |
| `aidlc_policy_denials_total{rule, agent_role}` | Counter | Any unexpected spike indicates either prompt drift or an active prompt-injection attempt! |
| `aidlc_approval_sha_mismatch_total` | Counter | Tracks blocked stale-SHA merge attempts (governance health indicator). |
