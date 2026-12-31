import { readdir, readFile } from "node:fs/promises";
import { Miniflare, type WorkerOptions } from "miniflare";
import { McpStore } from "./mcp-store.ts";
import { SessionStore } from "./store.ts";

export async function createTestDatabase(worker?: WorkerOptions) {
  const runtime = new Miniflare({
    workers: [
      worker ?? {
        config: {
          name: "test",
          compatibilityDate: "2026-11-17",
          manifest: {
            mainModule: "main.js",
            modules: {
              "main.js": {
                type: "esm",
                contents:
                  "export default { fetch() { return new Response(null); } }",
              },
            },
          },
          env: { DB: { type: "d1", id: "test-database" } },
        },
      },
    ],
  });
  const db = await runtime.getD1Database("DB");
  const migrationFiles = (await readdir("server/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of migrationFiles) {
    const sql = await readFile(`server/migrations/${file}`, "utf8");
    await db.batch(
      sql.split(";").filter((part) => part.trim()).map((part) =>
        db.prepare(part)
      ),
    );
  }
  return {
    runtime,
    db,
    store: new SessionStore(db),
    mcpStore: new McpStore(db),
    dispose: () => runtime.dispose(),
  };
}
