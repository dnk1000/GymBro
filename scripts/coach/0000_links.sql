CREATE TABLE links (
  subject TEXT PRIMARY KEY NOT NULL,
  payload TEXT,
  lease TEXT NOT NULL,
  until_ms INTEGER NOT NULL
);
