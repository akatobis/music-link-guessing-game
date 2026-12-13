import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  gameState,
  liveAnswers,
  players,
  songs,
  games,
  gameRounds,
  roundSignals,
} from "@/db/schema";
import type { GameStateRow } from "@/db/schema";

export const GAME_STATE_ID = "main";
/** How long we wait for every browser to buffer the next track. */
export const LOAD_TIMEOUT_S = 20;
/** Visible 3-2-1 shown once everybody is ready. */
export const COUNTDOWN_S = 3;
/** Safety cap: a round can never hang longer than this (track plays on). */
export const MAX_ROUND_S = 480;
export const REVEAL_S = 10;
/** Upper bound of the "we're watching the clip" pause. */
export const HOLD_S = 600;
/** Speed bonus fades out over the first minute of the round. */
export const SPEED_REF_MS = 60_000;
export const ONLINE_WINDOW_MS = 12_000;

export type SignalKind = "loaded" | "next";

export type LiveStatus =
  | "lobby"
  | "loading"
  | "countdown"
  | "playing"
  | "reveal"
  | "finished";

export async function getOrCreateState(): Promise<GameStateRow> {
  const [existing] = await db
    .select()
    .from(gameState)
    .where(eq(gameState.id, GAME_STATE_ID));
  if (existing) return existing;
  const [created] = await db
    .insert(gameState)
    .values({ id: GAME_STATE_ID })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await db
    .select()
    .from(gameState)
    .where(eq(gameState.id, GAME_STATE_ID));
  return again;
}

/* ------------------------------ presence & signals ------------------------------ */

/** Player is on the /play page right now (polled within the online window). */
export function isPresent(p: { lastPlayAt: Date | null }, nowMs: number) {
  return Boolean(
    p.lastPlayAt && p.lastPlayAt.getTime() > nowMs - ONLINE_WINDOW_MS,
  );
}

export async function presentPlayerIds(nowMs = Date.now()): Promise<string[]> {
  const rows = await db
    .select({ id: players.id, lastPlayAt: players.lastPlayAt })
    .from(players);
  return rows.filter((p) => isPresent(p, nowMs)).map((p) => p.id);
}

export async function signalSet(
  songId: string,
  kind: SignalKind,
): Promise<Set<string>> {
  const rows = await db
    .select({ playerId: roundSignals.playerId })
    .from(roundSignals)
    .where(and(eq(roundSignals.songId, songId), eq(roundSignals.kind, kind)));
  return new Set(rows.map((r) => r.playerId));
}

export async function addSignal(
  songId: string,
  playerId: string,
  kind: SignalKind,
) {
  await db
    .insert(roundSignals)
    .values({ songId, playerId, kind })
    .onConflictDoNothing();
}

/* ------------------------------- state machine ------------------------------- */

/**
 * Lazily advances the shared state machine:
 *
 *   loading ──(everyone buffered | timeout)──▶ countdown ──▶ playing
 *   playing ──(everyone answered | skip)──▶ reveal
 *   reveal  ──(timer | everyone pressed "next")──▶ loading (next track) | finished
 *
 * Conditional UPDATEs make concurrent pollers race-safe: only the first
 * request actually performs a transition.
 */
export async function advanceIfNeeded(
  st: GameStateRow,
): Promise<GameStateRow> {
  if (st.status === "lobby" || st.status === "finished") return st;

  const now = new Date();
  const nowMs = now.getTime();
  const songId = st.roundOrder?.[st.roundIndex];

  /* ---- loading: barrier until every present player has the track buffered ---- */
  if (st.status === "loading") {
    let ready = !st.phaseEndsAt || nowMs >= st.phaseEndsAt.getTime();
    if (!ready && songId) {
      const present = await presentPlayerIds(nowMs);
      if (present.length > 0) {
        const loaded = await signalSet(songId, "loaded");
        ready = present.every((id) => loaded.has(id));
      }
    }
    if (!ready) return st;

    const res = await db
      .update(gameState)
      .set({
        status: "countdown",
        phaseEndsAt: new Date(nowMs + COUNTDOWN_S * 1000),
        updatedAt: now,
      })
      .where(
        and(
          eq(gameState.id, GAME_STATE_ID),
          eq(gameState.status, "loading"),
          eq(gameState.roundIndex, st.roundIndex),
        ),
      )
      .returning();
    return res[0] ?? st;
  }

  if (!st.phaseEndsAt) return st;

  /* ---- reveal: timer, or everybody pressed "next" ---- */
  if (st.status === "reveal") {
    let go = nowMs >= st.phaseEndsAt.getTime();
    if (!go && songId) {
      const present = await presentPlayerIds(nowMs);
      if (present.length > 0) {
        const next = await signalSet(songId, "next");
        go = present.every((id) => next.has(id));
      }
    }
    if (!go) return st;
    return moveToNextRound(st);
  }

  if (nowMs < st.phaseEndsAt.getTime()) return st;

  if (st.status === "countdown") {
    // The track starts at the PLANNED end of the countdown (not at the moment
    // some poller happens to notice it) — this keeps every client in sync.
    const res = await db
      .update(gameState)
      .set({
        status: "playing",
        phaseEndsAt: new Date(st.phaseEndsAt.getTime() + MAX_ROUND_S * 1000),
        updatedAt: now,
      })
      .where(
        and(eq(gameState.id, GAME_STATE_ID), eq(gameState.status, "countdown")),
      )
      .returning();
    return res[0] ?? st;
  }

  if (st.status === "playing") {
    return forceReveal(st.roundIndex);
  }

  return st;
}

