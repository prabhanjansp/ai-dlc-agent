import { createHash } from 'node:crypto';

export interface AuditHashPayload {
  readonly executionId: string | null;
  readonly userId: string | null;
  readonly actorType: string;
  readonly actorIdentifier: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly commitSha: string | null;
  readonly metadata: Record<string, unknown>;
  readonly prevRecordHash: string | null;
  readonly createdAtIso: string;
}

function stableJsonStringify(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJsonStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  return `{${sortedKeys
    .map((k) => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`)
    .join(',')}}`;
}

export function computeAuditRecordHash(payload: AuditHashPayload): string {
  const canonical = stableJsonStringify({
    executionId: payload.executionId,
    userId: payload.userId,
    actorType: payload.actorType,
    actorIdentifier: payload.actorIdentifier,
    action: payload.action,
    targetType: payload.targetType,
    targetId: payload.targetId,
    commitSha: payload.commitSha,
    metadata: payload.metadata,
    prevRecordHash: payload.prevRecordHash ?? 'GENESIS',
    createdAtIso: payload.createdAtIso
  });

  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface PersistedAuditRecord extends AuditHashPayload {
  readonly id: string;
  readonly recordHash: string;
}

export function verifyAuditHashChain(
  records: ReadonlyArray<PersistedAuditRecord>
): { readonly valid: boolean; readonly brokenAtId?: string } {
  let expectedPrev: string | null = null;
  for (const record of records) {
    if (record.prevRecordHash !== expectedPrev) {
      return { valid: false, brokenAtId: record.id };
    }
    const recomputed = computeAuditRecordHash(record);
    if (recomputed !== record.recordHash) {
      return { valid: false, brokenAtId: record.id };
    }
    expectedPrev = record.recordHash;
  }
  return { valid: true };
}
