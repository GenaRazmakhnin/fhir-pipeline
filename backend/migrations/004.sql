CREATE TABLE broadcasts (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 id TEXT NOT NULL UNIQUE,
 project TEXT NOT NULL,
 snapshot INTEGER NOT NULL REFERENCES assessments(id),
 revision INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('running','passed','review','failed','interrupted')),
 updated INTEGER NOT NULL,
 frame TEXT NOT NULL,
 FOREIGN KEY(project,revision) REFERENCES workflows(project,revision)
);
CREATE UNIQUE INDEX broadcast_active ON broadcasts(project) WHERE state='running';
CREATE INDEX broadcast_project ON broadcasts(project, seq DESC);
PRAGMA user_version=4;
