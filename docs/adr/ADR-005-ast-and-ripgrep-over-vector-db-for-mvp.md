# ADR-005: Deterministic `ripgrep` + TypeScript AST (`ts-morph`) Over Vector Database in MVP

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
Many AI coding prototypes immediately add a vector database (`pgvector`, Qdrant, Pinecone) and chunk source files into arbitrary 500-token windows. In real TypeScript full-stack repositories, chunked embeddings frequently miss exact symbol imports, decorator wiring (`@Module`, `@Injectable`), interface definitions, and callers, while adding index-staleness bugs across branches and extra embedding infrastructure.

## Decision
Build MVP Repository Intelligence on **deterministic tools**:
1. Workspace & manifest parsing (`package.json`, `tsconfig.json`, `pnpm-workspace.yaml`),
2. `ripgrep` (`rg`) lexical/regex search,
3. `git log` history/co-change analysis, and
4. **`ts-morph` (TypeScript Compiler AST)** symbol, import/export, and call-graph slicing.

Defer vector embeddings behind an optional post-MVP `SemanticSearchSkill` interface until evaluation metrics on large repositories (`> 500k LOC`) demonstrate a measured retrieval recall gap.

## Consequences
- **Positive:** Zero vector index sync lag on newly checked-out commits; exact compiler-accurate type and import graphs; fewer moving infrastructure parts in MVP; zero embedding API cost.
- **Negative:** Pure lexical search can miss conceptually related docs if ticket terminology differs completely from codebase naming (mitigated by `RepositoryAnalysisAgent` generating multiple synonym `ripgrep` queries + workspace directory map).
