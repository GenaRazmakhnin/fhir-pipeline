# FHIR Pipeline

Rust (Axum) API in `backend/` and a React Flow + TypeScript editor in `frontend/`.

## Local development

Install stable Rust with Cargo and Node.js 24 with npm. From the repository root run

```sh
npm ci
npm run dev
```

Open [the app](http://127.0.0.1:5173/). Drafts are stored in the current browser. Blocks describe a graph and do not execute yet.
Vite forwards `/api` to the API on port 3000. Once Cargo finishes compiling,
[the health check](http://127.0.0.1:5173/api/health) returns `ok`.

Ctrl+C stops both processes. To run them separately, use `npm run dev:api`
and `npm run dev:web`. Restart the API after editing Rust files.

Run `npm run build` to build the Rust binary and the frontend bundle.
