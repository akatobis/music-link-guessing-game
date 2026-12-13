"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  CircleAlert,
  Clapperboard,
  Crown,
  Disc3,
  ExternalLink,
  EyeOff,
  Headphones,
  History,
  Loader2,
  Lock,
  Music2,
  Play,
  RefreshCw,
  SkipForward,
  Target,
  Terminal,
  Timer,
  Users,
  Volume2,
  Wifi,
  X,
} from "lucide-react";
import { PROVIDER_META, type MusicProvider } from "@/lib/providers";
import { ProviderChip } from "@/components/provider-chip";
import { Equalizer } from "@/components/equalizer";
import { Vinyl } from "@/components/vinyl";
import { loadYouTubeApi, type EngineInfo } from "./synced-yt";
import { TrackEngine } from "./track-engine";
import { ClipViewer } from "./clip-viewer";
import { celebrate } from "@/lib/confetti";

const LS_KEY = "qt-player-id";

const loadMe = () =>
  typeof window === "undefined" ? "" : (localStorage.getItem(LS_KEY) ?? "");

interface ScoreRow {
  playerId: string;
  name: string;
  color: string;
  points: number;
  correct: number;
  answered: number;
  totalMs: number;
  accuracy: number;
  rank: number;
}

const MEDALS = ["🥇", "🥈", "🥉"] as const;

function plural(n: number, one: string, few: string, many: string) {
  const m100 = n % 100;
  if (m100 >= 11 && m100 <= 14) return many;
  const m10 = n % 10;
  if (m10 === 1) return one;
  if (m10 >= 2 && m10 <= 4) return few;
  return many;
}

interface PlayerLite {
  id: string;
  name: string;
  color: string;
}
interface GuessRow {
  guesserId: string;
  guesserName: string;
  guesserColor: string;
  guessedId: string | null;
  guessedName: string;
  correct: boolean;
  points: number;
  elapsedMs: number;
}
interface LiveState {
  serverNow: number;
  status: string;
  roundIndex: number;
  totalRounds: number;
  phaseEndsAt: number | null;
  countdownS: number;
  loadTimeoutS: number;
  maxRoundS: number;
  revealS: number;
  scores: ScoreRow[];
  /** true while guessing: the table is frozen so it can't leak who answered */
  scoresFrozen: boolean;
  players: PlayerLite[];
  onlineCount: number;
  playersCount: number;
  meValid: boolean;
  presentIds: string[];
  loadedIds: string[];
  nextIds: string[];
  holding: boolean;
  song: {
    id: string;
    provider: string;
    providerId: string;
    albumId: string | null;
    embedUrl: string;
  } | null;
  songInfo: {
    title: string;
    artist: string;
    thumbnail: string | null;
    url: string;
    ownerId: string;
    ownerName: string;
    ownerColor: string;
    owners: { id: string; name: string; color: string }[];
  } | null;
  isOwner: boolean;
  myAnswer: {
    guessedPlayerId: string | null;
    correct: boolean;
    points: number;
    elapsedMs: number;
  } | null;
  answersCount: number;
  eligible: number;
  guesses: GuessRow[] | null;
}

const pad = (n: number) => String(n).padStart(2, "0");

const JSON_HEADERS = { "Content-Type": "application/json" };

