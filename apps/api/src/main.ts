import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { createLogger } from '@ai-dlc/shared';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const candidateEnvPaths = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env')
  ];
  for (const envPath of candidateEnvPaths) {
    if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
      break;
    }
  }

  const logger = createLogger({ service: 'ai-dlc-api' });
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableCors({
    origin: process.env['DASHBOARD_ORIGIN'] ?? 'http://localhost:5173',
    credentials: true
  });
  const port = Number(process.env['API_PORT'] ?? 4000);
  await app.listen(port);
  logger.info({ port }, 'AI-DLC Control-Plane API listening');
}

void bootstrap();
