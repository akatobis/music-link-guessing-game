"use client";

import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { EngineInfo } from "./synced-yt";

/* eslint-disable @typescript-eslint/no-explicit-any */

declare global {
  interface Window {
    onSpotifyIframeApiReady?: (api: any) => void;
  }
}

let apiInstance: any = null;
let apiPromise: Promise<any> | null = null;

/**
 * Loads Spotify's official iFrame API (hard timeout + 2 retries, same idea as
 * the YouTube loader: a blocked service must never hang the game).
 */
function loadSpotifyApi(timeoutMs = 10000): Promise<any> {
  if (apiInstance) return Promise.resolve(apiInstance);
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (api?: any) => {
        if (settled) return;
        settled = true;
        if (api) {
          apiInstance = api;
          resolve(api);
        } else {
          apiPromise = null;
          reject(new Error("spotify_api_unavailable"));
        }
      };

      const prev = window.onSpotifyIframeApiReady;
      window.onSpotifyIframeApiReady = (api) => {
        prev?.(api);
        finish(api);
      };

      const load = (attempt: number) => {
        const tag = document.createElement("script");
        tag.src = "https://open.spotify.com/embed/iframe-api/v1";
        tag.async = true;
        tag.onerror = () => {
          tag.remove();
          if (attempt < 2) load(attempt + 1);
          else finish();
        };
        document.head.appendChild(tag);
      };
      load(0);
      window.setTimeout(() => finish(), timeoutMs);
    });
  }
  return apiPromise;
}

/**
 * Invisible Spotify player driven entirely through the iFrame API — the
 * embed (cover, title, artist, green branding) is never shown, so it cannot
 * give away what the track is or where it comes from.
 *
 * Same contract as the other engines: pre-load → report "loaded" → start at
 * the shared server time → report "ended".
 */
