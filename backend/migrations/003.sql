CREATE TABLE IF NOT EXISTS executions(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project TEXT NOT NULL,
 revision INTEGER NOT NULL,
 snapshot INTEGER NOT NULL REFERENCES assessments(id),
 path TEXT NOT NULL, result TEXT NOT NULL,
 created TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 FOREIGN KEY(project,revision) REFERENCES workflows(project,revision)
);
PRAGMA user_version=3;