async function moveToNextRound(st: GameStateRow): Promise<GameStateRow> {
  const now = new Date();
  const guard = and(
    eq(gameState.id, GAME_STATE_ID),
    eq(gameState.status, "reveal"),
    eq(gameState.roundIndex, st.roundIndex),
  );

  if (st.roundIndex + 1 < st.totalRounds) {
    const res = await db
      .update(gameState)
      .set({
        status: "loading",
        roundIndex: st.roundIndex + 1,
        phaseEndsAt: new Date(now.getTime() + LOAD_TIMEOUT_S * 1000),
        holdSongId: null,
        updatedAt: now,
      })
      .where(guard)
      .returning();
    return res[0] ?? st;
  }

  const res = await db
    .update(gameState)
    .set({
      status: "finished",
      phaseEndsAt: null,
      holdSongId: null,
      updatedAt: now,
    })
    .where(guard)
    .returning();
  if (res[0]) {
    // Exactly one request wins this race — persist the game to history.
    await persistFinishedGame(st).catch(() => undefined);
  }
  return res[0] ?? st;
}

/** Moves the current round straight to the reveal phase. */
export async function forceReveal(roundIndex: number): Promise<GameStateRow> {
  const now = new Date();
  const res = await db
    .update(gameState)
    .set({
      status: "reveal",
      phaseEndsAt: new Date(now.getTime() + REVEAL_S * 1000),
      holdSongId: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(gameState.id, GAME_STATE_ID),
        eq(gameState.status, "playing"),
        eq(gameState.roundIndex, roundIndex),
      ),
    )
    .returning();
  if (res[0]) return res[0];
  return getOrCreateState();
}

/** Pauses the reveal so everybody can watch the clip at their own pace. */
export async function holdReveal(st: GameStateRow): Promise<GameStateRow> {
  const songId = st.roundOrder?.[st.roundIndex];
  if (!songId || st.status !== "reveal" || st.holdSongId === songId) return st;
  const now = new Date();
  const res = await db
    .update(gameState)
    .set({
      holdSongId: songId,
      phaseEndsAt: new Date(now.getTime() + HOLD_S * 1000),
      updatedAt: now,
    })
    .where(
      and(
        eq(gameState.id, GAME_STATE_ID),
        eq(gameState.status, "reveal"),
        eq(gameState.roundIndex, st.roundIndex),
      ),
    )
    .returning();
  return res[0] ?? st;
}

/* ------------------------------- history persistence ------------------------------- */

