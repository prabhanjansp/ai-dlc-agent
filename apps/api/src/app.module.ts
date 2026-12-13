import { Module } from '@nestjs/common';
import { ExecutionsController } from './executions/executions.controller.js';
import { ExecutionsService } from './executions/executions.service.js';
import { HealthController } from './health/health.controller.js';
import { GitHubWebhookController } from './webhooks/github-webhook.controller.js';
import {
  GITHUB_WEBHOOK_CONFIG,
  GitHubWebhookService
} from './webhooks/github-webhook.service.js';
import {
  InMemoryIntakeQueue,
  INTAKE_QUEUE_PORT
} from './webhooks/intake-queue.port.js';
import { JiraWebhookController } from './webhooks/jira-webhook.controller.js';
import {
  JIRA_WEBHOOK_CONFIG,
  JiraWebhookService
} from './webhooks/jira-webhook.service.js';
import {
  InMemoryWebhookDeliveryStore,
  WEBHOOK_DELIVERY_STORE
} from './webhooks/webhook-dedupe.store.js';

@Module({
  controllers: [
    HealthController,
    JiraWebhookController,
    GitHubWebhookController,
    ExecutionsController
  ],
  providers: [
    JiraWebhookService,
    GitHubWebhookService,
    ExecutionsService,
    {
      provide: GITHUB_WEBHOOK_CONFIG,
      useFactory: () => ({
        webhookSecret: process.env['GITHUB_WEBHOOK_SECRET'] ?? ''
      })
    },
    {
      provide: JIRA_WEBHOOK_CONFIG,
      useFactory: () => ({
        webhookSecret: process.env['JIRA_WEBHOOK_SECRET'] ?? '',
        triggerLabel: process.env['JIRA_TRIGGER_LABEL'] ?? 'ai-dlc-ready',
        triggerAssigneeAccountId: process.env['JIRA_BOT_ACCOUNT_ID']
      })
    },
    {
      provide: WEBHOOK_DELIVERY_STORE,
      useClass: InMemoryWebhookDeliveryStore
    },
    {
      provide: INTAKE_QUEUE_PORT,
      useClass: InMemoryIntakeQueue
    }
  ]
})
export class AppModule {}
