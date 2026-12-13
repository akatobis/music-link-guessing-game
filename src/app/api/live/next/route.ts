import { NextResponse } from "next/server";
import { addSignal, advanceIfNeeded, getOrCreateState } from "@/lib/live";

export const dynamic = "force-dynamic";

/** "I'm ready for the next track" — the reveal ends when everybody agrees. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as
    | { playerId?: unknown }
    | null;
  const playerId = typeof body?.playerId === "string" ? body.playerId : "";
  if (!playerId) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  let st = await getOrCreateState();
  const songId = st.roundOrder?.[st.roundIndex];
  if (st.status !== "reveal" || !songId) {
    return NextResponse.json({ error: "not_reveal" }, { status: 409 });
  }

  await addSignal(songId, playerId, "next");
  st = await advanceIfNeeded(st);
  return NextResponse.json({ ok: true, status: st.status });
}
