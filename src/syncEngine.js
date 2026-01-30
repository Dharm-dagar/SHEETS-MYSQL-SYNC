import { v4 as uuidv4 } from 'uuid';
import { logger } from './logger.js';
import { db } from './db.js';
import { sheetsClient } from './sheetsClient.js';
import { EventEmitter } from 'events';

class SyncEngine extends EventEmitter {
  constructor() {
    super();
    this.activeSyncs = new Map();
    this.vectorClocks = new Map(); // Track vector clocks per sync config
  }

  // Initialize sync configuration
  async initializeSync(config) {
    const syncId = uuidv4();
    
    try {
      await db.transaction(async (connection) => {
        // Insert sync config
        await connection.execute(
          `INSERT INTO sync_configs 
          (id, sheet_id, sheet_name, sheet_range, mysql_table_name, column_mapping, 
           sync_direction, created_by) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            syncId,
            config.sheetId,
            config.sheetName,
            config.sheetRange || 'Sheet1',
            config.tableName,
            JSON.stringify(config.columnMapping),
            config.syncDirection || 'bidirectional',
            config.userId,
          ]
        );

        // Ensure MySQL table exists or create it
        const tableExists = await db.tableExists(config.tableName);
        
        if (!tableExists) {
          await this.createTableFromSheet(config.tableName, config.columnMapping);
        }

        // Store column schema
        await this.storeTableSchema(syncId, config.tableName, config.columnMapping, connection);

        // Initialize vector clock
        this.vectorClocks.set(syncId, { mysql: 0, sheets: 0 });
      });

      logger.info(`Sync initialized: ${syncId}`, { config });
      
      // Perform initial sync
      await this.performFullSync(syncId);
      
      return { syncId, status: 'initialized' };
    } catch (error) {
      logger.error('Failed to initialize sync:', error);
      throw error;
    }
  }

  async createTableFromSheet(tableName, columnMapping) {
    const columns = Object.entries(columnMapping).map(([mysqlCol, sheetCol], idx) => ({
      name: mysqlCol,
      type: this.inferColumnType(mysqlCol),
      isPrimaryKey: idx === 0, // First column as PK by default
      isNullable: true,
    }));

    await db.createTableFromSchema(tableName, columns);
  }

  inferColumnType(columnName) {
    const lowerName = columnName.toLowerCase();
    if (lowerName.includes('id')) return 'VARCHAR(36)';
    if (lowerName.includes('email')) return 'VARCHAR(255)';
    if (lowerName.includes('date') || lowerName.includes('created') || lowerName.includes('updated')) return 'datetime';
    if (lowerName.includes('count') || lowerName.includes('number') || lowerName.includes('quantity')) return 'integer';
    if (lowerName.includes('price') || lowerName.includes('amount')) return 'number';
    if (lowerName.includes('active') || lowerName.includes('enabled')) return 'boolean';
    return 'string';
  }

  async storeTableSchema(syncId, tableName, columnMapping, connection) {
    const schema = await db.getTableSchema(tableName);
    
    for (const [mysqlCol, sheetCol] of Object.entries(columnMapping)) {
      const columnInfo = schema.find(s => s.columnName === mysqlCol);
      if (columnInfo) {
        await connection.execute(
          `INSERT INTO table_schemas 
          (sync_config_id, table_name, column_name, column_type, is_primary_key, 
           is_nullable, sheets_column_index, sheets_column_letter) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            syncId,
            tableName,
            mysqlCol,
            columnInfo.dataType,
            columnInfo.columnKey === 'PRI',
            columnInfo.isNullable === 'YES',
            sheetCol.charCodeAt(0) - 65, // A=0, B=1, etc
            sheetCol,
          ]
        );
      }
    }
  }

