import { Controller, Get } from '@nestjs/common';

@Controller('api/v1/health')
export class HealthController {
  @Get('live')
  public liveness(): { status: 'ok'; service: string; timestamp: string } {
    return {
      status: 'ok',
      service: 'ai-dlc-api',
      timestamp: new Date().toISOString()
    };
  }

  @Get('ready')
  public readiness(): { status: 'ready'; service: string; timestamp: string } {
    return {
      status: 'ready',
      service: 'ai-dlc-api',
      timestamp: new Date().toISOString()
    };
  }
}
