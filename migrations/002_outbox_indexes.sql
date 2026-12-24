CREATE INDEX outbox_entity_idx ON outbox(kind,entity_id,published_at DESC);
CREATE INDEX outbox_published_idx ON outbox(published_at) WHERE published_at IS NOT NULL;
