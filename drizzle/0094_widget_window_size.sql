-- A workspace on Pro or above can make the website chat window larger:
-- small (today's size), medium or large. This column is the owner's choice.
--
-- NULL (the default) means small, so adding the column cannot change any live
-- widget until its owner chooses. Only 'medium' and 'large' are ever stored.
-- Whether a workspace's plan includes the feature is decided where the embed
-- script's settings are served (lib/widget/display-settings.ts), not here.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS widget_window_size TEXT;
