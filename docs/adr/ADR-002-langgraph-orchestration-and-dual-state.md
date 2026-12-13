# ADR-002: LangGraph.js Orchestration with Dual-State Persistence

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
The AI-DLC workflow contains **bounded cycles** (up to 3 self-repair iterations across `DEVELOPING` ↔ `TESTING`/`QUALITY_CHECK`/`SECURITY_REVIEW`/`AI_REVIEW`, plus human `CHANGES_REQUESTED` cycles) and **multi-day human pauses** (`BLOCKED_CLARIFICATION` on Jira and `AWAITING_HUMAN_REVIEW` on GitHub PRs). At the same time, compliance and governance require normalized relational queries over executions, quality reports, commit-SHA approvals, and immutable audit trails.

## Decision
1. Use **LangGraph.js (`StateGraph`)** with `@langchain/langgraph-checkpoint-postgres` for cyclic graph execution, durable step checkpoints, and zero-compute human-in-the-loop interrupts.
2. Maintain **Dual-State Persistence** in PostgreSQL:
   - LangGraph checkpointer tables hold graph channel state strictly for node resumption.
   - Normalized Prisma relational tables (`executions`, `workflow_events`, `pull_requests`, `approvals`, `quality_reports`, `audit_logs`) serve as the authoritative source of truth for governance, Policy Engine validation, and operator dashboard queries.

## Alternatives Considered
1. **Ad-hoc `while` loops in BullMQ jobs:** Rejected because multi-day pauses either block workers or require reinventing state serialization and edge routing from scratch.
2. **Temporal.io:** Strong workflow engine, but adds an additional cluster (Temporal Server + History DB) to local developer onboarding whereas LangGraph.js runs directly on our existing PostgreSQL + BullMQ stack with native LLM message/state reducers.
3. **Storing all business state only inside LangGraph JSON blobs:** Rejected because opaque checkpoint blobs cannot enforce relational uniqueness, SHA-bound approval foreign keys, or SQL compliance audit queries.

## Consequences
- **Positive:** Zero idle worker memory during human review pauses; crash-safe resumption after worker restarts; crystal-clear SQL governance auditability.
- **Negative:** Node wrappers must write state transitions transactionally alongside checkpoint progression (encapsulated cleanly in a single `OrchestratorStepRunner` helper).
