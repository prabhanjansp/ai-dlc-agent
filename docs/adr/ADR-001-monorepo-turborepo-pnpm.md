# ADR-001: `pnpm` Workspaces + Turborepo TypeScript Monorepo

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
The platform comprises three deployable runtime applications (`apps/dashboard`, `apps/api`, `apps/worker`) and eleven shared domain packages (`shared`, `database`, `policy-engine`, `ai-core`, `integrations`, `mcp`, `execution-engine`, `quality-engine`, `skills`, `agents`, `orchestrator`). State contracts, Zod schemas, and policy rules must remain 100% synchronized across frontend, API, and worker processes.

## Decision
Use a single TypeScript (`strict: true`) monorepo managed by **`pnpm` workspaces** and **Turborepo**.

## Alternatives Considered
1. **Multi-repo (separate repos for UI, API, Worker, Agents):** Rejected due to high schema-drift overhead and complex cross-repo versioning during rapid MVP iteration.
2. **npm / Yarn Classic workspaces:** Rejected because hoisted `node_modules` allow accidental undeclared ("phantom") imports that break in isolated production builds; `pnpm`'s strict symlink layout catches missing dependencies at compile time.
3. **Nx:** Capable, but Turborepo provides simpler, lighter configuration with minimal conventions overhead for a standard `apps/*` + `packages/*` TypeScript workspace.

## Consequences
- **Positive:** Atomic commits across contract, DB, worker, API, and dashboard; fast content-hashed local/CI build and test caching; strict dependency boundaries.
- **Negative:** Requires discipline to prevent circular package imports (enforced via explicit package dependency layers documented in `SYSTEM-ARCHITECTURE.md` and ESLint boundary rules).
