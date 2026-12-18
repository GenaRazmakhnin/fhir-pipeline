CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, root_hash TEXT NOT NULL,
 created TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(name,folder,root_hash)
);
CREATE TABLE IF NOT EXISTS assessments (
 id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL REFERENCES projects(id),
 started TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')), ended TEXT,
 status TEXT NOT NULL CHECK(status IN ('queued','running','complete','failed','interrupted','cancelled')),
 total INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, summary TEXT,
 report TEXT, message TEXT, origin TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_runs ON assessments(project,id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON assessments(project) WHERE status IN ('running','queued');
PRAGMA user_version=1;
