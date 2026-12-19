-- A workspace on Pro or above can show small source links under each website
-- chat reply: up to three published knowledge-base pages the answer drew on.
-- This column is the owner's switch for that.
--
-- NULL (the default) and false mean off; only an explicit true turns it on, so
-- adding the column cannot change any live widget until its owner chooses.
-- Whether a workspace's plan includes the feature is decided where the chat
-- reads this value (lib/widget/source-links.ts), not here.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS widget_source_links_enabled BOOLEAN;
