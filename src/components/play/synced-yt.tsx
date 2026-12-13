"use client";

import { useCallback, useEffect, useRef, type MutableRefObject } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytPromise: Promise<void> | null = null;

/**
 * Loads the IFrame API with a hard timeout and two retries. On networks where
 * YouTube is blocked/throttled (common in RU) the script simply never arrives —
 * without this the player would hang on "loading" forever and the room would
 * wait for a browser that can never play anything.
 */
export function loadYouTubeApi(timeoutMs = 10000): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (!ytPromise) {
    ytPromise = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (ok) {
          resolve();
        } else {
          // Allow the next attempt to start a fresh load.
          ytPromise = null;
          reject(new Error("youtube_api_unavailable"));
        }
      };

      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        finish(true);
      };

      const load = (attempt: number) => {
        const tag = document.createElement("script");
        tag.src = `https://www.youtube.com/iframe_api${
          attempt ? `?retry=${attempt}` : ""
        }`;
        tag.async = true;
        tag.onerror = () => {
          tag.remove();
          if (attempt < 2) load(attempt + 1);
          else finish(false);
        };
        document.head.appendChild(tag);
      };
      load(0);
      window.setTimeout(() => finish(false), timeoutMs);
    });
  }
  return ytPromise;
}

export type EngineState = "loading" | "ready" | "playing" | "ended" | "error";

export interface EngineInfo {
  state: EngineState;
  audioIssue: boolean;
  /** Short diagnostic line shown when something goes wrong (why, which signals arrived). */
  detail?: string;
}

/**
 * Headless hidden YouTube player with a two-step start:
 *
 *  1. PRELOAD — as soon as it is mounted (while the room is in the "loading"
 *     phase) the video is started muted, so the browser buffers it, then it is
 *     frozen at 0:00 and `onLoaded` tells the server "I'm ready".
 *  2. START — when the server announces the shared start time (`startAtMs`,
 *     server epoch) the sound is switched on and playback begins at exactly
 *     that moment on every device.
 *
 * Drift is corrected against the shared clock while the track plays.
 */
