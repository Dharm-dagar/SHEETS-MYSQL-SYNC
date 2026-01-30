import express from 'express';
import { syncEngine } from './syncEngine.js';
import { sheetsClient } from './sheetsClient.js';
import { db } from './db.js';
import { logger } from './logger.js';
import Joi from 'joi';

const router = express.Router();

// Validation schemas
const syncConfigSchema = Joi.object({
  sheetId: Joi.string().required(),
  sheetName: Joi.string().required(),
  sheetRange: Joi.string().default('Sheet1'),
  tableName: Joi.string().required(),
  columnMapping: Joi.object().required(),
  syncDirection: Joi.string().valid('bidirectional', 'sheet_to_mysql', 'mysql_to_sheet').default('bidirectional'),
});

// Middleware for request validation
const validate = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.body);
  if (error) {
    return res.status(400).json({
      error: 'Validation failed',
      details: error.details.map(d => d.message),
    });
  }
  req.validatedBody = value;
  next();
};

// Health check
router.get('/health', async (req, res) => {
  try {
    const dbConnected = db.isConnected;
    
    res.json({
      status: dbConnected ? 'healthy' : 'unhealthy',
      database: dbConnected ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
      mode: 'simple (no queue)',
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      error: error.message,
    });
  }
});

// Initialize new sync configuration
router.post('/sync/init', validate(syncConfigSchema), async (req, res) => {
  try {
    const config = {
      ...req.validatedBody,
      userId: req.user?.id || 'anonymous',
    };

    logger.info('Initializing sync with config:', config);
    const result = await syncEngine.initializeSync(config);
    
    res.status(201).json({
      success: true,
      syncId: result.syncId,
      message: 'Sync configuration initialized successfully',
    });
  } catch (error) {
    logger.error('Failed to initialize sync:', error);
    logger.error('Stack:', error.stack);
    res.status(500).json({
      error: 'Failed to initialize sync',
      message: error.message,
      details: process.env.NODE_ENV === 'development' ? error.stack : undefined,
    });
  }
});

// Get sync configuration
router.get('/sync/:syncId', async (req, res) => {
  try {
    const config = await syncEngine.getSyncConfig(req.params.syncId);
    
    if (!config) {
      return res.status(404).json({ error: 'Sync configuration not found' });
    }

    res.json({ config });
  } catch (error) {
    logger.error('Failed to get sync config:', error);
    res.status(500).json({ error: error.message });
  }
});

// List all sync configurations
router.get('/sync', async (req, res) => {
  try {
    const configs = await db.query(
      `SELECT 
        id, sheet_id, sheet_name, sheet_range, mysql_table_name, 
        sync_direction, is_active, last_synced_at, created_at
       FROM sync_configs 
       ORDER BY created_at DESC`
    );

    res.json({ configs });
  } catch (error) {
    logger.error('Failed to list sync configs:', error);
    res.status(500).json({ error: error.message });
  }
});

// Trigger manual sync (without queue)
router.post('/sync/:syncId/trigger', async (req, res) => {
  try {
    const { syncId } = req.params;
    const { type = 'incremental' } = req.body;

    logger.info(`Triggering ${type} sync for ${syncId}`);

    // Run sync directly without queue
    if (type === 'full') {
      // Run in background
      syncEngine.performFullSync(syncId).catch(err => {
        logger.error('Sync failed:', err);
      });
    } else {
      syncEngine.incrementalSync(syncId).catch(err => {
        logger.error('Sync failed:', err);
      });
    }

    res.json({
      success: true,
      message: `${type} sync started`,
    });
  } catch (error) {
    logger.error('Failed to trigger sync:', error);
    res.status(500).json({ error: error.message });
  }
});

