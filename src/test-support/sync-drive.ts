import { createHash } from "node:crypto";
import {
  HISTORY_NAME,
  PROJECTION_NAME,
} from "../adapters/drive/transfer/protocol.ts";
type Transfer = { path: string; up: number; down: number };
/** One closed synthetic appDataFolder shared by browser and Worker. */
export function createSyncDrive(
  initial: string,
  email: string,
  workerDelay?: (up: number, down: number) => Promise<void>,
) {
  const transfers: Transfer[] = [], workerTransfers: Transfer[] = [];
  const files = [{
    id: "history",
    name: HISTORY_NAME,
    version: 1,
    body: initial,
  }, { id: "projection", name: PROJECTION_NAME, version: 0, body: "" }];
  type File = typeof files[number];
  const metadata = (file: File) => ({
    id: file.id,
    name: file.name,
    version: String(file.version),
    mimeType: "application/json",
    modifiedTime: "2026-12-01T10:00:00.000Z",
  });
  const endpoint =
    (traffic: Transfer[]): typeof fetch => async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const fields = url.searchParams.get("fields");
      const info = (file: File) => ({
        ...metadata(file),
        ...(fields?.includes(",size")
          ? { size: String(Buffer.byteLength(file.body)) }
          : {}),
        ...(fields?.includes("sha256Checksum")
          ? {
            sha256Checksum: createHash("sha256").update(file.body).digest(
              "hex",
            ),
          }
          : {}),
      });
      const reply = async (path: string, response: string, request = "") => {
        const up = Buffer.byteLength(request),
          down = Buffer.byteLength(response);
        if (traffic === workerTransfers) await workerDelay?.(up, down);
        traffic.push({ path, up, down });
        return new Response(response, {
          headers: { "content-type": "application/json" },
        });
      };
      if (url.hostname === "oauth2.googleapis.com") {
        return reply(
          "token",
          JSON.stringify({ access_token: "mock-access", expires_in: 3600 }),
          String(init?.body),
        );
      }
      if (url.hostname !== "www.googleapis.com") throw Error("Unexpected host");
      if (url.pathname === "/drive/v3/about") {
        return reply(
          "about",
          JSON.stringify({ user: { emailAddress: email } }),
        );
      }
      if (
        url.pathname === "/drive/v3/files"
      ) {
        const query = url.searchParams.get("q");
        const matches = files.filter((f) =>
          f.version && (!query || query.includes(f.name))
        );
        return reply(
          "list",
          JSON.stringify({ files: matches.map(info) }),
        );
      }
      if (
        url.pathname === "/upload/drive/v3/files" && init?.method === "POST"
      ) {
        if (traffic !== transfers) throw Error("Unexpected server upload");
        const body = String(init.body), parts = body.split("\r\n");
        const file = files.find((f) =>
          !f.version && f.name === JSON.parse(parts[3]).name
        );
        if (!file) throw Error("Unexpected file creation");
        file.body = parts[7];
        file.version++;
        return reply("post-" + file.id, JSON.stringify(info(file)), body);
      }
      const file = files.find((f) => url.pathname.endsWith("/" + f.id));
      if (!file || !file.version) throw Error("Unknown mock file");
      if (init?.method === "PATCH") {
        if (
          url.pathname !== "/upload/drive/v3/files/" + file.id ||
          url.searchParams.get("uploadType") !== "media" ||
          traffic !== transfers
        ) throw Error("Unexpected update");
        file.body = String(init.body);
        file.version++;
        return reply("patch-" + file.id, JSON.stringify(info(file)), file.body);
      }
      if (url.searchParams.get("alt") !== "media") {
        throw Error("Unexpected download");
      }
      const range = new Headers(init?.headers).get("Range");
      if (range) {
        const indexes = /^bytes=([0-9]+)-([0-9]+)$/.exec(range);
        if (!indexes) throw Error("Unexpected range");
        const start = Number(indexes[1]), end = Number(indexes[2]);
        const bytes = Buffer.from(file.body);
        if (start > end || end >= bytes.length) {
          return new Response(null, { status: 416 });
        }
        const chunk = bytes.subarray(start, end + 1);
        traffic.push({ path: "range-" + file.id, up: 0, down: chunk.length });
        return new Response(chunk, {
          status: 206,
          headers: {
            "content-type": "application/json",
            "content-range": "bytes " + start + "-" + end + "/" + bytes.length,
          },
        });
      }
      return reply("get-" + file.id, file.body);
    };
  return {
    files,
    google: endpoint(workerTransfers),
    direct: endpoint(transfers),
    transfers,
    workerTransfers,
  };
}
