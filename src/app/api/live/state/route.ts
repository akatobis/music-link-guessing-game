import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { liveAnswers, players, songs } from "@/db/schema";
import {
  advanceIfNeeded,
  buildLeaderboard,
  eligibleAnswerers,
  endRoundIfEveryoneAnswered,
  getOrCreateState,
  isPresent,
  ownersOfSong,
  signalSet,
  COUNTDOWN_S,
  LOAD_TIMEOUT_S,
  MAX_ROUND_S,
  REVEAL_S,
  ONLINE_WINDOW_MS,
} from "@/lib/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const playerId = url.searchParams.get("playerId") ?? "";

  // Heartbeat: being here means "this player is on the game page".
  // The "ready" barrier and "who must answer" both rely on it.
  if (playerId) {
    const now = new Date();
    await db
      .update(players)
      .set({ lastSeenAt: now, lastPlayAt: now })
      .where(eq(players.id, playerId))
      .catch(() => undefined);
  }

  let st = await getOrCreateState();
  st = await advanceIfNeeded(st);
  // Also closes the round when the last expected answer lands (or when the
  // only player left to answer went offline).
  st = await endRoundIfEveryoneAnswered(st);

  const nowMs = Date.now();
  const playerRows = await db
    .select()
    .from(players)
    .orderBy(asc(players.createdAt));
  const playerMap = new Map(playerRows.map((p) => [p.id, p]));
  const onlineCutoff = nowMs - ONLINE_WINDOW_MS;
  const onlineCount = playerRows.filter(
    (p) => p.lastSeenAt && p.lastSeenAt.getTime() > onlineCutoff,
  ).length;
  const presentIds = playerRows
    .filter((p) => isPresent(p, nowMs))
    .map((p) => p.id);

  const answerRows = await db.select().from(liveAnswers);

  const roundSongId =
    st.status === "loading" ||
    st.status === "countdown" ||
    st.status === "playing" ||
    st.status === "reveal"
      ? (st.roundOrder?.[st.roundIndex] ?? null)
      : null;

  // FAIRNESS: while people are still guessing, the leaderboard must not move.
  // Otherwise a live score jump tells everybody "this player just got it
  // right". During the listening phase we therefore count only answers from
  // PREVIOUS rounds; the current round is added once the answer is revealed.
  // This is done on the server on purpose — hiding it only in the UI would
  // still leak through the network response.
  const scoresFrozen = st.status === "playing" && roundSongId !== null;
  const scoredAnswers = scoresFrozen
    ? answerRows.filter((a) => a.songId !== roundSongId)
    : answerRows;

  // NB: sort must happen AFTER points are summed, otherwise the "winner"
  // is just the first registered player.
  const scores = buildLeaderboard(playerRows, scoredAnswers);

  const base = {
    serverNow: nowMs,
    status: st.status,
    roundIndex: st.roundIndex,
    totalRounds: st.totalRounds,
    phaseEndsAt: st.phaseEndsAt?.getTime() ?? null,
    countdownS: COUNTDOWN_S,
    loadTimeoutS: LOAD_TIMEOUT_S,
    maxRoundS: MAX_ROUND_S,
    revealS: REVEAL_S,
    scores,
    scoresFrozen,
    players: playerRows.map((p) => ({ id: p.id, name: p.name, color: p.color })),
    onlineCount,
    playersCount: playerRows.length,
    meValid: playerMap.has(playerId),
    presentIds,
    loadedIds: [] as string[],
    nextIds: [] as string[],
    holding: false,
    song: null as null | {
      id: string;
      provider: string;
      providerId: string;
      albumId: string | null;
      embedUrl: string;
    },
    songInfo: null as null | {
      title: string;
      artist: string;
      thumbnail: string | null;
      url: string;
      ownerId: string;
      ownerName: string;
      ownerColor: string;
      owners: { id: string; name: string; color: string }[];
    },
    isOwner: false,
    myAnswer: null as null | {
      guessedPlayerId: string | null;
      correct: boolean;
      points: number;
      elapsedMs: number;
    },
    answersCount: 0,
    eligible: 0,
    guesses: null as null | {
      guesserId: string;
      guesserName: string;
      guesserColor: string;
      guessedId: string | null;
      guessedName: string;
      correct: boolean;
      points: number;
      elapsedMs: number;
    }[],
  };

  const inGame =
    st.status === "loading" ||
    st.status === "countdown" ||
    st.status === "playing" ||
    st.status === "reveal";
  if (!inGame || st.roundOrder.length === 0) {
    return NextResponse.json(base);
  }

  const songId = st.roundOrder[st.roundIndex];
  const [song] = await db.select().from(songs).where(eq(songs.id, songId));
  if (!song) {
    return NextResponse.json(base);
  }

  const roundAnswers = answerRows.filter((a) => a.songId === songId);
  const mine = roundAnswers.find((a) => a.playerId === playerId);

  // All players who added this exact track share ownership of the round.
  const ownerSet = await ownersOfSong(song);
  const ownerIds = [...ownerSet];
  const owners = ownerIds
    .map((id) => playerMap.get(id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  const owner = owners[0];

  base.song = {
    id: song.id,
    provider: song.provider,
    providerId: song.providerId,
    albumId: song.albumId,
    embedUrl: song.embedUrl,
  };
  base.isOwner = ownerSet.has(playerId);

  const expected = eligibleAnswerers(playerRows, ownerSet, nowMs);
  const expectedSet = new Set(expected);
  base.eligible = expected.length;
  base.answersCount = roundAnswers.filter((a) =>
    expectedSet.has(a.playerId),
  ).length;
  base.myAnswer = mine
    ? {
        guessedPlayerId: mine.guessedPlayerId,
        correct: mine.correct,
        points: mine.points,
        elapsedMs: mine.elapsedMs,
      }
    : null;

  if (st.status === "loading" || st.status === "countdown") {
    base.loadedIds = [...(await signalSet(songId, "loaded"))];
  }

  if (st.status === "reveal") {
    base.nextIds = [...(await signalSet(songId, "next"))];
    base.holding = st.holdSongId === songId;
    base.songInfo = {
      title: song.title,
      artist: song.artist,
      thumbnail: song.thumbnail,
      url: song.url,
      ownerId: song.playerId,
      ownerName: owner?.name ?? "?",
      ownerColor: owner?.color ?? "#FF2E88",
      owners: owners.map((o) => ({ id: o.id, name: o.name, color: o.color })),
    };
    base.guesses = roundAnswers
      .map((a) => {
        const guesser = playerMap.get(a.playerId);
        const guessed = a.guessedPlayerId
          ? playerMap.get(a.guessedPlayerId)
          : undefined;
        return {
          guesserId: a.playerId,
          guesserName: guesser?.name ?? "?",
          guesserColor: guesser?.color ?? "#fff",
          guessedId: a.guessedPlayerId,
          guessedName: guessed?.name ?? "—",
          correct: a.correct,
          points: a.points,
          elapsedMs: a.elapsedMs,
        };
      })
      .sort((a, b) => a.elapsedMs - b.elapsedMs);
  }

  return NextResponse.json(base);
}
