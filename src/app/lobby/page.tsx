import { getLobbyPlayersLite } from "@/lib/data";
import LobbyClient from "@/components/lobby/lobby-client";
import DbError from "@/components/db-error";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Лобби — Чей трек?",
};

export default async function LobbyPage() {
  try {
    const players = await getLobbyPlayersLite();
    return <LobbyClient initial={players} />;
  } catch (err) {
    return <DbError message={(err as Error)?.message} />;
  }
}