// Pause/resume sync
router.patch('/sync/:syncId/status', async (req, res) => {
  try {
    const { syncId } = req.params;
    const { isActive } = req.body;

    await db.query(
      `UPDATE sync_configs SET is_active = ? WHERE id = ?`,
      [isActive, syncId]
    );

    res.json({
      success: true,
      message: `Sync ${isActive ? 'activated' : 'paused'}`,
    });
  } catch (error) {
    logger.error('Failed to update sync status:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete sync configuration
router.delete('/sync/:syncId', async (req, res) => {
  try {
    const { syncId } = req.params;
    await db.query(`DELETE FROM sync_configs WHERE id = ?`, [syncId]);

    res.json({
      success: true,
      message: 'Sync configuration deleted',
    });
  } catch (error) {
    logger.error('Failed to delete sync config:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get sync statistics
router.get('/sync/:syncId/stats', async (req, res) => {
  try {
    const { syncId } = req.params;
    const { limit = 10 } = req.query;

    const stats = await db.query(
      `SELECT * FROM sync_statistics 
       WHERE sync_config_id = ? 
       ORDER BY started_at DESC 
       LIMIT ?`,
      [syncId, parseInt(limit)]
    );

    const conflicts = await db.query(
      `SELECT COUNT(*) as count FROM sync_conflicts 
       WHERE sync_config_id = ? AND resolved = FALSE`,
      [syncId]
    );

    res.json({
      stats,
      unresolvedConflicts: conflicts[0]?.count || 0,
    });
  } catch (error) {
    logger.error('Failed to get sync stats:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get change log
router.get('/sync/:syncId/changes', async (req, res) => {
  try {
    const { syncId } = req.params;
    const { limit = 50, source, status } = req.query;

    let sql = `SELECT * FROM change_log WHERE sync_config_id = ?`;
    const params = [syncId];

    if (source) {
      sql += ` AND source = ?`;
      params.push(source);
    }

    if (status) {
      sql += ` AND sync_status = ?`;
      params.push(status);
    }

    sql += ` ORDER BY timestamp DESC LIMIT ?`;
    params.push(parseInt(limit));

    const changes = await db.query(sql, params);

    res.json({ changes });
  } catch (error) {
    logger.error('Failed to get change log:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get conflicts
router.get('/sync/:syncId/conflicts', async (req, res) => {
  try {
    const { syncId } = req.params;
    const { resolved = false } = req.query;

    const conflicts = await db.query(
      `SELECT * FROM sync_conflicts 
       WHERE sync_config_id = ? AND resolved = ? 
       ORDER BY created_at DESC`,
      [syncId, resolved === 'true']
    );

    res.json({ conflicts });
  } catch (error) {
    logger.error('Failed to get conflicts:', error);
    res.status(500).json({ error: error.message });
  }
});

// OAuth callback for Google
router.get('/auth/google/callback', async (req, res) => {
  try {
    const { code } = req.query;
    
    // Exchange code for tokens
    const oauth2Client = sheetsClient.oauth2Client;
    const { tokens } = await oauth2Client.getToken(code);
    
    // Store tokens
    sheetsClient.setCredentials(tokens);

    // Redirect to frontend
    res.redirect(`/?auth=success`);
  } catch (error) {
    logger.error('OAuth callback failed:', error);
    res.redirect(`/?auth=failed&error=${encodeURIComponent(error.message)}`);
  }
});

// Get OAuth URL
router.get('/auth/google/url', (req, res) => {
  try {
    const scopes = [
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive.file',
    ];

    const url = sheetsClient.oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: scopes,
      prompt: 'consent',
    });

    res.json({ url });
  } catch (error) {
    logger.error('Failed to generate auth URL:', error);
    res.status(500).json({ error: error.message });
  }
});

// Test endpoints
router.post('/test/mysql/insert', async (req, res) => {
  try {
    const { tableName, data } = req.body;
    
    const columns = Object.keys(data);
    const values = Object.values(data);
    const placeholders = columns.map(() => '?').join(', ');
    
    const sql = `INSERT INTO \`${tableName}\` (${columns.map(c => `\`${c}\``).join(', ')}) VALUES (${placeholders})`;
    await db.query(sql, values);

    res.json({ success: true, message: 'Record inserted' });
  } catch (error) {
    logger.error('Test insert failed:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/test/mysql/data', async (req, res) => {
  try {
    const { tableName } = req.query;
    const data = await db.query(`SELECT * FROM \`${tableName}\` LIMIT 100`);
    res.json({ data });
  } catch (error) {
    logger.error('Test data fetch failed:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
