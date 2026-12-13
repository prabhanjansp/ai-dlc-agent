import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  UnauthorizedException
} from '@nestjs/common';
import * as z from 'zod';
import { isAgentAuthoredComment } from '@ai-dlc/integrations';
import { createLogger } from '@ai-dlc/shared';
import { parseAdfToMarkdown } from '@ai-dlc/skills';
import {
  INTAKE_QUEUE_PORT,
  type IntakeQueuePort
} from './intake-queue.port.js';
import { verifyHmacSha256Signature } from './hmac.js';
import {
  WEBHOOK_DELIVERY_STORE,
  type WebhookDeliveryStore
} from './webhook-dedupe.store.js';

export interface JiraWebhookConfig {
  readonly webhookSecret: string;
  readonly triggerLabel: string;
  readonly triggerAssigneeAccountId?: string;
}

export const JIRA_WEBHOOK_CONFIG = Symbol('JIRA_WEBHOOK_CONFIG');

const JiraWebhookPayloadSchema = z.object({
  webhookEvent: z.string().min(1),
  issue: z
    .object({
      id: z.string().min(1),
      key: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/),
      fields: z
        .object({
          labels: z.array(z.string()).optional(),
          assignee: z
            .object({
              accountId: z.string().optional()
            })
            .nullable()
            .optional()
        })
        .optional()
    })
    .optional(),
  comment: z
    .object({
      id: z.string().min(1),
      author: z
        .object({
          accountId: z.string().optional()
        })
        .optional(),
      body: z.unknown()
    })
    .optional()
});

export type JiraWebhookOutcome =
  | { readonly status: 'enqueued'; readonly jobId: string; readonly deliveryId: string }
  | { readonly status: 'duplicate'; readonly duplicate: true; readonly deliveryId: string }
  | { readonly status: 'ignored'; readonly reason: string; readonly deliveryId: string };

@Injectable()
export class JiraWebhookService {
  private readonly logger = createLogger({ service: 'ai-dlc-api.jira-webhook' });

  constructor(
    @Inject(JIRA_WEBHOOK_CONFIG) private readonly config: JiraWebhookConfig,
    @Inject(WEBHOOK_DELIVERY_STORE)
    private readonly deliveryStore: WebhookDeliveryStore,
    @Inject(INTAKE_QUEUE_PORT) private readonly intakeQueue: IntakeQueuePort
  ) {}

  public async handleWebhook(params: {
    readonly rawBody: Buffer | undefined;
    readonly signatureHeader: string | undefined;
    readonly deliveryIdHeader: string | undefined;
    readonly parsedBody: unknown;
  }): Promise<JiraWebhookOutcome> {
    const verified = verifyHmacSha256Signature(
      params.rawBody,
      params.signatureHeader,
      this.config.webhookSecret
    );
    if (!verified) {
      this.logger.warn(
        {
          event: 'JIRA_WEBHOOK_SIGNATURE_INVALID',
          hasSignatureHeader: Boolean(params.signatureHeader)
        },
        'Rejected Jira webhook due to missing or invalid HMAC signature'
      );
      throw new UnauthorizedException({
        code: 'WEBHOOK_SIGNATURE_INVALID',
        message: 'Invalid or missing Jira webhook HMAC signature.'
      });
    }

    const parsed = JiraWebhookPayloadSchema.safeParse(params.parsedBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'WEBHOOK_PAYLOAD_INVALID',
        message: 'Malformed Jira webhook payload.',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
      });
    }

    const payload = parsed.data;
    const deliveryId =
      params.deliveryIdHeader?.trim() ||
      createHash('sha256')
        .update(params.rawBody ?? Buffer.from(''))
        .digest('hex');

    const { isDuplicate } = await this.deliveryStore.recordIfNew({
      provider: 'JIRA',
      deliveryId,
      eventType: payload.webhookEvent,
      signatureVerified: true,
      receivedAt: new Date()
    });

    if (isDuplicate) {
      return { status: 'duplicate', duplicate: true, deliveryId };
    }

    const issue = payload.issue;
    if (!issue) {
      return { status: 'ignored', reason: 'NO_ISSUE_IN_PAYLOAD', deliveryId };
    }

    const receivedAtIso = new Date().toISOString();

    if (payload.webhookEvent === 'comment_created' && payload.comment) {
      const commentMd = parseAdfToMarkdown(payload.comment.body);
      if (isAgentAuthoredComment(commentMd)) {
        return {
          status: 'ignored',
          reason: 'AGENT_AUTHORED_COMMENT',
          deliveryId
        };
      }

      const { jobId } = await this.intakeQueue.enqueue({
        jobType: 'JIRA_CLARIFICATION_REPLY',
        deliveryId,
        jiraKey: issue.key,
        commentId: payload.comment.id,
        authorAccountId: payload.comment.author?.accountId ?? 'unknown',
        bodyMarkdown: commentMd,
        receivedAtIso
      });
      return { status: 'enqueued', jobId, deliveryId };
    }

    if (
      payload.webhookEvent === 'jira:issue_updated' ||
      payload.webhookEvent === 'jira:issue_created'
    ) {
      const labels = issue.fields?.labels ?? [];
      const assigneeId = issue.fields?.assignee?.accountId;
      const matchesLabel = labels.includes(this.config.triggerLabel);
      const matchesAssignee =
        Boolean(this.config.triggerAssigneeAccountId) &&
        assigneeId === this.config.triggerAssigneeAccountId;

      if (!matchesLabel && !matchesAssignee) {
        return {
          status: 'ignored',
          reason: 'TRIGGER_CRITERIA_NOT_MET',
          deliveryId
        };
      }

      const { jobId } = await this.intakeQueue.enqueue({
        jobType: 'JIRA_INTAKE',
        deliveryId,
        jiraKey: issue.key,
        jiraIssueId: issue.id,
        eventType: payload.webhookEvent,
        receivedAtIso
      });
      return { status: 'enqueued', jobId, deliveryId };
    }

    return {
      status: 'ignored',
      reason: `UNHANDLED_EVENT_${payload.webhookEvent}`,
      deliveryId
    };
  }
}