async function persistFinishedGame(st: GameStateRow) {
  const order = st.roundOrder ?? [];
  if (order.length === 0) return;

  const songRows = await db.select().from(songs);
  const playerRows = await db.select().from(players);
  const answerRows = await db.select().from(liveAnswers);
  if (answerRows.length === 0) return;

  const songMap = new Map(songRows.map((s) => [s.id, s]));
  const playerMap = new Map(playerRows.map((p) => [p.id, p]));
  const ownerIndex = buildOwnerIndex(songRows);

  const [game] = await db
    .insert(games)
    .values({ totalRounds: order.length })
    .returning();

  const rows = answerRows
    .map((a) => {
      const position = order.indexOf(a.songId);
      if (position < 0) return null;
      const song = songMap.get(a.songId);
      const ownerIds = song
        ? [...(ownerIndex.get(songKey(song)) ?? new Set([song.playerId]))]
        : [];
      const owners = ownerIds
        .map((id) => playerMap.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
      const owner = owners[0];
      const guesser = playerMap.get(a.playerId);
      const guessed = a.guessedPlayerId
        ? playerMap.get(a.guessedPlayerId)
        : undefined;
      return {
        gameId: game.id,
        position,
        songId: song?.id ?? null,
        songTitle: song?.title ?? "Удалённый трек",
        songArtist: song?.artist ?? "",
        songUrl: song?.url ?? null,
        provider: song?.provider ?? "youtube",
        ownerId: owner?.id ?? null,
        ownerName:
          owners.length > 1
            ? owners.map((o) => o.name).join(" + ")
            : (owner?.name ?? "?"),
        ownerColor: owner?.color ?? "#FF2E88",
        guesserId: guesser?.id ?? null,
        guesserName: guesser?.name ?? "?",
        guesserColor: guesser?.color ?? "#22D3EE",
        guessedId: guessed?.id ?? null,
        guessedName: guessed?.name ?? "—",
        points: a.points,
        correct: a.correct,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  if (rows.length > 0) {
    await db.insert(gameRounds).values(rows);
  }
}

/* ------------------------------- track identity ------------------------------- */

/**
 * Canonical identity of a track across players: the same YouTube video /
 * Spotify track / Yandex track added by several people is ONE track.
 */
export function songKey(s: { provider: string; providerId: string }) {
  return `${s.provider}:${s.providerId}`;
}

/** key -> set of player ids who added that track */
export function buildOwnerIndex(
  rows: { provider: string; providerId: string; playerId: string }[],
) {
  const map = new Map<string, Set<string>>();
  for (const r of rows) {
    const k = songKey(r);
    const set = map.get(k) ?? new Set<string>();
    set.add(r.playerId);
    map.set(k, set);
  }
  return map;
}

/** Owners of the round's track (same song added by several people). */
export async function ownersOfSong(song: {
  provider: string;
  providerId: string;
  playerId: string;
}): Promise<Set<string>> {
  const allSongs = await db.select().from(songs);
  return (
    buildOwnerIndex(allSongs).get(songKey(song)) ?? new Set([song.playerId])
  );
}

/* ------------------------------- ordering ------------------------------- */

export function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export interface RoundCandidate {
  id: string;
  provider: string;
  owners: Set<string>;
}

function overlaps(a: Set<string>, b: Set<string>) {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

/**
 * Builds a really mixed play order:
 *  - random start, then greedily picks the next track so that neighbours come
 *    from DIFFERENT services and DIFFERENT people (when possible);
 *  - small random noise keeps it unpredictable;
 *  - the biggest group is slightly preferred, so it doesn't pile up at the end;
 *  - never returns exactly the order the tracks were added in.
 */
export function interleaveRounds(items: RoundCandidate[]): RoundCandidate[] {
  if (items.length < 2) return [...items];

  /** Lower is better: penalises neighbours from the same service / person. */
  const cost = (o: RoundCandidate[]) => {
    let c = 0;
    for (let i = 1; i < o.length; i++) {
      if (o[i].provider === o[i - 1].provider) c += 4;
      if (overlaps(o[i].owners, o[i - 1].owners)) c += 3;
      if (i >= 2) {
        if (o[i].provider === o[i - 2].provider) c += 0.7;
        if (overlaps(o[i].owners, o[i - 2].owners)) c += 0.5;
      }
    }
    return c;
  };

  // One randomised greedy attempt.
  const build = () => {
    const pool = shuffleArray(items);
    const result: RoundCandidate[] = [];
    while (pool.length > 0) {
      const prev = result[result.length - 1];
      const prev2 = result[result.length - 2];

      const providerCount = new Map<string, number>();
      for (const c of pool) {
        providerCount.set(c.provider, (providerCount.get(c.provider) ?? 0) + 1);
      }

      let bestIdx = 0;
      let bestScore = Infinity;
      pool.forEach((c, i) => {
        // Lots of noise → every game gets a different, natural-looking order.
        let score = Math.random() * 1.8;
        if (prev) {
          if (c.provider === prev.provider) score += 4;
          if (overlaps(c.owners, prev.owners)) score += 3;
        }
        if (prev2) {
          if (c.provider === prev2.provider) score += 0.7;
          if (overlaps(c.owners, prev2.owners)) score += 0.5;
        }
        // Prefer the biggest group a bit so it doesn't pile up at the end.
        score -= 1.2 * ((providerCount.get(c.provider) ?? 0) / pool.length);
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      });
      result.push(pool.splice(bestIdx, 1)[0]);
    }
    return result;
  };

  const sameAsInput = (o: RoundCandidate[]) =>
    o.every((c, i) => c.id === items[i].id);

  // Many attempts → keep the best (then pick randomly among equally good).
  let best: RoundCandidate[][] = [];
  let bestCost = Infinity;
  for (let attempt = 0; attempt < 60; attempt++) {
    const o = build();
    if (items.length >= 3 && sameAsInput(o)) continue;
    const c = cost(o);
    if (c < bestCost - 1e-9) {
      bestCost = c;
      best = [o];
    } else if (Math.abs(c - bestCost) < 1e-9) {
      best.push(o);
    }
  }
  if (best.length === 0) return shuffleArray(items);
  return best[Math.floor(Math.random() * best.length)];
}

/* ------------------------------- scoring ------------------------------- */

export function pointsFor(elapsedMs: number, correct: boolean) {
  if (!correct) return 0;
  const t = Math.min(Math.max(elapsedMs, 0), SPEED_REF_MS);
  return 100 + Math.round(50 * (1 - t / SPEED_REF_MS));
}

export interface ScoreEntry {
  playerId: string;
  name: string;
  color: string;
  points: number;
  correct: number;
  answered: number;
  /** Summed reaction time over correct answers (ms). */
  totalMs: number;
  accuracy: number;
  rank: number;
}

/**
 * Ranking rules, in order:
 *   1. more points
 *   2. more correct answers
 *   3. faster total reaction time on correct answers
 *   4. alphabetical (stable, deterministic for everyone)
 */
export function compareScores(a: ScoreEntry, b: ScoreEntry): number {
  if (b.points !== a.points) return b.points - a.points;
  if (b.correct !== a.correct) return b.correct - a.correct;
  if (a.correct > 0 && b.correct > 0 && a.totalMs !== b.totalMs) {
    return a.totalMs - b.totalMs;
  }
  return a.name.localeCompare(b.name, "ru");
}

/** Builds the sorted leaderboard with tie-aware ranks (1,2,2,4 …). */
export function buildLeaderboard(
  playerRows: { id: string; name: string; color: string }[],
  answerRows: {
    playerId: string;
    points: number;
    correct: boolean;
    elapsedMs: number;
  }[],
): ScoreEntry[] {
  const map = new Map<string, ScoreEntry>(
    playerRows.map((p) => [
      p.id,
      {
        playerId: p.id,
        name: p.name,
        color: p.color,
        points: 0,
        correct: 0,
        answered: 0,
        totalMs: 0,
        accuracy: 0,
        rank: 1,
      },
    ]),
  );

  for (const a of answerRows) {
    const s = map.get(a.playerId);
    if (!s) continue;
    s.points += a.points;
    s.answered += 1;
    if (a.correct) {
      s.correct += 1;
      s.totalMs += a.elapsedMs;
    }
  }

  const list = [...map.values()];
  for (const s of list) {
    s.accuracy = s.answered > 0 ? Math.round((s.correct / s.answered) * 100) : 0;
  }
  list.sort(compareScores);

  // Equal results share the same place.
  list.forEach((s, i) => {
    if (i > 0) {
      const prev = list[i - 1];
      const tied =
        prev.points === s.points &&
        prev.correct === s.correct &&
        prev.totalMs === s.totalMs;
      s.rank = tied ? prev.rank : i + 1;
    } else {
      s.rank = 1;
    }
  });

  return list;
}

/* ------------------------------- answering ------------------------------- */

/** Players expected to answer the current round: present on /play, minus owners. */
export function eligibleAnswerers(
  playerRows: { id: string; lastPlayAt: Date | null }[],
  ownerIds: Set<string>,
  nowMs: number,
): string[] {
  return playerRows
    .filter((p) => !ownerIds.has(p.id) && isPresent(p, nowMs))
    .map((p) => p.id);
}

/**
 * Ends the listening phase as soon as every expected player has answered.
 * Race-safe: the conditional UPDATE only succeeds once per round.
 */
export async function endRoundIfEveryoneAnswered(
  st: GameStateRow,
): Promise<GameStateRow> {
  if (st.status !== "playing") return st;
  const songId = st.roundOrder?.[st.roundIndex];
  if (!songId) return st;

  const [song] = await db.select().from(songs).where(eq(songs.id, songId));
  if (!song) return st;

  const owners = await ownersOfSong(song);
  const playerRows = await db.select().from(players);
  const expected = eligibleAnswerers(playerRows, owners, Date.now());
  if (expected.length === 0) return st;

  const answered = await db
    .select({ playerId: liveAnswers.playerId })
    .from(liveAnswers)
    .where(eq(liveAnswers.songId, songId));
  const answeredSet = new Set(answered.map((a) => a.playerId));
  // Only answers from the players we are actually waiting for count.
  if (!expected.every((id) => answeredSet.has(id))) return st;

  return forceReveal(st.roundIndex);
}
