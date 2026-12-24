-- The review queue now also captures unseen questions from Discord's /ask
-- command ('discord') and from the Agent API and MCP generate_answer tool
-- ('agent_api'), alongside ticket channels ('ticket') and the website widget
-- ('widget'). The source check is replaced to allow them; every existing row
-- keeps its meaning. Dropped and re-added, so the migration is safe to re-run.
ALTER TABLE kb_review_items DROP CONSTRAINT IF EXISTS kb_review_items_source_check;
--> statement-breakpoint
ALTER TABLE kb_review_items
  ADD CONSTRAINT kb_review_items_source_check CHECK (source IN ('ticket', 'widget', 'discord', 'agent_api'));
