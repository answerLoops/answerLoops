-- Daily totals of how this instance's own site chat (SITE_CHAT_WIDGET_ID) is
-- used: how often the bubble was shown, opened and asked a question. Totals
-- only. No visitor identity, question text or page address is stored.
--
--   day    UTC date of the count.
--   area   'website' or 'docs'.
--   event  'shown', 'opened', 'asked_typed', 'asked_starter' or 'follow_up'.
--   count  page views that reached the step that day.
CREATE TABLE IF NOT EXISTS widget_usage_daily (
  day   date    NOT NULL,
  area  text    NOT NULL,
  event text    NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, area, event)
);
