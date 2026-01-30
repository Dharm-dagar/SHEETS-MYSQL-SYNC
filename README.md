# Google Sheets ⇄ MySQL Sync System

A production-ready, bidirectional real-time synchronization system between Google Sheets and MySQL databases with advanced conflict resolution, multiplayer support, and comprehensive change tracking.

## 🎯 Features

### Core Functionality
- ✅ **Bidirectional Sync**: Real-time 2-way data synchronization
- ✅ **Dynamic Schema**: Supports any table structure and data type
- ✅ **Change Tracking**: Complete audit trail with vector clocks
- ✅ **Conflict Resolution**: Automatic detection and resolution strategies
- ✅ **Real-time Updates**: WebSocket-based live notifications
- ✅ **Queue System**: Reliable job processing with retry logic
- ✅ **Batch Operations**: Optimized for large datasets

### Advanced Features
- ✅ **Multiplayer Optimization**: Grouped batch updates for concurrent users
- ✅ **MySQL Triggers**: Automatic change detection at database level
- ✅ **Google Sheets Webhooks**: Push notifications for sheet changes
- ✅ **Incremental Sync**: Efficient delta synchronization
- ✅ **Schema Evolution**: Dynamic table creation and updates
- ✅ **Rate Limiting**: Protection against API limits
- ✅ **Graceful Degradation**: Fallback polling when webhooks unavailable

### Production-Ready
- ✅ **Error Handling**: Comprehensive error recovery
- ✅ **Logging**: Structured logging with Pino
- ✅ **Monitoring**: Real-time dashboard with statistics
- ✅ **Security**: Rate limiting, input validation, sanitization
- ✅ **Scalability**: Queue-based architecture, connection pooling
- ✅ **Testing**: Health checks and test endpoints

## 🏗️ Architecture

```
┌─────────────────┐         ┌──────────────────┐         ┌─────────────────┐
│                 │         │                  │         │                 │
│  Google Sheets  │◄───────►│   Sync Engine    │◄───────►│  MySQL Database │
│                 │         │                  │         │                 │
└─────────────────┘         └──────────────────┘         └─────────────────┘
        │                            │                             │
        │ Webhooks                   │ WebSocket                   │ Triggers
        ▼                            ▼                             ▼
┌─────────────────┐         ┌──────────────────┐         ┌─────────────────┐
│                 │         │                  │         │                 │
│  Webhook Queue  │────────►│   Bull Queue     │◄────────│   Change Log    │
│                 │         │   (Redis)        │         │                 │
└─────────────────┘         └──────────────────┘         └─────────────────┘
                                     │
                                     ▼
                            ┌──────────────────┐
                            │                  │
                            │  WebSocket API   │
                            │  (Real-time UI)  │
                            │                  │
                            └──────────────────┘
```

### Components

1. **Sync Engine** (`src/syncEngine.js`)
   - Orchestrates bidirectional synchronization
   - Handles conflict detection and resolution
   - Manages vector clocks for versioning
   - Coordinates full and incremental syncs

2. **Database Layer** (`src/db.js`)
   - Connection pooling with retry logic
   - Transaction management
   - Dynamic schema operations
   - Bulk upsert optimizations

3. **Google Sheets Client** (`src/sheetsClient.js`)
   - Rate-limited API wrapper
   - Batch update optimizations
   - Multiplayer grouping algorithm
   - Retry logic with exponential backoff

4. **Change Tracker** (`src/changeTracker.js`)
   - MySQL triggers for automatic change detection
   - Polling fallback mechanism
   - Change log management

5. **Queue Manager** (`src/queueManager.js`)
   - Bull queue for job processing
   - Scheduled recurring syncs
   - Webhook processing
   - Job retry and failure handling

6. **WebSocket Server** (`src/wsServer.js`)
   - Real-time event broadcasting
   - Client subscription management
   - Heartbeat mechanism

## 🚀 Setup Instructions

### Prerequisites

- Node.js v18+
- MySQL 8.0+
- Redis 6.0+
- Google Cloud Project with Sheets API enabled

### 1. Database Setup

```bash
# Create database
mysql -u root -p
CREATE DATABASE sheets_sync;

# Import schema
mysql -u root -p sheets_sync < schema.sql
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Google Cloud Configuration

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select existing
3. Enable Google Sheets API and Google Drive API
4. Create OAuth 2.0 credentials:
   - Application type: Web application
   - Authorized redirect URIs: `http://localhost:3000/api/auth/google/callback`
5. Download credentials

### 4. Environment Configuration

