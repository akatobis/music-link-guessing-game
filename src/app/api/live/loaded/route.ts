import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { players } from "@/db/schema";
import { addSignal, advanceIfNeeded, getOrCreateState } from "@/lib/live";

export const dynamic = "force-dynamic";

/** A player's browser has buffered the current track and is ready to start. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as
    | { playerId?: unknown; songId?: unknown }
    | null;
  const playerId = typeof body?.playerId === "string" ? body.playerId : "";
  const songId = typeof body?.songId === "string" ? body.songId : "";
  if (!playerId || !songId) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const [me] = await db.select().from(players).where(eq(players.id, playerId));
  if (!me) {
    return NextResponse.json({ error: "no_player" }, { status: 404 });
  }

  let st = await getOrCreateState();
  const current = st.roundOrder?.[st.roundIndex];
  if (
    (st.status !== "loading" && st.status !== "countdown") ||
    current !== songId
  ) {
    // Stale report (the round already moved on) — harmless.
    return NextResponse.json({ ok: false, status: st.status });
  }

  // Reporting also proves the player is present on the game page.
  const now = new Date();
  await db
    .update(players)
    .set({ lastSeenAt: now, lastPlayAt: now })
    .where(eq(players.id, playerId));

  await addSignal(songId, playerId, "loaded");

  // If this was the last missing player, start the countdown right away
  // instead of waiting for the next poll.
  st = await advanceIfNeeded(st);
  return NextResponse.json({ ok: true, status: st.status });
}