  // Perform full bidirectional sync
  async performFullSync(syncId) {
    const batchId = uuidv4();
    const startTime = Date.now();
    
    try {
      const config = await this.getSyncConfig(syncId);
      if (!config) throw new Error('Sync config not found');

      // Get data from both sources
      const [mysqlData, sheetsData] = await Promise.all([
        this.getMySQLData(config),
        this.getSheetsData(config),
      ]);

      // Reconcile and sync
      const reconciled = await this.reconcileData(mysqlData, sheetsData, config);
      
      // Apply changes
      const stats = await this.applyChanges(reconciled, config, batchId);

      // Update sync status
      await db.query(
        `UPDATE sync_configs SET last_synced_at = NOW() WHERE id = ?`,
        [syncId]
      );

      // Record statistics
      await this.recordSyncStats(syncId, batchId, stats, startTime);

      this.emit('sync:completed', { syncId, stats });
      logger.info('Full sync completed', { syncId, stats });

      return stats;
    } catch (error) {
      logger.error('Full sync failed:', error);
      this.emit('sync:failed', { syncId, error: error.message });
      throw error;
    }
  }

  async getSyncConfig(syncId) {
    const results = await db.query(
      `SELECT * FROM sync_configs WHERE id = ? AND is_active = TRUE`,
      [syncId]
    );
    if (results.length === 0) return null;
    
    const config = results[0];
    // MySQL JSON columns are already parsed, check if parsing is needed
    if (typeof config.column_mapping === 'string') {
      config.columnMapping = JSON.parse(config.column_mapping);
    } else {
      config.columnMapping = config.column_mapping;
    }
    return config;
  }

  async getMySQLData(config) {
    const sql = `SELECT * FROM \`${config.mysql_table_name}\` ORDER BY _synced_at DESC`;
    const rows = await db.query(sql);
    
    return rows.map(row => ({
      ...row,
      _source: 'mysql',
      _timestamp: row._synced_at ? new Date(row._synced_at).getTime() : Date.now(),
    }));
  }

  async getSheetsData(config) {
    const values = await sheetsClient.getSheetValues(
      config.sheet_id,
      `${config.sheet_range}!A:Z`
    );

    if (values.length === 0) return [];

    const headers = values[0];
    const rows = values.slice(1);

    // Map sheet columns to MySQL columns
    const reverseMapping = Object.entries(config.columnMapping).reduce((acc, [mysqlCol, sheetCol]) => {
      const colIndex = sheetCol.charCodeAt(0) - 65;
      acc[colIndex] = mysqlCol;
      return acc;
    }, {});

    return rows.map((row, idx) => {
      const mapped = { _row_index: idx + 2 }; // +2 for header and 0-index
      
      Object.entries(reverseMapping).forEach(([colIndex, mysqlCol]) => {
        mapped[mysqlCol] = row[colIndex] !== undefined ? row[colIndex] : null;
      });

      mapped._source = 'sheets';
      mapped._timestamp = Date.now(); // Would ideally come from sheet metadata
      
      return mapped;
    });
  }

  // Reconcile data using vector clocks and timestamps
  async reconcileData(mysqlData, sheetsData, config) {
    const primaryKey = this.getPrimaryKey(config);
    
    // Create maps for efficient lookup
    const mysqlMap = new Map(mysqlData.map(row => [row[primaryKey], row]));
    const sheetsMap = new Map(sheetsData.map(row => [row[primaryKey], row]));

    const result = {
      toMySQL: [],
      toSheets: [],
      conflicts: [],
      unchanged: [],
    };

    // Process sheets data
    for (const [key, sheetRow] of sheetsMap) {
      const mysqlRow = mysqlMap.get(key);

      if (!mysqlRow) {
        // New in sheets, add to MySQL
        result.toMySQL.push({ operation: 'INSERT', data: sheetRow });
      } else {
        // Exists in both, check for conflicts
        const conflict = this.detectConflict(mysqlRow, sheetRow, config);
        
        if (conflict) {
          result.conflicts.push(conflict);
        } else if (sheetRow._timestamp > mysqlRow._timestamp) {
          result.toMySQL.push({ operation: 'UPDATE', data: sheetRow, oldData: mysqlRow });
        } else if (mysqlRow._timestamp > sheetRow._timestamp) {
          result.toSheets.push({ operation: 'UPDATE', data: mysqlRow, rowIndex: sheetRow._row_index });
        } else {
          result.unchanged.push(key);
        }
        
        mysqlMap.delete(key); // Mark as processed
      }
    }

    // Remaining MySQL rows are not in sheets
    for (const [key, mysqlRow] of mysqlMap) {
      result.toSheets.push({ operation: 'INSERT', data: mysqlRow });
    }

    return result;
  }

