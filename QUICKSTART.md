# Quick Start Guide

Get up and running with the Google Sheets ⇄ MySQL Sync system in under 10 minutes!

## Prerequisites

Make sure you have installed:
- ✅ Node.js 18+ ([Download](https://nodejs.org/))
- ✅ MySQL 8.0+ ([Download](https://dev.mysql.com/downloads/mysql/))
- ✅ Redis 6.0+ ([Download](https://redis.io/download/))
- ✅ Git

## Step 1: Clone & Install (2 min)

```bash
# Clone repository
git clone <your-repo-url>
cd sheets-mysql-sync

# Install dependencies
npm install

# This will take 1-2 minutes
```

## Step 2: Database Setup (2 min)

```bash
# Create database
mysql -u root -p
```

```sql
CREATE DATABASE sheets_sync;
EXIT;
```

```bash
# Import schema
mysql -u root -p sheets_sync < schema.sql

# Run setup script
npm run setup
```

## Step 3: Google OAuth Setup (3 min)

### 3.1 Create Google Cloud Project

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Click "Select a Project" → "New Project"
3. Name it "Sheets Sync" → Create

### 3.2 Enable APIs

1. Navigate to "APIs & Services" → "Library"
2. Search and enable:
   - ✅ Google Sheets API
   - ✅ Google Drive API

### 3.3 Create OAuth Credentials

1. Go to "APIs & Services" → "Credentials"
2. Click "Create Credentials" → "OAuth client ID"
3. If prompted, configure OAuth consent screen:
   - User Type: External
   - App name: Sheets Sync
   - User support email: your email
   - Developer contact: your email
   - Save
4. Create OAuth client ID:
   - Application type: Web application
   - Name: Sheets Sync Client
   - Authorized redirect URIs: `http://localhost:3000/api/auth/google/callback`
   - Create
5. **Copy** Client ID and Client Secret

## Step 4: Configure Environment (1 min)

```bash
# Copy example env file
cp .env.example .env

# Edit .env file
nano .env  # or use your favorite editor
```

**Update these values:**
```env
# MySQL
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=sheets_sync

# Google OAuth (paste from Step 3)
GOOGLE_CLIENT_ID=your_client_id_here
GOOGLE_CLIENT_SECRET=your_client_secret_here
GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback

# Generate a random JWT secret
JWT_SECRET=your_random_secret_here
```

**Quick JWT Secret Generator:**
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Step 5: Start Services (1 min)

Open **3 terminal windows**:

**Terminal 1 - Redis:**
```bash
redis-server
```

**Terminal 2 - Application:**
```bash
npm start
```

You should see:
```
╔════════════════════════════════════════════════════════════╗
║                                                            ║
║   Google Sheets ⇄ MySQL Sync Server                       ║
║                                                            ║
║   HTTP Server:      http://localhost:3000                 ║
║   WebSocket Server: ws://localhost:3001                   ║
║                                                            ║
╚════════════════════════════════════════════════════════════╝
```

**Terminal 3 - Keep for MySQL commands (optional)**

## Step 6: Open Dashboard (30 sec)

1. Open browser to **http://localhost:3000**
2. You should see the dashboard
3. Click "Connect Google Account"
4. Authorize the application
5. You'll be redirected back to the dashboard

🎉 **Setup Complete!**

## Step 7: Create Your First Sync (2 min)

### 7.1 Prepare Google Sheet

1. Create a new Google Sheet
2. Add headers in first row:
   ```
   A: id | B: name | C: email | D: status
   ```
3. Add some sample data:
   ```
   usr-1 | Alice  | alice@example.com | active
   usr-2 | Bob    | bob@example.com   | active
   ```
4. Copy Sheet ID from URL: `docs.google.com/spreadsheets/d/[SHEET_ID]/edit`

### 7.2 Setup Sync in Dashboard

Fill the form:

**Google Sheet ID:**
```
Paste your sheet ID here
```

**Sheet Name:**
```
Sheet1
```

**MySQL Table Name:**
```
users_test
```

**Column Mapping:**
```json
{
  "id": "A",
  "name": "B",
  "email": "C",
  "status": "D"
}
```

**Sync Direction:**
```
↔️ Bidirectional
```

Click **"Initialize Sync"**

## Step 8: Test It! (1 min)

### Test 1: Sheets → MySQL
1. Edit a cell in your Google Sheet (change Alice to Alicia)
2. Watch the dashboard - you'll see the change logged in real-time!
3. Verify in MySQL:
   ```bash
   mysql -u root -p sheets_sync -e "SELECT * FROM users_test;"
   ```

### Test 2: MySQL → Sheets
1. Insert a new record:
   ```sql
   mysql -u root -p sheets_sync
   INSERT INTO users_test (id, name, email, status) 
   VALUES ('usr-3', 'Charlie', 'charlie@example.com', 'active');
   ```
2. Check your Google Sheet - Charlie should appear!

### Test 3: View Logs
- Check the "Real-time Activity Log" in the dashboard
- You should see all sync events

## Common Issues & Solutions

### Port already in use
```bash
# Kill process on port 3000
lsof -ti:3000 | xargs kill -9

# Kill process on port 3001
lsof -ti:3001 | xargs kill -9
```

### MySQL connection error
```bash
# Check MySQL is running
mysql -u root -p

# Check credentials in .env
cat .env | grep DB_
```

### Redis connection error
```bash
# Check Redis is running
redis-cli ping
# Should return: PONG
```

### Google OAuth error
- Verify redirect URI is exactly: `http://localhost:3000/api/auth/google/callback`
- Check credentials are correct in .env
- Make sure APIs are enabled

### Can't access dashboard
- Check server is running: `curl http://localhost:3000`
- Check no firewall blocking
- Try different browser

## Next Steps

Now that you're running, try:

1. **Multiple syncs**: Create syncs for different sheets
2. **Conflict testing**: Edit same cell in both places
3. **Bulk operations**: Insert many rows and watch them sync
4. **Pause/Resume**: Test the pause/resume functionality
5. **Manual sync**: Trigger manual full sync

## Learning Resources

- 📖 **README.md** - Complete documentation
- 🔍 **EDGE_CASES.md** - All edge cases handled
- 🎬 **DEMO_GUIDE.md** - Video recording guide
- 🚀 **DEPLOYMENT.md** - Production deployment

## Development Mode

For development with auto-reload:
```bash
npm run dev
```

## Stopping Services

**Stop Application:**
```
Ctrl+C in the terminal running npm start
```

**Stop Redis:**
```
Ctrl+C in the terminal running redis-server
```

**Or stop all:**
```bash
pkill -f node
pkill -f redis-server
```

## Useful Commands

```bash
# Check application health
curl http://localhost:3000/api/health

# View all syncs
curl http://localhost:3000/api/sync

# View logs
tail -f logs/*.log

# Check database
mysql -u root -p sheets_sync

# Check Redis
redis-cli
> KEYS *
> EXIT
```

## Getting Help

If you encounter issues:

1. Check the terminal logs for errors
2. Review the dashboard activity log
3. Check MySQL and Redis are running
4. Verify .env configuration
5. Try restarting all services

## What You've Accomplished

✅ Set up complete sync infrastructure  
✅ Connected Google Sheets API  
✅ Configured MySQL database  
✅ Enabled real-time bidirectional sync  
✅ Created your first sync configuration  
✅ Tested live synchronization  

**Total Time: ~10 minutes**

---

## Ready for Production?

See **DEPLOYMENT.md** for production deployment guide.

## Questions?

- Check **README.md** for detailed documentation
- Review **EDGE_CASES.md** for handled scenarios
- Watch **DEMO_GUIDE.md** for video walkthrough

Happy syncing! 🚀
