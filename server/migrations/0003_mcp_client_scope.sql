ALTER TABLE mcp_oauth_clients ADD COLUMN scope TEXT NOT NULL DEFAULT 'bookkeeping:read bookkeeping:write';
