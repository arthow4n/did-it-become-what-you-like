-- Short-lived, content-free mutual exclusion for opted-in writers. No
-- financial data, Google file IDs, email addresses or tokens are stored.
CREATE TABLE drive_transfer_leases (
  account_hash TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
