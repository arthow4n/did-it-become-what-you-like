# Synchronization performance

## Verified reuse on the phone

Direct and Via server use the same browser optimization. Drive still stores
a complete v2 history and the existing flat v1 assistant snapshot. A new
device downloads the ledger. The first edit on a phone still uploads complete
files, as do later edits. A phone reopening an unchanged ledger can verify
its local copy. A phone catching up after a peer edit can often download
only the changed regions and avoid republishing an equivalent snapshot.

There is no migration, extra Drive object, history pruning, new Worker
endpoint or change to assistant access. The [experimental upload checkpoint](https://github.com/arthow4n/did-it-become-what-you-like/tree/8e0b7a43fbfe0f3f45fa803b21421adedeaeb373)
is excluded from this release. Its synthetic small edit reduced phone uploads
but nearly doubled total traffic and required the server to process history.
The [Drive upload API](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
describes resumable uploads of one file. It offers no documented operation
to splice new bytes into existing media. Switching to a log of separate
objects would leave older offline clients reading and writing stale files.

### Phone measurements

One synthetic run per production build in 390 × 844 touch Chromium with
2,000 purchases and 50 initial revisions. Each cell gives **bytes up /
bytes down / phone requests / elapsed seconds**. The edit runs from Sync
now after a correction from −35 to −45.50 until ChatGPT updated. The peer
stages include checking the assistant copy. Reload excludes navigation
and reauthorization.

| Stage | Master at `4c614135` | Client-only candidate |
| --- | --- | --- |
| First pull | 1,968,625 / 1,231,302 / 10 / 11.451 | 1,968,481 / 1,231,504 / 10 / 11.421 |
| Unchanged | 0 / 197 / 2 / 0.738 | 0 / 298 / 2 / 0.644 |
| Edit | 2,028,248 / 847 / 6 / 5.025 | 2,008,484 / 1,149 / 6 / 4.713 |
| Older peer reorders history | 737,528 / 1,304,588 / 5 / 4.912 | 0 / 1,397,461 / 8 / 4.157 |
| Peer appends history | 737,528 / 1,317,914 / 5 / 4.970 | 0 / 53,830 / 7 / 1.718 |
| Sync after reload | 0 / 1,317,590 / 4 / 3.047 | 0 / 310 / 3 / 0.954 |
| First edit after reload | 2,068,308 / 847 / 6 / 5.137 | 2,068,308 / 1,583 / 8 / 5.178 |

Body sizes exclude headers, preflight and static assets. Timings are
measured browser wall time with synthetic delays of 80 ms per phone
request plus transfer time at 5 Mbit/s. The existing server's upstream
requests use 40 ms and 100 Mbit/s. Both builds made zero server-to-Google
calls during the edit. These are single observations on a shared host.
The byte counts are more reliable than the elapsed differences.
An older writer that reorders history can cost extra range requests
before the full download. Initial sync and outgoing edits still scale
with ledger size.

### How reuse works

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

The two files still commit separately. The browser checks file identity
and version before changing existing history. On a lost acknowledgment it
can recognize the exact intended bytes when it reads the newer version.
A previously absent file appearing before creation causes a conflict.
A different writer can still race a browser between its final metadata
check and the Drive media write. No atomic cross-file update is assumed.
The tests simulate changing metadata, mixed ranges, incomplete reads,
missing checksums, interrupted publication, offline conflicts, replacement,
foreign layout hints and damaged local hints.

### Reproduce with synthetic records

With the repository Node version and port 5173 free, run the commands below
sequentially. The previous build uses its own sources and lockfile. Only the
test harness and file name constants are copied into its temporary checkout.
All ledger, assistant, session and Google interactions are local fixtures.

```sh
npm ci
npm run browser:install
npm run pages:build
old=$(mktemp -d)
git archive 4c614135fd0ec47445b1bfb1f7acc34a480c3108 | tar -xf - -C "$old"
git archive HEAD e2e/benchmark/services.ts e2e/benchmark/sync.bench.ts \
  src/test-support/sync-drive.ts src/adapters/drive/transfer/protocol.ts \
  | tar -xf - -C "$old"
(
  cd "$old"
  npm ci
  npm run pages:build
  SYNC_BENCH_BASELINE=1 SYNC_BENCH_MOBILE=1 SYNC_BENCH_UPSTREAM=1 \
    npm run benchmark:sync -- -g '2000 purchases'
)
SYNC_BENCH_MOBILE=1 SYNC_BENCH_UPSTREAM=1 npm run benchmark:sync -- -g '2000 purchases'
SYNC_BENCH_PREVIOUS_DIST="$old/dist" npm run benchmark:sync
```

Omit both network flags to measure loopback. The [two-client test](../e2e/benchmark/mixed.bench.ts)
opens independent production builds. The old phone goes offline, records
a purchase and rejoins after the current phone corrects an assistant entry.
Both amounts, all previous changes and a tombstone must survive. The old
phone exports a gzip backup. The [phone benchmark](../e2e/benchmark/sync.bench.ts)
also compares decompressed and plain exports byte for byte and previews
both restores.

## Earlier browser and backup measurements

The following results use the previous scripts at `4c614135`.

The slowdown is reproducible with synthetic data. With 500 purchases held
constant, extending a ledger from 24 to 250 revisions increased the original
median no-change sync from 1.07 s to 6.29 s. Both exchanges uploaded zero bytes
and received 197 bytes. The dominant cost was processing history on the phone.
The implementation stays on the existing formats. No user action or migration
is needed.

## Phone measurements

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

### Slower phone connection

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

## Where time and bytes go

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

### Request bodies for the 2,000-purchase loopback run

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

### Record sharing

After decoding the compact history, the 50 revisions of the 2,000-purchase
fixture still held 106,050 record references. Counting distinct object
identities in those revisions gave 106,050 originally and 2,807 after the
change. The 500-purchase, 250-revision case went from 133,625 objects to 707.
These counts exclude the separately editable current dataset and do not
measure peak device memory. To check a decoded snapshot, flatten
`datasetRecordValues(change.payload.dataset)` across its changes and compare
the array length with the size of a Set of those records.

## What changed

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

## Instrumented exchanges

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

## Bounds and alternatives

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

## Reproduction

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

## Compatibility checks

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

## Manual backup size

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

### What takes space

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

### Production download and preview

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
