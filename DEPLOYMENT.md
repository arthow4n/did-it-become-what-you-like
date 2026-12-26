# Deployment

GitHub Pages publishes the PWA from `master` at
<https://arthow4n.github.io/did-it-become-what-you-like/>. That URL, the
manifest ID and scope, the service-worker scope, and the IndexedDB database
remain the same. Pages builds the checked-out commit with `npm ci` and
`npm run verify`, then deploys the verified `dist/` artifact. The Pages
workflow uses the existing public `VITE_GOOGLE_CLIENT_ID` for Direct GIS.
Leave it set to the existing OAuth client so Google Drive app data remains
available to the same app. Direct tokens remain in browser memory.

## Local development and verification

Use the Node.js version in `.node-version`.

```sh
npm ci
npm run dev
npm run verify
npm run build
```

`npm run verify` checks formatting, lint, types, tests, the Pages artifact,
and dependencies. `npm run build` adds a Wrangler dry run. Run
`npx playwright install chromium` and `npm run test:e2e` for browser coverage.
`npm run browser:install` installs the additional pinned visual-check pair used
by `npm run gallery:verify`. Do not commit generated artifacts or browser
profiles.

To test the Worker locally, copy `.dev.vars.example` to `.dev.vars`. Use an
OAuth test client and add the exact local callback listed in the example
(`http://localhost:8787/auth/google-drive/callback`). Register
`http://127.0.0.1:5173` as a JavaScript origin if testing Direct mode locally.
Run the following and load the repository base path in the Vite app.

```sh
npx wrangler d1 migrations apply did-it-become-what-you-like --local
npm run worker:dev
```

Use `VITE_SYNC_SERVER_URL=http://localhost:8787` to point a local frontend at
Wrangler. Integration tests use a disposable D1 database and stub Google.

## Workers Builds and D1

The Worker is deployed at
<https://did-it-become-what-you-like.arthow4n.workers.dev/health>.
The `DB` binding targets the dedicated `did-it-become-what-you-like` database.
Migration `0001_sessions.sql` has been applied and registered with Wrangler's
migration ledger. Apply future migrations with
`npx wrangler d1 migrations apply did-it-become-what-you-like --remote` before
deploying code that requires them. Keep migrations compatible with the previous
Worker version until rollback is unnecessary. A Worker rollback does not roll
back D1 data.

Workers Builds watches `arthow4n/did-it-become-what-you-like` on `master`. It
uses the repository root, `npm run build`, `npx wrangler deploy` for production,
and `npx wrangler preview` for branch previews. Build caching is off so a clean
build must create the generated types directory before running TypeScript.
Previews expose a public health endpoint and run without production secrets,
OAuth, or a production D1 binding. Runtime secrets belong in the Worker's
**Settings → Variables and Secrets**.

The Worker restricts OAuth return targets to the Pages application, binds
OAuth state to the browser, uses PKCE, and requires a verified email on the
allow-list. A one-time handoff creates a partitioned HttpOnly cookie from the
Pages site after the redirect. Older browsers that block cross-site cookies
and lack partitioned-cookie support can use Direct mode. D1 enforces per-row
expiry at read or redemption, and the scheduled Worker prunes expired rows.
OAuth request traces and invocation logs are disabled to keep callback
parameters out of telemetry.

## OAuth handoff and production cutover

Keep the current Pages sync endpoint while completing these steps.

1. In Google Cloud Console, add
   `https://did-it-become-what-you-like.arthow4n.workers.dev/auth/google-drive/callback`
   to the authorized redirect URIs of the **existing Web OAuth client**. Keep the
   Pages JavaScript origin and the old redirect URI during the rollback window.
2. In the Cloudflare Worker, add `GOOGLE_CLIENT_SECRET` from the same OAuth
   client and `ALLOWED_GOOGLE_EMAILS` with the approved comma-separated account
   list. The Worker already has the existing public `GOOGLE_CLIENT_ID` and a
   randomly generated `ENCRYPTION_SECRET`. Keep the encryption key stable.
   `/health` should return `oauthConfigured: true` once the bindings are present.
