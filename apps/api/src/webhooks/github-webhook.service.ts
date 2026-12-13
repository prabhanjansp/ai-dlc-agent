import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  UnauthorizedException
} from '@nestjs/common';
import * as z from 'zod';
import { createLogger } from '@ai-dlc/shared';
import { verifyHmacSha256Signature } from './hmac.js';
import {
  INTAKE_QUEUE_PORT,
  type IntakeQueuePort
} from './intake-queue.port.js';
import {
  WEBHOOK_DELIVERY_STORE,
  type WebhookDeliveryStore
} from './webhook-dedupe.store.js';

export interface GitHubWebhookConfig {
  readonly webhookSecret: string;
}

export const GITHUB_WEBHOOK_CONFIG = Symbol('GITHUB_WEBHOOK_CONFIG');

const GitHubWebhookBodySchema = z.object({
  action: z.string().optional(),
  repository: z
    .object({
      full_name: z.string().min(1)
    })
    .optional(),
  pull_request: z
    .object({
      number: z.number().int().positive(),
      head: z.object({ sha: z.string().min(7) }).optional()
    })
    .optional(),
  review: z
    .object({
      state: z.string().min(1),
      commit_id: z.string().min(7).optional(),
      user: z.object({ id: z.number().int().positive() }).optional()
    })
    .optional(),
  check_suite: z
    .object({
      head_sha: z.string().min(7),
      conclusion: z.string().nullable().optional()
    })
    .optional()
});

export type GitHubWebhookOutcome =
  | { readonly status: 'enqueued'; readonly jobId: string; readonly deliveryId: string; readonly actionType: string }
  | { readonly status: 'duplicate'; readonly duplicate: true; readonly deliveryId: string }
  | { readonly status: 'ignored'; readonly reason: string; readonly deliveryId: string };

@Injectable()
export class GitHubWebhookService {
  private readonly logger = createLogger({
    service: 'ai-dlc-api.github-webhook'
  });

  constructor(
    @Inject(GITHUB_WEBHOOK_CONFIG) private readonly config: GitHubWebhookConfig,
    @Inject(WEBHOOK_DELIVERY_STORE)
    private readonly deliveryStore: WebhookDeliveryStore,
    @Inject(INTAKE_QUEUE_PORT) private readonly intakeQueue: IntakeQueuePort
  ) {}

  public async handleWebhook(params: {
    readonly rawBody: Buffer | undefined;
    readonly signatureHeader: string | undefined;
    readonly eventHeader: string | undefined;
    readonly deliveryIdHeader: string | undefined;
    readonly parsedBody: unknown;
  }): Promise<GitHubWebhookOutcome> {
    const verified = verifyHmacSha256Signature(
      params.rawBody,
      params.signatureHeader,
      this.config.webhookSecret
    );
    if (!verified) {
      this.logger.warn(
        { event: 'GITHUB_WEBHOOK_SIGNATURE_INVALID' },
        'Rejected GitHub webhook due to invalid or missing X-Hub-Signature-256'
      );
      throw new UnauthorizedException({
        code: 'WEBHOOK_SIGNATURE_INVALID',
        message: 'Invalid or missing GitHub webhook HMAC signature.'
      });
    }

    const parsed = GitHubWebhookBodySchema.safeParse(params.parsedBody);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'WEBHOOK_PAYLOAD_INVALID',
        message: 'Malformed GitHub webhook payload.'
      });
    }

    const eventType = params.eventHeader?.trim() || 'unknown';
    const deliveryId =
      params.deliveryIdHeader?.trim() ||
      createHash('sha256')
        .update(params.rawBody ?? Buffer.from(''))
        .digest('hex');

    const { isDuplicate } = await this.deliveryStore.recordIfNew({
      provider: 'GITHUB',
      deliveryId,
      eventType,
      signatureVerified: true,
      receivedAt: new Date()
    });
    if (isDuplicate) {
      return { status: 'duplicate', duplicate: true, deliveryId };
    }

    const payload = parsed.data;
    const repoFullName = payload.repository?.full_name ?? 'unknown/repo';
    const receivedAtIso = new Date().toISOString();

    // 1. New commit pushed onto PR branch -> invalidate prior approvals immediately
    if (
      eventType === 'pull_request' &&
      payload.action === 'synchronize' &&
      payload.pull_request
    ) {
      const { jobId } = await this.intakeQueue.enqueue({
        jobType: 'GITHUB_PR_SYNCHRONIZE',
        deliveryId,
        repoFullName,
        prNumber: payload.pull_request.number,
        headSha: payload.pull_request.head?.sha ?? null,
        receivedAtIso
      });
      return {
        status: 'enqueued',
        jobId,
        deliveryId,
        actionType: 'GITHUB_PR_SYNCHRONIZE'
      };
    }

    // 2. Human PR review submitted or dismissed
    if (
      eventType === 'pull_request_review' &&
      payload.pull_request &&
      payload.review
    ) {
      const reviewState = payload.review.state.toLowerCase();
      let jobType:
        | 'GITHUB_REVIEW_APPROVED'
        | 'GITHUB_CHANGES_REQUESTED'
        | 'GITHUB_REVIEW_DISMISSED'
        | null = null;

      if (payload.action === 'dismissed' || reviewState === 'dismissed') {
        jobType = 'GITHUB_REVIEW_DISMISSED';
      } else if (reviewState === 'approved') {
        jobType = 'GITHUB_REVIEW_APPROVED';
      } else if (reviewState === 'changes_requested') {
        jobType = 'GITHUB_CHANGES_REQUESTED';
      }

      if (jobType) {
        const { jobId } = await this.intakeQueue.enqueue({
          jobType,
          deliveryId,
          repoFullName,
          prNumber: payload.pull_request.number,
          headSha: payload.pull_request.head?.sha ?? null,
          reviewerNumericId: payload.review.user?.id,
          reviewCommitSha: payload.review.commit_id,
          receivedAtIso
        });
        return { status: 'enqueued', jobId, deliveryId, actionType: jobType };
      }
    }

    // 3. GitHub Actions / Check Suite completed
    if (
      eventType === 'check_suite' &&
      payload.action === 'completed' &&
      payload.check_suite
    ) {
      const { jobId } = await this.intakeQueue.enqueue({
        jobType: 'GITHUB_CHECK_SUITE_COMPLETED',
        deliveryId,
        repoFullName,
        prNumber: null,
        headSha: payload.check_suite.head_sha,
        receivedAtIso
      });
      return {
        status: 'enqueued',
        jobId,
        deliveryId,
        actionType: 'GITHUB_CHECK_SUITE_COMPLETED'
      };
    }

    return {
      status: 'ignored',
      reason: `UNHANDLED_GITHUB_EVENT_${eventType}_${payload.action ?? 'none'}`,
      deliveryId
    };
  }
}
