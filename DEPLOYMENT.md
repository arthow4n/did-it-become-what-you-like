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

## Optional smaller uploads

Leave `DRIVE_TRANSFER_V1` **unset** in production. The PWA can reuse verified
Drive downloads without a Worker upgrade. Smaller uploads add a separate,
experimental transport on the existing Via server Worker. Neither deployment
of this code nor the presence of the new table opts anyone in. The default
Wrangler configuration does not advertise this capability.

Before considering an operator rollout, verify conditional **media** updates
under contention on an independently authorized, disposable test account.
A stale strong ETag must actually prevent a Drive v2 media PUT and leave
the intervening revision intact. The [Drive file metadata](https://developers.google.com/workspace/drive/api/reference/rest/v2/files)
includes the tag. The [update reference](https://developers.google.com/workspace/drive/api/reference/rest/v2/files/update)
does not promise this behavior for the upload endpoint. This branch tests
the precondition against mocks only. Leave the feature disabled if it cannot
be established. The lease serializes cooperating Workers only. A Direct
client or older writer retains its existing last-check-to-write race.

Check the target [Worker limits](https://developers.cloudflare.com/workers/platform/limits/)
for CPU, concurrent memory, subrequests and D1 calls with synthetic full-size
payloads before enabling. The Worker reads and rewrites complete media for
a delta. This saves phone traffic at the expense of additional Google calls
and total traffic. Use a trusted Worker with request body logging disabled.
Do not log session identifiers, recipes, token responses or media. The
implementation keeps no extra copy of the ledger. Local workerd tests
cannot certify live service quotas or latency.

The following steps describe a separately approved rollout after those checks.

1. Apply the additive `server/migrations/0004_drive_transfer.sql` through the
   existing D1 migration process. It contains only an account hash, random
   lease holder and expiration. No file or ledger migration is involved.
2. With the new Worker, set its runtime variable `DRIVE_TRANSFER_V1` to
   `enabled`. Only a supported table plus this exact value advertises the
   transfer identifier on an authorized `/api/google-drive-token` response.
   A missing table or older Worker still permits ordinary sync.
3. Refresh the browser session. In **Settings → Google Drive sync → Smaller
   uploads**, check the displayed server and enable it for this account and
   browser. Only the matching web session can POST `/api/drive-transfer`.
   MCP keys and assistant OAuth tokens do not grant this access.
4. To roll back, turn off the setting or remove the Worker variable, refresh
   the app and run **Sync now**. An interrupted update can keep a 60-second
   lease until expiry. Retry from current Drive state. Keep the table in
   place and leave both ordinary JSON files alone. Existing clients can
   read them directly. A previously saved opt-in for the same account and
   server can apply again if support is restored.

See [measurements and limitations](docs/sync-performance.md) and run
`npm run test:sync-worker` for the packaged, isolated smoke test.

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

### MCP permissions and upgrades

Apply `0003_mcp_client_scope.sql` after `0002_mcp.sql` and **before** upgrading
the Worker. Use the migrations command above for the intended environment.
This adds a registration scope column with the historical full-access default.
It preserves existing keys, codes, tokens, sessions and inbox rows. Older
Workers ignore the column and lack scope enforcement. Avoid relying on
restricted access during a rollback.

| Credential | Effective tools |
| --- | --- |
| Direct MCP key | All tools and full results |
| OAuth without a scope at registration or authorization | All tools and full results |
| Both bookkeeping scopes | All tools and full results |
| `bookkeeping:read` | All 11 queries, including pending and enrichment data |
| `bookkeeping:write` | All 9 mutations with outcome-only acknowledgements |

See the tool list in [SPEC.md](SPEC.md). Registration and client metadata
can set a narrower ceiling. An omitted authorization scope inherits that
ceiling. Use exact, case-sensitive names separated by a single space.
As a local safety policy, explicitly empty, malformed, unknown and mixed
unsupported scopes fail instead of falling back. Send no scope parameter if
a client cannot negotiate. Invalid credentials receive HTTP 401. Calls
outside the grant receive HTTP 403 with a Bearer `insufficient_scope`
challenge naming the required scope. Reauthorize with both scopes for
guided logging, product research followed by updates or cross-client repairs.

- Use the advertised public-client authorization code flow with S256,
  client ID and the exact registered callback. Send the canonical HTTPS
  `/mcp` resource at authorization and exchange. The server still accepts
  omission for legacy single-resource clients and normalizes its own origin
  and trailing slash. Other targets are rejected. Only DIBWYL credentials
  authenticate MCP. Google tokens stay on the Worker for Drive calls.
- Codes expire after five minutes and are single use. A narrower scope at
  exchange limits the issued pair. Access tokens last one hour. Refresh
  tokens rotate on use and expire after 180 days. A narrower refresh request
  limits that access token. The replacement refresh token retains the
  original refresh grant under RFC 6749 §6. No refresh can exceed that grant.
- Serialize refreshes and save the replacement immediately. Replay of a
  spent refresh token before expiry revokes that family, including access
  tokens. Reconnect that client after replay or a lost rotation response.
  Spent hashes are retained until expiry or revocation and removed by the
  scheduled cleanup. Prior rotations that already deleted their hashes
  cannot be traced retroactively. Revoking either live token via
  `/oauth/revoke` invalidates the family. Other clients remain connected.
- Device logout ends that browser session. MCP access continues independently.
  Lost Google authorization or retirement blocks remote data tools, including
  pending reads and cancellations. Reconnecting the same account can restore
  access. Rotate or revoke the MCP key to invalidate all derived credentials.
  Pending data belongs to the owner and survives rotation.
- Valid existing narrow tokens become restricted immediately. A client
  relying on previously unenforced permissions must obtain a new grant.
  Historical requests whose unknown scopes were already stored as full
  grants cannot be distinguished from intentional full grants. No bulk
  revocation is required. Review any known affected connections individually.
  Restart approval pages opened before the upgrade.

The [MCP authorization guidance](https://modelcontextprotocol.io/specification/latest/basic/authorization)
and [RFC 6750 §3.1](https://www.rfc-editor.org/rfc/rfc6750#section-3.1)
recommend the challenge format. Permission-aware discovery and binding
the form fields are local safeguards. Public-client replay detection follows
[RFC 9700 §4.14](https://www.rfc-editor.org/rfc/rfc9700#section-4.14).
See also [OAuth refresh semantics](https://www.rfc-editor.org/rfc/rfc6749#section-6),
[registration metadata](https://www.rfc-editor.org/rfc/rfc7591#section-2)
and [ChatGPT authentication](https://developers.openai.com/apps-sdk/build/auth/).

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