export function SpotifyEngine({
  trackId,
  startAtMs,
  offsetRef,
  resyncNonce,
  onLoaded,
  onEnded,
  onInfo,
}: {
  trackId: string;
  startAtMs: number | null;
  offsetRef: MutableRefObject<number>;
  resyncNonce: number;
  onLoaded?: () => void;
  onEnded?: () => void;
  onInfo?: (info: EngineInfo) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<any>(null);
  const startAtRef = useRef<number | null>(startAtMs);
  const loadedRef = useRef(false);
  const reportedRef = useRef(false);
  const kickedRef = useRef(false);
  const endedRef = useRef(false);
  const wasPlayingRef = useRef(false);
  const kickTimerRef = useRef<number | null>(null);
  const kickWatchRef = useRef<number | null>(null);
  const endGuardRef = useRef<number | null>(null);
  const infoRef = useRef<EngineInfo>({ state: "loading", audioIssue: false });
  const firstNonceRef = useRef(resyncNonce);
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

  const clearWatch = useCallback(() => {
    if (kickWatchRef.current !== null) {
      window.clearTimeout(kickWatchRef.current);
      kickWatchRef.current = null;
    }
  }, []);

  const clearEndGuard = useCallback(() => {
    if (endGuardRef.current !== null) {
      window.clearTimeout(endGuardRef.current);
      endGuardRef.current = null;
    }
  }, []);

  const markEnded = useCallback(() => {
    if (endedRef.current) return;
    endedRef.current = true;
    clearEndGuard();
    setInfo({ state: "ended" });
    cbRef.current.onEnded?.();
  }, [setInfo, clearEndGuard]);

  const kick = useCallback(() => {
    const c = ctrlRef.current;
    const start = startAtRef.current;
    if (!c || start === null) return;
    clearKick();
    const elapsed = Math.max(0, (serverNow() - start) / 1000);
    kickedRef.current = true;
    endedRef.current = false;
    wasPlayingRef.current = false;
    try {
      c.play();
      // Late joiner / manual restart: catch up with the shared position.
      if (elapsed > 2) c.seek(Math.floor(elapsed));
    } catch {
      /* noop */
    }
    setInfo({ state: "playing", audioIssue: false });

    // Browsers (Safari, strict Firefox) can refuse script-started audio.
    // Detect it and let the UI offer the one-tap "restart sound" button —
    // calling play() from a click is always allowed.
    clearWatch();
    kickWatchRef.current = window.setTimeout(() => {
      if (!wasPlayingRef.current && !endedRef.current) {
        setInfo({ audioIssue: true });
      }
    }, 4500);
  }, [serverNow, setInfo, clearKick, clearWatch]);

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

  useEffect(() => {
    startAtRef.current = startAtMs;
    schedule();
  }, [startAtMs, schedule]);

  useEffect(() => {
    if (resyncNonce === firstNonceRef.current) return;
    kick();
  }, [resyncNonce, kick]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    loadedRef.current = false;
    reportedRef.current = false;
    kickedRef.current = false;
    endedRef.current = false;
    wasPlayingRef.current = false;
    infoRef.current = { state: "loading", audioIssue: false };
    cbRef.current.onInfo?.(infoRef.current);

    // Never let one slow browser hold the room hostage.
    const watchdog = window.setTimeout(() => {
      if (infoRef.current.state === "loading") {
        setInfo({
          state: "error",
          audioIssue: true,
          detail: "плеер Spotify не ответил за 15 секунд (сеть?)",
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

    loadSpotifyApi()
      .then((api) => {
        if (cancelled) return;
        const mount = document.createElement("div");
        host.appendChild(mount);
        api.createController(
          mount,
          { uri: `spotify:track:${trackId}`, width: 320, height: 80 },
          (ctrl: any) => {
            if (cancelled) {
              try {
                ctrl.destroy();
              } catch {
                /* noop */
              }
              return;
            }
            ctrlRef.current = ctrl;
            ctrl.addListener("ready", markLoaded);
            ctrl.addListener("playback_update", (e: any) => {
              if (cancelled || !kickedRef.current) return;
              // The embed repeats its last event (position == duration) —
              // once the track is over, later events must not flip the state
              // back to "playing". A manual restart resets endedRef in kick().
              if (endedRef.current) return;
              const d = e?.data ?? {};
              if (d.isPaused === false) {
                wasPlayingRef.current = true;
                clearWatch();
                setInfo({ state: "playing", audioIssue: false });

                // Verified in a real browser: at the end of the 30s preview the
                // embed does NOT report a pause. Its last event is simply
                // paused=false with position == duration, then silence. So the
                // end is detected by position — plus a guard timer in case the
                // final event never arrives.
                const dur = Number(d.duration);
                const pos = Number(d.position);
                if (dur > 0 && pos >= 0) {
                  if (pos >= dur - 400) {
                    markEnded();
                  } else if (!endedRef.current) {
                    clearEndGuard();
                    endGuardRef.current = window.setTimeout(
                      markEnded,
                      dur - pos + 2500,
                    );
                  }
                }
              } else if (
                d.isPaused === true &&
                wasPlayingRef.current &&
                !endedRef.current
              ) {
                // We never pause it ourselves, so a pause after playing also
                // means the track has finished.
                markEnded();
              }
            });
          },
        );
      })
      .catch(() => {
        if (cancelled) return;
        // Spotify is unreachable from this network.
        setInfo({
          state: "error",
          audioIssue: true,
          detail: "API Spotify не загрузился — сеть его блокирует",
        });
        report();
      });

    return () => {
      cancelled = true;
      window.clearTimeout(watchdog);
      clearKick();
      clearWatch();
      clearEndGuard();
      try {
        ctrlRef.current?.destroy?.();
      } catch {
        /* noop */
      }
      ctrlRef.current = null;
      host.innerHTML = "";
    };
  }, [
    trackId,
    report,
    schedule,
    setInfo,
    clearKick,
    clearWatch,
    clearEndGuard,
    markEnded,
  ]);

  return (
    <div
      ref={hostRef}
      aria-hidden
      // NB: must stay INSIDE the viewport. Spotify's embed never initialises
      // (no "ready" event) while its iframe is parked off-screen — verified in
      // a real browser. A 1px, clipped, near-transparent box is invisible but
      // counts as "on screen".
      className="pointer-events-none fixed right-0 bottom-0 h-px w-px overflow-hidden opacity-[0.01]"
    />
  );
}
