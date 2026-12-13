import { getPlayersWithSongs } from "@/lib/data";
import Landing from "@/components/landing";
import DbError from "@/components/db-error";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  try {
    const players = await getPlayersWithSongs();
    const songsCount = players.reduce((n, p) => n + p.songs.length, 0);
    return <Landing playersCount={players.length} songsCount={songsCount} />;
  } catch (err) {
    return <DbError message={(err as Error)?.message} />;
  }
}
