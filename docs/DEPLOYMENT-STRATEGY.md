# Deployment Strategy (Local-First to Cloud Production)

## 1. Stage 1: Local Development Runtime (MVP Default)

In the initial MVP phase, the entire platform runs locally on a developer workstation (macOS / Linux with Docker Desktop or OrbStack / Docker Engine) for rapid iteration and full inspection.

### Local Topology (`infrastructure/docker/docker-compose.yml` + `pnpm turbo dev`)
- **Containerized Backing Services (`docker compose up -d`):**
  - `postgres:16-alpine` (Port `5432` — application tables + LangGraph checkpointer + Langfuse DB)
  - `redis:7.4-alpine` (Port `6379` — BullMQ queues & SSE pub/sub)
  - `langfuse/langfuse:3` (Port `3001` — local LLM trace, prompt & cost UI)
  - `otel/opentelemetry-collector-contrib` (Ports `4317`/`4318` — trace export)
- **Pre-Built Local Sandbox Image:**
  - `ai-dlc-sandbox:local` built from `infrastructure/docker/sandbox/Dockerfile.sandbox` (hardened non-root user `10001`, Node 22, `pnpm`, `ripgrep`, `semgrep`, Playwright browsers).
- **Application Processes (Run via `pnpm dev` with hot-reload or via Compose profiles):**
  - `apps/api` (`http://localhost:4000`)
  - `apps/worker` (BullMQ consumer spawning `ai-dlc-sandbox:local` containers)
  - `apps/dashboard` (`http://localhost:5173`)
- **Webhook Ingress in Local Dev:**
  - Use **Smee.io / GitHub Webhook CLI (`gh webhook forward`) / Cloudflare Tunnel** aimed strictly at `/api/v1/webhooks/*` (still enforcing full cryptographic HMAC signature verification!), **or** trigger executions directly via `POST /api/v1/executions/trigger` + polling reconciliation when testing behind corporate NAT without inbound tunnels.

---

## 2. Environment Configuration Contract (`.env.example` Preview)

Zero secrets are hardcoded anywhere in code. Phase 1 will ship a complete `.env.example` validated at boot by Zod (`infrastructure/scripts/verify-env.ts`):

```dotenv
# Runtime & Ports
NODE_ENV=development
API_PORT=4000
DASHBOARD_ORIGIN=http://localhost:5173
SESSION_SECRET=replace-with-32-byte-random-hex

# Database & Queue
DATABASE_URL=postgresql://aidlc:aidlc_local_dev@localhost:5432/aidlc?schema=public
REDIS_URL=redis://localhost:6379

# Jira Integration (Referenced via logical credential key, never stored in DB)
JIRA_BASE_URL=https://your-org.atlassian.net
JIRA_USER_EMAIL=ai-dlc-bot@your-org.com
JIRA_API_TOKEN=replace-with-atlassian-api-token
JIRA_WEBHOOK_SECRET=replace-with-jira-webhook-hmac-secret

# GitHub App (Least-Privilege App, NOT a personal full-scope PAT)
GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY_BASE64=replace-with-base64-pem
GITHUB_WEBHOOK_SECRET=replace-with-github-webhook-hmac-secret

# LLM Providers (Configure at least 1; configure >=2 to enable cross-provider Independent AI Review)
DEFAULT_FAST_MODEL=openai:gpt-4.1-mini
DEFAULT_REASONING_MODEL=anthropic:claude-sonnet-4-20250514
DEFAULT_REVIEWER_MODEL=google:gemini-2.5-pro
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
GEMINI_API_KEY=

# Execution Budgets & Sandbox Limits
MAX_EXECUTION_BUDGET_USD=2.50
MAX_REPAIR_ATTEMPTS=3
MAX_REVIEW_CYCLES=5
SANDBOX_IMAGE=ai-dlc-sandbox:local
SANDBOX_CPU_CORES=2
SANDBOX_MEMORY_MB=4096
SANDBOX_COMMAND_TIMEOUT_MS=300000

# Observability
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
LANGFUSE_BASE_URL=http://localhost:3001
LANGFUSE_PUBLIC_KEY=
LANGFUSE_SECRET_KEY=
```

---

## 3. Stage 2: Cloud Production Topology (Later Phase)

Because `apps/api`, `apps/worker`, `packages/database`, and `packages/execution-engine` communicate through clean interfaces (HTTP, Redis/BullMQ, Postgres, `SandboxDriver`), moving to cloud production requires **zero rewrite of orchestration or agent logic**:

```mermaid
flowchart LR
    subgraph Edge["Public Ingress (TLS + WAF)"]
        ALB["Cloud Load Balancer / Ingress"]
    end

    subgraph ControlVPC["Control Plane Subnet (No Untrusted Code)"]
        DashCDN["Static CDN / Container: apps/dashboard"]
        APIPods["Stateless Containers: apps/api (2+ replicas)"]
    end

    subgraph ManagedData["Managed Data & Secrets"]
        RDS[("Managed PostgreSQL 16 (Multi-AZ, PITR)")]
        ElastiCache[("Managed Redis 7 (TLS + AOF)")]
        Secrets["Cloud Secret Manager (KMS Encrypted)"]
    end

    subgraph WorkerVPC["Isolated Execution Plane Subnet"]
        Workers["Worker Nodes: apps/worker"]
        MicroVM["gVisor (runsc) / Firecracker MicroVM Sandboxes\n(Egress-Blocked, Zero Cloud IAM Role)"]
    end

    ALB --> DashCDN
    ALB --> APIPods
    APIPods <--> RDS
    APIPods <--> ElastiCache
    APIPods --> Secrets
    Workers <--> ElastiCache
    Workers <--> RDS
    Workers --> Secrets
    Workers -->|"Spawn isolated guest kernel"| MicroVM
```

### Key Cloud Hardening Upgrades
1. **Control-Plane / Execution-Plane Network Split:** Sandbox microVMs/gVisor pods run in a dedicated subnet with VPC security groups blocking all access to Managed Postgres, Managed Redis, Control-Plane internal IPs, and Cloud Metadata (`169.254.169.254`).
2. **Zero Docker-in-Docker Privilege:** Cloud workers replace local host Docker containers with either `gVisor` (`runsc`) Kubernetes Sandbox Jobs or Firecracker microVMs via the `SandboxDriver` adapter in `packages/execution-engine`.
3. **Database Migration Discipline:** `prisma migrate deploy` runs as a gated pre-deploy job backed by automated point-in-time recovery (PITR) snapshots; application containers connect with a non-superuser DB role (`DELETE`/`UPDATE` revoked on `audit_logs` and `workflow_events`).
