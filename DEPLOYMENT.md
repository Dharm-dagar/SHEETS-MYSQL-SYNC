# Production Deployment Guide

## Prerequisites

- Node.js 18+ installed
- MySQL 8.0+ running
- Redis 6.0+ running
- Domain with SSL certificate
- Google Cloud Project with OAuth configured

## Step 1: Server Setup

### 1.1 Install Dependencies

```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install Node.js
curl -fsSL https://deb.nodesource.com/setup_18.x | sudo -E bash -
sudo apt install -y nodejs

# Install MySQL
sudo apt install -y mysql-server
sudo mysql_secure_installation

# Install Redis
sudo apt install -y redis-server
sudo systemctl enable redis-server
sudo systemctl start redis-server

# Install PM2 (process manager)
sudo npm install -g pm2
```

### 1.2 Create Application User

```bash
sudo adduser syncapp
sudo usermod -aG sudo syncapp
su - syncapp
```

## Step 2: Application Setup

### 2.1 Clone Repository

```bash
cd /home/syncapp
git clone <your-repo-url> sheets-mysql-sync
cd sheets-mysql-sync
npm install --production
```

### 2.2 Configure Environment

```bash
cp .env.example .env
nano .env
```

**Production .env:**
```env
NODE_ENV=production
PORT=3000

# MySQL
DB_HOST=localhost
DB_PORT=3306
DB_USER=syncapp
DB_PASSWORD=<strong-password>
DB_NAME=sheets_sync_prod

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379

# Google OAuth
GOOGLE_CLIENT_ID=<your-client-id>
GOOGLE_CLIENT_SECRET=<your-client-secret>
GOOGLE_REDIRECT_URI=https://yourdomain.com/api/auth/google/callback

# Security
JWT_SECRET=<generate-strong-secret>

# CORS
CORS_ORIGIN=https://yourdomain.com

# Logging
LOG_LEVEL=info

# Rate Limiting
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX_REQUESTS=100
```

### 2.3 Database Setup

```bash
# Create database and user
mysql -u root -p

CREATE DATABASE sheets_sync_prod;
CREATE USER 'syncapp'@'localhost' IDENTIFIED BY '<strong-password>';
GRANT ALL PRIVILEGES ON sheets_sync_prod.* TO 'syncapp'@'localhost';
FLUSH PRIVILEGES;
EXIT;

# Import schema
mysql -u syncapp -p sheets_sync_prod < schema.sql

# Run setup script
node scripts/setup.js
```

## Step 3: Security Hardening

### 3.1 Firewall Configuration

```bash
# Allow SSH, HTTP, HTTPS
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

### 3.2 MySQL Security

```bash
# Edit MySQL config
sudo nano /etc/mysql/mysql.conf.d/mysqld.cnf
```

Add:
```ini
# Bind to localhost only
bind-address = 127.0.0.1

# Enable event scheduler
event_scheduler = ON

# Performance tuning
max_connections = 200
innodb_buffer_pool_size = 1G
```

```bash
sudo systemctl restart mysql
```

### 3.3 Redis Security

```bash
sudo nano /etc/redis/redis.conf
```

Add:
```conf
# Bind to localhost
bind 127.0.0.1

# Require password
requirepass <strong-redis-password>

# Disable dangerous commands
rename-command FLUSHDB ""
rename-command FLUSHALL ""
rename-command CONFIG ""
```

```bash
sudo systemctl restart redis-server
```

Update .env:
```env
REDIS_PASSWORD=<strong-redis-password>
```

## Step 4: Nginx Reverse Proxy

### 4.1 Install Nginx

```bash
sudo apt install -y nginx
```

### 4.2 Configure Nginx

```bash
sudo nano /etc/nginx/sites-available/sheets-sync
```

```nginx
# HTTP → HTTPS redirect
server {
    listen 80;
    listen [::]:80;
    server_name yourdomain.com www.yourdomain.com;
    
    return 301 https://$server_name$request_uri;
}

