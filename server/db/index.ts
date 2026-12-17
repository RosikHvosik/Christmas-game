import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Ack } from '../../shared/commands.js'
import type { GameState, ScoreEntry } from '../../shared/game.js'
import type { DraftPack } from '../../shared/pack.js'
import type { AccessKey, Stores } from './stores.js'

function parse<T>(value: unknown): T {
  if (typeof value !== 'string') throw new Error('Ожидался JSON из SQLite')
  return JSON.parse(value) as T
}

export function openDatabase(filename: string, migrationsDir: string) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  const transaction: Stores['transaction'] = write => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = write()
      if (result instanceof Promise) throw new Error('Транзакции SQLite должны быть синхронными')
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;')
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY) STRICT')
    for (const name of readdirSync(migrationsDir).filter(file => /^\d+-.+\.sql$/.test(file)).sort()) {
      transaction(() => {
        if (db.prepare('SELECT name FROM schema_migrations WHERE name = ?').get(name)) return
        db.exec(readFileSync(join(migrationsDir, name), 'utf8'))
        db.prepare('INSERT INTO schema_migrations VALUES (?)').run(name)
      })
    }
  } catch (error) {
    db.close()
    throw error
  }

  function readSession(where: string, value: string | number) {
    const row = db.prepare(`SELECT snapshot FROM sessions WHERE ${where} = ?`).get(value)
    return row ? parse<GameState>(row.snapshot) : null
  }

  const stores: Stores = {
    transaction,
    packs: {
      list: () => db.prepare('SELECT document FROM packs ORDER BY rowid').all().map(row => {
        const { id, version, name } = parse<DraftPack>(row.document)
        return { id, version, name }
      }),
      get(id) {
        const row = db.prepare('SELECT document FROM packs WHERE id = ?').get(id)
        return row ? parse<DraftPack>(row.document) : null
      },
      create(pack) {
        db.prepare('INSERT INTO packs VALUES (?, ?, ?)').run(pack.id, pack.version, JSON.stringify(pack))
      },
      replace(pack, expectedVersion) {
        const version = expectedVersion + 1
        return db.prepare('UPDATE packs SET document = ?, version = ? WHERE id = ? AND version = ?')
          .run(JSON.stringify({ ...pack, version }), version, pack.id, expectedVersion).changes === 1
      },
      remove: id => db.prepare('DELETE FROM packs WHERE id = ?').run(id).changes === 1,
    },
    media: {
      get: id => (db.prepare('SELECT * FROM media WHERE id = ?').get(id) ?? null) as ReturnType<Stores['media']['get']>,
      add(info) {
        db.prepare('INSERT INTO media VALUES (?, ?, ?, ?)').run(info.id, info.type, info.mime, info.bytes)
      },
    },
    sessions: {
      current: () => readSession('is_current', 1),
      get: id => readSession('id', id),
      byJoinCode: code => readSession('join_code', code),
      createCurrent(state) {
        transaction(() => {
          db.exec('UPDATE sessions SET is_current = 0 WHERE is_current = 1')
          db.prepare('INSERT INTO sessions VALUES (?, ?, 1, ?, ?)')
            .run(state.sessionId, state.joinCode, state.revision, JSON.stringify(state))
        })
      },
      save(state, expectedRevision) {
        return db.prepare('UPDATE sessions SET revision = ?, snapshot = ? WHERE id = ? AND revision = ?')
          .run(state.revision, JSON.stringify(state), state.sessionId, expectedRevision).changes === 1
      },
      players: id => db.prepare('SELECT id, name, admitted FROM players WHERE session_id = ? ORDER BY rowid')
        .all(id).map(row => ({ id: String(row.id), name: String(row.name), admitted: row.admitted === 1 })),
      addPlayer(id, player) {
        const name = player.name.trim()
        db.prepare('INSERT INTO players VALUES (?, ?, ?, ?, ?)')
          .run(id, player.id, name, name.toLowerCase(), Number(player.admitted))
      },
      admit: (id, playerId) => db.prepare('UPDATE players SET admitted = 1 WHERE session_id = ? AND id = ?')
        .run(id, playerId).changes === 1,
      journal: id => db.prepare('SELECT entry FROM score_journal WHERE session_id = ? ORDER BY sequence')
        .all(id).map(row => parse<ScoreEntry>(row.entry)),
      appendEntry(id, entry) {
        db.prepare('INSERT INTO score_journal (session_id, entry_id, entry) VALUES (?, ?, ?)')
          .run(id, entry.id, JSON.stringify(entry))
      },
      result(id, actor, command) {
        const row = db.prepare('SELECT result FROM command_results WHERE session_id = ? AND actor_key = ? AND command_id = ?')
          .get(id, actor, command)
        return row ? parse<Ack>(row.result) : null
      },
      recordResult(id, actor, ack) {
        db.prepare('INSERT INTO command_results VALUES (?, ?, ?, ?)').run(id, actor, ack.id, JSON.stringify(ack))
      },
    },
    access: {
      get(hash) {
        return (db.prepare(`SELECT hash, session_id AS sessionId, kind, role,
          player_id AS playerId, expires_at_ms AS expiresAtMs FROM access_keys WHERE hash = ?`)
          .get(hash) ?? null) as AccessKey | null
      },
      add(key) {
        db.prepare('INSERT INTO access_keys VALUES (?, ?, ?, ?, ?, ?)')
          .run(key.hash, key.sessionId, key.kind, key.role, key.playerId, key.expiresAtMs)
      },
      remove(hash) { db.prepare('DELETE FROM access_keys WHERE hash = ?').run(hash) },
      revoke(id, role, playerId, kind) {
        db.prepare('DELETE FROM access_keys WHERE session_id = ? AND role = ? AND player_id IS ? AND kind = ?')
          .run(id, role, playerId, kind)
      },
    },
  }

  return { stores, close: () => db.close() }
}
