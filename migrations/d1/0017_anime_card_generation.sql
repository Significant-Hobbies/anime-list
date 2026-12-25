-- Card and filter edits invalidate Worker caches without discarding the
-- ranking summary. Changes to ranking inputs still clear it through 0016.
CREATE TRIGGER anime_card_update AFTER UPDATE OF
  url,type,episodes,aired_from,aired_to,scored_by,rank,status,popularity,
  members,favorites,year,season,image,demographics ON anime_data
WHEN OLD.url IS NOT NEW.url OR OLD.type IS NOT NEW.type OR OLD.episodes IS NOT NEW.episodes
  OR OLD.aired_from IS NOT NEW.aired_from OR OLD.aired_to IS NOT NEW.aired_to
  OR OLD.scored_by IS NOT NEW.scored_by OR OLD.rank IS NOT NEW.rank OR OLD.status IS NOT NEW.status
  OR OLD.popularity IS NOT NEW.popularity OR OLD.members IS NOT NEW.members
  OR OLD.favorites IS NOT NEW.favorites OR OLD.year IS NOT NEW.year OR OLD.season IS NOT NEW.season
  OR OLD.image IS NOT NEW.image OR OLD.demographics IS NOT NEW.demographics
BEGIN
  UPDATE anime_search_summary SET generation = generation + 1 WHERE singleton=1;
END;
