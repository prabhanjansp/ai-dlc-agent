import {
  Body,
  Controller,
  Headers,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { GitHubWebhookService } from './github-webhook.service.js';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/v1/webhooks/github')
export class GitHubWebhookController {
  constructor(
    @Inject(GitHubWebhookService)
    private readonly githubWebhookService: GitHubWebhookService
  ) {}

  @Post()
  public async receiveGitHubWebhook(
    @Req() req: RawBodyRequest,
    @Res() res: Response,
    @Body() body: unknown,
    @Headers('x-hub-signature-256') signature256: string | undefined,
    @Headers('x-github-event') githubEvent: string | undefined,
    @Headers('x-github-delivery') deliveryId: string | undefined
  ): Promise<void> {
    const outcome = await this.githubWebhookService.handleWebhook({
      rawBody: req.rawBody,
      signatureHeader: signature256,
      eventHeader: githubEvent,
      deliveryIdHeader: deliveryId,
      parsedBody: body
    });

    const statusCode =
      outcome.status === 'enqueued' ? HttpStatus.ACCEPTED : HttpStatus.OK;
    res.status(statusCode).json({
      data: outcome,
      meta: { timestamp: new Date().toISOString() }
    });
  }
}
