-- Public ranking inputs only. A changed catalog cannot publish an older build.
CREATE TABLE anime_search_summary (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  generation INTEGER NOT NULL,
  model INTEGER,
  payload TEXT
);
INSERT INTO anime_search_summary(singleton, generation) VALUES(1, 1);
CREATE TRIGGER anime_summary_insert AFTER INSERT ON anime_data BEGIN
  UPDATE anime_search_summary SET generation = generation + 1, payload = NULL;
END;
CREATE TRIGGER anime_summary_delete AFTER DELETE ON anime_data BEGIN
  UPDATE anime_search_summary SET generation = generation + 1, payload = NULL;
END;
CREATE TRIGGER anime_summary_update AFTER UPDATE OF mal_id,title,title_english,score,genres,themes,synopsis ON anime_data
WHEN OLD.mal_id IS NOT NEW.mal_id OR OLD.title IS NOT NEW.title OR OLD.title_english IS NOT NEW.title_english
  OR OLD.score IS NOT NEW.score OR OLD.genres IS NOT NEW.genres OR OLD.themes IS NOT NEW.themes OR OLD.synopsis IS NOT NEW.synopsis
BEGIN
  UPDATE anime_search_summary SET generation = generation + 1, payload = NULL;
END;
