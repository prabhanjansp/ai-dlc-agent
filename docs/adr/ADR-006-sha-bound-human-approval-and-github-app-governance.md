# ADR-006: GitHub App Least-Privilege Auth & Commit-SHA-Bound Human Approval Gate

- **Status:** Accepted
- **Date:** 2026-12-13

## Context
The core safety requirement of the AI-DLC platform is that **the agent must never approve or merge its own changes without explicit human approval**, nor accidentally merge unreviewed commits pushed after an approval was granted.

## Decision
1. Authenticate to GitHub exclusively as a **GitHub App** using short-lived installation tokens with minimum permissions (`Contents: R/W`, `Pull requests: R/W`, `Checks: Read`, `Statuses: Read`, `Metadata: Read` — **no** `Administration` or `Workflows` write access).
2. Omit `approvePullRequest` from all internal clients and MCP servers.
3. Bind every human approval record in PostgreSQL and `PolicyEngine` to the exact 40-character `approved_commit_sha`, automatically invalidating approvals whenever `pr.head.sha` changes, re-verifying live GitHub PR/Review/Check state before merge, and passing `{ sha: approved_commit_sha }` to GitHub's atomic Merge endpoint.

## Alternatives Considered
1. **Personal Access Token (PAT) of a human engineer:** Rejected—if a human's PAT were used, GitHub would view PRs or reviews under that human's identity, blurring audit attribution and risking broader repo access.
2. **Dashboard-only boolean approval (`is_approved = true`) without GitHub PR review & SHA binding:** Rejected—vulnerable to TOCTOU commit swaps and bypasses native GitHub branch protection rules.

## Consequences
- **Positive:** Cryptographic identity separation between AI App (`ai-dlc-agent[bot]`) and human reviewers on GitHub; immune to commit-swap race conditions; full defense-in-depth with GitHub branch protection.
- **Negative:** Requires one-time GitHub App creation (~3 minutes in GitHub Developer Settings, documented with step-by-step setup script in Phase 5).
