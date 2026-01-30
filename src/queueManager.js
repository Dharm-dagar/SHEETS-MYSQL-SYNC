import Queue from 'bull';
import { logger } from './logger.js';
import { syncEngine } from './syncEngine.js';

class SyncQueueManager {
  constructor() {
    this.syncQueue = null;
    this.webhookQueue = null;
  }

  async initialize() {
    const redisConfig = {
      host: process.env.REDIS_HOST || 'localhost',
      port: process.env.REDIS_PORT || 6379,
    };

    // Sync operations queue
    this.syncQueue = new Queue('sync-operations', {
      redis: redisConfig,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
        removeOnComplete: 100,
        removeOnFail: false,
      },
    });

    // Webhook processing queue
    this.webhookQueue = new Queue('webhook-processing', {
      redis: redisConfig,
      defaultJobOptions: {
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 100,
        removeOnFail: false,
      },
    });

    // Process sync jobs
    this.syncQueue.process('full-sync', async (job) => {
      logger.info(`Processing full sync job ${job.id}`, job.data);
      try {
        const result = await syncEngine.performFullSync(job.data.syncId);
        return result;
      } catch (error) {
        logger.error(`Full sync job ${job.id} failed:`, error);
        throw error;
      }
    });

    this.syncQueue.process('incremental-sync', async (job) => {
      logger.info(`Processing incremental sync job ${job.id}`, job.data);
      try {
        const result = await syncEngine.incrementalSync(job.data.syncId);
        return result;
      } catch (error) {
        logger.error(`Incremental sync job ${job.id} failed:`, error);
        throw error;
      }
    });

    // Process webhook jobs
    this.webhookQueue.process(async (job) => {
      logger.info(`Processing webhook job ${job.id}`, job.data);
      try {
        // Trigger incremental sync when webhook is received
        await syncEngine.incrementalSync(job.data.syncId);
        return { processed: true };
      } catch (error) {
        logger.error(`Webhook job ${job.id} failed:`, error);
        throw error;
      }
    });

    // Event listeners
    this.setupEventListeners();

    logger.info('Queue manager initialized');
  }

  setupEventListeners() {
    // Sync queue events
    this.syncQueue.on('completed', (job, result) => {
      logger.info(`Job ${job.id} completed`, { result });
    });

    this.syncQueue.on('failed', (job, err) => {
      logger.error(`Job ${job.id} failed`, { error: err.message, attempts: job.attemptsMade });
    });

    this.syncQueue.on('stalled', (job) => {
      logger.warn(`Job ${job.id} stalled`);
    });

    // Webhook queue events
    this.webhookQueue.on('completed', (job) => {
      logger.info(`Webhook job ${job.id} completed`);
    });

    this.webhookQueue.on('failed', (job, err) => {
      logger.error(`Webhook job ${job.id} failed`, { error: err.message });
    });
  }

  async scheduleFullSync(syncId, options = {}) {
    const job = await this.syncQueue.add('full-sync', { syncId }, {
      ...options,
      jobId: `full-sync-${syncId}-${Date.now()}`,
    });
    
    logger.info(`Scheduled full sync job ${job.id} for sync ${syncId}`);
    return job;
  }

  async scheduleIncrementalSync(syncId, options = {}) {
    const job = await this.syncQueue.add('incremental-sync', { syncId }, {
      ...options,
      jobId: `incremental-sync-${syncId}-${Date.now()}`,
    });
    
    logger.info(`Scheduled incremental sync job ${job.id} for sync ${syncId}`);
    return job;
  }

  async scheduleRecurringSync(syncId, interval = '*/5 * * * *') {
    // Schedule recurring sync using cron
    const job = await this.syncQueue.add(
      'incremental-sync',
      { syncId },
      {
        repeat: {
          cron: interval,
        },
        jobId: `recurring-sync-${syncId}`,
      }
    );

    logger.info(`Scheduled recurring sync for ${syncId} with interval ${interval}`);
    return job;
  }

  async processWebhookNotification(syncId, changeData) {
    const job = await this.webhookQueue.add({
      syncId,
      changeData,
      receivedAt: new Date().toISOString(),
    });

    logger.info(`Queued webhook notification for sync ${syncId}`);
    return job;
  }

  async cancelRecurringSync(syncId) {
    const jobId = `recurring-sync-${syncId}`;
    const job = await this.syncQueue.getJob(jobId);
    
    if (job) {
      await job.remove();
      logger.info(`Cancelled recurring sync for ${syncId}`);
      return true;
    }
    
    return false;
  }

  async getQueueStats() {
    const [syncWaiting, syncActive, syncCompleted, syncFailed] = await Promise.all([
      this.syncQueue.getWaitingCount(),
      this.syncQueue.getActiveCount(),
      this.syncQueue.getCompletedCount(),
      this.syncQueue.getFailedCount(),
    ]);

    const [webhookWaiting, webhookActive, webhookCompleted, webhookFailed] = await Promise.all([
      this.webhookQueue.getWaitingCount(),
      this.webhookQueue.getActiveCount(),
      this.webhookQueue.getCompletedCount(),
      this.webhookQueue.getFailedCount(),
    ]);

    return {
      sync: {
        waiting: syncWaiting,
        active: syncActive,
        completed: syncCompleted,
        failed: syncFailed,
      },
      webhook: {
        waiting: webhookWaiting,
        active: webhookActive,
        completed: webhookCompleted,
        failed: webhookFailed,
      },
    };
  }

  async close() {
    if (this.syncQueue) {
      await this.syncQueue.close();
    }
    if (this.webhookQueue) {
      await this.webhookQueue.close();
    }
    logger.info('Queue manager closed');
  }
}

export const queueManager = new SyncQueueManager();
