import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_NAMES = {
  INTAKE: 'ai-dlc.intake',
  EXECUTION: 'ai-dlc.execution',
  MAINTENANCE: 'ai-dlc.maintenance'
} as const;

export const WORKER_CONCURRENCY = {
  INTAKE: 4,
  EXECUTION: 2,
  MAINTENANCE: 1
} as const;

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000
  },
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 500 }
};

export function createRedisConnection(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null
  });
}

export function createWorkerQueues(connection: Redis) {
  return {
    intake: new Queue(QUEUE_NAMES.INTAKE, {
      connection,
      defaultJobOptions: DEFAULT_JOB_OPTIONS
    }),
    execution: new Queue(QUEUE_NAMES.EXECUTION, {
      connection,
      defaultJobOptions: DEFAULT_JOB_OPTIONS
    }),
    maintenance: new Queue(QUEUE_NAMES.MAINTENANCE, {
      connection,
      defaultJobOptions: DEFAULT_JOB_OPTIONS
    })
  };
}
