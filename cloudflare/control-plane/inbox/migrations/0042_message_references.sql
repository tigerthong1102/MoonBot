-- A forwarded attachment points directly at one published post. Deleting that
-- post also retires its links. Removing an intermediate link leaves the rest.
ALTER TABLE inbox_posts ADD COLUMN file_source INTEGER REFERENCES inbox_posts(seq) ON DELETE CASCADE;
CREATE INDEX inbox_file_links ON inbox_posts(file_source) WHERE file_source IS NOT NULL;
