CREATE TABLE mcp_api_keys (
  key_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  user_email TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT,
  key_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE mcp_oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  token_type TEXT NOT NULL,
  family_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE mcp_inbox (
  op_id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  generation INTEGER NOT NULL,
  op_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX mcp_api_keys_user_email ON mcp_api_keys(user_email);
CREATE INDEX mcp_oauth_codes_expiry ON mcp_oauth_codes(expires_at);
CREATE INDEX mcp_oauth_codes_key_id ON mcp_oauth_codes(key_id);
CREATE INDEX mcp_oauth_tokens_expiry ON mcp_oauth_tokens(expires_at);
CREATE INDEX mcp_oauth_tokens_key_id ON mcp_oauth_tokens(key_id);
CREATE INDEX mcp_oauth_tokens_family_id ON mcp_oauth_tokens(family_id);
CREATE INDEX mcp_inbox_user_created ON mcp_inbox(user_email, created_at_ms);
CREATE INDEX mcp_inbox_user_idempotency ON mcp_inbox(user_email, idempotency_key);
