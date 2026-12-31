import { McpStore } from "./mcp-store.ts";
import { handleRequest } from "./server.ts";
import { SessionStore } from "./store.ts";

export type WorkerEnv = Env & {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ALLOWED_GOOGLE_EMAILS?: string;
  ENCRYPTION_SECRET?: string;
  DRIVE_TRANSFER_V1?: string;
};

export default {
  fetch(request, env) {
    return handleRequest(
      request,
      env,
      env.DB && new SessionStore(env.DB),
      fetch,
      env.DB && new McpStore(env.DB),
    );
  },
  async scheduled(_event, env) {
    const now = Date.now();
    await new SessionStore(env.DB).removeExpired(now);
    await new McpStore(env.DB).removeExpired(now).catch(() => undefined);
  },
} satisfies ExportedHandler<WorkerEnv>;
