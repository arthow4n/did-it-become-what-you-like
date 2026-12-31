# Synchronization performance

## Incremental sync with existing Drive files

This section compares the production app at `4c614135` with the incremental
implementation at `96aff3b`. It covers the phone, both Drive files and the existing
Worker. [Earlier measurements](#earlier-browser-and-backup-measurements)
cover the preceding local processing and manual backup changes.

### What changes for a phone

- **On by default.** Direct and Via server clients can verify unchanged
  history locally after reopening. They can fetch just the changed regions
  after another updated device writes. An existing peer's matching ChatGPT
  copy can satisfy a publication without uploading another copy.
- **Optional.** On a compatible Via server deployment, **Settings → Google
  Drive sync → Smaller uploads** lets one device send small edits to the
  configured server as copy instructions and literal bytes. This gives
  the server access to the full financial history. The supplied Worker
  handles it in memory. Server support is disabled in the checked-in
  configuration. See the [deployment safeguards](../DEPLOYMENT.md#optional-smaller-uploads).
- There is no data migration. Drive keeps one ordinary version-2 history
  and, when MCP is configured, one ordinary flat version-1 projection.
  Existing clients can read, change, back up and restore these files.
  Disabling the option restores ordinary browser uploads immediately for
  subsequent exchanges. An in-flight operation may already have reached
  Drive.

### Results on synthetic data

For a small correction on a phone with 2,000 purchases and 50 initial
revisions, the opt-in upload fell from **2,028,248 to 1,776 bytes**
(99.91%). The median edit with modeled network delays took **8.977 s
originally and 4.915 s with smaller uploads**. On loopback it went from
2.502 to 4.140 s. The Worker still moves complete files. Counting both
legs almost doubled the total traffic. Use the same-host comparison here.
The historical 4.906 s result below used a different machine and harness.

**Phone traffic.** Each cell is bytes sent / bytes received / logical
requests measured locally. Original is `4c614135`. Default uses the new
build `96aff3b` with Worker support disabled. Smaller uploads uses that
build with the switch enabled after first pull. A new device still needs
the full ledger. Neither setting requires a conversion.

| Stage | Original | Default | Smaller uploads |
| --- | ---: | ---: | ---: |
| First pull | 1,968,625 / 1,231,302 / 10 | 1,968,481 / 1,231,504 / 10 | 1,968,481 / 1,231,589 / 10 |
| Unchanged | 0 / 197 / 2 | 0 / 298 / 2 | 0 / 298 / 2 |
| Last seen | 1,263,922 / 523 / 5 | 1,244,158 / 725 / 5 | 1,223 / 545 / 4 |
| Inbox follow-up | 2,014,905 / 1,359 / 8 | 1,995,141 / 1,661 / 8 | 2,265 / 1,565 / 7 |
| Edit | 2,028,248 / 847 / 6 | 2,008,484 / 1,149 / 6 | 1,776 / 1,053 / 5 |
| First edit after reload | 2,068,308 / 847 / 6 | 2,068,308 / 1,583 / 8 | 52,138 / 1,487 / 7 |
| Reordered peer | 737,528 / 1,304,588 / 5 | 0 / 1,397,461 / 8 | 0 / 1,397,461 / 8 |
| Appending peer | 737,528 / 1,317,914 / 5 | 0 / 53,830 / 7 | 0 / 53,830 / 7 |
| Sync after reload | 0 / 1,317,590 / 4 | 0 / 310 / 3 | 0 / 310 / 3 |

The median original edit sent 1,290,721 bytes of history and 737,527 bytes
of projection. In the median smaller upload, the two requests sent 734 and
1,042 bytes respectively. Across runs the combined size ranged from 1,242
to 2,033 bytes. The first edit after restart uses a compressed projection
when no cached base is available. If an older peer reorders history,
the failed reuse attempt adds small reads before the full download. Both
settings avoid another upload of the peer's matching projection.

**Scaling with retained history.** The 500-purchase fixtures have the same
final records. Increasing history from 24 to 250 revisions added 483,501
bytes to the original upload and 197 bytes to the smaller one. Savings
depend on the edit, layout and how many original bytes can be reused.

| Purchases | Revisions | Original up | Down | Calls | Smaller up | Down | Calls |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 8 | 82,826 | 847 | 6 | 1,148 | 1,050 | 5 |
| 500 | 24 | 433,141 | 847 | 6 | 1,152 | 1,052 | 5 |
| 500 | 250 | 916,642 | 847 | 6 | 1,349 | 1,052 | 5 |
| 2,000 | 50 | 2,028,248 | 847 | 6 | 1,776 | 1,053 | 5 |

**Worker traffic.** Additional Google API calls in the enabled run
include token refresh, metadata, full reads and whole-media writes.
For the edit, traffic across both legs **increased from 2,029,095 to
4,010,002 bytes**. Separate assistant add and retry operations still read
the projection before the timed inbox follow-up.

| Stage | Worker sent | Worker received | Calls |
| --- | ---: | ---: | ---: |
| Last seen | 1,244,252 | 1,232,109 | 6 |
| Inbox follow-up | 1,995,272 | 1,984,824 | 12 |
| Edit | 2,008,672 | 1,998,501 | 12 |
| First edit after reload | 2,068,496 | 1,320,798 | 11 |

**Elapsed seconds.** Each cell shows local browser time / browser time
with modeled network delays. The edit starts at Sync now after changing
the AI inbox amount from −35 to −45.50 and ends at ChatGPT updated. Peer
stages include the projection check. Sync after reload excludes navigation
and reauthorization. The initial pull includes app startup, registration,
IndexedDB and creation of the assistant projection.

| Stage | Original | Smaller uploads |
| --- | ---: | ---: |
| First pull | 15.211 / 27.528 | 21.242 / 25.080 |
| Unchanged | 1.661 / 3.900 | 2.066 / 2.329 |
| Last seen | 3.375 / 9.257 | 5.889 / 6.468 |
| Inbox follow-up | 3.956 / 13.150 | 6.057 / 6.666 |
| Edit | 2.502 / 8.977 | 4.140 / 4.915 |
| First edit after reload | 2.821 / 9.427 | 4.253 / 5.163 |
| Reordered peer | 2.960 / 11.041 | 4.913 / 5.928 |
| Appending peer | 2.008 / 7.507 | 3.715 / 3.500 |
| Sync after reload | 1.895 / 4.599 | 2.095 / 2.133 |

The phone model delays each logical request by 80 ms plus request and
response body time at 5 Mbit/s. Worker-to-Google calls add 40 ms per call
plus body time at 100 Mbit/s. Summing those costs serially for the edit
gives 3.727 s originally and 0.405 s on the phone plus 0.801 s upstream
with smaller uploads. This separate estimate excludes local processing
and possible overlap. A slower upstream or fast phone connection can
eliminate the time benefit.

Figures are column medians over three fresh runs per build and link.
Default is an additional single local control. Counts omit headers,
preflight, static assets and harness-only calls. Delays omit TLS, radio
behavior and response compression. Change IDs affect table widths and
patch sizes. Other tests ran on the shared host during parts of the
comparison. Timings include scheduling noise. The original edit samples
were 2.284, 2.796, 2.502 s locally and 7.110, 8.977, 10.043 s with delays.
Enabled samples were 6.132, 4.140, 3.369 s and 4.915, 5.136, 4.811 s.
These are synthetic 390 × 844 touch runs using Node 24.22.3 and the
Playwright-pinned Chromium headless shell 153.0.8010.12 via an explicit
executable path. They do not measure an Android device or live Drive.

A separate one-run cross-check on a second machine used the same build and
mobile delay settings. The default edit took 5.182 s and uploaded
2,008,484 bytes. With smaller uploads it took 2.414 s and sent
1,316 bytes. These two observations are excluded from the medians.
Both runs verified purchase amounts, complete backups and peer catch-up.

### Why this design

[Drive uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
and [files.update](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update)
document replacing file content. Resumable chunks belong to one upload.
The API documents [ranges for downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads#partial_download).
It does not document arbitrary edits to byte ranges in an existing file.
[HTTP response compression](https://developers.google.com/workspace/drive/api/guides/performance)
also gives us no contract that uploading gzip will preserve plain JSON for
older readers.

| Option | Compatibility and cost |
| --- | --- |
| New manifest with append-only change objects | Existing clients read one fixed name. They would miss new purchases, deletions and replacement generations. An unfamiliar envelope can lead to corrupt-file recovery in the previous app. A separate manifest would also require a safe commit and recovery protocol for multiple independent Drive objects. |
| Keep old and new files current | This still sends the old full history and projection on every edit. An offline older client can also update just the old files. |
| Gzip the files stored on Drive | Older browsers and the existing MCP reader expect JSON. Transport-only gzip via the Worker helps a cold projection but would still scale with the whole ledger on every edit. |
| Stable v2 layout and verified downloads | Saves traffic on both sides when catching up. Still requires complete media on the final Drive upload. |
| Optional Worker reconstruction | Reduces the phone's upload even when the changed amount moves byte offsets. It adds server processing, extra Google requests and more aggregate bytes on a warm edit. |

A one-time backup or conversion alone cannot exclude an old offline writer
that still has Direct authorization. No additional authoritative files,
periodic full copies, change pruning or tombstone expiry are involved.

### What gets verified

1. **The PWA owns the merge.** Local history, conflicts, generation
   transitions, full export and inbox operations keep their usual semantics.
   The [Drive serializer](../src/adapters/sync/causal.ts) retains prior
   record and change ordering when appending within one generation.
   A random new ID that sorts first can no longer renumber every old row.
   Order is a transport detail. Parents, heads, payloads and IDs determine
   the causal state.
2. **Reopen and catch-up.** A bounded [local hint](../src/adapters/sync/drive-layout.ts)
   records the account, file ID, version, generation, heads, change order and
   materialized indexes. It stores no second record table. On a cold start
   the browser can recover the old tables from the existing causal metadata,
   even after new local edits. It always lists Drive first. For a newer
   version the [range reader](../src/adapters/drive/transfer/ranges.ts)
   reads a 512-byte header and two bounded slices covering the gaps around
   the old tables. The proposed slices together must be under a quarter of
   the file and at most 192 KiB. A matching full-file
   [Drive SHA-256](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)
   is required before using a reconstruction. Missing metadata, a reordered
   table, unsupported ranges, truncation or any mismatch takes the regular
   full media path. A changed or torn fallback read cannot be cached under
   an earlier checksum. Explicit recovery remains independent of the hint.
3. **Published projection.** When a peer's version differs from the cached
   version, the phone can read the first 160 bytes to recover its export
   timestamp. It substitutes only that timestamp into its own canonical
   projection and checks the entire result against Drive's SHA-256. A
   different amount of exactly the same length must still publish. Forced
   refresh bypasses reuse. If history commits but publication fails, the
   local publication fingerprint stays unconfirmed. The next sync can repair
   the projection independently.
4. **Smaller uploads.** The [browser planner](../src/adapters/drive/transfer/client.ts)
   works only on existing supported files. It compares UTF-8 bytes at
   indexed anchors and emits references to immutable base bytes plus
   base64 literals. Every referenced run is compared exactly. The request
   is limited to 512 parts, 192 KiB and less than half the target size.
   Files below 16,384 UTF-16 code units or above 5,000,000 target bytes use
   ordinary uploads. History requires a same-generation append with both
   historical tables preserved. If the projection base is absent, browser
   gzip can carry just that derived file. Content stays uncompressed JSON
   on Drive. A failed transfer never triggers a blind fallback write.
5. **Account and concurrency.** The [Worker](../server/drive-transfer.ts)
   requires the allowed PWA origin, an allowed Google session and a proof
   tied to the same cookie as the token response. An MCP key cannot submit
   a transfer. The browser rechecks consent before sending. A 60-second
   D1 lease excludes other participating writers for that account.
   The Worker lists only the recognized names in the app-data folder and
   refuses duplicates, partial results, stale IDs or versions and retirement.
   It verifies the base digest for each delta, the target digest, shape and
   generation, then rechecks Drive and the session. A projection request
   also pins the history file revision.
6. **Commit and retry.** The Worker uses the actual strong file ETag from
   [Drive v2 metadata](https://developers.google.com/workspace/drive/api/reference/rest/v2/files)
   with `If-Match` on a [new media revision](https://developers.google.com/workspace/drive/api/reference/rest/v2/files/update).
   A missing tag or failed precondition stops the operation. The Worker
   lists again, checks for retirement or a competing write and verifies the
   committed digest, reading the file back when Drive omits its checksum.
   After an ambiguous PUT the lease can expire. The phone pins the attempted
   ID and version and only acknowledges a lost response after reading back
   exactly the intended body. An ambiguous create is never reposted blindly.

The two Drive files remain separate commits. The PWA can retry publication
after interruption. A D1 lease cannot lock an older or Direct client, and a
retirement marker is a separate file. Direct writes retain a race between
their last metadata check and PATCH. Google documents the v2 ETag field,
but the update reference does not establish a conditional media PUT guarantee.
Synthetic tests enforce the precondition and inject races. They do not prove
live Google behavior or [Worker CPU limits](https://developers.cloudflare.com/workers/platform/limits/).
Keep server support off until a deployment has established both. No real
Google accounts, remote D1, deployment or connected assistants were used.

### Validation scope

The [implementation CI run](https://github.com/arthow4n/did-it-become-what-you-like/actions/runs/52922182122)
passed formatting, lint, type checks, all 752 tests in 85 files and
the Pages and release checks. Its dependency audit reported 14 findings.
The original lockfile returned the same findings. This branch leaves
dependencies and the audit gate unchanged. The packaged Worker test
independently verified the exact committed bytes for a history edit,
a projection edit and a cold projection inside local workerd.

All 37 repository browser scenarios passed across runs. Thirty-six ran
under the production preview configuration with extra time for the shared
host. The scanner worker test loads source modules directly and ran on
the development server. The session test used the same pinned shell after
fixing the local executable path. The native gallery daemon could not start
its socket. Playwright checked screenshots, accessibility trees and axe
at 320, 390 and 1,280 pixels, including the phone menu and sheet.

Both mixed-version runs passed. A phone using smaller uploads corrected an
assistant purchase. The previous production build read it, added a different
purchase offline and reconnected after another correction on the phone.
Both changes survived. The older client exported all change IDs, 102
purchases and a tombstone in a gzip backup.

The phone benchmark queues a synthetic MCP expense twice, checks the
acknowledgment, edits it through the AI inbox and waits for publication.
It compares the complete history and current data with canonical output,
decompresses the downloaded gzip file byte for byte and previews both
restores. The 390-pixel settings check used the long standard Worker URL
with all requests served by local routes. No real account, production
Worker, connected MCP service, live data or remote migration was involved.

### Reproducing the incremental tests

Use the repository Node version and a free port 5173. Run browser commands
sequentially. The baseline uses the same measurement code and mock service
with the actual previous browser and server sources. The copied protocol
module supplies names to the synthetic service. It is not imported by the
old production app.

```sh
npm ci
npm run browser:install
npm run pages:build
npm run test:sync-worker

old=$(mktemp -d)
git archive 4c614135fd0ec47445b1bfb1f7acc34a480c3108 | tar -xf - -C "$old"
git archive HEAD e2e/benchmark/services.ts e2e/benchmark/sync.bench.ts \
  src/test-support/sync-drive.ts src/adapters/drive/transfer/protocol.ts \
  | tar -xf - -C "$old"
(
  cd "$old"
  npm ci
  npm run pages:build
  export SYNC_BENCH_BASELINE=1
  npm run benchmark:sync -- --repeat-each=3
  SYNC_BENCH_MOBILE=1 SYNC_BENCH_UPSTREAM=1 \
    npm run benchmark:sync -- -g '2000 purchases' --repeat-each=3
)
SYNC_BENCH_DELTA=1 npm run benchmark:sync -- --repeat-each=3
SYNC_BENCH_DELTA=1 SYNC_BENCH_MOBILE=1 SYNC_BENCH_UPSTREAM=1 \
  npm run benchmark:sync -- -g '2000 purchases' --repeat-each=3
npm run benchmark:sync -- -g '2000 purchases'
SYNC_BENCH_MOBILE=1 SYNC_BENCH_UPSTREAM=1 npm run benchmark:sync -- -g '2000 purchases'
SYNC_BENCH_PREVIOUS_DIST="$old/dist" npm run benchmark:sync -- --repeat-each=2
```

The [mixed-version test](../e2e/benchmark/mixed.bench.ts) opens both
production builds with independent browser storage. The older build reads
the new edit, makes an offline purchase, then reconnects after another
correction from the new phone. It checks convergence, all previous changes
and the older client's complete gzip export. The [packaged Worker check](../scripts/check-sync-transfer.ts)
runs the dry-run bundle inside workerd with a disposable Miniflare database
and a synthetic outbound handler. The phone benchmark uses the actual
request handler in Node for repeatable accounting. Both prohibit pass-through
to live services.

## Earlier browser and backup measurements

The following measurements and design discussion describe the preceding
implementation. To reproduce them with their original scripts, use the tree
at `4c614135` for the updated build and the historical procedure below.

The slowdown is reproducible with synthetic data. With 500 purchases held
constant, extending a ledger from 24 to 250 revisions increased the original
median no-change sync from 1.07 s to 6.29 s. Both exchanges uploaded zero bytes
and received 197 bytes. The dominant cost was processing history on the phone.
The implementation stays on the existing formats. No user action or migration
is needed.

### Phone measurements

Median seconds across three fresh runs per build, shown as original → updated.
The original tree was `0bcc6a3` with measurement code only. The updated
application was `8ad5a40`. Both ran the same harness on loopback.

| Purchases | Revisions | First pull | Unchanged | Last seen | Inbox | Edit | Backup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 8 | 2.009 → 1.677 | 0.388 → 0.281 | 0.622 → 0.506 | 1.004 → 0.521 | 0.672 → 0.357 | 0.163 → 0.090 |
| 500 | 24 | 3.378 → 2.474 | 1.072 → 0.336 | 1.678 → 0.667 | 1.756 → 0.713 | 1.229 → 0.518 | 0.673 → 0.198 |
| 500 | 250 | 11.436 → 2.696 | 6.290 → 0.474 | 8.071 → 0.937 | 8.182 → 0.915 | 8.186 → 0.656 | 5.049 → 1.438 |
| 2,000 | 50 | 14.070 → 5.215 | 6.024 → 0.575 | 7.404 → 1.593 | 7.536 → 1.710 | 6.490 → 1.132 | 4.711 → 0.937 |

For the 2,000-purchase edit, the three measurements spanned 6.44–7.70 s
originally and 1.11–1.60 s after the change. Median exchange worker lifetime
fell from 6.07 s to 0.75 s. Small samples and shared-host scheduling make
close timings noisy. There are no hardware-dependent test thresholds.

The 500-purchase fixtures end with exactly the same data. The longer one adds
one purchase per revision after the initial batch. Each ledger contains a
project, two categories, signed decimal amounts, Unicode merchant names,
receipt lines for one in ten purchases, linked barcode observations and
associations, a product and identifier, settings and a tombstone. The
2,000-purchase seed contains 2,807 records. Every run starts with an empty
phone, a populated Drive history and no published ChatGPT projection.

- **First pull** starts at navigation with a synthetic persisted sign-in.
  It includes app startup, the Drive read and first IndexedDB commit, device
  registration, the first ChatGPT projection upload and the Synced indicator.
- **Unchanged** taps Sync now before the device heartbeat is due. **Last seen**
  repeats it after advancing the phone clock 61 seconds. Both wait for Synced
  and the inbox response. Any subsequent comparison of the projection finishes
  before the next sample. Navigation between screens is outside the timings.
- **Inbox** starts with Check inbox after a real Worker handler has queued a
  synthetic purchase and deduplicated its retry. It ends at the published
  ChatGPT update after local ingest, acknowledgment and follow-up sync.
- **Edit** opens that purchase in the AI inbox, edits the amount from −35 to
  −45.50 and saves it locally. The timed exchange starts on Sync now and ends
  at ChatGPT updated. The test checks the actual projected signed amount,
  one matching purchase, linked barcode records and retained deletions.
- **Backup** starts at Export complete backup and ends when the downloaded
  file has been read. The separate JSON validation uses the domain parser in
  Node. No upload is involved.

#### Slower phone connection

The second profile delays each intercepted phone API and Drive response by
80 ms plus the time for both bodies at a symmetric 5 Mbit/s. Worker-to-Google
traffic and static assets remain local. This model excludes compression, TLS,
congestion and radio startup. Each value is the median of three runs of the
same 2,000-purchase history.

| Stage | Original seconds | Updated seconds | Time saved |
| --- | ---: | ---: | ---: |
| First pull | 18.625 | 11.994 | 36% |
| Unchanged | 5.967 | 0.755 | 87% |
| Last seen | 10.174 | 4.035 | 60% |
| Inbox | 12.729 | 5.803 | 54% |
| Edit | 11.865 | 4.906 | 59% |

Including the local save gives a median of 6.883 → 1.371 seconds on loopback
and 12.224 → 5.352 seconds with the slower link. These figures add the two
back-to-back stages within each run before taking the median. They exclude
the time a person takes to type the amount or decide to tap Sync now.

### Where time and bytes go

1. The app saves edits locally before sync. The
   [sync actor](../src/actors/sync/machine.ts) applies the existing automatic
   cooldown and one-minute last-seen rules. The
   [exchange worker](../src/adapters/sync/exchange.worker.ts) opens a verified
   IndexedDB peer and runs the coordinator. The authorized Drive adapter stays
   on the main thread.
2. The [Drive adapter](../src/adapters/drive/adapter.ts) already reuses a file
   body when its ID and current Drive version match. A repeat sync can skip
   downloading the history while still decoding both the local metadata and
   cached Drive JSON. History writes still check the expected version. This is a
   pre-write check, with the existing race window between checking and writing.
3. [Version 2](../SPEC.md#local-data-export-and-google-drive) stores each
   distinct record once. Every historical change still references a complete
   dataset by index. The old code expanded, parsed, cloned and reserialized
   the same records many times. A one-row edit could spend seconds on local
   processing alone.
4. The [Worker](../SPEC.md#remote-mcp-bookkeeping-server) reads a flat
   projection from Drive and overlays account-scoped D1 inbox operations. The
   [MCP protocol](../server/mcp-protocol.ts) caches Drive state within a request.
   A separate retry validates Drive state and project/category eligibility
   again. Returning an idempotency result before these checks would change
   behavior. The [phone bridge](../src/adapters/mcp/sync-bridge.ts) commits the
   inbox locally, acknowledges it, requests follow-up sync when needed and
   skips redundant projection writes during routine sync.

#### Request bodies for the 2,000-purchase loopback run

Median UTF-8 bytes before compression. Matching values appear once. Counts
include the recorded token, list, media and app requests. Headers, static
assets and the test harness calling the Worker are excluded. Worker add and
retry show only the Worker’s outgoing calls and their responses.

| Stage | Requests | Sent bytes | Received bytes |
| --- | ---: | ---: | ---: |
| First pull | 12 → 11 | 1,968,719 | 1,231,384 → 1,231,350 |
| Unchanged | 2 | 0 | 197 |
| Last seen | 5 | 1,263,976 | 523 |
| Inbox | 8 | 2,015,010 → 2,014,905 | 1,359 |
| Edit | 6 | 2,028,359 → 2,028,248 | 847 |
| Backup | 0 | 0 | 0 |
| Worker add | 3 | 94 | 737,471 |
| Worker retry | 3 | 94 | 737,471 |

A small edit still sends roughly 1.29 MB of causal history and 0.74 MB of
MCP projection. Random change IDs affect sorting and decimal table-index
widths slightly. The full-file formats and transport stay unchanged.
Device-only updates omit the projection.
The downloaded backup is 30,777,542 bytes with all historical datasets.
For 500 purchases, increasing history from 24 to 250 revisions takes the
edit upload from 433,141 to 916,138 bytes and the backup from 4,124,735 to
35,600,353 bytes on both builds.

Additional loopback medians in milliseconds separate work outside the exchange.

| Stage | Original ms | Updated ms |
| --- | ---: | ---: |
| Worker add | 201 | 93 |
| Worker retry | 88 | 55 |
| Save locally | 331 | 239 |
| Parse backup | 1,861 | 1,036 |

The server implementation and external backup parser were unchanged.
Worker times varied in both directions. At 100 purchases, for example,
the add median rose from 92 to 106 ms. The Worker add and retry both requested
a token, listed files and read the projection. The retry returned the same
operation ID and one pending operation. The phone verified zero pending
operations after acknowledgment.

#### Record sharing

After decoding the compact history, the 50 revisions of the 2,000-purchase
fixture still held 106,050 record references. Counting distinct object
identities in those revisions gave 106,050 originally and 2,807 after the
change. The 500-purchase, 250-revision case went from 133,625 objects to 707.
These counts exclude the separately editable current dataset and do not
measure peak device memory. To check a decoded snapshot, flatten
`datasetRecordValues(change.payload.dataset)` across its changes and compare
the array length with the size of a Set of those records.

### What changed

- [Decode](../src/domain/schema/dataset.ts) validates each referenced table
  entry through its existing record schema once per decode. It still checks
  every index and each dataset's uniqueness, system records, receipts, barcode
  references and other invariants. Shared history objects are deeply frozen.
  Only validator-created identities qualify for reuse. Detached values,
  external input and editable current data retain their validation and
  isolation. There is no cross-account or cross-request record cache.
- [Merge and packing](../src/adapters/sync/causal.ts) preserve that sharing.
  An empty phone can adopt the last validated change of a single complete
  chain if its local devices are disjoint from every revision. Forks, unknown
  parents, collisions and unverified histories take the normal replay path.
  All IDs and parents survive. The envelope's current dataset cannot override
  the change payloads on this shortcut.
- Independent fields merge directly. Only disputed fields of existing maps
  need a per-record Automerge projection. Two independent additions with the
  same stable ID can depend on operation counters from earlier rows. These
  retain the original full Automerge projection when fields compete.
- The [coordinator](../src/adapters/sync/coordinator.ts) reads records and
  history together, persists dirty IDs before network I/O and checks the
  records version inside each subsequent transaction. It reuses one scan
  across both waits on an unchanged IndexedDB ledger, with no metadata rewrite.
  If a peer writes, it rereads the records and their history. Unversioned stores
  always reread. A peer replacement invalidates the stale exchange. Edits during
  upload remain pending. A peer's already-synced edit keeps its existing ID.
- [Backup](../src/adapters/import-export/index.ts) reads from one local
  version. The [serializer](../src/domain/import-export/format.ts) validates
  and encodes once, reusing sorted keys of shared immutable records.
  The readable JSON still includes complete history.
  Mutable export inputs and incoming backup files are validated afresh.
- The [inbox runtime](../src/features/sync-runtime/use-mcp-runtime.ts) combines
  a newly enabled session and a completed first pull in the same render.
  It still handles real foreground returns, later completions, publication
  retries and pending operations.

### Instrumented exchanges

The separate Node profile uses the real coordinator, causal Drive adapter and
canonical fake ports. It runs each scenario once, in sequence, with assertions
on the resulting data. Unlike IndexedDB, the fake local port clones its stores
and has no records version, exercising the conservative reread path. Timing
proxies count JSON calls, returned string lengths and structured cloning only
during each exchange. The breakdown is diagnostic and includes instrumentation
overhead.

For 2,000 purchases and 50 starting revisions, all times below are milliseconds.

| Scenario | Original wall | Updated wall | Original process CPU | Updated process CPU |
| --- | ---: | ---: | ---: | ---: |
| Unchanged | 5,732 | 473 | 7,194 | 590 |
| One edit | 5,946 | 738 | 6,988 | 993 |
| Concurrent edits to different fields | 43,321 | 822 | 46,181 | 1,127 |
| Interrupted deletion upload | 4,604 | 503 | 5,683 | 704 |
| Retry | 6,737 | 586 | 8,590 | 798 |
| Offline peer reconnects | 25,027 | 605 | 27,412 | 900 |
| Another edit | 6,103 | 662 | 6,839 | 780 |
| Concurrent amounts | 42,438 | 712 | 46,972 | 898 |

For the one edit, JSON serialization fell from 463,513 calls producing
131,431,726 UTF-16 code units to 33,699 calls producing 15,632,709.
Stringification took 597 → 97 ms and structured cloning took 1,682 → 179 ms.
These counts include internal comparisons, metadata and transport. Network
bytes are measured separately in Chromium. Process CPU can exceed wall time
when multiple threads run. The profile verifies both disjoint field values,
one unresolved same-field conflict, the retained tombstone on reconnect
and one retried change after an interrupted upload.

### Bounds and alternatives

At the modeled 5 Mbit/s, the 2.03 MB edit costs roughly 3.25 seconds in
body transfer alone. About 2.06 seconds come from history and 1.18 seconds
from the flat projection. These are byte-based estimates. A history-only
delta would still incur the projection cost on each substantive edit.

A delta-only Drive format would reduce bytes for an edit. Existing readers
require all the index arrays and an independent MCP snapshot. Publishing both
old and new histories on every write would retain the expensive full upload.
Splitting a history into change files would also require atomic publication,
reliable discovery, recovery after interrupted writes, and generation,
retirement and deletion handling for mixed and offline clients. No pruning,
sidecar files or server copies of ledger history were introduced.

A session or Worker cache keyed by change ID alone cannot establish that the
record values, account, generation or authorization still match. Reusing the
existing IndexedDB version inside a single exchange and immutable identities
inside one decode removes repeated work without changing those boundaries.

Storage and validation still scale with the total number of historical index
references. Each real Drive write sends the complete v2 file and a changed
ChatGPT projection is still a full upload. The minute heartbeat can therefore
be expensive on a slow uplink. Initial local writes, long branched histories,
same-ID additions, large readable backups and restore validation still have
substantial costs.

### Reproduction

Use the repository's Node version, run `npm ci` and `npm run browser:install`,
then run these sequentially from the repository root with port 5173 free.

```sh
npm run pages:build
npm run benchmark:sync -- --repeat-each=3
SYNC_BENCH_MOBILE=1 npm run benchmark:sync -- -g '2000 purchases' --repeat-each=3
npm run profile:sync
```

For the baseline, export the original tree and overlay only the measurement
files from this revision into a new temporary directory. The package change
only adds the two measurement commands.

```sh
old=$(mktemp -d)
git archive 0bcc6a3226f148b8298e44f8d40143497eabe5de | tar -x -C "$old"
git archive HEAD package.json scripts/profile-sync.ts src/test-support/sync-ledger.ts \
  e2e/benchmark e2e/sync-benchmark.config.ts | tar -x -C "$old"
cd "$old"
npm ci
```

Repeat the same four commands in that directory. The benchmark outputs JSON
lines with stage timings, worker lifetimes, logical requests and UTF-8 body
sizes. Time is wall time in a shared Linux environment with four CPU cores and
16 GiB RAM, Node 24.22.3 and Playwright 1.63.0. Use medians by size, revision
count, link and stage. These are measurements of the production web build
in headless touch Chromium at 390 × 844. They do not predict exact timings on
a physical Android device.

The [fixture](../e2e/benchmark/services.ts) routes the app to the actual
request handler with an isolated Miniflare database, synthetic session and
API key, and an in-memory Google token and app-data service. App storage
starts empty, service workers are blocked and unmatched external requests
are blocked. No live Google account, owner records, connected MCP service or
deployment is involved. Browser mocks cannot verify Google-side races,
carrier conditions, real authorization prompts or device memory limits.

### Compatibility checks

- The updated build restored a 500-purchase, 24-revision backup generated by
  the original serializer. After reload, opening the previous day showed the
  restored receipt. The phone exported a new backup. The original build imported,
  reloaded and exported that file. Both parsers agreed on all records, the
  entire history, heads and generation at both steps, including 50 receipts,
  50 observations, 50 associations and a tombstone.
- For the same fixed input and timestamp fields, canonical output was
  byte-identical across builds at 20, 100, 500 and 2,000 purchases.
  Separate differential checks against the original implementation matched 64
  initial histories, 49 edit cases and 10 colliding additions. The repository
  tests retain targeted examples including the dependence on earlier rows.
- Tests also cover v1 local and Drive history, legacy imports, duplicate
  delivery, failure and retry, concurrent changes during download and upload,
  replacement, remote retirement, restore, damaged history and recovery.
  The inbox test asserts a single initial check and a fresh foreground check.
- The repository verification gate passed 719 tests in 80 files plus
  formatting, lint, type checks, production build, release verification and
  dependency audit. The synthetic performance suite passed all 15 journeys
  per build, including the three runs under the slower connection profile.
- All 37 Playwright journeys passed, including offline startup, account
  switching, recovery, conflict resolution and the mocked Drive session.
  The design-system gallery passed screenshot, accessibility tree and axe
  inspection at all three viewports. A separate 390 × 844 check on both
  builds confirmed the signed amount `SEK -45.50` fit without horizontal
  scrolling. With the redundant launch check removed, the initial
  “ChatGPT updated” confirmation remains visible after publication.

### Manual backup size

In Settings → Import & export, **Export compressed backup** downloads
`did-it-become-what-you-like.json.gz`. The app accepts this file directly,
including on first use. **Export plain JSON backup** still produces the original
document. For an older app, choose plain JSON or run
`gzip -dk did-it-become-what-you-like.json.gz` locally and import the resulting
`.json`. Keep the original file until the restore is verified. Neither file
is encrypted. Sharing and automatic safety exports still use plain JSON.

The gzip stream wraps the same canonical bytes. The browser checks the stream
through its trailer and decodes strict UTF-8 before JSON validation. Damaged
streams cannot reach preview. The app limits gzip input to 129 MiB and counts
expanded bytes as it reads, stopping above 128 MiB. Larger ledgers can still
use plain JSON. This is a download size improvement. Serialization and
validation still need memory for the full history, and compression adds work.
Merge and replace retain their existing semantics, including a new generation
on replacement.

#### What takes space

Run `node --experimental-transform-types scripts/profile-backup.ts` with the
repository Node version. These are UTF-8 bytes **before** the phone benchmark
adds device, inbox and edit history. Current and history count only dataset
objects. The remaining plain bytes cover envelope and change metadata. Indexed
columns measure the existing internal v2 sync envelope for comparison. Gzip
columns here use Node zlib defaults.

| Purchases / revisions | Current | Historical datasets | Plain | Plain gzip | Indexed | Indexed gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 / 8 | 37,725 | 241,281 | 280,434 | 13,157 | 41,781 | 3,494 |
| 500 / 24 | 184,419 | 3,379,722 | 3,568,192 | 209,578 | 238,826 | 14,027 |
| 500 / 250 | 184,419 | 34,818,125 | 35,043,810 | 2,058,203 | 721,823 | 20,360 |
| 2,000 / 50 | 737,474 | 27,816,045 | 28,561,834 | 1,525,052 | 1,230,484 | 54,597 |

Indexing and gzip together produce the smallest files. However, the sync
packer selects known change fields and reconstructs payloads on read. A
portable indexed format would need its own compatibility contract, reference
validation, expansion limits and recovery tooling. Standard gzip already
saves over 94% on these fixtures while preserving every byte, including
optional payload fields. It requires no new document schema or sync changes.

#### Production download and preview

Run `npm run pages:build` then `npm run benchmark:sync`. One run per fixture
in 390 × 844 touch Chromium on loopback, including the additional history from
the phone journey above. Values are plain JSON → gzip. Download includes
preparation through reading the saved file. Preview measures file selection
to the validated heading. Neither operation made network requests.

| Purchases / revisions | Download bytes | Download ms | Preview ms |
| --- | ---: | ---: | ---: |
| 100 / 8 | 396,895 → 21,519 | 98 → 133 | 61 → 74 |
| 500 / 24 | 4,124,735 → 242,616 | 238 → 329 | 304 → 325 |
| 500 / 250 | 35,600,353 → 2,091,332 | 2,531 → 1,165 | 1,948 → 1,692 |
| 2,000 / 50 | 30,777,542 → 1,643,711 | 1,097 → 1,456 | 1,448 → 1,264 |

Plain ran first with a fixed clock. Warm caches and shared-host scheduling
can affect the second measurement. These samples establish size savings,
not a consistent speed improvement. Each gzip download decompressed with
Node zlib to exactly the corresponding plain download. Both passed browser
preview. In a separate comparison with the parser and serializer at
`323187b`, a timestamped 500 / 24 document matched byte for byte after
reserialization and the old parser recovered the same document after gunzip.
The 360 × 740 backup journey also covers truncated gzip, retry, safety export,
replacement and reload. These checks use synthetic data and emulated phones.
