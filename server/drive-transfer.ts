import {
  type FileRevision,
  HISTORY_NAME,
  mediaHash,
  PROJECTION_NAME,
  RETIREMENT_NAME,
  type Transfer,
} from "../src/adapters/drive/transfer/protocol.ts";
import { hashSessionToken, randomToken } from "./crypto.ts";
import { readDriveMedia, rebuildTransfer } from "./drive-transfer-body.ts";
import type { SessionStore } from "./store.ts";

// Drive v2 exposes an actual per-file ETag. A v3 version or checksum
// is not an HTTP ETag. Never retry a failed precondition unconditionally.
const DRIVE = "https://www.googleapis.com/drive/v2/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v2/files";
const FIELDS =
  "id,title,appDataContents,version,mimeType,modifiedDate,etag,sha256Checksum";
const LEASE_MS = 60_000;
type Metadata = FileRevision & {
  title: string;
  appDataContents: boolean;
  mimeType: string;
  modifiedDate: string;
  etag: string;
  sha256Checksum?: string;
};
class TransferError {
  constructor(readonly status: number) {}
}
function checkStatus(response: Response) {
  if (!response.ok) {
    throw new TransferError(
      [401, 403, 409, 412, 413, 429].includes(response.status)
        ? response.status
        : response.status === 404
        ? 409
        : 502,
    );
  }
}
type Google = (url: string, init?: RequestInit) => Promise<Response>;
// Only use IDs obtained by listing the fixed appData names. Reject partial
// lists, duplicates, retirement and a stale history even for projection writes.
async function currentFile(
  google: Google,
  history: FileRevision,
  projection?: FileRevision,
) {
  const names = [HISTORY_NAME, RETIREMENT_NAME];
  if (projection) names.push(PROJECTION_NAME);
  const url = new URL(DRIVE);
  url.search = new URLSearchParams({
    spaces: "appDataFolder",
    q: "(" + names.map((name) => "title = '" + name + "'").join(" or ") +
      ") and trashed = false",
    maxResults: "10",
    fields: "nextPageToken,incompleteSearch,items(" + FIELDS + ")",
  }).toString();
  const response = await google(url.href);
  checkStatus(response);
  const list = await response.json<
    { items?: Metadata[]; nextPageToken?: string; incompleteSearch?: boolean }
  >();
  if (
    !Array.isArray(list?.items) || list.nextPageToken || list.incompleteSearch
  ) throw new TransferError(502);
  if (list.items.some((f) => f.title === RETIREMENT_NAME)) {
    throw new TransferError(410);
  }
  const exact = (name: string, revision: FileRevision) => {
    const files = list.items!.filter((file) => file.title === name);
    if (
      files.length !== 1 || files[0].mimeType !== "application/json" ||
      files[0].appDataContents !== true || files[0].id !== revision.id ||
      files[0].version !== revision.version
    ) throw new TransferError(409);
    return files[0];
  };
  const ledger = exact(HISTORY_NAME, history);
  return projection ? exact(PROJECTION_NAME, projection) : ledger;
}
export function transferSession(sessionHash: string) {
  // A different tab may have replaced the cookie after authorization.
  return hashSessionToken("drive-transfer-v1:" + sessionHash);
}
export async function publishTransfer(
  input: Transfer,
  email: string,
  sessionHash: string,
  accessToken: string,
  store: SessionStore,
  fetcher: typeof fetch,
  headers: Headers,
): Promise<Response> {
  const fail = (status: number) =>
    Response.json({ error: "transfer_failed" }, { status, headers });
  const account = await hashSessionToken(email.trim().toLowerCase());
  const holder = randomToken(), now = Date.now(), expires = now + LEASE_MS;
  const google: Google = (url, init) =>
    fetcher(url, {
      ...init,
      headers: { Authorization: "Bearer " + accessToken, ...init?.headers },
      // workerd supports manual or follow. checkStatus rejects all redirects.
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
    });
  // Direct and older writers don't take this lease. Check Drive on both
  // sides of reconstruction and again after upload.
  if (!await store.takeDriveLease(account, holder, now, expires)) {
    return fail(409);
  }
  let uncertain = false;
  try {
    const before = await currentFile(google, input.history, input.projection);
    const id = encodeURIComponent(before.id);
    const download = async () => {
      const response = await google(DRIVE + "/" + id + "?alt=media");
      checkStatus(response);
      return readDriveMedia(response);
    };
    const base = input.data.kind === "delta" ? await download() : undefined;
    let body: Uint8Array<ArrayBuffer>;
    try {
      body = await rebuildTransfer(input, base);
    } catch {
      return fail(422);
    }
    const checked = await currentFile(google, input.history, input.projection);
    if (!await store.isActiveSession(sessionHash, email, Date.now())) {
      return fail(401);
    }
    if (
      Date.now() + 15000 >= expires || before.etag !== checked.etag ||
      typeof checked.etag !== "string" ||
      !/^"[\x21\x23-\x7e]{1,256}"$/.test(checked.etag)
    ) return fail(409);
    uncertain = true;
    const upload = await google(
      UPLOAD + "/" + id + "?uploadType=media&newRevision=true&fields=" + FIELDS,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "If-Match": checked.etag,
        },
        body,
      },
    );
    // A timeout or 5xx can hide a committed write. Leave the lease to expire.
    uncertain = upload.status >= 500;
    checkStatus(upload);
    const written = await upload.json<Metadata>();
    if (
      written.id !== before.id || written.title !== before.title ||
      typeof written.version !== "string" ||
      !/^[0-9]{1,24}$/.test(written.version) ||
      BigInt(written.version) <= BigInt(before.version)
    ) return fail(409);
    const latest = input.projection
      ? await currentFile(google, input.history, written)
      : await currentFile(google, written);
    const hash = latest.sha256Checksum ?? await mediaHash(await download());
    if (hash !== input.targetHash) return fail(409);
    return Response.json({
      id: latest.id,
      version: latest.version,
      name: latest.title,
      mimeType: latest.mimeType,
      modifiedTime: latest.modifiedDate,
      sha256Checksum: hash,
    }, { headers });
  } catch (error) {
    return fail(error instanceof TransferError ? error.status : 502);
  } finally {
    if (!uncertain) {
      await store.releaseDriveLease(account, holder).catch(() => undefined);
    }
  }
}
