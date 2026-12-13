-- Custom PostgreSQL partial unique index & append-only audit guard applied alongside Prisma migrations:
-- 1. Single active mutating execution per (repository_id, jira_ticket_id)
CREATE UNIQUE INDEX IF NOT EXISTS executions_active_repo_ticket_idx
  ON executions (repository_id, jira_ticket_id)
  WHERE status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED');

-- 2. Immutable append-only enforcement on audit_logs and workflow_events
CREATE OR REPLACE FUNCTION prevent_immutable_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Immutable governance table % does not permit % operations', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_immutable_guard ON audit_logs;
CREATE TRIGGER audit_logs_immutable_guard
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_ledger_mutation();

DROP TRIGGER IF EXISTS workflow_events_immutable_guard ON workflow_events;
CREATE TRIGGER workflow_events_immutable_guard
  BEFORE UPDATE OR DELETE ON workflow_events
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_ledger_mutation();
