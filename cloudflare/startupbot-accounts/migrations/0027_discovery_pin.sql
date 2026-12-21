CREATE TABLE discovery_pin (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  links TEXT NOT NULL CHECK(json_valid(links) AND json_type(links)='object'),
  expires INTEGER NOT NULL
);
