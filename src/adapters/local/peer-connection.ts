import {
  adapterError,
  type LocalPort,
  type OperationOptions,
} from "../ports/index.ts";
import { IndexedDbLocalRepository } from "./repository.ts";

// Keep the installed key. The original connection establishes the identity;
// a worker must never operate on a replacement database opened by the same name.
const DATABASE_ID_KEY = "sync-worker-database-id";

export type PeerDatabaseIdentity = {
  readonly databaseName: string;
  readonly databaseId: string;
  readonly deviceId: string;
};

export async function identifyLocalDatabase(
  local: LocalPort,
  databaseName: string,
  deviceId: string,
  options?: OperationOptions,
): Promise<PeerDatabaseIdentity> {
  const databaseId = await local.transaction("readwrite", async (tx) => {
    const current = await tx.get("settings", DATABASE_ID_KEY);
    if (typeof current === "string") return current;
    const id = crypto.randomUUID();
    await tx.put("settings", DATABASE_ID_KEY, id);
    return id;
  }, options);
  return { databaseName, databaseId, deviceId };
}

export async function openVerifiedLocalPeer(
  identity: PeerDatabaseIdentity,
  options?: OperationOptions,
): Promise<IndexedDbLocalRepository> {
  const repository = await IndexedDbLocalRepository.connect(
    identity.databaseName,
    identity.deviceId,
  );
  try {
    const databaseId = await repository.transaction(
      "readonly",
      (tx) => tx.get("settings", DATABASE_ID_KEY),
      options,
    );
    if (databaseId !== identity.databaseId) {
      throw adapterError("unavailable", "local.peer.database-changed");
    }
    return repository;
  } catch (error) {
    repository.close();
    throw error;
  }
}
