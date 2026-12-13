# Architecture Decision Records (ADRs)

This directory records significant architectural decisions, alternatives evaluated, and trade-offs accepted for the AI-DLC Supervised Development Agent.

| ADR | Title | Status |
| :--- | :--- | :--- |
| [ADR-001](./ADR-001-monorepo-turborepo-pnpm.md) | `pnpm` Workspaces + Turborepo TypeScript Monorepo | Accepted |
| [ADR-002](./ADR-002-langgraph-orchestration-and-dual-state.md) | LangGraph.js Orchestration with Dual-State Persistence (Checkpoints vs. Domain/Audit DB) | Accepted |
| [ADR-003](./ADR-003-mcp-and-deterministic-skills-boundary.md) | MCP Tool Servers + Deterministic-First Skills Over Pure-LLM Agents | Accepted |
| [ADR-004](./ADR-004-docker-sandbox-and-production-isolation.md) | Hardened Ephemeral Docker Sandboxes in MVP with `SandboxDriver` Path to gVisor/MicroVMs | Accepted |
| [ADR-005](./ADR-005-ast-and-ripgrep-over-vector-db-for-mvp.md) | Deterministic `ripgrep` + TypeScript AST (`ts-morph`) Over Vector Database in MVP | Accepted |
| [ADR-006](./ADR-006-sha-bound-human-approval-and-github-app-governance.md) | GitHub App Least-Privilege Auth & Commit-SHA-Bound Human Approval Gate | Accepted |
| [ADR-007](./ADR-007-multi-provider-llm-abstraction.md) | Vendor-Neutral Multi-Provider LLM Abstraction & Cross-Provider Independent Code Review | Accepted |