  detectConflict(mysqlRow, sheetRow, config) {
    // Check if both were modified around the same time (within 1 second)
    const timeDiff = Math.abs(mysqlRow._timestamp - sheetRow._timestamp);
    if (timeDiff > 1000) return null; // Not a conflict

    // Check if data differs
    const differs = Object.keys(config.columnMapping).some(col => {
      return mysqlRow[col] !== sheetRow[col];
    });

    if (!differs) return null;

    return {
      recordId: mysqlRow[this.getPrimaryKey(config)],
      mysqlData: mysqlRow,
      sheetsData: sheetRow,
      mysqlTimestamp: mysqlRow._timestamp,
      sheetsTimestamp: sheetRow._timestamp,
    };
  }

  getPrimaryKey(config) {
    // First column in mapping is considered primary key
    return Object.keys(config.columnMapping)[0];
  }

  async applyChanges(reconciled, config, batchId) {
    const stats = {
      toMySQL: { inserted: 0, updated: 0, failed: 0 },
      toSheets: { inserted: 0, updated: 0, failed: 0 },
      conflicts: reconciled.conflicts.length,
    };

    // Apply changes to MySQL
    if (config.sync_direction !== 'mysql_to_sheet') {
      for (const change of reconciled.toMySQL) {
        try {
          if (change.operation === 'INSERT') {
            await this.insertToMySQL(config.mysql_table_name, change.data, config);
            stats.toMySQL.inserted++;
          } else if (change.operation === 'UPDATE') {
            await this.updateMySQL(config.mysql_table_name, change.data, config);
            stats.toMySQL.updated++;
          }
          
          await this.logChange(config.id, config.mysql_table_name, change, 'sheets', batchId);
        } catch (error) {
          logger.error('Failed to apply change to MySQL:', error);
          stats.toMySQL.failed++;
        }
      }
    }

    // Apply changes to Sheets
    if (config.sync_direction !== 'sheet_to_mysql') {
      const batchUpdates = [];
      
      for (const change of reconciled.toSheets) {
        try {
          if (change.operation === 'INSERT') {
            const row = this.mapToSheetRow(change.data, config);
            batchUpdates.push({
              range: `${config.sheet_range}!A${await this.getNextRow(config)}`,
              values: [row],
            });
            stats.toSheets.inserted++;
          } else if (change.operation === 'UPDATE') {
            const row = this.mapToSheetRow(change.data, config);
            batchUpdates.push({
              range: `${config.sheet_range}!A${change.rowIndex}`,
              values: [row],
            });
            stats.toSheets.updated++;
          }
          
          await this.logChange(config.id, config.mysql_table_name, change, 'mysql', batchId);
        } catch (error) {
          logger.error('Failed to apply change to Sheets:', error);
          stats.toSheets.failed++;
        }
      }

      if (batchUpdates.length > 0) {
        await sheetsClient.batchUpdate(config.sheet_id, batchUpdates);
      }
    }

    // Handle conflicts
    for (const conflict of reconciled.conflicts) {
      await this.recordConflict(config.id, conflict);
    }

    return stats;
  }

