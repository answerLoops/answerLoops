-- Before this change, sign-in matched users by email, so a person whose
-- provider address changed got a second row carrying the same provider
-- identity and kept using that newer row. Keep each identity on the row its
-- owner signed in to most recently (then the newest row, then the highest id),
-- so they land in the account they have been using. Earlier duplicates lose
-- only the identity; every user row and its data is preserved.
DO $$
BEGIN
  -- Writers wait until cleanup and index installation complete together.
  LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;

  WITH ranked_identities AS (
    SELECT id, row_number() OVER (
      PARTITION BY provider, provider_account_id
      ORDER BY last_login_at DESC NULLS LAST, created_at::timestamptz DESC, id DESC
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