export default function PlayClient() {
  const router = useRouter();
  const [meId, setMeId] = useState("");
  const [meChecked, setMeChecked] = useState(false);
  const [s, setS] = useState<LiveState | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const [pendingGuess, setPendingGuess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trackEnded, setTrackEnded] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [engine, setEngine] = useState<EngineInfo>({
    state: "loading",
    audioIssue: false,
  });
  const [fails, setFails] = useState(0);
  const [resyncNonce, setResyncNonce] = useState(0);
  const [engineAttempt, setEngineAttempt] = useState(0);
  const [clipOpen, setClipOpen] = useState(false);
  const [votedRound, setVotedRound] = useState(-1);
  const offsetRef = useRef(0);
  const samplesRef = useRef<{ rtt: number; off: number }[]>([]);
  const reportedRef = useRef("");
  const [tick, setTick] = useState(() => Date.now());

  useEffect(() => {
    setMeId(loadMe());
    setMeChecked(true);
  }, []);

  useEffect(() => {
    if (!meChecked) return;
    let stop = false;
    async function poll() {
      try {
        const id = loadMe();
        const t0 = Date.now();
        const r = await fetch(
          `/api/live/state?playerId=${encodeURIComponent(id)}`,
          { cache: "no-store" },
        );
        if (!r.ok) {
          if (!stop) setFails((f) => f + 1);
          return;
        }
        const j = (await r.json()) as LiveState;
        const t1 = Date.now();
        if (stop) return;
        setFails(0);
        // Clock sync: assume the server stamped its time mid-flight and keep
        // the offset measured with the lowest round-trip (most accurate).
        const rtt = t1 - t0;
        samplesRef.current.push({
          rtt,
          off: j.serverNow - (t0 + rtt / 2),
        });
        if (samplesRef.current.length > 12) samplesRef.current.shift();
        const best = samplesRef.current.reduce((a, b) =>
          b.rtt < a.rtt ? b : a,
        );
        offsetRef.current = best.off;
        setS(j);
      } catch {
        /* keep previous state */
      }
    }
    poll();
    const t = setInterval(poll, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [meChecked]);

  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 200);
    return () => clearInterval(t);
  }, []);

  const now = tick + offsetRef.current;

  // clear pending guess once server confirms
  useEffect(() => {
    if (s?.myAnswer) setPendingGuess(null);
  }, [s?.myAnswer]);

  // confetti on finish
  useEffect(() => {
    if (s?.status === "finished") celebrate();
  }, [s?.status]);

  // new round / phase → forget per-round flags
  useEffect(() => {
    setTrackEnded(false);
  }, [s?.roundIndex, s?.status]);

  useEffect(() => {
    setClipOpen(false);
  }, [s?.roundIndex]);

  // allow reporting "loaded" again in the next round / next game
  useEffect(() => {
    if (s && !["loading", "countdown", "playing"].includes(s.status)) {
      reportedRef.current = "";
    }
  }, [s]);

  /** Tell the server this browser has the track buffered. */
  const reportLoaded = useCallback(
    async (songId: string) => {
      if (!meId || reportedRef.current === songId) return;
      reportedRef.current = songId;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await fetch("/api/live/loaded", {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ playerId: meId, songId }),
          });
          if (r.ok) return;
        } catch {
          /* retry */
        }
        await new Promise((res) => setTimeout(res, 800));
      }
    },
    [meId],
  );

  async function answer(guessedId: string) {
    if (!s || s.myAnswer || pendingGuess || !meId) return;
    setPendingGuess(guessedId);
    try {
      await fetch("/api/live/answer", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ playerId: meId, guessedPlayerId: guessedId }),
      });
    } catch {
      setPendingGuess(null);
    }
  }

  async function showAnswer() {
    setSkipping(true);
    try {
      await fetch("/api/live/skip", { method: "POST" });
    } finally {
      setSkipping(false);
    }
  }

  async function openClip() {
    setClipOpen(true);
    try {
      // Pauses the reveal for everyone, so nobody misses the next track.
      await fetch("/api/live/clip", { method: "POST" });
    } catch {
      /* the local player still works */
    }
  }

  async function voteNext() {
    if (!s || !meId) return;
    setVotedRound(s.roundIndex);
    try {
      await fetch("/api/live/next", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ playerId: meId }),
      });
    } catch {
      setVotedRound(-1);
    }
  }

  async function playAgain() {
    setBusy(true);
    try {
      await fetch("/api/live/start", { method: "POST" });
    } finally {
      setBusy(false);
    }
  }

  async function toLobby() {
    setBusy(true);
    try {
      await fetch("/api/live/reset", { method: "POST" });
    } finally {
      router.push("/lobby");
    }
  }

  /* ------------------------------- identity gate ------------------------------ */
  if (!meChecked) return null;

  // The API is answering with errors (bad DATABASE_URL, schema, …) — show
  // the diagnosis instead of an endless spinner.
  if (fails >= 2) {
    return (
      <GateShell icon={<CircleAlert className="size-9 text-neon" />}>
        <h1 className="font-display text-2xl font-extrabold sm:text-3xl">
          Сервер отвечает <span className="text-grad">ошибкой</span>
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm text-white/55">
          Страница открыта, но API не отвечает. Скорее всего, база данных на
          сервере недоступна. Открой диагностику — там написано, что именно не
          так.
        </p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <a
            href="/api/health"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-full bg-gradient-to-r from-neon to-viol px-6 py-3 text-sm font-bold transition-transform hover:scale-105 active:scale-95"
          >
            <Terminal className="size-4" /> Открыть диагностику
          </a>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-6 py-3 text-sm font-semibold text-white/75 transition-colors hover:bg-white/10"
          >
            <RefreshCw className="size-4" /> Повторить
          </button>
        </div>
      </GateShell>
    );
  }

  const staleProfile = meId && s && !s.meValid;
  if (!meId || staleProfile) {
    return (
      <GateShell icon={<Headphones className="size-9 text-white" />}>
        <h1 className="font-display text-2xl font-extrabold sm:text-3xl">
          {staleProfile ? "Твой профиль не найден" : "Сначала представься"}
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm text-white/55">
          Загляни в лобби, выбери себя (или создай игрока) — и возвращайся
          сюда. Игра идёт для всех одновременно.
        </p>
        <Link
          href="/lobby"
          className="mt-7 inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-neon to-viol px-7 py-3.5 text-sm font-bold transition-transform hover:scale-105 active:scale-95"
        >
          В лобби <ArrowRight className="size-4" />
        </Link>
      </GateShell>
    );
  }

  if (!s) {
    return (
      <GateShell icon={<Loader2 className="size-9 animate-spin text-white" />}>
        <p className="text-sm text-white/55">Подключаюсь к комнате…</p>
      </GateShell>
    );
  }

  const meScore = s.scores.find((x) => x.playerId === meId);
  const accent = meScore?.color ?? "#8B5CF6";
  const inRoundStatus = ["loading", "countdown", "playing", "reveal"].includes(
    s.status,
  );

  /* -------------------------------- sound gate -------------------------------- */
  if (!soundOn && inRoundStatus) {
    return (
      <GateShell icon={<Headphones className="size-9 text-white" />}>
        <h1 className="font-display text-2xl font-extrabold sm:text-3xl">
          Врубай <span className="text-grad">звук</span>
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm text-white/55">
          Треки подгружаются заранее, а стартуют одновременно у всех — когда
          каждый будет готов. Нажми кнопку, чтобы браузер разрешил звук, —
          дальше всё включается само.
        </p>
        <p className="mx-auto mt-3 max-w-xs rounded-xl border border-white/8 bg-white/[0.04] px-3.5 py-2.5 text-[11px] leading-relaxed text-white/45">
          Если треки не звучат — скорее всего, сеть блокирует музыкальный
          сервис. Включи VPN, и всё заработает.
        </p>
        <button
          type="button"
          onClick={async () => {
            await loadYouTubeApi().catch(() => undefined);
            setSoundOn(true);
          }}
          className="group mt-8 inline-flex items-center gap-3 rounded-full bg-gradient-to-r from-neon to-viol px-10 py-4 font-display text-base font-bold shadow-[0_15px_50px_-10px_rgba(255,46,136,0.8)] transition-transform hover:scale-105 active:scale-95"
        >
          <Play className="size-5" /> Я в игре, звук включён
        </button>
        <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-white/35">
          <Wifi className="size-3.5" /> онлайн в комнате: {s.onlineCount}
        </p>
      </GateShell>
    );
  }

  /* --------------------------------- lobby wait -------------------------------- */
  if (s.status === "lobby") {
    return (
      <GateShell icon={<Disc3 className="size-9 animate-spin text-white [animation-duration:3s]" />}>
        <h1 className="font-display text-2xl font-extrabold sm:text-3xl">
          Игра ещё <span className="text-grad">не началась</span>
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm text-white/55">
          Как только кто-нибудь в лобби нажмёт «Начать викторину», всё включится
          здесь автоматически. Страницу можно не закрывать.
        </p>
        <div className="mt-6 flex items-center justify-center gap-2">
          <Equalizer color="var(--color-aqua)" />
          <span className="text-xs text-white/40">
            ждём старта · онлайн {s.onlineCount}
          </span>
        </div>
        <Link
          href="/lobby"
          className="mt-7 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-6 py-3 text-sm font-semibold text-white/80 transition-colors hover:bg-white/10"
        >
          В лобби
        </Link>
      </GateShell>
    );
  }

  /* ------------------------------- derived values ------------------------------- */
  const songId = s.song?.id ?? "";
  const isYT = s.song?.provider === "youtube";
  const roundLive =
    Boolean(s.song) &&
    (s.status === "loading" ||
      s.status === "countdown" ||
      s.status === "playing");

  // Shared start time: planned end of the countdown (identical for everyone).
  const startAtMs =
    s.status === "countdown"
      ? s.phaseEndsAt
      : s.status === "playing" && s.phaseEndsAt
        ? s.phaseEndsAt - s.maxRoundS * 1000
        : null;

  const secondsLeft = s.phaseEndsAt
    ? Math.max(0, Math.ceil((s.phaseEndsAt - now) / 1000))
    : 0;
  const elapsedS = startAtMs
    ? Math.max(0, Math.floor((now - startAtMs) / 1000))
    : 0;

  const presentSet = new Set(s.presentIds);
  const loadedSet = new Set(s.loadedIds);
  const loadPlayers = s.players.filter((p) => presentSet.has(p.id));
  const loadedCount = loadPlayers.filter((p) => loadedSet.has(p.id)).length;

  const readyTotal = Math.max(s.presentIds.length, 1);
  const readyCount = s.nextIds.filter((id) => presentSet.has(id)).length;
  const iVoted = s.nextIds.includes(meId) || votedRound === s.roundIndex;

  const answerProgress =
    s.eligible > 0 ? Math.min(1, s.answersCount / s.eligible) : 0;

  let phaseFraction = 0;
  if (s.status === "loading") {
    phaseFraction = loadPlayers.length ? loadedCount / loadPlayers.length : 0;
  } else if (s.status === "playing") {
    phaseFraction = answerProgress;
  } else if (s.status === "countdown" && s.phaseEndsAt) {
    phaseFraction = Math.min(
      1,
      Math.max(0, (s.phaseEndsAt - now) / (s.countdownS * 1000)),
    );
  } else if (s.status === "reveal") {
    phaseFraction = s.holding
      ? Math.min(1, readyCount / readyTotal)
      : s.phaseEndsAt
        ? Math.min(
            1,
            Math.max(0, (s.phaseEndsAt - now) / (s.revealS * 1000)),
          )
        : 0;
  }

  const waitingFor = Math.max(0, s.eligible - s.answersCount);
  const iAmDone = Boolean(s.myAnswer) || s.isOwner;

  /* ---------------------------------- finished --------------------------------- */
  if (s.status === "finished") {
    const max = Math.max(...s.scores.map((x) => x.points), 1);
    const winner = s.scores[0];
    const champions = s.scores.filter((x) => x.rank === 1);
    const avgSec = (row: ScoreRow) =>
      row.correct > 0 ? (row.totalMs / row.correct / 1000).toFixed(1) : null;
    return (
      <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-center"
        >
          <div className="mx-auto mb-5 grid size-20 place-items-center rounded-3xl bg-gradient-to-br from-lime to-aqua shadow-[0_0_60px_-10px_rgba(163,230,53,0.6)]">
            <Crown className="size-10 text-ink" />
          </div>
          <h1 className="font-display text-4xl font-black tracking-tight sm:text-6xl">
            <span className="text-grad">Финиш!</span>
          </h1>
          {winner && (
            <p className="mt-4 text-white/55">
              {champions.length > 1
                ? "Ничья на вершине — "
                : "Лучший музыкальный детектив — "}
              {champions.map((c, i) => (
                <span key={c.playerId}>
                  {i > 0 && <span className="text-white/35"> и </span>}
                  <span
                    className="font-display font-bold"
                    style={{ color: c.color }}
                  >
                    {c.name}
                  </span>
                </span>
              ))}
              {" · "}
              {winner.points} {plural(winner.points, "очко", "очка", "очков")}
            </p>
          )}
          <p className="mt-2 flex items-center justify-center gap-2 text-xs text-white/35">
            <Check className="size-3.5 text-lime" /> игра сохранена в историю
          </p>
        </motion.div>

        <div className="mt-10 space-y-2.5">
          {s.scores.map((row, i) => (
            <motion.div
              key={row.playerId}
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.25 + i * 0.1 }}
              className={`glass relative overflow-hidden rounded-2xl p-4 ${
                row.playerId === meId ? "ring-1 ring-white/25" : ""
              }`}
            >
              <motion.div
                className="absolute inset-y-0 left-0 opacity-15"
                style={{ background: row.color }}
                initial={{ width: 0 }}
                animate={{ width: `${(row.points / max) * 100}%` }}
                transition={{
                  delay: 0.45 + i * 0.1,
                  type: "spring",
                  stiffness: 60,
                  damping: 18,
                }}
              />
              <div className="relative flex items-center gap-4">
                <span className="font-display w-7 text-center text-base font-bold text-white/35">
                  {row.rank <= 3 ? MEDALS[row.rank - 1] : row.rank}
                </span>
                <span
                  className="font-display grid size-11 place-items-center rounded-2xl text-lg font-bold"
                  style={{ background: row.color }}
                >
                  {row.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 font-semibold">
                    {row.name}
                    {row.rank === 1 && <Crown className="size-4 text-lime" />}
                    {row.playerId === meId && (
                      <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-white/60 uppercase">
                        ты
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-white/40">
                    <span className="flex items-center gap-1">
                      <Target className="size-3" />
                      {row.correct} из {row.answered}
                      {row.answered > 0 && ` · ${row.accuracy}%`}
                    </span>
                    {avgSec(row) && (
                      <span className="flex items-center gap-1">
                        <Timer className="size-3" />
                        {avgSec(row)}с в среднем
                      </span>
                    )}
                  </div>
                </div>
                <span className="font-display text-2xl font-black">
                  {row.points}
                </span>
              </div>
            </motion.div>
          ))}
        </div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.6 }}
          className="mt-10 flex flex-wrap items-center justify-center gap-3"
        >
          <button
            type="button"
            onClick={playAgain}
            disabled={busy}
            className="flex items-center gap-2 rounded-full bg-gradient-to-r from-neon to-viol px-7 py-3.5 text-sm font-bold shadow-[0_10px_40px_-10px_rgba(255,46,136,0.7)] transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Ещё партию
          </button>
          <button
            type="button"
            onClick={toLobby}
            disabled={busy}
            className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-6 py-3.5 text-sm font-semibold text-white/80 transition-colors hover:bg-white/10"
          >
            <Music2 className="size-4" /> В лобби (сменить треки)
          </button>
          <Link
            href="/history"
            className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-6 py-3.5 text-sm font-semibold text-white/80 transition-colors hover:bg-white/10"
          >
            <History className="size-4" /> История игр
          </Link>
        </motion.div>
      </div>
    );
  }

  /* ------------------------ loading / countdown / playing / reveal ------------------------ */
  return (
    <div className="mx-auto max-w-3xl px-4 pt-8 pb-24 sm:px-6">
      {/* Invisible audio engine (YouTube / Spotify / Yandex behave the same
          from the outside): mounted from the "loading" phase on, so the track
          is already buffered when the shared countdown ends. */}
      {roundLive && s.song && (
        <TrackEngine
          key={`${s.song.id}-${s.roundIndex}-${engineAttempt}`}
          provider={s.song.provider}
          providerId={s.song.providerId}
          albumId={s.song.albumId}
          startAtMs={startAtMs}
          offsetRef={offsetRef}
          resyncNonce={resyncNonce}
          onLoaded={() => reportLoaded(songId)}
          onEnded={() => setTrackEnded(true)}
          onInfo={setEngine}
        />
      )}

      {/* header */}
      <div className="mb-5 flex items-center justify-between gap-4">
        <div className="font-display text-sm font-bold tracking-widest text-white/60">
          ТРЕК {pad(s.roundIndex + 1)}{" "}
          <span className="text-white/25">/ {pad(s.totalRounds)}</span>
        </div>
        <div className="flex items-center gap-2.5 rounded-full border border-white/10 bg-white/5 px-4 py-2 text-sm font-semibold text-white/70">
          {s.status === "playing" ? (
            <>
              <Users className="size-4 text-aqua" />
              ответили {s.answersCount} / {s.eligible}
            </>
          ) : s.status === "loading" ? (
            <>
              <Loader2 className="size-4 animate-spin text-aqua" />
              готовы {loadedCount} / {loadPlayers.length}
            </>
          ) : (
            <>
              <Timer className="size-4 text-neon" />
              {s.status === "countdown"
                ? "старт"
                : s.holding
                  ? `пауза · готовы ${readyCount} / ${readyTotal}`
                  : `разгадка · ${secondsLeft}с`}
            </>
          )}
        </div>
      </div>
      <div className="mb-7 h-1.5 overflow-hidden rounded-full bg-white/8">
        <div
          className="h-full rounded-full bg-gradient-to-r from-neon via-viol to-aqua transition-[width] duration-200 ease-linear"
          style={{ width: `${phaseFraction * 100}%` }}
        />
      </div>

      <AnimatePresence mode="wait">
        {/* STAGE: loading → countdown → playing (one persistent card) */}
        {roundLive && s.song && (
          <motion.section
            key={`stage-${s.roundIndex}`}
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
            className="glass relative overflow-hidden rounded-[2rem] p-6 sm:p-8"
          >
            <div
              className="pointer-events-none absolute -top-24 left-1/2 h-56 w-[30rem] -translate-x-1/2 rounded-full opacity-25 blur-3xl"
              style={{ background: accent }}
            />

            <div className="relative mb-4 flex items-center justify-between gap-3">
              {/* identical for every track, whatever service it came from */}
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[11px] font-semibold tracking-wide text-white/60">
                <Headphones className="size-3.5" />
                Угадай, чей трек
              </span>
              <span className="text-xs text-white/35">
                {s.status === "loading"
                  ? "подгружаем у всех"
                  : s.status === "countdown"
                    ? "все готовы"
                    : "звук без картинки — так честнее"}
              </span>
            </div>

            {/* Track can't start in this browser (blocked / throttled network) */}
            {engine.state === "error" && (
              <div className="relative mb-4 flex items-start gap-3 rounded-2xl border border-neon/40 bg-neon/10 px-4 py-3 text-left">
                <CircleAlert className="mt-0.5 size-4 shrink-0 text-neon" />
                <div className="min-w-0 flex-1 text-xs leading-relaxed text-white/70">
                  <b className="text-neon">Трек не запускается</b> — чаще всего
                  это блокировка или очень медленный доступ к музыкальному
                  сервису в вашей сети. Включи VPN/прокси и нажми «Повторить».
                  Остальные игроки слышат трек нормально — тебя ждать не будут.
                  <button
                    type="button"
                    onClick={() => setEngineAttempt((n) => n + 1)}
                    className="ml-1.5 inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 font-bold text-white transition-colors hover:bg-white/20"
                  >
                    <RefreshCw className="size-3" /> Повторить
                  </button>
                  {engine.detail && (
                    <p className="mt-1.5 font-mono text-[10px] leading-relaxed break-words text-white/35">
                      {engine.detail}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* LOADING */}
            {s.status === "loading" && (
              <div className="relative flex flex-col items-center gap-5 py-4 text-center">
                <Vinyl spinning={false} label={accent} size={150} />
                <div>
                  <p className="font-display text-lg font-bold">
                    Подгружаем трек у всех
                  </p>
                  <p className="mx-auto mt-1 max-w-xs text-xs text-white/45">
                    Музыка включится одновременно, когда у каждого игрока всё
                    загрузится — без «у меня ещё грузится».
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {loadPlayers.map((p) => {
                    const ok = loadedSet.has(p.id);
                    return (
                      <span
                        key={p.id}
                        className={`flex items-center gap-2 rounded-full border py-1.5 pr-3 pl-1.5 text-xs font-semibold transition-colors ${
                          ok
                            ? "border-lime/40 bg-lime/10 text-lime"
                            : "border-white/10 bg-white/5 text-white/50"
                        }`}
                      >
                        <span
                          className="font-display grid size-6 place-items-center rounded-full text-[11px] font-bold text-white"
                          style={{ background: p.color }}
                        >
                          {p.name.slice(0, 1).toUpperCase()}
                        </span>
                        {p.name}
                        {ok ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Loader2 className="size-3.5 animate-spin" />
                        )}
                      </span>
                    );
                  })}
                </div>
                {engine.state === "error" && (
                  <div className="flex max-w-xs flex-col items-center gap-1.5">
                    <p className="text-xs text-neon">
                      Этот трек не запускается в твоём браузере — остальные
                      слышат его как обычно, тебя ждать не будут.
                    </p>
                    {engine.detail && (
                      <p className="font-mono text-[10px] leading-relaxed break-words text-white/35">
                        {engine.detail}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* COUNTDOWN */}
            {s.status === "countdown" && (
              <div className="relative flex min-h-[260px] flex-col items-center justify-center text-center">
                <p className="text-sm font-semibold tracking-[0.3em] text-white/40 uppercase">
                  все готовы
                </p>
                <motion.div
                  key={secondsLeft}
                  initial={{ scale: 1.6, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  className="font-display my-3 text-[7rem] leading-none font-black text-grad sm:text-[9rem]"
                >
                  {Math.max(secondsLeft, 1)}
                </motion.div>
                <p className="max-w-xs text-sm text-white/50">
                  Трек стартует сам — у всех в один момент
                </p>
              </div>
            )}

            {/* PLAYING */}
            {s.status === "playing" && (
              <>
                {(
                  <div className="relative flex flex-col items-center gap-6 py-2">
                    <Vinyl
                      spinning={engine.state === "playing" && !engine.audioIssue}
                      label={accent}
                      size={210}
                    />
                    <div className="flex items-center gap-3">
                      <Equalizer
                        active={engine.state === "playing" && !engine.audioIssue}
                        color={accent}
                      />
                      <span className="text-sm text-white/50">
                        {engine.audioIssue
                          ? engine.state === "error"
                            ? "Этот трек не запускается у тебя"
                            : "Звук не пошёл? Нажми «Перезапустить»"
                          : engine.state === "ended"
                            ? "Трек доиграл до конца"
                          : engine.state === "playing"
                            ? "Играет у всех одновременно"
                            : engine.state === "ready"
                              ? "Трек загружен — ждём момента старта"
                              : "Подключаюсь…"}
                      </span>
                    </div>
                    {engine.audioIssue && engine.state !== "ended" ? (
                      <button
                        type="button"
                        onClick={() => setResyncNonce((n) => n + 1)}
                        className="flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-ink transition-transform hover:scale-105 active:scale-95"
                      >
                        <RefreshCw className="size-4" /> Перезапустить звук
                        <Volume2 className="size-4" />
                      </button>
                    ) : (
                      engine.state !== "ended" && (
                        <button
                          type="button"
                          onClick={() => setResyncNonce((n) => n + 1)}
                          className="text-xs text-white/30 underline-offset-2 transition-colors hover:text-white/60 hover:underline"
                        >
                          Не слышно? Перезапустить звук
                        </button>
                      )
                    )}
                    {engine.audioIssue && engine.detail && (
                      <p className="max-w-sm text-center font-mono text-[10px] leading-relaxed break-words text-white/30">
                        {engine.detail}
                      </p>
                    )}
                  </div>
                )}

                {/* answers zone */}
                <div className="relative mt-6 border-t border-white/8 pt-6">
                  {iAmDone ? (
                    <div className="flex flex-col items-center gap-3 py-2 text-center">
                      {s.isOwner ? (
                        <>
                          <EyeOff className="size-6 text-white/40" />
                          <p className="font-display text-lg font-bold">
                            Тс-с-с… это твой трек!
                          </p>
                        </>
                      ) : s.myAnswer?.correct ? (
                        <span className="flex items-center gap-2 rounded-full bg-lime/15 px-5 py-2.5 font-display text-lg font-bold text-lime">
                          <Check className="size-5" /> Верно! +
                          {s.myAnswer.points}
                        </span>
                      ) : (
                        <span className="flex items-center gap-2 rounded-full bg-neon/15 px-5 py-2.5 font-display text-lg font-bold text-neon">
                          <X className="size-5" /> Мимо
                        </span>
                      )}

                      {waitingFor > 0 ? (
                        <div className="flex flex-col items-center gap-2">
                          <p className="flex items-center gap-2 text-sm text-white/55">
                            <Equalizer
                              active
                              color="var(--color-aqua)"
                              bars={3}
                            />
                            Музыка играет — ждём ещё{" "}
                            <span className="font-bold text-white">
                              {waitingFor}
                            </span>{" "}
                            {waitingFor === 1 ? "игрока" : "игроков"}
                          </p>
                          <p className="text-xs text-white/35">
                            раунд закончится, как только ответят все
                            {trackEnded && " · трек уже доиграл"}
                          </p>
                          <button
                            type="button"
                            onClick={showAnswer}
                            disabled={skipping}
                            className={`mt-1 flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-bold transition-all ${
                              trackEnded
                                ? "animate-glow-pulse bg-white text-ink hover:scale-105"
                                : "border border-white/15 bg-white/5 text-white/60 hover:bg-white/10"
                            }`}
                          >
                            {skipping ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <SkipForward className="size-3.5" />
                            )}
                            Не ждать — показать ответ
                          </button>
                        </div>
                      ) : (
                        <p className="text-xs text-white/40">
                          все ответили · показываю разгадку…
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="mb-4 text-center font-display text-sm font-bold tracking-[0.3em] text-white/40 uppercase">
                        Чей это трек?
                      </p>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {s.players
                          .filter((p) => p.id !== meId)
                          .map((p) => (
                            <AnswerButton
                              key={p.id}
                              player={p}
                              pending={pendingGuess === p.id}
                              disabled={Boolean(pendingGuess)}
                              onClick={() => answer(p.id)}
                            />
                          ))}
                      </div>
                      <p className="mt-4 text-center text-xs text-white/35">
                        Трек играет целиком · чем быстрее ответишь, тем больше
                        очков (до +150) · идёт {Math.floor(elapsedS / 60)}:
                        {pad(elapsedS % 60)}
                      </p>
                    </>
                  )}
                </div>
              </>
            )}
          </motion.section>
        )}

        {/* REVEAL */}
        {s.status === "reveal" && s.songInfo && (
          <motion.section
            key={`reveal-${s.roundIndex}`}
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
            className="glass relative overflow-hidden rounded-[2rem] p-6 sm:p-8"
          >
            <div
              className="pointer-events-none absolute -top-24 left-1/2 h-56 w-[30rem] -translate-x-1/2 rounded-full opacity-30 blur-3xl"
              style={{ background: s.songInfo.ownerColor }}
            />

            <div className="relative flex flex-wrap items-center gap-5">
              {s.songInfo.thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={s.songInfo.thumbnail}
                  alt=""
                  className="size-24 rounded-3xl object-cover shadow-2xl sm:size-28"
                />
              ) : (
                <span className="grid size-24 shrink-0 place-items-center rounded-3xl bg-white/8 sm:size-28">
                  <Music2 className="size-10 text-white/40" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="mb-1.5">
                  {s.isOwner ? (
                    <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold tracking-widest text-white/70 uppercase">
                      Твой трек
                    </span>
                  ) : s.myAnswer?.correct ? (
                    <span className="flex w-fit items-center gap-1.5 rounded-full bg-lime/15 px-3 py-1 text-xs font-bold tracking-widest text-lime uppercase">
                      <Check className="size-3.5" /> Верно +{s.myAnswer.points}
                    </span>
                  ) : s.myAnswer ? (
                    <span className="flex w-fit items-center gap-1.5 rounded-full bg-neon/15 px-3 py-1 text-xs font-bold tracking-widest text-neon uppercase">
                      <X className="size-3.5" /> Мимо
                    </span>
                  ) : (
                    <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold tracking-widest text-white/60 uppercase">
                      Ты не успел ответить
                    </span>
                  )}
                </div>
                <div className="font-display truncate text-xl font-bold sm:text-2xl">
                  {s.songInfo.title}
                </div>
                <div className="truncate text-sm text-white/50">
                  {s.songInfo.artist || "исполнитель неизвестен"}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-white/50">
                    {s.songInfo.owners.length > 1
                      ? "Общий трек —"
                      : "Это трек"}
                  </span>
                  {s.songInfo.owners.map((o) => (
                    <span
                      key={o.id}
                      className="flex items-center gap-1.5 rounded-full px-2.5 py-1 font-display text-xs font-bold"
                      style={{ background: `${o.color}22`, color: o.color }}
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{ background: o.color }}
                      />
                      {o.name}
                    </span>
                  ))}
                </div>
                {s.songInfo.owners.length > 1 && (
                  <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-aqua">
                    <Users className="size-3.5" />
                    Совпадение вкусов! Засчитан любой из них
                  </div>
                )}
              </div>
              {s.song && (
                <ProviderChip provider={s.song.provider as MusicProvider} />
              )}
            </div>

            {s.guesses && s.guesses.length > 0 && (
              <div className="relative mt-6 space-y-1.5 border-t border-white/8 pt-5">
                {s.guesses.map((g) => (
                  <div
                    key={g.guesserId}
                    className="flex items-center gap-3 rounded-xl px-2 py-1.5 text-sm"
                  >
                    <span
                      className="font-display grid size-7 place-items-center rounded-lg text-xs font-bold"
                      style={{ background: g.guesserColor }}
                    >
                      {g.guesserName.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="font-medium">{g.guesserName}</span>
                    <span className="text-white/35">→ {g.guessedName}</span>
                    <span className="ml-auto flex items-center gap-2 text-xs text-white/40">
                      {(g.elapsedMs / 1000).toFixed(1)}с
                      {g.correct ? (
                        <span className="flex items-center gap-1 font-bold text-lime">
                          <Check className="size-3.5" />+{g.points}
                        </span>
                      ) : (
                        <X className="size-4 text-neon/70" />
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* clip + "next" controls */}
            <div className="relative mt-6 flex flex-wrap items-center gap-2.5 border-t border-white/8 pt-5">
              {isYT && (
                <button
                  type="button"
                  onClick={openClip}
                  disabled={clipOpen}
                  className="flex items-center gap-2 rounded-full bg-gradient-to-r from-neon to-viol px-5 py-2.5 text-sm font-bold shadow-[0_8px_30px_-10px_rgba(255,46,136,0.7)] transition-transform enabled:hover:scale-105 enabled:active:scale-95 disabled:opacity-60"
                >
                  <Clapperboard className="size-4" />
                  {clipOpen ? "Клип открыт" : "Смотреть клип"}
                </button>
              )}
              <a
                href={s.songInfo.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-white/70 transition-colors hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="size-3.5" />
                {isYT
                  ? "Открыть на YouTube"
                  : `Открыть в ${
                      PROVIDER_META[(s.song?.provider ?? "spotify") as MusicProvider]
                        .label
                    }`}
              </a>

              <button
                type="button"
                onClick={voteNext}
                disabled={iVoted}
                className={`ml-auto flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold transition-all ${
                  iVoted
                    ? "bg-white/10 text-white/50"
                    : "bg-white text-ink hover:scale-105 active:scale-95"
                }`}
              >
                {iVoted ? (
                  <Check className="size-4" />
                ) : (
                  <ArrowRight className="size-4" />
                )}
                {iVoted ? "Жду остальных" : "Дальше"}
                <span className="font-display text-xs opacity-60">
                  {readyCount}/{readyTotal}
                </span>
              </button>
            </div>

            {s.holding && (
              <p className="relative mt-3 flex items-center gap-2 rounded-2xl border border-aqua/25 bg-aqua/10 px-4 py-2.5 text-xs text-aqua">
                <Clapperboard className="size-4 shrink-0" />
                Игра на паузе — кто-то смотрит клип. Следующий трек начнётся,
                когда все нажмут «Дальше».
              </p>
            )}

            {clipOpen && isYT && s.song && (
              <div className="relative mt-4">
                <ClipViewer videoId={s.song.providerId} />
                <p className="mt-2 text-center text-[11px] text-white/35">
                  Если видео не воспроизводится — правообладатель запретил
                  встраивание, используй «Открыть на YouTube».
                </p>
              </div>
            )}

            {!s.holding && (
              <p className="relative mt-4 text-center text-xs text-white/35">
                {s.roundIndex + 1 < s.totalRounds
                  ? `следующий трек через ${secondsLeft}с — или как только все нажмут «Дальше»`
                  : "Итоги через пару секунд…"}
              </p>
            )}
          </motion.section>
        )}
      </AnimatePresence>

      {/* leaderboard — frozen on the server while people are guessing */}
      {s.scoresFrozen && (
        <p className="mt-8 flex items-center justify-center gap-1.5 text-[11px] text-white/35">
          <Lock className="size-3" />
          счёт обновится после разгадки — чтобы никто не узнал ответ по чужим очкам
        </p>
      )}
      <div
        className={`${
          s.scoresFrozen ? "mt-2" : "mt-8"
        } flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-white/40`}
      >
        {s.scores.map((row) => (
          <span
            key={row.playerId}
            className={`flex items-center gap-1.5 ${
              row.playerId === meId ? "text-white/80" : ""
            }`}
          >
            <span
              className="size-2 rounded-full"
              style={{ background: row.color }}
            />
            {row.name}{" "}
            <span className="font-display font-bold">{row.points}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function GateShell({
  icon,
  children,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-xl flex-col items-center justify-center px-4 py-16 text-center">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="glass w-full rounded-[2rem] p-10"
      >
        <div className="mx-auto mb-6 grid size-18 place-items-center rounded-2xl bg-gradient-to-br from-neon to-viol p-4 shadow-[0_0_40px_rgba(255,46,136,0.4)]">
          {icon}
        </div>
        {children}
      </motion.div>
    </div>
  );
}

function AnswerButton({
  player,
  pending,
  disabled,
  onClick,
}: {
  player: PlayerLite;
  pending: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled && !pending}
      onClick={onClick}
      className={`glass flex items-center gap-3 rounded-2xl border p-3.5 text-left transition-all duration-200 active:scale-95 ${
        pending
          ? "border-aqua/60 bg-aqua/10"
          : "border-white/10 enabled:hover:scale-[1.03] enabled:hover:border-white/30 disabled:opacity-45"
      }`}
    >
      <span
        className="font-display grid size-10 shrink-0 place-items-center rounded-xl text-base font-bold"
        style={{ background: player.color }}
      >
        {pending ? (
          <Loader2 className="size-5 animate-spin" />
        ) : (
          player.name.slice(0, 1).toUpperCase()
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">
        {player.name}
      </span>
    </button>
  );
}
