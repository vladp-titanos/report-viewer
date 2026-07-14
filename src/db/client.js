const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function reportsTableSql(db) {
  return (
    db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reports'",
      )
      .get()?.sql || ''
  );
}

function rebuildReportsTable(db) {
  db.exec(`
    CREATE TABLE reports_new (
      id INTEGER PRIMARY KEY,
      year TEXT NOT NULL,
      quarter TEXT NOT NULL,
      env_name TEXT NOT NULL,
      version_deployed TEXT NOT NULL,
      model TEXT NOT NULL,
      report_path TEXT NOT NULL,
      root_folder_id TEXT NOT NULL,
      has_index_html INTEGER NOT NULL DEFAULT 0,
      indexed_at TEXT NOT NULL,
      files_indexed_at TEXT,
      UNIQUE (year, quarter, report_path)
    );

    INSERT INTO reports_new (
      id, year, quarter, env_name, version_deployed, model, report_path,
      root_folder_id, has_index_html, indexed_at, files_indexed_at
    )
    SELECT
      id,
      year,
      quarter,
      env_name,
      version_deployed,
      model,
      COALESCE(NULLIF(report_path, ''), model),
      root_folder_id,
      CASE WHEN files_indexed_at IS NOT NULL THEN 1 ELSE 0 END,
      indexed_at,
      files_indexed_at
    FROM reports;

    DROP TABLE reports;
    ALTER TABLE reports_new RENAME TO reports;
  `);
}

function migrateDatabase(db) {
  const tableSql = reportsTableSql(db);
  if (!tableSql) return;

  const columns = db.prepare('PRAGMA table_info(reports)').all();
  const hasReportPath = columns.some((column) => column.name === 'report_path');
  const usesLegacyUniqueKey = tableSql.includes(
    'UNIQUE (year, quarter, env_name, version_deployed, model)',
  );

  if (!hasReportPath) {
    db.exec('ALTER TABLE reports ADD COLUMN report_path TEXT');
    db.exec(`
      UPDATE reports
      SET report_path = model
      WHERE report_path IS NULL OR report_path = ''
    `);
  }

  if (usesLegacyUniqueKey || !reportsTableSql(db).includes('report_path')) {
    rebuildReportsTable(db);
  }

  const columnsAfter = db.prepare('PRAGMA table_info(reports)').all();
  if (!columnsAfter.some((column) => column.name === 'has_index_html')) {
    db.exec(
      'ALTER TABLE reports ADD COLUMN has_index_html INTEGER NOT NULL DEFAULT 0',
    );
    db.exec(`
      UPDATE reports
      SET has_index_html = CASE WHEN files_indexed_at IS NOT NULL THEN 1 ELSE 0 END
    `);
  }
}

function createDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(
    fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'),
  );
  migrateDatabase(db);
  return db;
}

module.exports = { createDatabase, migrateDatabase, rebuildReportsTable };
