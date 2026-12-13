# API Design (`apps/api` — NestJS)

## 1. API Design Principles

1. **Versioned Resource-Oriented REST + SSE:** All HTTP endpoints live under `/api/v1/*`. Real-time execution progress uses Server-Sent Events (`GET /api/v1/executions/:id/stream`) rather than polling storms.
2. **Webhook Fast-Ack & Idempotency:** Webhook endpoints verify cryptographic signatures against the raw request buffer, persist `delivery_id` in `webhook_deliveries`, enqueue a BullMQ job, and return `202 Accepted` in `< 250ms`. Duplicate `delivery_id` payloads return `200 OK` (`{ "duplicate": true }`) without re-enqueueing.
3. **Zero-Trust Validation:** Every request body, query string, and route param is validated through NestJS Zod validation pipes backed by schemas in `@ai-dlc/shared`.
4. **Role-Based Access Control (RBAC):**
   - `VIEWER`: Read executions, artifacts, quality reports.
   - `OPERATOR`: Trigger/retry/cancel executions, post clarification overrides.
   - `APPROVER`: Confirm dashboard secondary approvals (cannot bypass required GitHub PR review).
   - `ADMIN`: Manage project bindings, repository allowlists, and quality/governance policies.

---

## 2. Standard Response & Error Envelopes

### Success Envelope
```json
{
  "data": { ... },
  "meta": {
    "requestId": "req_01JFA8X7K2...",
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
    "timestamp": "2026-12-13T09:00:00.000Z"
  }
}
```

### Error Envelope (RFC 9457 Problem Details Aligned)
```json
{
  "error": {
    "code": "APPROVAL_SHA_MISMATCH",
    "message": "Approval commit a1b2c3d does not match current PR head SHA e4f5g6h.",
    "status": 409,
    "details": {
      "approvedSha": "a1b2c3d...",
      "currentHeadSha": "e4f5g6h..."
    },
    "requestId": "req_01JFA8X9M1...",
    "traceId": "7c91f23577b34da6a3ce929d0e0e1122"
  }
}
```

---

## 3. Endpoint Catalog

### 3.1 Auth & Session (`/api/v1/auth`)
| Method | Path | Min Role | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/login` | Public | Exchange operator credentials / OAuth callback for HTTP-only SameSite session cookie + CSRF token. |
| `POST` | `/api/v1/auth/logout` | `VIEWER` | Revoke active operator session and emit `USER_LOGOUT` audit event. |
| `GET` | `/api/v1/auth/me` | `VIEWER` | Return current operator profile, role, and linked GitHub identity. |

### 3.2 Inbound Webhooks (`/api/v1/webhooks`)
| Method | Path | Verification | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/webhooks/jira` | HMAC-SHA256 (`X-Hub-Signature` / configured Jira webhook secret) | Handles `jira:issue_updated` (assignee/label trigger) and `comment_created` (resumes `BLOCKED_CLARIFICATION`). |
| `POST` | `/api/v1/webhooks/github` | GitHub App HMAC-SHA256 (`X-Hub-Signature-256`) + `X-GitHub-Delivery` | Handles `pull_request_review` (`approved` / `changes_requested` / `dismissed`), `pull_request` (`synchronize`, `closed`), `check_suite` (`completed`). |

