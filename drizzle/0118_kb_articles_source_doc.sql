-- The Notion page each Notion article came from. A Notion workspace syncs into
-- one source, so without this every page of it looks like the same document to
-- search, which limits how many results one document may give. Nullable with
-- no default, so adding it changes no stored row and needs no table rewrite.
-- Existing Notion articles stay null until their workspace syncs again.
ALTER TABLE kb_articles ADD COLUMN IF NOT EXISTS source_doc_id text;