3. Verify a real Google sign-in and sync from a clean browser profile before
   switching production. Use a local test build configured for the Worker and
   routed at the existing Pages origin in a disposable browser profile, or
   use the candidate Pages artifact at that origin through browser interception.
   Complete consent in the same tab. Check token refresh after reload, a
   pull/push against a designated test Drive account, logout, and rejection of
   an unapproved account. Check Direct mode with the existing client ID.
4. Publish the application with `WORKER_SYNC_SERVER_URL` as its default in
   `src/features/sync-runtime/drive-config.ts`. The existing Pages workflow
   publishes the app from `master`. Verify the hosted PWA, the service-worker
   update, and both sync modes. The standard deployment uses the application
   default. An override containing the previous built-in URL follows the new
   default. Custom build-time URLs take precedence.

The Worker uses a different hostname, so a session cookie issued by the
previous backend cannot accompany requests to the Worker. No sessions or
refresh tokens were copied from the old store. After cutover, each Persisted
user reconnects once. The app recognizes the old built-in URL in saved
settings and selects the new default when production is switched. Custom
server settings and Direct mode are preserved. Reconnecting requires no
browser-storage reset or Drive data deletion.

Leave the old backend and database intact through verification and the
rollback window. If the release must be rolled back, restore the previous
Pages commit and previous URL override and redeploy through the Pages workflow. If the original backend is unavailable, restore its last healthy
deployment before pointing Pages back to it.
Any auto-deployment attached to the old backend should be detached or pinned
before publishing the migration to `master`, so the old URL remains available
for rollback. Decommission the old deployment separately after a successful
cutover.

## Remote MCP server and D1 migration `0002_mcp.sql`

The Cloudflare Worker also serves a stateless Streamable HTTP MCP endpoint at
`https://did-it-become-what-you-like.arthow4n.workers.dev/mcp` backed by a thin
OAuth 2.1 wrapper and an additive D1 schema (`server/migrations/0002_mcp.sql`:
`mcp_api_keys`, `mcp_oauth_clients`, `mcp_oauth_codes`, `mcp_oauth_tokens`, and
`mcp_inbox`). No new Wrangler bindings or npm dependencies are required.

Apply the migration before deploying code that uses the MCP routes (existing
`0001_sessions.sql` tables are untouched, so the migration is additive and safe
for rollback):

```sh
# Local development
npx wrangler d1 migrations apply did-it-become-what-you-like --local

# Production (run once before/with deploying the Worker)
npx wrangler d1 migrations apply did-it-become-what-you-like --remote
```

Connecting AI clients:

1. Open the PWA in **Via server** (Persisted) Google Drive mode and sign in.
2. Go to **Settings → AI assistant (MCP)** and select **Generate MCP key**.
   Copy the one-time `mcpk_...` key; generating it also publishes the flat Drive
   read snapshot (`__did-it-become-what-you-like.mcp-snapshot.json`).
3. Connect your client to
   `https://did-it-become-what-you-like.arthow4n.workers.dev/mcp`:
   - **Gemini web/mobile:** Settings → Connected Apps → Add a custom app
     (OAuth), enter the MCP URL, and paste your key on the approval screen.
   - **ChatGPT:** Add a custom MCP server with the MCP URL and OAuth
     authentication, then paste your key on the approval screen.
   - **CLI / IDE agents:** Configure the Streamable HTTP URL with header
     `Authorization: Bearer <your-key>`.
4. Note: Check your Gemini and ChatGPT plan/region eligibility for custom remote
   MCP write tools in each client's settings. Rotating or revoking the key in
   **Settings → AI assistant (MCP)** immediately invalidates every OAuth token
   minted from it.

### Barcodes

- `add_expense.barcodes` and `add_receipt.barcodes` accept arrays of strings for
  newly queued records. `add_receipt.purchaseLines[].barcodes` can optionally identify
  a particular purchase line. Adjustments do not have barcodes.
- `query_expenses.barcode` matches one normalized identifier exactly. It matches
  a receipt-level code to the receipt's existing rows, while a line code
  matches the individual row. The result fields `barcodes` and
  `receiptBarcodes` keep those associations separate. Amounts and receipt
  line quantities are not changed by duplicate scans.
- The app includes saved codes in its normal MCP snapshot when syncing. Existing
  records can be edited in the app, not through the MCP creation tools.

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) ·
[D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) ·
[Workers Previews](https://developers.cloudflare.com/workers/previews/configuration/)