### 3.3 Projects & Repositories (`/api/v1/projects`, `/api/v1/repositories`)
| Method | Path | Min Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/projects` | `VIEWER` | List configured Jira projects and health status. |
| `POST` | `/api/v1/projects` | `ADMIN` | Register Jira project binding (references secret key name, never raw secret). |
| `GET` | `/api/v1/repositories` | `VIEWER` | List bound GitHub repositories, App installation status, and active policy profile. |
| `POST` | `/api/v1/repositories` | `ADMIN` | Bind GitHub repository (`owner`, `name`, `githubInstallationId`, `defaultBranch`). |
| `PATCH` | `/api/v1/repositories/:id/policy` | `ADMIN` | Update coverage targets, protected file globs, and command allowlist extensions (audited). |

### 3.4 Executions & Artifacts (`/api/v1/executions`)
| Method | Path | Min Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/executions` | `VIEWER` | Paginated list filterable by `status`, `jiraKey`, `repositoryId`, `dateFrom`, `dateTo`. |
| `POST` | `/api/v1/executions/trigger` | `OPERATOR` | Manually trigger execution for a `jiraKey` (`Idempotency-Key` header required; returns `409 EXECUTION_ALREADY_ACTIVE` if active run exists). |
| `GET` | `/api/v1/executions/:id` | `VIEWER` | Full execution summary: current state, ticket snapshot, commits, token cost, PR status, approval status. |
| `GET` | `/api/v1/executions/:id/stream` | `VIEWER` | **SSE Stream** emitting `state.changed`, `agent.started`, `agent.completed`, `test.progress`, `gate.evaluated`, and `approval.updated` events. |
| `GET` | `/api/v1/executions/:id/events` | `VIEWER` | Ordered list of all persisted `workflow_events` transitions. |
| `GET` | `/api/v1/executions/:id/artifacts` | `VIEWER` | List generated artifacts (`REQUIREMENT_CONTRACT`, `IMPLEMENTATION_PLAN`, `GIT_DIFF_PATCH`, `AI_REVIEW_REPORT`, etc.). |
| `GET` | `/api/v1/executions/:id/artifacts/:artifactId` | `VIEWER` | Retrieve full content and SHA-256 integrity hash of a specific artifact. |
| `GET` | `/api/v1/executions/:id/quality-reports` | `VIEWER` | Retrieve lint, `tsc`, build, test runs, diff coverage, Semgrep, and AI review reports by commit SHA. |
| `POST` | `/api/v1/executions/:id/clarify` | `OPERATOR` | Provide human clarification from Dashboard (mirrors comment to Jira and resumes `BLOCKED_CLARIFICATION` checkpoint). |
| `POST` | `/api/v1/executions/:id/retry` | `OPERATOR` | Resume a `FAILED` execution from its last valid LangGraph checkpoint. |
| `POST` | `/api/v1/executions/:id/cancel` | `OPERATOR` | Gracefully abort active job, destroy running Docker sandbox, mark execution `CANCELLED`, and write audit entry. |

### 3.5 Approvals & Merge Governance (`/api/v1/approvals`)
| Method | Path | Min Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/executions/:id/approval-status` | `VIEWER` | Real-time evaluation of merge readiness: GitHub human review status, `approvedSha === currentHeadSha`, GitHub CI checks, and internal policy gates. |
| `POST` | `/api/v1/executions/:id/confirm-merge` | `APPROVER` | Optional secondary dashboard confirmation (if dual-approval policy is enabled) or manual trigger to re-evaluate & proceed once GitHub human PR review + CI checks are green on `exactCommitSha` (passed in request body!). |

#### `POST /api/v1/executions/:id/confirm-merge` Request Contract
```json
{
  "expectedHeadSha": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
  "note": "Reviewed migration safety and invoice filter edge cases."
}
```
If `expectedHeadSha` does not match the live `pull_requests.head_sha` fetched directly from GitHub API at merge evaluation time, the API rejects with `409 APPROVAL_SHA_MISMATCH`. **Note:** Dashboard confirmation **cannot substitute** for a required GitHub PR `APPROVED` review; it acts strictly as an extra governance gate or explicit merge release trigger after GitHub review is satisfied.

### 3.6 Audit & Health (`/api/v1/audit`, `/api/v1/health`)
| Method | Path | Min Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/audit` | `ADMIN` | Query immutable audit logs by `executionId`, `actor`, `action`, `commitSha`, and time range; supports JSON/CSV export. |
| `GET` | `/api/v1/health/live` | Public | Process liveness probe. |
| `GET` | `/api/v1/health/ready` | Public | Readiness probe verifying Postgres, Redis, and Docker daemon connectivity. |
