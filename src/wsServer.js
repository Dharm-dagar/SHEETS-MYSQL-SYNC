import { WebSocketServer } from 'ws';
import { logger } from './logger.js';
import { syncEngine } from './syncEngine.js';

class SyncWebSocketServer {
  constructor(port = 3001) {
    this.port = port;
    this.wss = null;
    this.clients = new Map(); // Map<syncId, Set<WebSocket>>
  }

  initialize() {
    this.wss = new WebSocketServer({ port: this.port });

    this.wss.on('connection', (ws, req) => {
      logger.info('New WebSocket connection established');

      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });

      ws.on('message', (message) => {
        try {
          const data = JSON.parse(message.toString());
          this.handleMessage(ws, data);
        } catch (error) {
          logger.error('Failed to parse WebSocket message:', error);
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid message format' }));
        }
      });

      ws.on('close', () => {
        this.handleDisconnect(ws);
        logger.info('WebSocket connection closed');
      });

      ws.on('error', (error) => {
        logger.error('WebSocket error:', error);
      });
    });

    // Heartbeat to detect broken connections
    const interval = setInterval(() => {
      this.wss.clients.forEach((ws) => {
        if (!ws.isAlive) {
          return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);

    this.wss.on('close', () => {
      clearInterval(interval);
    });

    // Listen to sync engine events
    this.setupSyncEngineListeners();

    logger.info(`WebSocket server listening on port ${this.port}`);
  }

  handleMessage(ws, data) {
    switch (data.type) {
      case 'subscribe':
        this.subscribe(ws, data.syncId);
        break;
      case 'unsubscribe':
        this.unsubscribe(ws, data.syncId);
        break;
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;
      default:
        logger.warn('Unknown message type:', data.type);
    }
  }

  subscribe(ws, syncId) {
    if (!this.clients.has(syncId)) {
      this.clients.set(syncId, new Set());
    }
    this.clients.get(syncId).add(ws);
    ws.syncId = syncId;

    ws.send(JSON.stringify({
      type: 'subscribed',
      syncId,
      message: `Subscribed to sync updates for ${syncId}`,
    }));

    logger.info(`Client subscribed to sync ${syncId}`);
  }

  unsubscribe(ws, syncId) {
    if (this.clients.has(syncId)) {
      this.clients.get(syncId).delete(ws);
      if (this.clients.get(syncId).size === 0) {
        this.clients.delete(syncId);
      }
    }
    
    ws.send(JSON.stringify({
      type: 'unsubscribed',
      syncId,
    }));

    logger.info(`Client unsubscribed from sync ${syncId}`);
  }

  handleDisconnect(ws) {
    if (ws.syncId && this.clients.has(ws.syncId)) {
      this.clients.get(ws.syncId).delete(ws);
      if (this.clients.get(ws.syncId).size === 0) {
        this.clients.delete(ws.syncId);
      }
    }
  }

  setupSyncEngineListeners() {
    syncEngine.on('sync:started', (data) => {
      this.broadcast(data.syncId, {
        type: 'sync:started',
        syncId: data.syncId,
        timestamp: new Date().toISOString(),
      });
    });

    syncEngine.on('sync:progress', (data) => {
      this.broadcast(data.syncId, {
        type: 'sync:progress',
        syncId: data.syncId,
        progress: data.progress,
        message: data.message,
        timestamp: new Date().toISOString(),
      });
    });

    syncEngine.on('sync:completed', (data) => {
      this.broadcast(data.syncId, {
        type: 'sync:completed',
        syncId: data.syncId,
        stats: data.stats,
        timestamp: new Date().toISOString(),
      });
    });

    syncEngine.on('sync:failed', (data) => {
      this.broadcast(data.syncId, {
        type: 'sync:failed',
        syncId: data.syncId,
        error: data.error,
        timestamp: new Date().toISOString(),
      });
    });

    syncEngine.on('conflict:detected', (data) => {
      this.broadcast(data.syncId, {
        type: 'conflict:detected',
        syncId: data.syncId,
        conflict: data.conflict,
        timestamp: new Date().toISOString(),
      });
    });

    syncEngine.on('change:mysql', (data) => {
      this.broadcast(data.syncId, {
        type: 'change:mysql',
        syncId: data.syncId,
        change: data.change,
        timestamp: new Date().toISOString(),
      });
    });

    syncEngine.on('change:sheets', (data) => {
      this.broadcast(data.syncId, {
        type: 'change:sheets',
        syncId: data.syncId,
        change: data.change,
        timestamp: new Date().toISOString(),
      });
    });
  }

  broadcast(syncId, message) {
    if (!this.clients.has(syncId)) return;

    const messageStr = JSON.stringify(message);
    const clients = this.clients.get(syncId);

    clients.forEach((client) => {
      if (client.readyState === 1) { // OPEN
        try {
          client.send(messageStr);
        } catch (error) {
          logger.error('Failed to send message to client:', error);
        }
      }
    });

    logger.debug(`Broadcasted to ${clients.size} clients for sync ${syncId}`, message.type);
  }

  broadcastToAll(message) {
    const messageStr = JSON.stringify(message);
    this.wss.clients.forEach((client) => {
      if (client.readyState === 1) {
        try {
          client.send(messageStr);
        } catch (error) {
          logger.error('Failed to send message to client:', error);
        }
      }
    });
  }

  close() {
    if (this.wss) {
      this.wss.close();
      logger.info('WebSocket server closed');
    }
  }
}

export const wsServer = new SyncWebSocketServer(process.env.WS_PORT || 3001);
