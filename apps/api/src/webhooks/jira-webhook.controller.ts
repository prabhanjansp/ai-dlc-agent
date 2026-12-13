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
import { JiraWebhookService } from './jira-webhook.service.js';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/v1/webhooks/jira')
export class JiraWebhookController {
  constructor(
    @Inject(JiraWebhookService)
    private readonly webhookService: JiraWebhookService
  ) {}

  @Post()
  public async receiveJiraWebhook(
    @Req() req: RawBodyRequest,
    @Res() res: Response,
    @Body() body: unknown,
    @Headers('x-hub-signature') hubSignature: string | undefined,
    @Headers('x-hub-signature-256') hubSignature256: string | undefined,
    @Headers('x-atlassian-webhook-identifier') deliveryId: string | undefined
  ): Promise<void> {
    const outcome = await this.webhookService.handleWebhook({
      rawBody: req.rawBody,
      signatureHeader: hubSignature256 ?? hubSignature,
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
