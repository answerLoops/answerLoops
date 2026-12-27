-- The dashboard preview looks up the newest inbound reply for each displayed ticket.
CREATE INDEX IF NOT EXISTS idx_ticket_replies_latest_customer
  ON ticket_replies (ticket_id, id DESC) WHERE author_role = 'customer';
