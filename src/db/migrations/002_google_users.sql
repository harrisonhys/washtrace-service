CREATE TABLE google_users (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
