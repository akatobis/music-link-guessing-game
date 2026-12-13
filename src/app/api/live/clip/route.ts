import { NextResponse } from "next/server";
import { getOrCreateState, holdReveal } from "@/lib/live";

export const dynamic = "force-dynamic";

/**
 * Somebody wants to watch the clip: pause the reveal for everyone until all
 * players press "ready" (or the hold limit runs out).
 */
export async function POST() {
  const st = await getOrCreateState();
  if (st.status !== "reveal") {
    return NextResponse.json({ error: "not_reveal" }, { status: 409 });
  }
  const next = await holdReveal(st);
  return NextResponse.json({
    ok: true,
    holding: Boolean(next.holdSongId),
  });
}