  async insertToMySQL(tableName, data, config) {
    const columns = Object.keys(config.columnMapping);
    const syncId = uuidv4();
    
    const values = {
      ...columns.reduce((acc, col) => {
        acc[col] = data[col];
        return acc;
      }, {}),
      _sync_id: syncId,
      _version: 1,
    };

    const cols = Object.keys(values);
    const placeholders = cols.map(() => '?').join(', ');
    const sql = `INSERT INTO \`${tableName}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES (${placeholders})`;
    
    await db.query(sql, Object.values(values));
  }

  async updateMySQL(tableName, data, config) {
    const columns = Object.keys(config.columnMapping);
    const primaryKey = this.getPrimaryKey(config);
    
    const setClauses = columns
      .filter(col => col !== primaryKey)
      .map(col => `\`${col}\` = ?`);
    
    setClauses.push('`_version` = `_version` + 1');
    
    const sql = `UPDATE \`${tableName}\` SET ${setClauses.join(', ')} WHERE \`${primaryKey}\` = ?`;
    
    const values = columns
      .filter(col => col !== primaryKey)
      .map(col => data[col]);
    values.push(data[primaryKey]);
    
    await db.query(sql, values);
  }

  mapToSheetRow(data, config) {
    const row = [];
    const sortedMapping = Object.entries(config.columnMapping).sort((a, b) => 
      a[1].localeCompare(b[1])
    );
    
    for (const [mysqlCol] of sortedMapping) {
      row.push(data[mysqlCol] !== null && data[mysqlCol] !== undefined ? data[mysqlCol] : '');
    }
    
    return row;
  }

  async getNextRow(config) {
    const values = await sheetsClient.getSheetValues(config.sheet_id, `${config.sheet_range}!A:A`);
    return values.length + 1;
  }

  async logChange(syncConfigId, tableName, change, source, batchId) {
    await db.query(
      `INSERT INTO change_log 
      (sync_config_id, table_name, record_id, operation, old_data, new_data, source, 
       vector_clock, sync_status) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'synced')`,
      [
        syncConfigId,
        tableName,
        change.data[this.getPrimaryKey({ columnMapping: {} })] || uuidv4(),
        change.operation,
        JSON.stringify(change.oldData || {}),
        JSON.stringify(change.data),
        source,
        JSON.stringify({ batchId }),
      ]
    );
  }

  async recordConflict(syncConfigId, conflict) {
    await db.query(
      `INSERT INTO sync_conflicts 
      (sync_config_id, record_id, mysql_data, sheets_data, mysql_timestamp, sheets_timestamp, 
       resolution_strategy) 
      VALUES (?, ?, ?, ?, FROM_UNIXTIME(?/1000.0), FROM_UNIXTIME(?/1000.0), 'manual')`,
      [
        syncConfigId,
        conflict.recordId,
        JSON.stringify(conflict.mysqlData),
        JSON.stringify(conflict.sheetsData),
        conflict.mysqlTimestamp,
        conflict.sheetsTimestamp,
      ]
    );
  }

  async recordSyncStats(syncConfigId, batchId, stats, startTime) {
    const duration = Date.now() - startTime;
    
    // Record MySQL direction stats
    await db.query(
      `INSERT INTO sync_statistics 
      (sync_config_id, sync_batch_id, direction, records_processed, records_succeeded, 
       records_failed, conflicts_detected, duration_ms, completed_at) 
      VALUES (?, ?, 'sheet_to_mysql', ?, ?, ?, ?, ?, NOW())`,
      [
        syncConfigId,
        batchId,
        stats.toMySQL.inserted + stats.toMySQL.updated,
        stats.toMySQL.inserted + stats.toMySQL.updated,
        stats.toMySQL.failed,
        stats.conflicts,
        duration,
      ]
    );

    // Record Sheets direction stats
    await db.query(
      `INSERT INTO sync_statistics 
      (sync_config_id, sync_batch_id, direction, records_processed, records_succeeded, 
       records_failed, conflicts_detected, duration_ms, completed_at) 
      VALUES (?, ?, 'mysql_to_sheet', ?, ?, ?, ?, ?, NOW())`,
      [
        syncConfigId,
        batchId,
        stats.toSheets.inserted + stats.toSheets.updated,
        stats.toSheets.inserted + stats.toSheets.updated,
        stats.toSheets.failed,
        stats.conflicts,
        duration,
      ]
    );
  }

