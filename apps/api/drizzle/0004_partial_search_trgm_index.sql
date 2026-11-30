-- TeamDesk Partial Trigram Index on Active Pages (0004_partial_search_trgm_index.sql)
-- Prevents soft-deleted pages in trash from bloating or being re-indexed in the plain_text GIN trigram index.

DROP INDEX IF EXISTS ix_pages_plain_text_unaccent_trgm;

CREATE INDEX ix_pages_plain_text_unaccent_trgm
  ON pages USING GIN (public.immutable_unaccent(plain_text) gin_trgm_ops)
  WHERE deleted_at IS NULL;
