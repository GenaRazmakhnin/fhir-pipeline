ALTER TABLE projects ADD COLUMN fhir_version TEXT NOT NULL DEFAULT 'R4'
    CHECK (fhir_version IN ('R4','R4B','R5','R6'));
PRAGMA user_version=8;
