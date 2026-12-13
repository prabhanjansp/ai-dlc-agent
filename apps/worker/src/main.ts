import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Worker } from 'bullmq';
import { createLogger } from '@ai-dlc/shared';
import {
  createRedisConnection,
  QUEUE_NAMES,
  WORKER_CONCURRENCY
} from './queues.js';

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

  const logger = createLogger({ service: 'ai-dlc-worker' });
  const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
  const connection = createRedisConnection(redisUrl);

  const intakeWorker = new Worker(
    QUEUE_NAMES.INTAKE,
    async (job) => {
      logger.info(
        { jobId: job.id, jobName: job.name },
        'Processing intake job'
      );
      return { acknowledged: true, jobId: job.id };
    },
    { connection, concurrency: WORKER_CONCURRENCY.INTAKE }
  );

  const executionWorker = new Worker(
    QUEUE_NAMES.EXECUTION,
    async (job) => {
      logger.info(
        { jobId: job.id, jobName: job.name },
        'Processing LangGraph execution job'
      );
      return { acknowledged: true, jobId: job.id };
    },
    { connection, concurrency: WORKER_CONCURRENCY.EXECUTION }
  );

  const maintenanceWorker = new Worker(
    QUEUE_NAMES.MAINTENANCE,
    async (job) => {
      logger.info(
        { jobId: job.id, jobName: job.name },
        'Processing maintenance watchdog job'
      );
      return { acknowledged: true, jobId: job.id };
    },
    { connection, concurrency: WORKER_CONCURRENCY.MAINTENANCE }
  );

  logger.info(
    {
      queues: [
        QUEUE_NAMES.INTAKE,
        QUEUE_NAMES.EXECUTION,
        QUEUE_NAMES.MAINTENANCE
      ]
    },
    'AI-DLC BullMQ Workers started'
  );

  const shutdown = async () => {
    logger.info('Shutting down AI-DLC workers gracefully');
    await Promise.all([
      intakeWorker.close(),
      executionWorker.close(),
      maintenanceWorker.close()
    ]);
    await connection.quit();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

void bootstrap();
