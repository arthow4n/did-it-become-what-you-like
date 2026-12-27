import type { EncryptedData } from "./crypto.ts";

export type McpApiKeyMetadata = {
  readonly keyId: string;
  readonly keyPrefix: string;
  readonly userEmail: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
};

export type McpApiKeyRow = McpApiKeyMetadata & EncryptedData & {
  readonly keyHash: string;
};

export type McpOAuthClientRow = {
  readonly clientId: string;
  readonly clientName: string;
  readonly scope: string;
  readonly redirectUris: readonly string[];
  readonly tokenEndpointAuthMethod: string;
  readonly createdAt: number;
};

export type McpOAuthCodeRow = {
  readonly codeHash: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly scope: string;
  readonly resource: string | null;
  readonly keyId: string;
  readonly expiresAt: number;
};

export type McpOAuthTokenRow = {
  readonly tokenHash: string;
  readonly tokenType: "access" | "refresh";
  readonly familyId: string;
  readonly clientId: string;
  readonly keyId: string;
  readonly scope: string;
  readonly resource: string | null;
  readonly expiresAt: number;
};

export type McpAccessTokenWithKey = {
  readonly tokenHash: string;
  readonly familyId: string;
  readonly clientId: string;
  readonly scope: string;
  readonly resource: string | null;
  readonly expiresAt: number;
  readonly keyId: string;
  readonly userEmail: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly lastUsedAt: number | null;
};

export type McpInboxRow = {
  readonly opId: string;
  readonly userEmail: string;
  readonly generation: number;
  readonly opType: string;
  readonly payload: string;
  readonly idempotencyKey: string | null;
  readonly createdAt: string;
  readonly createdAtMs: number;
};

export function normalizeUserEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isMissingMcpTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such table:\s*mcp_/i.test(message);
}

type RawKeyRow = {
  key_id: string;
  key_hash: string;
  key_prefix: string;
  user_email: string;
  ciphertext: string;
  iv: string;
  created_at: number;
  last_used_at: number | null;
};

type RawClientRow = {
  client_id: string;
  client_name: string;
  scope: string;
  redirect_uris: string;
  token_endpoint_auth_method: string;
  created_at: number;
};

type RawCodeRow = {
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  resource: string | null;
  key_id: string;
  expires_at: number;
};

type RawTokenWithKeyRow = {
  token_hash: string;
  family_id: string;
  client_id: string;
  scope: string;
  resource: string | null;
  expires_at: number;
  key_id: string;
  user_email: string;
  ciphertext: string;
  iv: string;
  last_used_at: number | null;
};

type RawInboxRow = {
  op_id: string;
  user_email: string;
  generation: number;
  op_type: string;
  payload: string;
  idempotency_key: string | null;
  created_at: string;
  created_at_ms: number;
};

