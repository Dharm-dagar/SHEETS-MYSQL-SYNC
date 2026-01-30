import mysql from 'mysql2/promise';
import { logger } from './logger.js';

class DatabasePool {
  constructor() {
    this.pool = null;
    this.isConnected = false;
  }

  async initialize() {
    try {
      this.pool = mysql.createPool({
        host: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT || 3306,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        multipleStatements: false,
        dateStrings: false,
        timezone: '+00:00',
        supportBigNumbers: true,
        bigNumberStrings: false,
      });

      // Test connection
      const connection = await this.pool.getConnection();
      await connection.ping();
      connection.release();
      
      this.isConnected = true;
      logger.info('Database pool initialized successfully');
      
      return this.pool;
    } catch (error) {
      logger.error('Failed to initialize database pool:', error);
      throw error;
    }
  }

  async query(sql, params = []) {
    if (!this.pool) {
      throw new Error('Database pool not initialized');
    }
    
    try {
      const [rows] = await this.pool.execute(sql, params);
      return rows;
    } catch (error) {
      logger.error('Database query error:', { sql, error: error.message });
      throw error;
    }
  }

  async transaction(callback) {
    const connection = await this.pool.getConnection();
    
    try {
      await connection.beginTransaction();
      const result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      logger.error('Transaction rolled back:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  async getConnection() {
    return await this.pool.getConnection();
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.isConnected = false;
      logger.info('Database pool closed');
    }
  }

  // Execute raw query (for migrations and setup)
  async executeRaw(sql) {
    const connection = await this.pool.getConnection();
    try {
      const [result] = await connection.query(sql);
      return result;
    } finally {
      connection.release();
    }
  }

  // Batch insert with retry logic
  async batchInsert(tableName, rows, retryCount = 3) {
    if (!rows || rows.length === 0) return;

    const columns = Object.keys(rows[0]);
    const placeholders = rows.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ');
    const values = rows.flatMap(row => columns.map(col => row[col]));
    
    const sql = `INSERT INTO ${tableName} (${columns.join(', ')}) VALUES ${placeholders}`;
    
    for (let attempt = 1; attempt <= retryCount; attempt++) {
      try {
        return await this.query(sql, values);
      } catch (error) {
        if (attempt === retryCount) throw error;
        logger.warn(`Batch insert attempt ${attempt} failed, retrying...`, error.message);
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
      }
    }
  }

  // Dynamic table operations
  async getTableSchema(tableName) {
    const sql = `
      SELECT 
        COLUMN_NAME as columnName,
        DATA_TYPE as dataType,
        IS_NULLABLE as isNullable,
        COLUMN_KEY as columnKey,
        COLUMN_DEFAULT as defaultValue,
        ORDINAL_POSITION as position
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION
    `;
    return await this.query(sql, [process.env.DB_NAME, tableName]);
  }

  async tableExists(tableName) {
    const sql = `
      SELECT COUNT(*) as count
      FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
    `;
    const result = await this.query(sql, [process.env.DB_NAME, tableName]);
    return result[0].count > 0;
  }

  async createTableFromSchema(tableName, columns) {
    const columnDefs = columns.map(col => {
      let def = `\`${col.name}\` ${this.mapDataType(col.type)}`;
      if (col.isPrimaryKey) def += ' PRIMARY KEY';
      if (!col.isNullable && !col.isPrimaryKey) def += ' NOT NULL';
      if (col.defaultValue !== undefined) def += ` DEFAULT ${col.defaultValue}`;
      return def;
    });

    // Add metadata columns
    columnDefs.push('`_sync_id` VARCHAR(36) UNIQUE');
    columnDefs.push('`_synced_at` TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)');
    columnDefs.push('`_version` BIGINT DEFAULT 1');

    const sql = `
      CREATE TABLE IF NOT EXISTS \`${tableName}\` (
        ${columnDefs.join(',\n        ')},
        INDEX idx_sync_id (_sync_id),
        INDEX idx_synced_at (_synced_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `;

    await this.executeRaw(sql);
    logger.info(`Table ${tableName} created successfully`);
  }

  mapDataType(type) {
    const typeMap = {
      'string': 'VARCHAR(255)',
      'text': 'TEXT',
      'number': 'DOUBLE',
      'integer': 'BIGINT',
      'boolean': 'BOOLEAN',
      'date': 'DATE',
      'datetime': 'DATETIME',
      'timestamp': 'TIMESTAMP',
      'json': 'JSON'
    };
    return typeMap[type.toLowerCase()] || 'VARCHAR(255)';
  }

  // Optimized bulk upsert for sync operations
  async bulkUpsert(tableName, rows, primaryKey = 'id') {
    if (!rows || rows.length === 0) return;

    const columns = Object.keys(rows[0]);
    const updateColumns = columns.filter(col => col !== primaryKey);
    
    const placeholders = rows.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ');
    const values = rows.flatMap(row => columns.map(col => row[col]));
    
    const updateClause = updateColumns.map(col => `\`${col}\` = VALUES(\`${col}\`)`).join(', ');
    
    const sql = `
      INSERT INTO \`${tableName}\` (${columns.map(c => `\`${c}\``).join(', ')})
      VALUES ${placeholders}
      ON DUPLICATE KEY UPDATE ${updateClause}
    `;
    
    return await this.query(sql, values);
  }
}

export const db = new DatabasePool();
