-- A workspace on Pro or above can move the website chat to the bottom-left
-- corner of its pages instead of the bottom-right. This column is the owner's
-- choice.
--
-- NULL (the default) means right, so adding the column cannot move any live
-- widget until its owner chooses. Only 'left' is ever stored. Whether a
-- workspace's plan includes the feature is decided where the embed script's
-- settings are served (lib/widget/display-settings.ts), not here.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS widget_bubble_side TEXT;
