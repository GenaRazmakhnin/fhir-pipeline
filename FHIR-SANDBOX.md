# Local FHIR sandbox

Use synthetic data only. The Compose project runs OctoFHIR R4 on
`127.0.0.1:18888` with an isolated PostgreSQL volume. The first startup downloads
FHIR packages. The Rust API handles login and forwards explicit creates. Anyone
with access to the development API can request a write. Keep it on a trusted network.

Run these commands in the project root. Keep the ignored password file across
restarts because the server bootstraps the admin account once per database.

```sh
test -f .env.fhir || (umask 077; printf 'FHIR_SANDBOX_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env.fhir)
docker compose --env-file .env.fhir -f compose.fhir.yaml up -d
set -a
. ./.env.fhir
set +a
export FHIR_SERVER_URL=http://127.0.0.1:18888/fhir
npm run dev
```

Check readiness with `curl -fsS http://127.0.0.1:18888/fhir/metadata`.
Stop with `docker compose --env-file .env.fhir -f compose.fhir.yaml down`.
This preserves the database volume.

For a separate test server such as Aidbox, set `FHIR_SERVER_URL` to its FHIR
base URL and provide an optional `FHIR_SERVER_TOKEN` via the backend environment.
Use HTTPS outside loopback. The local password flow is available only for the
exact sandbox URL above. Credentials never belong in the browser graph.

`GET /api/destination` returns the configured URL. A confirmed JSON
`POST /api/destination` with `{"confirm":true,"resource":{...}}` creates one
resource at `[base]/[resourceType]`. A collection Bundle is stored as one
resource. Batch and transaction requests are rejected. Check the response
`status` for the actual FHIR HTTP status and `result` for its JSON body.
Repeated sends may create duplicates.
