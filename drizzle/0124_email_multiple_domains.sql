-- An org can register several support domains (for example one per community).
-- The old one-per-org rule was an inline UNIQUE on org_id; the domain itself is
-- now what must be unique, across every org, so a domain can never route mail
-- into two workspaces.
ALTER TABLE email_domains DROP CONSTRAINT IF EXISTS email_domains_org_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_email_domains_domain ON email_domains (domain);
