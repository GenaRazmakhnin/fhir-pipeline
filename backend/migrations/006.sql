-- The trace is immutable after completion. A retry returns the same frozen version.
ALTER TABLE workflows ADD COLUMN accepted_trace TEXT REFERENCES broadcasts(id);
CREATE UNIQUE INDEX workflows_accepted_trace ON workflows(accepted_trace) WHERE accepted_trace IS NOT NULL;
PRAGMA user_version=6;
