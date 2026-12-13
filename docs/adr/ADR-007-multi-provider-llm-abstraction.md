# ADR-007: Vendor-Neutral Multi-Provider LLM Abstraction & Cross-Provider Independent Review

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
Relying on a single LLM vendor creates availability risk (provider outages/rate limits), cost lock-in, and **correlated reasoning blind spots** when the exact same model family both writes code (`DevelopmentAgent`) and reviews that code (`CodeReviewAgent`).

## Decision
Implement a thin, strongly typed `LLMProvider` abstraction in `packages/ai-core` wrapping the official **OpenAI**, **Anthropic**, and **Google Gemini** SDKs with:
- Unified Zod structured output parsing and tool-call normalization,
- Logical model-tier routing (`tier:fast-structured`, `tier:deep-reasoning`, `tier:independent-critic`),
- Automatic cross-provider selection for `CodeReviewAgent` whenever two or more provider credentials are configured, and
- Standardized token, cost, prompt-version, and Langfuse telemetry capture.

## Alternatives Considered
1. **Hardcoding a single vendor SDK across agents:** Rejected—violates multi-provider requirement and prevents heterogeneous code review.
2. **Heavyweight third-party proxy servers required in local dev (e.g., separate LiteLLM Python container):** Rejected to keep the stack 100% native TypeScript with direct access to each vendor's latest structured-output features.

## Consequences
- **Positive:** Vendor resilience, cost optimization per role (fast models for classification, frontier models for planning/coding, distinct critic model for code review), and clean unit testing via a mock `LLMProvider`.
- **Negative:** `packages/ai-core` must maintain thin adapter normalizers for three official SDKs (covered by dedicated contract tests in `AIDLC-105`).
