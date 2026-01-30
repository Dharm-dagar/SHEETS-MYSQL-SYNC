-- Main sync configuration table
CREATE TABLE IF NOT EXISTS sync_configs (
    id VARCHAR(36) PRIMARY KEY,
    sheet_id VARCHAR(255) NOT NULL,
    sheet_name VARCHAR(255) NOT NULL,
    sheet_range VARCHAR(100) DEFAULT 'Sheet1',
    mysql_table_name VARCHAR(255) NOT NULL,
    column_mapping JSON NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    sync_direction ENUM('bidirectional', 'sheet_to_mysql', 'mysql_to_sheet') DEFAULT 'bidirectional',
    last_synced_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    created_by VARCHAR(255),
    UNIQUE KEY unique_sync (sheet_id, mysql_table_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Change tracking table for all synced tables
CREATE TABLE IF NOT EXISTS change_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    sync_config_id VARCHAR(36) NOT NULL,
    table_name VARCHAR(255) NOT NULL,
    record_id VARCHAR(255) NOT NULL,
    operation ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
    old_data JSON,
    new_data JSON,
    source ENUM('mysql', 'sheets') NOT NULL,
    timestamp TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6),
    vector_clock JSON,
    sync_status ENUM('pending', 'synced', 'conflict', 'failed') DEFAULT 'pending',
    error_message TEXT,
    retry_count INT DEFAULT 0,
    synced_at TIMESTAMP(6) NULL,
    INDEX idx_sync_status (sync_status, timestamp),
    INDEX idx_table_record (table_name, record_id),
    INDEX idx_sync_config (sync_config_id),
    FOREIGN KEY (sync_config_id) REFERENCES sync_configs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Conflict resolution table
CREATE TABLE IF NOT EXISTS sync_conflicts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    sync_config_id VARCHAR(36) NOT NULL,
    record_id VARCHAR(255) NOT NULL,
    mysql_data JSON NOT NULL,
    sheets_data JSON NOT NULL,
    mysql_timestamp TIMESTAMP(6) NOT NULL,
    sheets_timestamp TIMESTAMP(6) NOT NULL,
    resolution_strategy VARCHAR(50),
    resolved BOOLEAN DEFAULT FALSE,
    resolved_at TIMESTAMP NULL,
    resolved_by VARCHAR(255),
    resolution_data JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_unresolved (resolved, created_at),
    FOREIGN KEY (sync_config_id) REFERENCES sync_configs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sync statistics for monitoring
CREATE TABLE IF NOT EXISTS sync_statistics (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    sync_config_id VARCHAR(36) NOT NULL,
    sync_batch_id VARCHAR(36) NOT NULL,
    direction ENUM('sheet_to_mysql', 'mysql_to_sheet') NOT NULL,
    records_processed INT DEFAULT 0,
    records_succeeded INT DEFAULT 0,
    records_failed INT DEFAULT 0,
    conflicts_detected INT DEFAULT 0,
    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP NULL,
    duration_ms INT,
    INDEX idx_sync_config (sync_config_id),
    INDEX idx_started_at (started_at),
    FOREIGN KEY (sync_config_id) REFERENCES sync_configs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- User/session management for Google OAuth
CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(36) PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    google_id VARCHAR(255) UNIQUE,
    access_token TEXT,
    refresh_token TEXT,
    token_expiry TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    last_login_at TIMESTAMP NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Example: Dynamic table metadata storage
CREATE TABLE IF NOT EXISTS table_schemas (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    sync_config_id VARCHAR(36) NOT NULL,
    table_name VARCHAR(255) NOT NULL,
    column_name VARCHAR(255) NOT NULL,
    column_type VARCHAR(100) NOT NULL,
    is_primary_key BOOLEAN DEFAULT FALSE,
    is_nullable BOOLEAN DEFAULT TRUE,
    default_value TEXT,
    column_order INT,
    sheets_column_index INT,
    sheets_column_letter VARCHAR(10),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY unique_column (sync_config_id, table_name, column_name),
    FOREIGN KEY (sync_config_id) REFERENCES sync_configs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Webhook subscriptions for Google Sheets
CREATE TABLE IF NOT EXISTS sheet_webhooks (
    id VARCHAR(36) PRIMARY KEY,
    sync_config_id VARCHAR(36) NOT NULL,
    sheet_id VARCHAR(255) NOT NULL,
    channel_id VARCHAR(255) NOT NULL,
    resource_id VARCHAR(255) NOT NULL,
    expiration TIMESTAMP NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (sync_config_id) REFERENCES sync_configs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
