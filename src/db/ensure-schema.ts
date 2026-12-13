import type { Pool } from "pg";

/**
 * Idempotent DDL — creates every table/column/index the app needs.
 *
 * Why this exists: the app must work on ANY database it is pointed at,
 * including one created by an older version of this codebase or a brand new
 * empty one, without the deployer remembering to run `drizzle-kit push`.
 * Every statement is safe to run many times (`IF NOT EXISTS`).
 */
const STATEMENTS: string[] = [
  /* ------------------------------ players ------------------------------ */
  `CREATE TABLE IF NOT EXISTS players (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    color text NOT NULL DEFAULT '#FF2E88',
    pin text,
    last_seen_at timestamptz,
    last_play_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE players ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '#FF2E88'`,
  `ALTER TABLE players ADD COLUMN IF NOT EXISTS pin text`,
  `ALTER TABLE players ADD COLUMN IF NOT EXISTS last_seen_at timestamptz`,
  `ALTER TABLE players ADD COLUMN IF NOT EXISTS last_play_at timestamptz`,
  `ALTER TABLE players ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,

  /* ------------------------------- songs ------------------------------- */
  `CREATE TABLE IF NOT EXISTS songs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    provider text NOT NULL,
    provider_id text NOT NULL,
    album_id text,
    url text NOT NULL,
    embed_url text NOT NULL,
    title text NOT NULL DEFAULT 'Без названия',
    artist text NOT NULL DEFAULT '',
    thumbnail text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'youtube'`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS provider_id text NOT NULL DEFAULT ''`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS album_id text`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS url text NOT NULL DEFAULT ''`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS embed_url text NOT NULL DEFAULT ''`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT 'Без названия'`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS artist text NOT NULL DEFAULT ''`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS thumbnail text`,
  `ALTER TABLE songs ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,

  /* ----------------------------- game_state ---------------------------- */
  `CREATE TABLE IF NOT EXISTS game_state (
    id text PRIMARY KEY,
    status text NOT NULL DEFAULT 'lobby',
    round_index integer NOT NULL DEFAULT 0,
    total_rounds integer NOT NULL DEFAULT 0,
    round_order jsonb NOT NULL DEFAULT '[]'::jsonb,
    phase_ends_at timestamptz,
    hold_song_id uuid,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'lobby'`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS round_index integer NOT NULL DEFAULT 0`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS total_rounds integer NOT NULL DEFAULT 0`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS round_order jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS phase_ends_at timestamptz`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS hold_song_id uuid`,
  `ALTER TABLE game_state ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,

  /* --------------------------- live_answers ---------------------------- */
  `CREATE TABLE IF NOT EXISTS live_answers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    song_id uuid NOT NULL,
    player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    guessed_player_id uuid,
    correct boolean NOT NULL DEFAULT false,
    points integer NOT NULL DEFAULT 0,
    elapsed_ms integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE live_answers ADD COLUMN IF NOT EXISTS guessed_player_id uuid`,
  `ALTER TABLE live_answers ADD COLUMN IF NOT EXISTS correct boolean NOT NULL DEFAULT false`,
  `ALTER TABLE live_answers ADD COLUMN IF NOT EXISTS points integer NOT NULL DEFAULT 0`,
  `ALTER TABLE live_answers ADD COLUMN IF NOT EXISTS elapsed_ms integer NOT NULL DEFAULT 0`,
  `ALTER TABLE live_answers ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE UNIQUE INDEX IF NOT EXISTS live_answers_song_player ON live_answers (song_id, player_id)`,

  /* --------------------------- round_signals --------------------------- */
  `CREATE TABLE IF NOT EXISTS round_signals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    song_id uuid NOT NULL,
    player_id uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    kind text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE round_signals ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'loaded'`,
  `ALTER TABLE round_signals ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE UNIQUE INDEX IF NOT EXISTS round_signals_kind_song_player
     ON round_signals (kind, song_id, player_id)`,

  /* ------------------------------- games ------------------------------- */
  `CREATE TABLE IF NOT EXISTS games (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    total_rounds integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE games ADD COLUMN IF NOT EXISTS total_rounds integer NOT NULL DEFAULT 0`,
  `ALTER TABLE games ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,

  /* ----------------------------- game_rounds --------------------------- */
  `CREATE TABLE IF NOT EXISTS game_rounds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    position integer NOT NULL,
    song_id uuid,
    song_title text NOT NULL DEFAULT '',
    song_artist text NOT NULL DEFAULT '',
    song_url text,
    provider text NOT NULL DEFAULT 'youtube',
    owner_id uuid,
    owner_name text NOT NULL DEFAULT '',
    owner_color text NOT NULL DEFAULT '#FF2E88',
    guesser_id uuid,
    guesser_name text NOT NULL DEFAULT '',
    guesser_color text NOT NULL DEFAULT '#22D3EE',
    guessed_id uuid,
    guessed_name text NOT NULL DEFAULT '',
    points integer NOT NULL DEFAULT 0,
    correct boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS song_title text NOT NULL DEFAULT ''`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS song_artist text NOT NULL DEFAULT ''`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS song_url text`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'youtube'`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS owner_name text NOT NULL DEFAULT ''`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS owner_color text NOT NULL DEFAULT '#FF2E88'`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS guesser_name text NOT NULL DEFAULT ''`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS guesser_color text NOT NULL DEFAULT '#22D3EE'`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS guessed_name text NOT NULL DEFAULT ''`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS points integer NOT NULL DEFAULT 0`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS correct boolean NOT NULL DEFAULT false`,
  `ALTER TABLE game_rounds ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,
];

/** Error classes worth retrying (connection-level, may be transient). */
const RETRYABLE = new Set([
  "08000",
  "08001",
  "08003",
  "08006",
  "08P01",
  "57P01",
  "57P02",
  "57P03",
]);

export async function ensureSchema(pool: Pool): Promise<void> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    let connectionProblem = false;
    for (const statement of STATEMENTS) {
      try {
        await pool.query(statement);
      } catch (err) {
        const e = err as { code?: string; message?: string };
        if (e.code && RETRYABLE.has(e.code)) {
          connectionProblem = true;
          lastError = err;
          break;
        }
        // Non-connection problem (e.g. duplicate rows in an old unique index):
        // log it and keep going — the app tolerates these.
        console.warn(
          "[db] schema statement skipped:",
          (err as Error).message?.slice(0, 160),
        );
      }
    }
    if (!connectionProblem) return;
    await new Promise((r) => setTimeout(r, 400 * attempt));
  }

  throw lastError;
}

/** Which critical pieces are missing (used by /api/health for diagnostics). */
export async function schemaIssues(pool: Pool): Promise<string[]> {
  const issues: string[] = [];
  const checks: { label: string; sql: string }[] = [
    { label: "players.last_play_at", sql: `SELECT last_play_at FROM players LIMIT 0` },
    { label: "game_state.hold_song_id", sql: `SELECT hold_song_id FROM game_state LIMIT 0` },
    { label: "game_rounds.song_url", sql: `SELECT song_url FROM game_rounds LIMIT 0` },
    { label: "round_signals", sql: `SELECT 1 FROM round_signals LIMIT 0` },
    { label: "live_answers.points", sql: `SELECT points FROM live_answers LIMIT 0` },
  ];
  for (const c of checks) {
    try {
      await pool.query(c.sql);
    } catch {
      issues.push(c.label);
    }
  }
  return issues;
}
