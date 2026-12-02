-- Retain each provider identity on its oldest user, preserving every user row.
DO $$
BEGIN
  -- Writers wait until cleanup and index installation complete together.
  LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;

  WITH ranked_identities AS (
    SELECT id, row_number() OVER (
      PARTITION BY provider, provider_account_id
      ORDER BY created_at::timestamptz, id
    ) AS identity_rank
    FROM users
    WHERE provider IS NOT NULL AND provider_account_id IS NOT NULL
  )
  UPDATE users
  SET provider_account_id = NULL
  FROM ranked_identities
  WHERE users.id = ranked_identities.id AND ranked_identities.identity_rank > 1;

  CREATE UNIQUE INDEX IF NOT EXISTS users_provider_provider_account_id_unique
    ON users (provider, provider_account_id)
    WHERE provider IS NOT NULL AND provider_account_id IS NOT NULL;
END $$;