  // Incremental sync based on change log
  async incrementalSync(syncId) {
    const config = await this.getSyncConfig(syncId);
    if (!config) throw new Error('Sync config not found');

    const lastSynced = config.last_synced_at || new Date(0);
    const batchId = uuidv4();

    // Get changes since last sync from change log
    const changes = await db.query(
      `SELECT * FROM change_log 
       WHERE sync_config_id = ? 
       AND timestamp > ? 
       AND sync_status = 'pending'
       ORDER BY timestamp ASC`,
      [syncId, lastSynced]
    );

    if (changes.length === 0) {
      logger.info('No changes to sync');
      return { changes: 0 };
    }

    // Group changes by source
    const mysqlChanges = changes.filter(c => c.source === 'mysql');
    const sheetsChanges = changes.filter(c => c.source === 'sheets');

    // Apply changes
    await this.applyIncrementalChanges(mysqlChanges, sheetsChanges, config, batchId);

    // Update sync timestamp
    await db.query(
      `UPDATE sync_configs SET last_synced_at = NOW() WHERE id = ?`,
      [syncId]
    );

    return { changes: changes.length };
  }

  async applyIncrementalChanges(mysqlChanges, sheetsChanges, config, batchId) {
    // Apply MySQL changes to Sheets
    for (const change of mysqlChanges) {
      try {
        const data = JSON.parse(change.new_data);
        // Apply to sheets
        await this.applySingleChangeToSheets(change.operation, data, config);
        
        // Mark as synced
        await db.query(
          `UPDATE change_log SET sync_status = 'synced', synced_at = NOW() WHERE id = ?`,
          [change.id]
        );
      } catch (error) {
        logger.error('Failed to apply MySQL change to Sheets:', error);
        await db.query(
          `UPDATE change_log 
           SET sync_status = 'failed', error_message = ?, retry_count = retry_count + 1 
           WHERE id = ?`,
          [error.message, change.id]
        );
      }
    }

    // Apply Sheets changes to MySQL
    for (const change of sheetsChanges) {
      try {
        const data = JSON.parse(change.new_data);
        await this.applySingleChangeToMySQL(change.operation, data, config);
        
        await db.query(
          `UPDATE change_log SET sync_status = 'synced', synced_at = NOW() WHERE id = ?`,
          [change.id]
        );
      } catch (error) {
        logger.error('Failed to apply Sheets change to MySQL:', error);
        await db.query(
          `UPDATE change_log 
           SET sync_status = 'failed', error_message = ?, retry_count = retry_count + 1 
           WHERE id = ?`,
          [error.message, change.id]
        );
      }
    }
  }

  async applySingleChangeToSheets(operation, data, config) {
    // Implementation for applying single change to sheets
    if (operation === 'INSERT' || operation === 'UPDATE') {
      const row = this.mapToSheetRow(data, config);
      // Find or append row
      // This is simplified - full implementation would need row tracking
      await sheetsClient.appendValues(config.sheet_id, config.sheet_range, [row]);
    }
  }

  async applySingleChangeToMySQL(operation, data, config) {
    if (operation === 'INSERT') {
      await this.insertToMySQL(config.mysql_table_name, data, config);
    } else if (operation === 'UPDATE') {
      await this.updateMySQL(config.mysql_table_name, data, config);
    } else if (operation === 'DELETE') {
      const primaryKey = this.getPrimaryKey(config);
      await db.query(
        `DELETE FROM \`${config.mysql_table_name}\` WHERE \`${primaryKey}\` = ?`,
        [data[primaryKey]]
      );
    }
  }
}

export const syncEngine = new SyncEngine();