# HTTPS server
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name yourdomain.com www.yourdomain.com;

    # SSL certificates (use Let's Encrypt)
    ssl_certificate /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    ssl_prefer_server_ciphers on;

    # Security headers
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # Proxy to Node.js app
    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        
        # Timeouts
        proxy_connect_timeout 60s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }

    # WebSocket proxy
    location /ws {
        proxy_pass http://localhost:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "Upgrade";
        proxy_set_header Host $host;
    }

    # File upload size
    client_max_body_size 10M;

    # Logging
    access_log /var/log/nginx/sheets-sync-access.log;
    error_log /var/log/nginx/sheets-sync-error.log;
}
```

### 4.3 Enable Site

```bash
sudo ln -s /etc/nginx/sites-available/sheets-sync /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl restart nginx
```

### 4.4 SSL Certificate (Let's Encrypt)

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com -d www.yourdomain.com
```

## Step 5: PM2 Process Management

### 5.1 PM2 Configuration

Create `ecosystem.config.js`:

```javascript
module.exports = {
  apps: [{
    name: 'sheets-sync',
    script: 'src/server.js',
    instances: 2,
    exec_mode: 'cluster',
    env: {
      NODE_ENV: 'production',
    },
    error_file: 'logs/error.log',
    out_file: 'logs/out.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    merge_logs: true,
    max_memory_restart: '1G',
    restart_delay: 4000,
  }]
};
```

### 5.2 Start Application

```bash
# Start with PM2
pm2 start ecosystem.config.js

# Save PM2 configuration
pm2 save

# Setup PM2 startup script
pm2 startup systemd
# Follow the instructions output by the command

# Monitor
pm2 monit

# View logs
pm2 logs sheets-sync
```

## Step 6: Monitoring Setup

### 6.1 PM2 Monitoring (Optional)

```bash
# Register with PM2 Plus (free tier)
pm2 link <secret-key> <public-key>
```

### 6.2 Log Rotation

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
```

### 6.3 Health Monitoring Script

Create `scripts/health-check.sh`:

```bash
#!/bin/bash

HEALTH_URL="http://localhost:3000/api/health"
RESPONSE=$(curl -s $HEALTH_URL)

if [[ $RESPONSE == *"healthy"* ]]; then
    echo "✅ Service is healthy"
    exit 0
else
    echo "❌ Service is unhealthy"
    # Restart service
    pm2 restart sheets-sync
    exit 1
fi
```

Add to crontab:
```bash
*/5 * * * * /home/syncapp/sheets-mysql-sync/scripts/health-check.sh >> /home/syncapp/sheets-mysql-sync/logs/health-check.log 2>&1
```

## Step 7: Backup Strategy

### 7.1 Database Backup

Create `scripts/backup-db.sh`:

```bash
#!/bin/bash

BACKUP_DIR="/home/syncapp/backups"
DATE=$(date +%Y%m%d_%H%M%S)
FILENAME="sheets_sync_prod_$DATE.sql.gz"

mkdir -p $BACKUP_DIR

mysqldump -u syncapp -p<password> sheets_sync_prod | gzip > "$BACKUP_DIR/$FILENAME"

# Keep only last 7 days
find $BACKUP_DIR -name "*.sql.gz" -mtime +7 -delete

echo "Backup completed: $FILENAME"
```

Schedule daily:
```bash
0 2 * * * /home/syncapp/sheets-mysql-sync/scripts/backup-db.sh >> /home/syncapp/sheets-mysql-sync/logs/backup.log 2>&1
```

### 7.2 Redis Backup

Redis automatically saves to disk, but add to backup:
```bash
cp /var/lib/redis/dump.rdb /home/syncapp/backups/redis_$(date +%Y%m%d).rdb
```

## Step 8: Performance Optimization

### 8.1 MySQL Optimization

```sql
-- Add indexes for common queries
ALTER TABLE change_log ADD INDEX idx_compound (sync_config_id, sync_status, timestamp);
ALTER TABLE sync_configs ADD INDEX idx_active (is_active, last_synced_at);

