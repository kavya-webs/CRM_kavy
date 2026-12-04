import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";

let pool: Pool | undefined;
let schemaPromise: Promise<void> | undefined;

function createPool(): Pool {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;

  if (connectionString) {
    const parsed = new URL(connectionString);
    if (parsed.hostname === "localhost") parsed.hostname = "127.0.0.1";
    pool = mysql.createPool({
      host: parsed.hostname,
      port: Number(parsed.port || "3306"),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: decodeURIComponent(parsed.pathname.replace(/^\//, "")),
      waitForConnections: true,
      connectionLimit: 6,
      maxIdle: 3,
      idleTimeout: 60_000,
      queueLimit: 0,
      charset: "utf8mb4",
      timezone: "Z",
      dateStrings: true,
    });
    return pool;
  }

  const { DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD } = process.env;
  if (!DB_HOST || !DB_NAME || !DB_USER || !DB_PASSWORD) {
    throw new Error("Database is not configured. Set Hostinger MySQL variables or DATABASE_URL.");
  }

  pool = mysql.createPool({
    host: DB_HOST === "localhost" ? "127.0.0.1" : DB_HOST,
    port: Number(DB_PORT || "3306"),
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
    waitForConnections: true,
    connectionLimit: 6,
    maxIdle: 3,
    idleTimeout: 60_000,
    queueLimit: 0,
    charset: "utf8mb4",
    timezone: "Z",
    dateStrings: true,
  });
  return pool;
}

export function getDb(): Pool {
  return createPool();
}

export async function ensureSchema(): Promise<Pool> {
  const db = createPool();
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS leads (
        id CHAR(36) NOT NULL PRIMARY KEY,
        sheet_row_key VARCHAR(128) NOT NULL UNIQUE,
        meta_lead_id VARCHAR(64) NULL,
        sheet_row_number INT NULL,
        name VARCHAR(255) NOT NULL DEFAULT 'New Lead',
        email VARCHAR(320) NULL,
        phone VARCHAR(80) NULL,
        company_name VARCHAR(255) NULL,
        website VARCHAR(500) NULL,
        service_interest VARCHAR(255) NULL,
        budget VARCHAR(255) NULL,
        deal_value DECIMAL(12,2) NULL,
        need_summary TEXT NULL,
        stage VARCHAR(40) NOT NULL DEFAULT 'new',
        next_follow_up_at DATETIME NULL,
        submitted_at DATETIME NOT NULL,
        stage_updated_at DATETIME NOT NULL,
        ad_name VARCHAR(255) NULL,
        adset_name VARCHAR(255) NULL,
        campaign_name VARCHAR(255) NULL,
        form_name VARCHAR(255) NULL,
        custom_fields JSON NULL,
        sheet_sync_pending TINYINT(1) NOT NULL DEFAULT 0,
        sheet_synced_at DATETIME NULL,
        sheet_sync_error TEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_leads_stage (stage, stage_updated_at),
        INDEX idx_leads_submitted (submitted_at),
        INDEX idx_leads_meta_id (meta_lead_id),
        INDEX idx_leads_pending_sync (sheet_sync_pending)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await db.query(`CREATE TABLE IF NOT EXISTS lead_activities (
        id CHAR(36) NOT NULL PRIMARY KEY,
        lead_id CHAR(36) NOT NULL,
        activity_type VARCHAR(32) NOT NULL,
        from_stage VARCHAR(40) NULL,
        to_stage VARCHAR(40) NULL,
        body TEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_activities_lead_date (lead_id, created_at),
        CONSTRAINT fk_crm_activity_lead FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await db.query(`CREATE TABLE IF NOT EXISTS sheet_sync_state (
        sync_key VARCHAR(40) NOT NULL PRIMARY KEY,
        sheet_title VARCHAR(255) NULL,
        tab_name VARCHAR(255) NULL,
        has_lead_id_col TINYINT(1) NOT NULL DEFAULT 0,
        status_col_name VARCHAR(120) NULL,
        last_attempt_at DATETIME NULL,
        last_success_at DATETIME NULL,
        last_error TEXT NULL,
        rows_imported INT NOT NULL DEFAULT 0,
        rows_pushed INT NOT NULL DEFAULT 0
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    })().catch((error) => {
      schemaPromise = undefined;
      throw error;
    });
  }

  await schemaPromise;
  return db;
}

export type DbRow = RowDataPacket;
