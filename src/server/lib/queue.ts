import { Queue, Worker, type JobsOptions } from 'bullmq';
import Redis from 'ioredis';
import { logError } from './logger.ts';

export interface DialDispatchJobPayload {
  tenantId: number;
  campaignId: number;
  leadId: number;
  attemptNumber: number;
  maxAttempts: number;
  controlEpochSnapshot: number;
  idempotencyKey: string;
}

const QUEUE_NAME = 'flowcomm-campaign-dial';

let redisConn: Redis | null = null;
let bullQueue: Queue<DialDispatchJobPayload> | null = null;
let bullWorker: Worker<DialDispatchJobPayload> | null = null;
let workerProcessor: ((payload: DialDispatchJobPayload) => Promise<void>) | null = null;

export function isRedisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL && process.env.REDIS_URL.trim().length > 0);
}

export function getQueueRuntimeInfo(): {
  backend: 'bullmq' | 'postgresql_fallback';
  redisConfigured: boolean;
  queueName: string;
} {
  const configured = isRedisConfigured();
  return {
    backend: configured ? 'bullmq' : 'postgresql_fallback',
    redisConfigured: configured,
    queueName: QUEUE_NAME,
  };
}

function getRedisConnection(): Redis | null {
  if (!isRedisConfigured()) return null;
  if (!redisConn) {
    redisConn = new Redis(process.env.REDIS_URL!.trim(), {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
    });
    redisConn.on('error', (err) => {
      logError('queue_redis_warning', err);
    });
  }
  return redisConn;
}

export function registerDialJobProcessor(fn: (payload: DialDispatchJobPayload) => Promise<void>) {
  workerProcessor = fn;
  if (!isRedisConfigured() || bullWorker) return;

  const conn = getRedisConnection();
  if (!conn) return;

  bullWorker = new Worker<DialDispatchJobPayload>(
    QUEUE_NAME,
    async (job) => {
      if (workerProcessor) {
        await workerProcessor(job.data);
      }
    },
    {
      connection: conn as unknown as never,
      concurrency: 10,
    }
  );
  bullWorker.on('error', (err) => {
    logError('bullmq_worker_error', err);
  });
}

export async function enqueueDialJob(
  payload: DialDispatchJobPayload,
  options?: { delayMs?: number; backoffMs?: number }
): Promise<{ backend: 'bullmq' | 'db'; enqueued: boolean }> {
  if (!isRedisConfigured()) {
    return { backend: 'db', enqueued: true };
  }

  const conn = getRedisConnection();
  if (!conn) return { backend: 'db', enqueued: true };

  if (!bullQueue) {
    bullQueue = new Queue<DialDispatchJobPayload>(QUEUE_NAME, {
      connection: conn as unknown as never,
    });
  }

  const jobOpts: JobsOptions = {
    jobId: payload.idempotencyKey,
    attempts: payload.maxAttempts,
    backoff: {
      type: 'exponential',
      delay: options?.backoffMs || 60_000,
    },
    delay: options?.delayMs || 0,
    removeOnComplete: 500,
    removeOnFail: false,
  };

  await bullQueue.add('dial-lead', payload, jobOpts);
  return { backend: 'bullmq', enqueued: true };
}

export async function shutdownQueueRuntime(): Promise<void> {
  if (bullWorker) {
    await bullWorker.close().catch(() => {});
    bullWorker = null;
  }
  if (bullQueue) {
    await bullQueue.close().catch(() => {});
    bullQueue = null;
  }
  if (redisConn) {
    await redisConn.quit().catch(() => {});
    redisConn = null;
  }
}
