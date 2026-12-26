CREATE TABLE IF NOT EXISTS github_ticket_pull_requests (
  ticket_id integer NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  github_repo_id integer NOT NULL REFERENCES github_repos(id) ON DELETE CASCADE,
  pull_number integer NOT NULL CONSTRAINT github_ticket_pull_requests_positive_number CHECK (pull_number > 0),
  title text NOT NULL,
  state text NOT NULL CONSTRAINT github_ticket_pull_requests_valid_state CHECK (state IN ('open', 'closed', 'merged')),
  relationship text NOT NULL CONSTRAINT github_ticket_pull_requests_valid_relationship CHECK (relationship IN ('mentions', 'fixes')),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (ticket_id, github_repo_id, pull_number)
);

CREATE INDEX IF NOT EXISTS idx_github_ticket_pull_requests_repo_pull
  ON github_ticket_pull_requests (github_repo_id, pull_number);
