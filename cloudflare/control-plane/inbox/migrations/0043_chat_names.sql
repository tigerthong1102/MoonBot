-- Public names are opt-in and separate from the private account profile.
ALTER TABLE inbox_twin_handles ADD COLUMN display_name TEXT;
ALTER TABLE inbox_twin_handles ADD COLUMN twin_name TEXT;
CREATE TRIGGER inbox_names_changed AFTER UPDATE OF display_name,twin_name ON inbox_twin_handles
WHEN OLD.display_name IS NOT NEW.display_name OR OLD.twin_name IS NOT NEW.twin_name
BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE id IN
    (SELECT room FROM inbox_members WHERE person=NEW.owner AND state='active');
END;
