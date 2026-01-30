import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

import { logger } from './logger.js';
import { db } from './db.js';
import { sheetsClient } from './sheetsClient.js';
import routes from './routes.js';

// ES modules dirname equivalent
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(helmet({
  contentSecurityPolicy: false,
}));

app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  credentials: true,
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Logging middleware
app.use((req, res, next) => {
  logger.info({
    method: req.method,
    url: req.url,
    ip: req.ip,
  });
  next();
});

// Serve static files (frontend)
app.use(express.static(path.join(__dirname, '../public')));

// API routes
app.use('/api', routes);

// Health check at root
app.get('/', (req, res) => {
  res.json({
    service: 'Google Sheets ⇄ MySQL Sync',
    status: 'running',
    version: '1.0.0',
    endpoints: {
      api: '/api',
      health: '/api/health',
    },
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  logger.error('Unhandled error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Graceful shutdown
const gracefulShutdown = async (signal) => {
  logger.info(`${signal} received, shutting down gracefully...`);
  
  try {
    server.close(() => {
      logger.info('HTTP server closed');
    });

    await db.close();
    logger.info('Shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error('Error during shutdown:', error);
    process.exit(1);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Initialize application
async function initialize() {
  try {
    logger.info('Initializing application...');

    // Initialize database
    await db.initialize();
    logger.info('✓ Database connected');

    // Initialize Google Sheets client
    await sheetsClient.initialize({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: process.env.GOOGLE_REDIRECT_URI,
    });
    logger.info('✓ Google Sheets client initialized');

    logger.info('Application initialized successfully');
  } catch (error) {
    logger.error('Failed to initialize application:', error);
    logger.error('Full error:', error.stack);
    process.exit(1);
  }
}

// Start server
let server;
initialize().then(() => {
  server = app.listen(PORT, () => {
    logger.info(`
╔════════════════════════════════════════════════════════════╗
║                                                            ║
║   Google Sheets ⇄ MySQL Sync Server                       ║
║                                                            ║
║   HTTP Server:      http://localhost:${PORT}                  ║
║                                                            ║
║   Environment: ${process.env.NODE_ENV || 'development'}                              ║
║                                                            ║
║   NOTE: Running in SIMPLE MODE (no Redis/Queue)           ║
║         Syncs will run immediately, not queued            ║
║                                                            ║
╚════════════════════════════════════════════════════════════╝
    `);
  });
}).catch(error => {
  logger.error('Failed to start server:', error);
  process.exit(1);
});

export default app;
