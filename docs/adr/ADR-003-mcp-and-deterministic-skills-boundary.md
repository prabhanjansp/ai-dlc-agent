# ADR-003: MCP Tool Servers + Deterministic-First Skills Boundary

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
Giving LLM agents raw shell access or asking LLMs to perform deterministic data transformations (like parsing Jira ADF JSON, computing `lcov` diff coverage, or assembling standard Markdown tables) increases token cost, latency, hallucination errors, and security risk.

## Decision
1. Separate **Agents** (role-scoped reasoning units), **Skills** (reusable TypeScript capabilities—deterministic by default), and **MCP Servers** (`@modelcontextprotocol/sdk` standard tool interfaces for Jira, GitHub, Repository Intelligence, Sandbox Filesystem, and Test Runner).
2. Route every tool invocation through `PolicyEngine.authorizeToolCall(agentRole, workflowState, toolName, args)` prior to execution.

## Alternatives Considered
1. **Direct unstructured tool closures inside each agent file:** Rejected due to duplicated code, inconsistent input validation, and inability to audit permissions centrally.
2. **LLM-driven orchestration for every micro-step:** Rejected; deterministic skills execute in milliseconds at `$0` token cost with 100% repeatability.

## Consequences
- **Positive:** Standardized JSON Schema tool discovery, trivial unit testing of skills/MCP servers without live LLMs, centralized least-privilege enforcement, and lower LLM token spend.
- **Negative:** Slight upfront boilerplate defining MCP tool schemas (mitigated by sharing `@ai-dlc/shared` Zod schemas).