```bash
cp .env.example .env
```

Edit `.env` with your configuration:

```env
# Server
PORT=3000
NODE_ENV=development

# MySQL
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_password
DB_NAME=sheets_sync

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379

# Google OAuth
GOOGLE_CLIENT_ID=your_client_id
GOOGLE_CLIENT_SECRET=your_client_secret
GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback

# JWT
JWT_SECRET=your_secure_random_secret
```

### 5. Start Services

```bash
# Start Redis
redis-server

# Start MySQL
# (Already running from setup)

# Start application
npm start

# Development mode with auto-reload
npm run dev
```

### 6. Access Dashboard

Open browser to `http://localhost:3000`

## 📖 Usage

### Step 1: Authenticate with Google

1. Click "Connect Google Account" in the dashboard
2. Authorize the application
3. You'll be redirected back to the dashboard

### Step 2: Setup Sync

1. Get your Google Sheet ID from the URL:
   ```
   https://docs.google.com/spreadsheets/d/[SHEET_ID]/edit
   ```

2. Define column mapping (MySQL column → Sheet column):
   ```json
   {
     "id": "A",
     "name": "B",
     "email": "C",
     "created_at": "D"
   }
   ```

3. Fill the form:
   - Sheet ID
   - Sheet Name (e.g., "Sheet1")
   - MySQL Table Name
   - Column Mapping
   - Sync Direction

4. Click "Initialize Sync"

### Step 3: Monitor Sync

- View real-time logs in the dashboard
- Check sync statistics
- Monitor conflicts
- Trigger manual syncs

## 🔧 API Endpoints

### Sync Management

```bash
# Initialize new sync
POST /api/sync/init
Content-Type: application/json
{
  "sheetId": "sheet_id_here",
  "sheetName": "Sheet1",
  "tableName": "users",
  "columnMapping": {"id": "A", "name": "B"},
  "syncDirection": "bidirectional"
}

# Get sync config
GET /api/sync/:syncId

# List all syncs
GET /api/sync

# Trigger manual sync
POST /api/sync/:syncId/trigger
Content-Type: application/json
{
  "type": "incremental" // or "full"
}

# Pause/resume sync
PATCH /api/sync/:syncId/status
Content-Type: application/json
{
  "isActive": false
}

# Delete sync
DELETE /api/sync/:syncId
```

### Monitoring

```bash
# Get sync statistics
GET /api/sync/:syncId/stats?limit=10

# Get change log
GET /api/sync/:syncId/changes?limit=50&source=mysql&status=pending

# Get conflicts
GET /api/sync/:syncId/conflicts?resolved=false

# Resolve conflict
POST /api/sync/:syncId/conflicts/:conflictId/resolve
Content-Type: application/json
{
  "resolution": "use_mysql", // or "use_sheets" or "custom"
  "resolutionData": {...}
}
```

### Health & Testing

```bash
# Health check
GET /api/health

# Test MySQL insert
POST /api/test/mysql/insert
Content-Type: application/json
{
  "tableName": "users",
  "data": {"id": "1", "name": "Test"}
}

# Fetch table data
GET /api/test/mysql/data?tableName=users
```

## 🎯 Key Features Explained

### 1. Conflict Resolution

The system uses **vector clocks** and **timestamps** to detect conflicts:

```javascript
// Conflict occurs when:
// 1. Both sources modified same record
// 2. Timestamps differ by < 1 second
// 3. Data values differ
```

**Resolution Strategies:**
- **Last Write Wins** (default): Most recent change wins
- **Manual Resolution**: User chooses which version to keep
- **Custom Merge**: User provides merged data

### 2. Multiplayer Optimization

For concurrent Google Sheets users, the system:

1. Groups nearby cell updates
2. Batches updates in single API call
3. Minimizes API quota usage
4. Reduces latency

```javascript
// Example: 100 individual updates → 5 batch updates
optimizedBatchWrite(spreadsheetId, updates);
```

### 3. Change Tracking

**MySQL Side:**
- Triggers capture INSERT/UPDATE/DELETE
- Changes logged to `change_log` table
- Vector clock incremented

**Sheets Side:**
- Webhooks notify of changes
- Polling fallback every 2 minutes
- Changes queued for processing

### 4. Incremental Sync

Only syncs changes since last sync:

```sql
SELECT * FROM change_log 
WHERE sync_config_id = ? 
AND timestamp > last_synced_at 
AND sync_status = 'pending'
```

### 5. Error Handling

