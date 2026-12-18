CREATE TABLE fhir_connections (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL COLLATE NOCASE UNIQUE,
 url TEXT NOT NULL,
 auth TEXT NOT NULL CHECK(auth IN ('none','basic','bearer','aidbox')),
 credential TEXT NOT NULL,
 writable INTEGER NOT NULL CHECK(writable IN (0,1))
);
PRAGMA user_version=5;
