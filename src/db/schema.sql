CREATE TABLE IF NOT EXISTS reports (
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

CREATE TABLE IF NOT EXISTS report_files (
  report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  file_id TEXT NOT NULL,
  mime_type TEXT,
  PRIMARY KEY (report_id, relative_path)
);

CREATE INDEX IF NOT EXISTS report_files_file_id_idx
  ON report_files(file_id);
