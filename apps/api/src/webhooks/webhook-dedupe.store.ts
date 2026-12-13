export interface WebhookDeliveryRecord {
  readonly provider: 'JIRA' | 'GITHUB';
  readonly deliveryId: string;
  readonly eventType: string;
  readonly signatureVerified: boolean;
  readonly receivedAt: Date;
}

export interface WebhookDeliveryStore {
  recordIfNew(record: WebhookDeliveryRecord): Promise<{ isDuplicate: boolean }>;
}

export const WEBHOOK_DELIVERY_STORE = Symbol('WEBHOOK_DELIVERY_STORE');

export class InMemoryWebhookDeliveryStore implements WebhookDeliveryStore {
  private readonly deliveries = new Map<string, WebhookDeliveryRecord>();

  public async recordIfNew(
    record: WebhookDeliveryRecord
  ): Promise<{ isDuplicate: boolean }> {
    const key = `${record.provider}:${record.deliveryId}`;
    if (this.deliveries.has(key)) {
      return { isDuplicate: true };
    }
    this.deliveries.set(key, record);
    return { isDuplicate: false };
  }

  public count(): number {
    return this.deliveries.size;
  }
}
