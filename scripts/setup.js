import { db } from '../src/db.js';
import { logger } from '../src/logger.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

async function setup() {
  console.log('🚀 Starting setup...\n');

  try {
    // 1. Initialize database connection
    console.log('📦 Connecting to database...');
    await db.initialize();
    console.log('✅ Database connected\n');

    // 2. Load and execute schema
    console.log('📋 Creating database schema...');
    const schemaPath = path.join(__dirname, '../schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8');
    
    // Split by semicolons and execute each statement
    const statements = schema
      .split(';')
      .map(s => s.trim())
      .filter(s => s.length > 0);

    for (const statement of statements) {
      try {
        await db.executeRaw(statement);
      } catch (error) {
        // Ignore "already exists" errors
        if (!error.message.includes('already exists')) {
          throw error;
        }
      }
    }
    console.log('✅ Database schema created\n');

    // 3. Verify tables
    console.log('🔍 Verifying tables...');
    const tables = await db.query(`
      SELECT TABLE_NAME 
      FROM INFORMATION_SCHEMA.TABLES 
      WHERE TABLE_SCHEMA = ?
    `, [process.env.DB_NAME]);

    const requiredTables = [
      'sync_configs',
      'change_log',
      'sync_conflicts',
      'sync_statistics',
      'users',
      'table_schemas',
      'sheet_webhooks'
    ];

    const existingTables = tables.map(t => t.TABLE_NAME);
    const missingTables = requiredTables.filter(t => !existingTables.includes(t));

    if (missingTables.length > 0) {
      console.log('❌ Missing tables:', missingTables.join(', '));
      process.exit(1);
    }

    console.log('✅ All required tables present\n');

    // 4. Create sample sync config (optional)
    console.log('📝 Setup complete!\n');
    
    console.log('Next steps:');
    console.log('1. Update .env with your Google OAuth credentials');
    console.log('2. Start Redis: redis-server');
    console.log('3. Run the application: npm start');
    console.log('4. Open http://localhost:3000 in your browser');
    console.log('5. Authenticate with Google');
    console.log('6. Create your first sync!\n');

    // 5. Display configuration status
    console.log('Configuration Status:');
    console.log('✅ Database: ' + process.env.DB_NAME);
    console.log(process.env.GOOGLE_CLIENT_ID ? '✅' : '❌', 'Google Client ID:', process.env.GOOGLE_CLIENT_ID ? 'Set' : 'NOT SET');
    console.log(process.env.GOOGLE_CLIENT_SECRET ? '✅' : '❌', 'Google Client Secret:', process.env.GOOGLE_CLIENT_SECRET ? 'Set' : 'NOT SET');
    console.log(process.env.REDIS_HOST ? '✅' : '❌', 'Redis Host:', process.env.REDIS_HOST || 'NOT SET');

    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      console.log('\n⚠️  Warning: Google OAuth credentials not configured!');
      console.log('Follow these steps:');
      console.log('1. Go to https://console.cloud.google.com/');
      console.log('2. Create a project or select existing');
      console.log('3. Enable Google Sheets API and Drive API');
      console.log('4. Create OAuth 2.0 credentials');
      console.log('5. Add credentials to .env file\n');
    }

  } catch (error) {
    console.error('❌ Setup failed:', error.message);
    console.error(error);
    process.exit(1);
  } finally {
    await db.close();
    process.exit(0);
  }
}

setup();
