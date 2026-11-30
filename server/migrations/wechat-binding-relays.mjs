// Additive and idempotent: shared by upgrades, new databases and restarts.
export function ensureWechatBindingRelays(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wechat_binding_relays (
      state_hash TEXT PRIMARY KEY NOT NULL,
      instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
      app_id TEXT NOT NULL, return_url TEXT NOT NULL, client_state_cipher TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS wechat_binding_relay_expiry ON wechat_binding_relays(expires_at);
  `)
}
