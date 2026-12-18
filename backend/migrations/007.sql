ALTER TABLE executions ADD COLUMN output_hash TEXT;
CREATE TABLE sandbox_deliveries (
 trace TEXT PRIMARY KEY REFERENCES broadcasts(id),
 execution INTEGER NOT NULL REFERENCES executions(id),
 resource_path TEXT,
 created TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
PRAGMA user_version=7;
