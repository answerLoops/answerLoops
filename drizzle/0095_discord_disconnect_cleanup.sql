-- Disconnecting Discord used to remove only the org's Discord integration row
-- and leave its connected servers behind in discord_guilds. Those leftover
-- rows have no credential behind them, and they also stop any other org from
-- connecting the same server ("already connected to another org").
--
-- Disconnect now removes both together (deleteDiscordConnection). This removes
-- the server rows that earlier disconnects left behind: rows whose org has no
-- Discord integration row at all.
--
-- The default org (id 1) is excluded: a single-org, self-hosted install can
-- run its bot from environment variables with no integration row, and its
-- server rows are valid there.
DELETE FROM discord_guilds g
WHERE g.org_id <> 1
  AND NOT EXISTS (
    SELECT 1 FROM integrations i
    WHERE i.org_id = g.org_id AND i.platform = 'discord'
  );
