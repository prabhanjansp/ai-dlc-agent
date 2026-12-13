import { createHmac, timingSafeEqual } from 'node:crypto';

export function computeHmacSha256Hex(rawBody: Buffer, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Constant-time HMAC-SHA256 webhook signature verification against the exact raw request buffer.
 * Accepts both `sha256=<hex>` and bare `<hex>` header values.
 */
export function verifyHmacSha256Signature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!rawBody || !signatureHeader || !secret) {
    return false;
  }

  const trimmed = signatureHeader.trim();
  const providedHex = trimmed.startsWith('sha256=')
    ? trimmed.slice('sha256='.length)
    : trimmed;

  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    return false;
  }

  const expectedHex = computeHmacSha256Hex(rawBody, secret);
  const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}