export function YouTubeEngine({
  videoId,
  startAtMs,
  offsetRef,
  resyncNonce,
  onLoaded,
  onEnded,
  onInfo,
}: {
  videoId: string;
  /** Server-epoch start time; null while the room is still loading. */
  startAtMs: number | null;
  offsetRef: MutableRefObject<number>;
  resyncNonce: number;
  onLoaded?: () => void;
  onEnded?: () => void;
  onInfo?: (info: EngineInfo) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<any>(null);
  const startAtRef = useRef<number | null>(startAtMs);
  const loadedRef = useRef(false);
  const reportedRef = useRef(false);
  const kickedRef = useRef(false);
  const endedRef = useRef(false);
  const kickTimerRef = useRef<number | null>(null);
  const kickWatchRef = useRef<number | null>(null);
  const driftRef = useRef<number | null>(null);
  const infoRef = useRef<EngineInfo>({ state: "loading", audioIssue: false });
  const firstNonceRef = useRef(resyncNonce);
  // Callbacks live in a ref: the parent re-renders constantly (live timer) and
  // must never cause the player to be torn down and rebuilt.
  const cbRef = useRef({ onLoaded, onEnded, onInfo });

  useEffect(() => {
    cbRef.current = { onLoaded, onEnded, onInfo };
  });

  const serverNow = useCallback(
    () => Date.now() + offsetRef.current,
    [offsetRef],
  );

  const setInfo = useCallback((patch: Partial<EngineInfo>) => {
    const next = { ...infoRef.current, ...patch };
    const cur = infoRef.current;
    // Compare EVERY field — a detail-only update used to be dropped here.
    if (
      next.state === cur.state &&
      next.audioIssue === cur.audioIssue &&
      next.detail === cur.detail
    ) {
      return;
    }
    infoRef.current = next;
    cbRef.current.onInfo?.(next);
  }, []);

  const report = useCallback(() => {
    if (reportedRef.current) return;
    reportedRef.current = true;
    cbRef.current.onLoaded?.();
  }, []);

  const clearKick = useCallback(() => {
    if (kickTimerRef.current !== null) {
      window.clearTimeout(kickTimerRef.current);
      kickTimerRef.current = null;
    }
  }, []);

  const clearDrift = useCallback(() => {
    if (driftRef.current !== null) {
      window.clearInterval(driftRef.current);
      driftRef.current = null;
    }
  }, []);

  /** Switch the sound on and jump to the shared position. */
  const kick = useCallback(() => {
    const p = playerRef.current;
    const start = startAtRef.current;
    if (!p?.playVideo || start === null) return;
    clearKick();
    const elapsed = Math.max(0, (serverNow() - start) / 1000);
    kickedRef.current = true;
    endedRef.current = false;
    try {
      p.unMute?.();
      p.setVolume?.(100);
      p.seekTo(elapsed, true);
      p.playVideo();
    } catch {
      /* noop */
    }
    setInfo({ state: "playing", audioIssue: false });

    // If the media CDN is blocked, playVideo() silently never starts: catch
    // that instead of showing a frozen "Подключаюсь…" forever.
    if (kickWatchRef.current !== null) window.clearTimeout(kickWatchRef.current);
    kickWatchRef.current = window.setTimeout(() => {
      const cur = infoRef.current.state;
      if (cur !== "playing" && cur !== "ended" && cur !== "error") {
        setInfo({ audioIssue: true });
      }
    }, 8000);

    clearDrift();
    driftRef.current = window.setInterval(() => {
      const pl = playerRef.current;
      const st = startAtRef.current;
      if (!pl?.getCurrentTime || st === null || endedRef.current) return;
      const expected = (serverNow() - st) / 1000;
      const dur = pl.getDuration?.() ?? 0;
      if (dur > 0 && expected > dur - 0.5) return;
      try {
        if (Math.abs(pl.getCurrentTime() - expected) > 2) {
          pl.seekTo(expected, true);
        }
      } catch {
        /* noop */
      }
    }, 2000);
  }, [serverNow, setInfo, clearKick, clearDrift]);

  /** Starts as soon as the track is buffered AND the start time is known. */
  const schedule = useCallback(() => {
    if (kickedRef.current || !loadedRef.current) return;
    const start = startAtRef.current;
    if (start === null) return;
    clearKick();
    const delay = start - serverNow();
    if (delay > 20) {
      kickTimerRef.current = window.setTimeout(kick, delay);
    } else {
      kick();
    }
  }, [serverNow, kick, clearKick]);

  // The shared start time arrives after everybody has reported "loaded".
  useEffect(() => {
    startAtRef.current = startAtMs;
    schedule();
  }, [startAtMs, schedule]);

  // "Restart sound" button
  useEffect(() => {
    if (resyncNonce === firstNonceRef.current) return;
    kick();
  }, [resyncNonce, kick]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    let readyFallback: number | null = null;
    loadedRef.current = false;
    reportedRef.current = false;
    kickedRef.current = false;
    endedRef.current = false;
    infoRef.current = { state: "loading", audioIssue: false };
    cbRef.current.onInfo?.(infoRef.current);

    // Never let one slow browser hold the whole room hostage: after 15s we
    // stop waiting AND surface the problem to the player.
    const watchdog = window.setTimeout(() => {
      if (infoRef.current.state === "loading") {
        setInfo({
          state: "error",
          audioIssue: true,
          detail: "плеер YouTube не ответил за 15 секунд (сеть?)",
        });
      }
      report();
    }, 15000);

    const markLoaded = () => {
      if (loadedRef.current) return;
      loadedRef.current = true;
      if (!kickedRef.current) setInfo({ state: "ready" });
      report();
      schedule();
    };

    loadYouTubeApi()
      .then(() => {
      if (cancelled) return;
      const mount = document.createElement("div");
      host.appendChild(mount);

      const player = new window.YT.Player(mount, {
        width: 2,
        height: 2,
        videoId,
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            if (cancelled) return;
            try {
              // Muted playback is always allowed — it forces the browser to
              // buffer the track while everybody else is still loading.
              player.mute();
              player.playVideo();
            } catch {
              /* noop */
            }
            readyFallback = window.setTimeout(markLoaded, 6000);
          },
          onStateChange: (e: any) => {
            if (cancelled) return;
            const S = window.YT.PlayerState;
            if (e.data === S.PLAYING) {
              if (kickWatchRef.current !== null) {
                window.clearTimeout(kickWatchRef.current);
                kickWatchRef.current = null;
              }
              if (!kickedRef.current) {
                // Preload done: freeze at the very beginning and wait.
                try {
                  player.pauseVideo();
                  player.seekTo(0, true);
                } catch {
                  /* noop */
                }
                markLoaded();
              } else {
                setInfo({ state: "playing", audioIssue: false });
              }
            } else if (e.data === S.ENDED) {
              if (kickedRef.current) {
                endedRef.current = true;
                clearDrift();
                setInfo({ state: "ended" });
                cbRef.current.onEnded?.();
              }
            } else if (e.data === S.PAUSED) {
              if (kickedRef.current && !endedRef.current) {
                setInfo({ audioIssue: true });
              }
            }
          },
          onError: (e: any) => {
            if (cancelled) return;
            setInfo({
              state: "error",
              audioIssue: true,
              detail: `YouTube ответил ошибкой плеера, код ${e?.data ?? "?"}`,
            });
            // Tell the room we're "done" so nobody waits for a broken embed.
            report();
          },
        },
      });
      playerRef.current = player;
    })
      .catch(() => {
        if (cancelled) return;
        // YouTube is unreachable from this network (blocked / throttled):
        // say it out loud instead of hanging on "loading" forever, and let
        // the room proceed without this browser.
        setInfo({
          state: "error",
          audioIssue: true,
          detail: "API YouTube не загрузился — сеть его блокирует",
        });
        report();
      });

    return () => {
      cancelled = true;
      window.clearTimeout(watchdog);
      if (kickWatchRef.current !== null) {
        window.clearTimeout(kickWatchRef.current);
        kickWatchRef.current = null;
      }
      if (readyFallback !== null) window.clearTimeout(readyFallback);
      clearKick();
      clearDrift();
      try {
        playerRef.current?.destroy?.();
      } catch {
        /* noop */
      }
      playerRef.current = null;
      host.innerHTML = "";
    };
  }, [videoId, report, schedule, setInfo, clearKick, clearDrift]);

  return (
    <div
      ref={hostRef}
      aria-hidden
      className="pointer-events-none fixed right-0 bottom-0 h-[3px] w-[3px] overflow-hidden opacity-[0.01]"
    />
  );
}
