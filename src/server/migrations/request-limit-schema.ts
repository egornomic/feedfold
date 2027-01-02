export const requestLimitSchema = `
    CREATE TABLE auth_rate_limits (
        key_hash TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
    );
    CREATE INDEX auth_rate_limits_reset_at_idx ON auth_rate_limits(reset_at);`;