-- Analyze tables
ANALYZE TABLE sync_configs, change_log, sync_conflicts, sync_statistics;
```

### 8.2 Node.js Optimization

In `ecosystem.config.js`:
```javascript
env: {
  NODE_ENV: 'production',
  NODE_OPTIONS: '--max-old-space-size=2048'
}
```

### 8.3 Redis Optimization

```conf
# In redis.conf
maxmemory 256mb
maxmemory-policy allkeys-lru
```

## Step 9: Monitoring & Alerts

### 9.1 Setup Email Alerts

Install sendmail:
```bash
sudo apt install -y sendmail
```

Create alert script `scripts/alert.sh`:
```bash
#!/bin/bash

EMAIL="admin@yourdomain.com"
SUBJECT="$1"
MESSAGE="$2"

echo "$MESSAGE" | mail -s "$SUBJECT" "$EMAIL"
```

### 9.2 Error Monitoring

Consider integrating:
- Sentry for error tracking
- New Relic for APM
- DataDog for infrastructure monitoring

## Step 10: Scaling Considerations

### 10.1 Horizontal Scaling

Use load balancer (Nginx):
```nginx
upstream sheets_sync_cluster {
    least_conn;
    server localhost:3000;
    server localhost:3001;
    server localhost:3002;
}
```

### 10.2 Database Replication

Setup MySQL master-slave replication for read scaling.

### 10.3 Redis Cluster

For high availability, setup Redis Sentinel or Cluster.

## Maintenance Commands

```bash
# Check application status
pm2 status

# View logs
pm2 logs sheets-sync --lines 100

# Restart application
pm2 restart sheets-sync

# Reload (zero-downtime)
pm2 reload sheets-sync

# Stop application
pm2 stop sheets-sync

# Check system resources
htop

# Check disk space
df -h

# Check MySQL status
sudo systemctl status mysql

# Check Redis status
sudo systemctl status redis-server

# Check Nginx status
sudo systemctl status nginx

# View Nginx logs
sudo tail -f /var/log/nginx/sheets-sync-error.log
```

## Troubleshooting

### Application won't start
```bash
# Check logs
pm2 logs sheets-sync

# Check environment
cat .env

# Test connection
node -e "require('./src/db.js').db.initialize().then(() => console.log('DB OK')).catch(e => console.error(e))"
```

### High CPU usage
```bash
# Check PM2 metrics
pm2 monit

# Check for long-running queries
mysql -u root -p -e "SHOW PROCESSLIST;"

# Check Redis memory
redis-cli INFO memory
```

### Memory leaks
```bash
# Restart application
pm2 restart sheets-sync

# Enable memory monitoring
pm2 set pm2-metrics:memory true
```

## Security Checklist

- [ ] Firewall configured
- [ ] SSL/TLS enabled
- [ ] Strong passwords used
- [ ] Database access restricted
- [ ] Redis password set
- [ ] Environment variables secured
- [ ] Regular backups scheduled
- [ ] Log rotation enabled
- [ ] Security headers configured
- [ ] Rate limiting active
- [ ] Input validation enabled
- [ ] Error messages sanitized

## Production Checklist

- [ ] All services running
- [ ] SSL certificate valid
- [ ] Backups working
- [ ] Monitoring configured
- [ ] Logs rotating
- [ ] Health checks passing
- [ ] Performance optimized
- [ ] Documentation updated
- [ ] Team trained
- [ ] Disaster recovery plan ready

## Support & Maintenance

Regular maintenance tasks:
1. Weekly: Review logs, check backups
2. Monthly: Update dependencies, review performance
3. Quarterly: Security audit, capacity planning
4. Yearly: Infrastructure review, disaster recovery drill

---

For questions or issues, contact the development team.
