import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post
} from '@nestjs/common';
import { ExecutionsService } from './executions.service.js';

@Controller('api/v1/executions')
export class ExecutionsController {
  constructor(
    @Inject(ExecutionsService)
    private readonly executionsService: ExecutionsService
  ) {}

  @Get()
  public list() {
    return {
      data: this.executionsService.listExecutions(),
      meta: { timestamp: new Date().toISOString() }
    };
  }

  @Post('trigger')
  @HttpCode(HttpStatus.CREATED)
  public async trigger(@Body() body: unknown) {
    const detail = await this.executionsService.triggerExecution(body);
    return {
      data: detail,
      meta: { timestamp: new Date().toISOString() }
    };
  }

  @Get(':id')
  public getById(@Param('id') id: string) {
    return {
      data: this.executionsService.getExecutionDetail(id),
      meta: { timestamp: new Date().toISOString() }
    };
  }

  @Post(':id/clarify')
  @HttpCode(HttpStatus.OK)
  public async clarify(@Param('id') id: string, @Body() body: unknown) {
    const detail = await this.executionsService.submitClarification(id, body);
    return {
      data: detail,
      meta: { timestamp: new Date().toISOString() }
    };
  }
}
