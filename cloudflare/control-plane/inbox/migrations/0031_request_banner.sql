CREATE TABLE inbox_hidden_request_banners (
  room TEXT NOT NULL,
  person TEXT NOT NULL,
  PRIMARY KEY (room, person),
  FOREIGN KEY (room, person) REFERENCES inbox_members(room, person) ON DELETE CASCADE
);