- **Retry Logic**: 3 attempts with exponential backoff
- **Dead Letter Queue**: Failed jobs stored for analysis
- **Graceful Degradation**: Falls back to polling if webhooks fail
- **Circuit Breaker**: Prevents cascade failures

## 🔍 Edge Cases Handled

### Data Integrity
- ✅ Null value handling
- ✅ Empty cell vs deleted cell
- ✅ Data type mismatches
- ✅ Unicode and special characters
- ✅ Large text fields (>32KB)
- ✅ Date/time timezone handling

### Concurrency
- ✅ Multiple simultaneous edits
- ✅ Race conditions
- ✅ Transaction isolation
- ✅ Optimistic locking with versioning

### Network & API
- ✅ Rate limit handling (Google Sheets: 100 req/100s)
- ✅ Network timeouts and retries
- ✅ Partial failures in batch operations
- ✅ Webhook expiration and renewal
- ✅ OAuth token refresh

### Schema Changes
- ✅ New columns added to sheet
- ✅ Columns removed/renamed
- ✅ Data type changes
- ✅ Primary key changes

### Scale
- ✅ Large datasets (10,000+ rows)
- ✅ Wide tables (100+ columns)
- ✅ Multiple concurrent syncs
- ✅ High-frequency updates

### Edge Conditions
- ✅ Sheet deleted/made private
- ✅ MySQL table dropped
- ✅ Connection loss during sync
- ✅ Server restart mid-sync
- ✅ Clock skew between servers

## 📊 Performance Optimizations

1. **Connection Pooling**: Reuse database connections
2. **Batch Operations**: Group operations to reduce round trips
3. **Indexed Queries**: Optimize change log queries
4. **Lazy Loading**: Load data on demand
5. **Compression**: Compress large payloads
6. **Caching**: Cache frequently accessed configs

## 🔒 Security Considerations

1. **Input Validation**: Joi schema validation
2. **SQL Injection Prevention**: Parameterized queries
3. **Rate Limiting**: Prevent abuse
4. **OAuth 2.0**: Secure authentication
5. **HTTPS Only**: In production
6. **CORS Configuration**: Restrict origins
7. **Helmet.js**: Security headers

## 📝 Database Schema

### Key Tables

**sync_configs**: Stores sync configurations
**change_log**: Tracks all data changes
**sync_conflicts**: Records conflicts
**sync_statistics**: Performance metrics
**table_schemas**: Dynamic schema metadata

See `schema.sql` for complete schema.

## 🧪 Testing

```bash
# Run tests
npm test

# Manual testing via dashboard
1. Open http://localhost:3000
2. Setup a test sync
3. Make changes in Google Sheets
4. Make changes in MySQL
5. Verify bidirectional sync
6. Check conflict handling
```

## 🚀 Production Deployment

### Environment Variables

Update `.env` for production:
- Use strong JWT secrets
- Configure production database
- Set up Redis cluster
- Use HTTPS URLs

### Process Manager

```bash
# Using PM2
npm install -g pm2
pm2 start src/server.js --name sheets-sync
pm2 startup
pm2 save
```

### Monitoring

- Setup application monitoring (New Relic, DataDog)
- Configure log aggregation (ELK Stack)
- Set up alerts for failures
- Monitor queue depths

### Scaling

- **Horizontal Scaling**: Multiple server instances behind load balancer
- **Database**: Read replicas for queries
- **Redis**: Redis cluster for high availability
- **Queue Workers**: Separate worker processes

## 📚 Project Structure

```
sheets-mysql-sync/
├── src/
│   ├── server.js           # Main server
│   ├── db.js               # Database layer
│   ├── logger.js           # Logging
│   ├── routes.js           # API routes
│   ├── syncEngine.js       # Core sync logic
│   ├── sheetsClient.js     # Google Sheets client
│   ├── wsServer.js         # WebSocket server
│   ├── queueManager.js     # Bull queue manager
│   └── changeTracker.js    # MySQL change tracking
├── public/
│   └── index.html          # Dashboard UI
├── schema.sql              # Database schema
├── package.json            # Dependencies
├── .env.example            # Environment template
└── README.md              # This file
```

## 🤝 Contributing

This is a technical assessment project. For production use:
1. Add comprehensive unit tests
2. Implement integration tests
3. Add end-to-end tests
4. Enhance error messages
5. Add metrics and observability
6. Implement backup/restore

## 📄 License

MIT License

## 👤 Author

Built as a technical assessment for SuperJoin.ai

## 🙏 Acknowledgments

- Google Sheets API
- Bull Queue
- Pino Logger
- MySQL2
- Express.js
