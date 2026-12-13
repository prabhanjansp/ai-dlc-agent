import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  createLogger,
  redactSensitiveObject,
  redactSensitiveText
} from '../src/index.js';

describe('RedactionEngine (TC-102-A)', () => {
  it('masks all 15+ supported secret, token, URI, and PEM key formats without false leaks', () => {
    const rawSecrets = [
      'ghs_1234567890abcdefghijklmnopqrstuvwx',
      'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
      'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789',
      'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      'AIzaSyD-1234567890abcdefghijklmnopqrstuvw',
      'gsk_1234567890abcdefghijklmnopqrstuvwxyz123456',
      'ATATT3xFfGF0abcdefghijklmnopqrstuvwxyz1234567890=ABC',
      'sk-lf-12345678-90ab-cdef-1234-567890abcdef',
      'AKIAIOSFODNN7EXAMPLE',
      'xoxb-123456789012-1234567890123-abcdefghijklmnopqrstuvwx',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      'postgresql://aidlc:super_secret_pg_pass@db.internal:5432/aidlc',
      'redis://:my_redis_secret_99@cache.internal:6379',
      'Authorization: Bearer my-ultra-secret-oauth-token.123',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----',
      'webhook_secret="whsec_9876543210abcdef"'
    ];

    const combinedLog = `Diagnostic trace:\n${rawSecrets.join('\n')}`;
    const sanitized = redactSensitiveText(combinedLog);

    expect(sanitized).not.toContain('ghs_123456');
    expect(sanitized).not.toContain('ghp_ABCDEF');
    expect(sanitized).not.toContain('github_pat_11');
    expect(sanitized).not.toContain('sk-proj-abcdef');
    expect(sanitized).not.toContain('sk-ant-api03');
    expect(sanitized).not.toContain('AIzaSyD-');
    expect(sanitized).not.toContain('gsk_123456');
    expect(sanitized).not.toContain('ATATT3xFfGF0');
    expect(sanitized).not.toContain('sk-lf-12345678');
    expect(sanitized).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(sanitized).not.toContain('xoxb-123456');
    expect(sanitized).not.toContain('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');
    expect(sanitized).not.toContain('super_secret_pg_pass');
    expect(sanitized).not.toContain('my_redis_secret_99');
    expect(sanitized).not.toContain('my-ultra-secret-oauth-token');
    expect(sanitized).not.toContain('MIIEowIBAAKCAQEA1234567890');
    expect(sanitized).not.toContain('whsec_9876543210abcdef');

    expect(sanitized).toContain('postgresql://aidlc:[REDACTED]@db.internal:5432/aidlc');
    expect(sanitized).toContain('[REDACTED_PEM_PRIVATE_KEY]');
  });

  it('recursively scrubs nested objects, Error stacks, and circular references safely', () => {
    const circular: Record<string, unknown> = {
      apiKey: 'raw-unformatted-secret-value',
      nested: {
        note: 'Connect failed to postgresql://admin:topsecret@localhost:5432/app',
        err: new Error('GitHub error using token ghs_abcdefghijklmnopqrstuvwxyz123456')
      }
    };
    circular['self'] = circular;

    const redacted = redactSensitiveObject(circular);
    expect(redacted['apiKey']).toBe('[REDACTED]');
    expect(redacted['self']).toBe('[Circular]');

    const nested = redacted['nested'] as Record<string, unknown>;
    expect(nested['note']).toContain('postgresql://admin:[REDACTED]@localhost:5432/app');
    const errObj = nested['err'] as Record<string, string>;
    expect(errObj['message']).toContain('[REDACTED_GITHUB_TOKEN]');
    expect(errObj['message']).not.toContain('ghs_abcdef');
  });

  it('redacts secrets automatically inside structured Pino logs', () => {
    const chunks: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString('utf8'));
        cb();
      }
    });

    const logger = createLogger({ service: 'test-service', destination: sink });
    logger.info(
      {
        apiKey: 'plain-api-key',
        upstreamUrl: 'postgresql://u:hunter2@localhost:5432/aidlc'
      },
      'Failed call with key sk-ant-1234567890abcdefghijklmnop'
    );

    const output = chunks.join('');
    expect(output).not.toContain('plain-api-key');
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('sk-ant-1234567890');
    expect(output).toContain('[REDACTED]');
  });
});
