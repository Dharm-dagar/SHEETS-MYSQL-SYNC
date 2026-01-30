import { db } from './db.js';
import { logger } from './logger.js';
import { queueManager } from './queueManager.js';

class MySQLChangeTracker {
  constructor() {
    this.triggers = new Map();
  }

  // Create triggers for a table to track changes
  async createTriggersForTable(syncId, tableName) {
    try {
      const triggerNames = [
        `${tableName}_insert_trigger`,
        `${tableName}_update_trigger`,
        `${tableName}_delete_trigger`,
      ];

      // Drop existing triggers if any
      for (const triggerName of triggerNames) {
        try {
          await db.executeRaw(`DROP TRIGGER IF EXISTS \`${triggerName}\``);
        } catch (error) {
          // Ignore if trigger doesn't exist
        }
      }

      // Create INSERT trigger
      const insertTrigger = `
        CREATE TRIGGER \`${triggerNames[0]}\`
        AFTER INSERT ON \`${tableName}\`
        FOR EACH ROW
        BEGIN
          INSERT INTO change_log (
            sync_config_id, 
            table_name, 
            record_id, 
            operation, 
            new_data, 
            source,
            vector_clock
          ) VALUES (
            '${syncId}',
            '${tableName}',
            NEW._sync_id,
            'INSERT',
            JSON_OBJECT(${await this.buildJsonObjectColumns(tableName, 'NEW')}),
            'mysql',
            JSON_OBJECT('version', NEW._version, 'timestamp', UNIX_TIMESTAMP(NOW(6)))
          );
        END
      `;

      // Create UPDATE trigger
      const updateTrigger = `
        CREATE TRIGGER \`${triggerNames[1]}\`
        AFTER UPDATE ON \`${tableName}\`
        FOR EACH ROW
        BEGIN
          INSERT INTO change_log (
            sync_config_id, 
            table_name, 
            record_id, 
            operation, 
            old_data,
            new_data, 
            source,
            vector_clock
          ) VALUES (
            '${syncId}',
            '${tableName}',
            NEW._sync_id,
            'UPDATE',
            JSON_OBJECT(${await this.buildJsonObjectColumns(tableName, 'OLD')}),
            JSON_OBJECT(${await this.buildJsonObjectColumns(tableName, 'NEW')}),
            'mysql',
            JSON_OBJECT('version', NEW._version, 'timestamp', UNIX_TIMESTAMP(NOW(6)))
          );
        END
      `;

      // Create DELETE trigger
      const deleteTrigger = `
        CREATE TRIGGER \`${triggerNames[2]}\`
        AFTER DELETE ON \`${tableName}\`
        FOR EACH ROW
        BEGIN
          INSERT INTO change_log (
            sync_config_id, 
            table_name, 
            record_id, 
            operation, 
            old_data, 
            source,
            vector_clock
          ) VALUES (
            '${syncId}',
            '${tableName}',
            OLD._sync_id,
            'DELETE',
            JSON_OBJECT(${await this.buildJsonObjectColumns(tableName, 'OLD')}),
            'mysql',
            JSON_OBJECT('version', OLD._version, 'timestamp', UNIX_TIMESTAMP(NOW(6)))
          );
        END
      `;

      await db.executeRaw(insertTrigger);
      await db.executeRaw(updateTrigger);
      await db.executeRaw(deleteTrigger);

      this.triggers.set(tableName, triggerNames);

      logger.info(`Created triggers for table ${tableName}`);
    } catch (error) {
      logger.error(`Failed to create triggers for ${tableName}:`, error);
      throw error;
    }
  }

  async buildJsonObjectColumns(tableName, prefix) {
    const schema = await db.getTableSchema(tableName);
    const columns = schema
      .filter(col => !col.columnName.startsWith('_')) // Exclude internal columns
      .map(col => `'${col.columnName}', ${prefix}.\`${col.columnName}\``)
      .join(', ');
    
    return columns;
  }

  // Remove triggers for a table
  async removeTriggersForTable(tableName) {
    try {
      const triggerNames = this.triggers.get(tableName);
      
      if (triggerNames) {
        for (const triggerName of triggerNames) {
          await db.executeRaw(`DROP TRIGGER IF EXISTS \`${triggerName}\``);
        }
        this.triggers.delete(tableName);
        logger.info(`Removed triggers for table ${tableName}`);
      }
    } catch (error) {
      logger.error(`Failed to remove triggers for ${tableName}:`, error);
      throw error;
    }
  }

  // Poll change log for new changes (fallback if triggers don't work)
  async pollChangeLog() {
    try {
      const pendingChanges = await db.query(
        `SELECT DISTINCT sync_config_id 
         FROM change_log 
         WHERE sync_status = 'pending' 
         AND retry_count < 3
         LIMIT 100`
      );

      for (const change of pendingChanges) {
        // Queue incremental sync for each sync config with pending changes
        await queueManager.scheduleIncrementalSync(change.sync_config_id);
      }

      if (pendingChanges.length > 0) {
        logger.info(`Polled ${pendingChanges.length} sync configs with pending changes`);
      }
    } catch (error) {
      logger.error('Failed to poll change log:', error);
    }
  }

  // Start polling (as fallback mechanism)
  startPolling(intervalMs = 5000) {
    this.pollingInterval = setInterval(() => {
      this.pollChangeLog();
    }, intervalMs);
    
    logger.info(`Started change log polling with ${intervalMs}ms interval`);
  }

  stopPolling() {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
      logger.info('Stopped change log polling');
    }
  }

  // Setup event-based triggers using MySQL events (advanced)
  async setupEventScheduler() {
    try {
      // Enable event scheduler
      await db.executeRaw(`SET GLOBAL event_scheduler = ON`);
      
      // Create event to process pending changes every minute
      await db.executeRaw(`
        CREATE EVENT IF NOT EXISTS process_pending_changes
        ON SCHEDULE EVERY 1 MINUTE
        DO
        BEGIN
          -- Mark old failed changes for retry
          UPDATE change_log 
          SET sync_status = 'pending', retry_count = retry_count + 1
          WHERE sync_status = 'failed' 
          AND retry_count < 3
          AND TIMESTAMPDIFF(MINUTE, timestamp, NOW()) > 5;
        END
      `);

      logger.info('MySQL event scheduler configured');
    } catch (error) {
      logger.warn('Failed to setup event scheduler (may not have permissions):', error.message);
      // Fallback to polling
      this.startPolling();
    }
  }
}

export const changeTracker = new MySQLChangeTracker();