function mapKeyRow(row: RawKeyRow): McpApiKeyRow {
  return {
    keyId: row.key_id,
    keyHash: row.key_hash,
    keyPrefix: row.key_prefix,
    userEmail: row.user_email,
    ciphertext: row.ciphertext,
    iv: row.iv,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

function mapInboxRow(row: RawInboxRow): McpInboxRow {
  return {
    opId: row.op_id,
    userEmail: row.user_email,
    generation: row.generation,
    opType: row.op_type,
    payload: row.payload,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
    createdAtMs: row.created_at_ms,
  };
}

export class McpStore {
  constructor(private readonly db: D1Database) {}

  async getKeyForUser(userEmail: string): Promise<McpApiKeyMetadata | null> {
    const email = normalizeUserEmail(userEmail);
    const row = await this.db.prepare(
      `SELECT key_id, key_prefix, user_email, created_at, last_used_at
       FROM mcp_api_keys
       WHERE user_email = ?
       LIMIT 1`,
    ).bind(email).first<{
      key_id: string;
      key_prefix: string;
      user_email: string;
      created_at: number;
      last_used_at: number | null;
    }>();
    if (!row) return null;
    return {
      keyId: row.key_id,
      keyPrefix: row.key_prefix,
      userEmail: row.user_email,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    };
  }

  async replaceKeyForUser(
    userEmail: string,
    record: {
      readonly keyId: string;
      readonly keyHash: string;
      readonly keyPrefix: string;
      readonly ciphertext: string;
      readonly iv: string;
      readonly createdAt: number;
    },
  ): Promise<void> {
    const email = normalizeUserEmail(userEmail);
    await this.db.batch([
      this.db.prepare(
        `DELETE FROM mcp_oauth_codes
         WHERE key_id IN (SELECT key_id FROM mcp_api_keys WHERE user_email = ?)`,
      ).bind(email),
      this.db.prepare(
        `DELETE FROM mcp_oauth_tokens
         WHERE key_id IN (SELECT key_id FROM mcp_api_keys WHERE user_email = ?)`,
      ).bind(email),
      this.db.prepare("DELETE FROM mcp_api_keys WHERE user_email = ?").bind(
        email,
      ),
      this.db.prepare(
        `INSERT INTO mcp_api_keys
         (key_id, key_hash, key_prefix, user_email, ciphertext, iv, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).bind(
        record.keyId,
        record.keyHash,
        record.keyPrefix,
        email,
        record.ciphertext,
        record.iv,
        record.createdAt,
      ),
    ]);
  }

  async revokeKeyForUser(userEmail: string): Promise<void> {
    const email = normalizeUserEmail(userEmail);
    await this.db.batch([
      this.db.prepare(
        `DELETE FROM mcp_oauth_codes
         WHERE key_id IN (SELECT key_id FROM mcp_api_keys WHERE user_email = ?)`,
      ).bind(email),
      this.db.prepare(
        `DELETE FROM mcp_oauth_tokens
         WHERE key_id IN (SELECT key_id FROM mcp_api_keys WHERE user_email = ?)`,
      ).bind(email),
      this.db.prepare("DELETE FROM mcp_api_keys WHERE user_email = ?").bind(
        email,
      ),
    ]);
  }

  async updateRefreshTokenForUser(
    userEmail: string,
    encrypted: EncryptedData,
  ): Promise<void> {
    const email = normalizeUserEmail(userEmail);
    await this.db.prepare(
      `UPDATE mcp_api_keys
       SET ciphertext = ?, iv = ?
       WHERE user_email = ?`,
    ).bind(encrypted.ciphertext, encrypted.iv, email).run();
  }

  async getKeyByHash(keyHash: string): Promise<McpApiKeyRow | null> {
    const row = await this.db.prepare(
      `SELECT key_id, key_hash, key_prefix, user_email, ciphertext, iv, created_at, last_used_at
       FROM mcp_api_keys
       WHERE key_hash = ?`,
    ).bind(keyHash).first<RawKeyRow>();
    return row ? mapKeyRow(row) : null;
  }

  async getKeyById(keyId: string): Promise<McpApiKeyRow | null> {
    const row = await this.db.prepare(
      `SELECT key_id, key_hash, key_prefix, user_email, ciphertext, iv, created_at, last_used_at
       FROM mcp_api_keys
       WHERE key_id = ?`,
    ).bind(keyId).first<RawKeyRow>();
    return row ? mapKeyRow(row) : null;
  }

  async touchKeyLastUsed(keyId: string, now: number): Promise<void> {
    await this.db.prepare(
      "UPDATE mcp_api_keys SET last_used_at = ? WHERE key_id = ?",
    ).bind(now, keyId).run();
  }

  async saveClient(client: McpOAuthClientRow): Promise<void> {
    await this.db.prepare(
      `INSERT INTO mcp_oauth_clients
       (client_id, client_name, scope, redirect_uris, token_endpoint_auth_method, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      client.clientId,
      client.clientName,
      client.scope,
      JSON.stringify(client.redirectUris),
      client.tokenEndpointAuthMethod,
      client.createdAt,
    ).run();
  }

  async getClient(clientId: string): Promise<McpOAuthClientRow | null> {
    const row = await this.db.prepare(
      `SELECT client_id, client_name, scope, redirect_uris, token_endpoint_auth_method, created_at
       FROM mcp_oauth_clients
       WHERE client_id = ?`,
    ).bind(clientId).first<RawClientRow>();
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.redirect_uris) as unknown;
      if (
        !Array.isArray(parsed) ||
        !parsed.every((item) => typeof item === "string")
      ) {
        return null;
      }
      return {
        clientId: row.client_id,
        clientName: row.client_name,
        scope: row.scope,
        redirectUris: parsed,
        tokenEndpointAuthMethod: row.token_endpoint_auth_method,
        createdAt: row.created_at,
      };
    } catch {
      return null;
    }
  }

  async saveAuthCode(code: McpOAuthCodeRow): Promise<void> {
    await this.db.prepare(
      `INSERT INTO mcp_oauth_codes
       (code_hash, client_id, redirect_uri, code_challenge, scope, resource, key_id, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      code.codeHash,
      code.clientId,
      code.redirectUri,
      code.codeChallenge,
      code.scope,
      code.resource,
      code.keyId,
      code.expiresAt,
    ).run();
  }

  async consumeAuthCode(
    codeHash: string,
    now: number,
  ): Promise<McpOAuthCodeRow | null> {
    const row = await this.db.prepare(
      `DELETE FROM mcp_oauth_codes
       WHERE code_hash = ? AND expires_at > ?
       RETURNING code_hash, client_id, redirect_uri, code_challenge, scope, resource, key_id, expires_at`,
    ).bind(codeHash, now).first<RawCodeRow>();
    if (!row) return null;
    return {
      codeHash: row.code_hash,
      clientId: row.client_id,
      redirectUri: row.redirect_uri,
      codeChallenge: row.code_challenge,
      scope: row.scope,
      resource: row.resource,
      keyId: row.key_id,
      expiresAt: row.expires_at,
    };
  }

  async saveTokenPair(
    accessRow: McpOAuthTokenRow,
    refreshRow: McpOAuthTokenRow,
  ): Promise<void> {
    await this.db.batch([
      this.db.prepare(
        `INSERT INTO mcp_oauth_tokens
         (token_hash, token_type, family_id, client_id, key_id, scope, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        accessRow.tokenHash,
        accessRow.tokenType,
        accessRow.familyId,
        accessRow.clientId,
        accessRow.keyId,
        accessRow.scope,
        accessRow.resource,
        accessRow.expiresAt,
      ),
      this.db.prepare(
        `INSERT INTO mcp_oauth_tokens
         (token_hash, token_type, family_id, client_id, key_id, scope, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        refreshRow.tokenHash,
        refreshRow.tokenType,
        refreshRow.familyId,
        refreshRow.clientId,
        refreshRow.keyId,
        refreshRow.scope,
        refreshRow.resource,
        refreshRow.expiresAt,
      ),
    ]);
  }

  async getAccessTokenWithKey(
    tokenHash: string,
    now: number,
  ): Promise<McpAccessTokenWithKey | null> {
    const row = await this.db.prepare(
      `SELECT t.token_hash, t.family_id, t.client_id, t.scope, t.resource, t.expires_at,
              k.key_id, k.user_email, k.ciphertext, k.iv, k.last_used_at
       FROM mcp_oauth_tokens t
       INNER JOIN mcp_api_keys k ON k.key_id = t.key_id
       WHERE t.token_hash = ? AND t.token_type = 'access' AND t.expires_at > ?`,
    ).bind(tokenHash, now).first<RawTokenWithKeyRow>();
    if (!row) return null;
    return {
      tokenHash: row.token_hash,
      familyId: row.family_id,
      clientId: row.client_id,
      scope: row.scope,
      resource: row.resource,
      expiresAt: row.expires_at,
      keyId: row.key_id,
      userEmail: row.user_email,
      ciphertext: row.ciphertext,
      iv: row.iv,
      lastUsedAt: row.last_used_at,
    };
  }

  async getRefreshTokenWithKey(
    refreshHash: string,
    now: number,
  ): Promise<McpAccessTokenWithKey | null> {
    const row = await this.db.prepare(
      `SELECT t.token_hash, t.family_id, t.client_id, t.scope, t.resource, t.expires_at,
              k.key_id, k.user_email, k.ciphertext, k.iv, k.last_used_at
       FROM mcp_oauth_tokens t
       INNER JOIN mcp_api_keys k ON k.key_id = t.key_id
       WHERE t.token_hash = ? AND t.token_type = 'refresh' AND t.expires_at > ?`,
    ).bind(refreshHash, now).first<RawTokenWithKeyRow>();
    if (!row) return null;
    return {
      tokenHash: row.token_hash,
      familyId: row.family_id,
      clientId: row.client_id,
      scope: row.scope,
      resource: row.resource,
      expiresAt: row.expires_at,
      keyId: row.key_id,
      userEmail: row.user_email,
      ciphertext: row.ciphertext,
      iv: row.iv,
      lastUsedAt: row.last_used_at,
    };
  }

  async rotateRefreshToken(
    refreshHash: string,
    nextAccess: McpOAuthTokenRow,
    nextRefresh: McpOAuthTokenRow,
    now: number,
  ): Promise<boolean> {
    // D1 batch is transactional: only one concurrent refresh can consume refreshHash
    // and only if the parent key still exists.
    const [consumed] = await this.db.batch([
      this.db.prepare(
        `UPDATE mcp_oauth_tokens SET token_type = 'used'
         WHERE token_hash = ? AND token_type = 'refresh' AND expires_at > ?
           AND EXISTS (SELECT 1 FROM mcp_api_keys WHERE key_id = ?)`,
      ).bind(refreshHash, now, nextAccess.keyId),
      this.db.prepare(
        `INSERT INTO mcp_oauth_tokens
         (token_hash, token_type, family_id, client_id, key_id, scope, resource, expires_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE changes() = 1`,
      ).bind(
        nextAccess.tokenHash,
        nextAccess.tokenType,
        nextAccess.familyId,
        nextAccess.clientId,
        nextAccess.keyId,
        nextAccess.scope,
        nextAccess.resource,
        nextAccess.expiresAt,
      ),
      this.db.prepare(
        `INSERT INTO mcp_oauth_tokens
         (token_hash, token_type, family_id, client_id, key_id, scope, resource, expires_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM mcp_oauth_tokens WHERE token_hash = ?)`,
      ).bind(
        nextRefresh.tokenHash,
        nextRefresh.tokenType,
        nextRefresh.familyId,
        nextRefresh.clientId,
        nextRefresh.keyId,
        nextRefresh.scope,
        nextRefresh.resource,
        nextRefresh.expiresAt,
        nextAccess.tokenHash,
      ),
    ]);
    return consumed.meta.changes === 1;
  }

  // Retain spent refresh hashes until expiry so a replay (including a
  // concurrent rotation loser) can invalidate its own family only.
  async revokeReplayedRefresh(
    hash: string,
    clientId: string,
    now: number,
  ): Promise<void> {
    await this.db.prepare(
      `DELETE FROM mcp_oauth_tokens WHERE family_id IN (
         SELECT family_id FROM mcp_oauth_tokens WHERE token_hash = ?
         AND token_type = 'used' AND expires_at > ? AND (? = '' OR client_id = ?)
       )`,
    ).bind(hash, now, clientId, clientId).run();
  }

  async revokeTokenByHash(tokenHash: string, clientId = ""): Promise<void> {
    await this.db.prepare(
      `DELETE FROM mcp_oauth_tokens
       WHERE family_id IN (
         SELECT family_id FROM mcp_oauth_tokens WHERE token_hash = ? AND (? = '' OR client_id = ?)
       )`,
    ).bind(tokenHash, clientId, clientId).run();
  }

  async removeExpired(now: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM mcp_oauth_codes WHERE expires_at <= ?").bind(
        now,
      ),
      this.db.prepare("DELETE FROM mcp_oauth_tokens WHERE expires_at <= ?")
        .bind(now),
    ]);
  }

  async listInbox(userEmail: string, limit = 1000): Promise<McpInboxRow[]> {
    const email = normalizeUserEmail(userEmail);
    const boundedLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    const result = await this.db.prepare(
      `SELECT op_id, user_email, generation, op_type, payload, idempotency_key, created_at, created_at_ms
       FROM mcp_inbox
       WHERE user_email = ?
       ORDER BY created_at_ms ASC, op_id ASC
       LIMIT ?`,
    ).bind(email, boundedLimit).all<RawInboxRow>();
    return (result.results ?? []).map(mapInboxRow);
  }

  async countInbox(userEmail: string): Promise<number> {
    const email = normalizeUserEmail(userEmail);
    const row = await this.db.prepare(
      "SELECT COUNT(*) as count FROM mcp_inbox WHERE user_email = ?",
    ).bind(email).first<{ count: number }>();
    return Number(row?.count ?? 0);
  }

  async findInboxByIdempotency(
    userEmail: string,
    idempotencyKey: string,
  ): Promise<McpInboxRow | null> {
    const email = normalizeUserEmail(userEmail);
    const row = await this.db.prepare(
      `SELECT op_id, user_email, generation, op_type, payload, idempotency_key, created_at, created_at_ms
       FROM mcp_inbox
       WHERE user_email = ? AND idempotency_key = ?
       LIMIT 1`,
    ).bind(email, idempotencyKey).first<RawInboxRow>();
    return row ? mapInboxRow(row) : null;
  }

  async insertInboxOp(row: McpInboxRow): Promise<void> {
    const email = normalizeUserEmail(row.userEmail);
    await this.db.prepare(
      `INSERT INTO mcp_inbox
       (op_id, user_email, generation, op_type, payload, idempotency_key, created_at, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      row.opId,
      email,
      row.generation,
      row.opType,
      row.payload,
      row.idempotencyKey,
      row.createdAt,
      row.createdAtMs,
    ).run();
  }

  async deleteInboxOp(userEmail: string, opId: string): Promise<boolean> {
    const email = normalizeUserEmail(userEmail);
    const result = await this.db.prepare(
      "DELETE FROM mcp_inbox WHERE user_email = ? AND op_id = ?",
    ).bind(email, opId).run();
    return result.meta.changes > 0;
  }

  async acknowledgeInboxOps(
    userEmail: string,
    opIds: readonly string[],
  ): Promise<number> {
    const email = normalizeUserEmail(userEmail);
    const unique = [...new Set(opIds.filter((id) => id.trim().length > 0))];
    if (unique.length === 0) return 0;
    const statements = unique.map((opId) =>
      this.db.prepare(
        "DELETE FROM mcp_inbox WHERE user_email = ? AND op_id = ?",
      ).bind(email, opId)
    );
    const results = await this.db.batch(statements);
    return results.reduce((sum, entry) => sum + (entry.meta.changes ?? 0), 0);
  }

  async clearInbox(userEmail: string): Promise<number> {
    const email = normalizeUserEmail(userEmail);
    const result = await this.db.prepare(
      "DELETE FROM mcp_inbox WHERE user_email = ?",
    ).bind(email).run();
    return result.meta.changes ?? 0;
  }
}
