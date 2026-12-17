CREATE TABLE packs (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version > 0),
  document TEXT NOT NULL CHECK (json_valid(document))
) STRICT;
CREATE TABLE media (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('image', 'audio')),
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0)
) STRICT;
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  join_code TEXT NOT NULL UNIQUE,
  is_current INTEGER NOT NULL CHECK (is_current IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot))
) STRICT;
CREATE UNIQUE INDEX one_current_session ON sessions(is_current) WHERE is_current = 1;
CREATE TABLE players (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  admitted INTEGER NOT NULL CHECK (admitted IN (0, 1)),
  PRIMARY KEY (session_id, id),
  UNIQUE (session_id, name_key)
) STRICT;
CREATE TABLE access_keys (
  hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('device', 'pair', 'recovery')),
  role TEXT NOT NULL CHECK (role IN ('host', 'screen', 'player')),
  player_id TEXT,
  expires_at_ms INTEGER,
  FOREIGN KEY (session_id, player_id) REFERENCES players(session_id, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX access_by_session ON access_keys(session_id, role, player_id);
CREATE TABLE score_journal (
  sequence INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL,
  entry TEXT NOT NULL CHECK (json_valid(entry)),
  UNIQUE (session_id, entry_id)
) STRICT;
CREATE INDEX journal_by_session ON score_journal(session_id, sequence);
CREATE TABLE command_results (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  actor_key TEXT NOT NULL,
  command_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK (json_valid(result)),
  PRIMARY KEY (session_id, actor_key, command_id)
) STRICT;
