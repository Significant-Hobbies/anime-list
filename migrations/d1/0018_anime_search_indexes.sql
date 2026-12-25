-- Match the default popularity predicate in readDefaults. Only eligible
-- titles need index entries. Keep the general year index for custom filters.
CREATE INDEX idx_anime_default_window ON anime_data(year, score)
WHERE members >= 100000 OR lower(status) = 'currently airing';

-- Read the public relationship graph in group order without sorting it
-- or visiting the edge table for every relation.
CREATE INDEX idx_anime_franchise_groups
ON assistant_franchise_edges(target_type, source_id / 128, source_id, target_id, relation);
