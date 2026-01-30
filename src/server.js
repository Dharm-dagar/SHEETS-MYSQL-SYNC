import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { RateLimiterMemory } from 'rate-limiter-flexible';

import { logger } from './logger.js';
import { db } from './db.js';
import { sheetsClient } from './sheetsClient.js';
import { wsServer } from './wsServer.js';
import { queueManager } from './queueManager.js';
import { changeTracker } from './changeTracker.js';
import routes from './routes.js';

// ES modules dirname equivalent
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Rate limiter
const rateLimiter = new RateLimiterMemory({
  points: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  duration: parseInt(process.env.RATE_LIMIT_WINDOW_MS) / 1000 || 60,
});

const rateLimiterMiddleware = async (req, res, next) => {
  try {
    await rateLimiter.consume(req.ip);
    next();
  } catch (rejRes) {
    res.status(429).json({
      error: 'Too Many Requests',
      retryAfter: rejRes.msBeforeNext / 1000,
    });
  }
};

// Middleware
app.use(helmet({
  contentSecurityPolicy: false, // Adjust based on your needs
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

// Apply rate limiting to API routes
app.use('/api', rateLimiterMiddleware);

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
      websocket: `ws://localhost:${process.env.WS_PORT || 3001}`,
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
    // Stop accepting new connections
    server.close(() => {
      logger.info('HTTP server closed');
    });

    // Close WebSocket server
    wsServer.close();

    // Stop change tracker
    changeTracker.stopPolling();

    // Close queue manager
    await queueManager.close();

    // Close database connections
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

    // Initialize queue manager
    await queueManager.initialize();
    logger.info('✓ Queue manager initialized');

    // Initialize WebSocket server
    wsServer.initialize();
    logger.info('✓ WebSocket server initialized');

    // Setup change tracker
    await changeTracker.setupEventScheduler();
    logger.info('✓ Change tracker initialized');

    logger.info('Application initialized successfully');
  } catch (error) {
    logger.error('Failed to initialize application:', error);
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
║   WebSocket Server: ws://localhost:${process.env.WS_PORT || 3001}                 ║
║                                                            ║
║   Environment: ${process.env.NODE_ENV || 'development'}                              ║
║                                                            ║
╚════════════════════════════════════════════════════════════╝
    `);
  });
}).catch(error => {
  logger.error('Failed to start server:', error);
  process.exit(1);
});

export default app;
