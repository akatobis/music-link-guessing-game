import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  gameState,
  liveAnswers,
  players,
  roundSignals,
  songs,
} from "@/db/schema";
import {
  GAME_STATE_ID,
  LOAD_TIMEOUT_S,
  getOrCreateState,
  interleaveRounds,
  songKey,
  type RoundCandidate,
} from "@/lib/live";

export const dynamic = "force-dynamic";

export async function POST() {
  const st = await getOrCreateState();
  if (st.status !== "lobby" && st.status !== "finished") {
    return NextResponse.json({ error: "already_running" }, { status: 409 });
  }

  const playerRows = await db.select().from(players);
  const songRows = await db.select().from(songs);
  const readyPlayers = playerRows.filter((p) =>
    songRows.some((s) => s.playerId === p.id),
  );

  if (playerRows.length < 2) {
    return NextResponse.json({ error: "need_players" }, { status: 422 });
  }
  if (readyPlayers.length !== playerRows.length) {
    return NextResponse.json({ error: "need_songs" }, { status: 422 });
  }
  if (songRows.length === 0) {
    return NextResponse.json({ error: "need_songs" }, { status: 422 });
  }

  // Collapse identical tracks added by several people into one round, and
  // drop tracks that literally everybody added (nobody could guess those).
  const byKey = new Map<string, RoundCandidate>();
  for (const s of songRows) {
    const k = songKey(s);
    const entry = byKey.get(k) ?? {
      id: s.id,
      provider: s.provider,
      owners: new Set<string>(),
    };
    entry.owners.add(s.playerId);
    byKey.set(k, entry);
  }

  const playable = [...byKey.values()].filter(
    (e) => e.owners.size < playerRows.length,
  );
  if (playable.length === 0) {
    return NextResponse.json({ error: "no_rounds" }, { status: 422 });
  }

  // Mixed order: neighbours come from different services and different people.
  const order = interleaveRounds(playable).map((e) => e.id);
  const now = new Date();

  await db.delete(liveAnswers);
  await db.delete(roundSignals);
  await db
    .update(gameState)
    .set({
      // "loading" = barrier: everybody pre-buffers the first track, then a
      // shared countdown starts it at the same moment for all.
      status: "loading",
      roundIndex: 0,
      totalRounds: order.length,
      roundOrder: order,
      phaseEndsAt: new Date(now.getTime() + LOAD_TIMEOUT_S * 1000),
      holdSongId: null,
      updatedAt: now,
    })
    .where(eq(gameState.id, GAME_STATE_ID));

  return NextResponse.json({ ok: true, totalRounds: order.length });
}
