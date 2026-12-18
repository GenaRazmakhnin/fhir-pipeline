CREATE TABLE IF NOT EXISTS workflows (
 project TEXT NOT NULL REFERENCES projects(id), revision INTEGER NOT NULL,
 created TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 graph TEXT NOT NULL, settings TEXT NOT NULL, frozen INTEGER NOT NULL,
 PRIMARY KEY(project,revision)
);
PRAGMA user_version=2;
