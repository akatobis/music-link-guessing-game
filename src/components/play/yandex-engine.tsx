"use client";

import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { EngineInfo } from "./synced-yt";

const YANDEX_ORIGIN = "https://music.yandex.ru";

/**
 * Invisible Yandex Music player.
 *
 * The embeddable widget has an (undocumented) postMessage protocol, read from
 * the widget's own source:
 *   widget → page : { source: "YANDEX_MUSIC", type: "READY" }
 *                   { source: "YANDEX_MUSIC", type: "STATE", payload: { status } }
 *                   { source: "YANDEX_MUSIC", type: "ERROR", payload: { code } }
 *   page → widget : { source: "EXTERNAL_PLAYER", type: "PLAY_SOURCE" | "PAUSE" | "RESUME" }
 * The widget only talks to the origin passed in `?parentOrigin=`.
 *
 * Status values: IDLE | LOADING | PLAYING | PAUSED | STOPPED | ENDED | ERROR.
 * There is no seek command, so a late joiner starts the fragment from 0:00.
 */
export function YandexEngine({
  trackId,
  albumId,
  startAtMs,
  offsetRef,
  resyncNonce,
  onLoaded,
  onEnded,
  onInfo,
}: {
  trackId: string;
  albumId: string | null;
  startAtMs: number | null;
  offsetRef: MutableRefObject<number>;
  resyncNonce: number;
  onLoaded?: () => void;
  onEnded?: () => void;
  onInfo?: (info: EngineInfo) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const startAtRef = useRef<number | null>(startAtMs);
  const loadedRef = useRef(false);
  const reportedRef = useRef(false);
  const kickedRef = useRef(false);
  const endedRef = useRef(false);
  const wasPlayingRef = useRef(false);
  const kickTimerRef = useRef<number | null>(null);
  const kickWatchRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const recvRef = useRef<Set<string>>(new Set());
  const sentRef = useRef<Set<string>>(new Set());
  const fallbackLoadedRef = useRef(false);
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

  /** One-line diagnostic: which widget signals arrived / commands were sent. */
  const refreshDetail = useCallback(() => {
    const recv = [...recvRef.current];
    const sent = [...sentRef.current];
    setInfo({
      detail: `виджет Яндекса: ${recv.length ? recv.join(" → ") : "ответов нет"}${
        fallbackLoadedRef.current ? " · фрейм загружен без READY" : ""
      }${sent.length ? ` · отправлено: ${sent.join(", ")}` : ""}`,
    });
  }, [setInfo]);

  const clearResume = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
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

  const send = useCallback(
    (type: string) => {
      sentRef.current.add(type);
      try {
        frameRef.current?.contentWindow?.postMessage(
          { source: "EXTERNAL_PLAYER", type },
          YANDEX_ORIGIN,
        );
      } catch {
        /* noop */
      }
      refreshDetail();
    },
    [refreshDetail],
  );

  const kick = useCallback(() => {
    const start = startAtRef.current;
    if (!frameRef.current || start === null) return;
    clearKick();
    clearResume();
    kickedRef.current = true;
    endedRef.current = false;
    wasPlayingRef.current = false;
    send("PLAY_SOURCE");
    setInfo({ state: "playing", audioIssue: false });

    // Safety net: PLAY_SOURCE starts a fresh play, but if for any reason the
    // widget considers itself paused, RESUME is the designed "start" command.
    resumeTimerRef.current = window.setTimeout(() => {
      if (!wasPlayingRef.current && !endedRef.current) send("RESUME");
    }, 2500);

    clearWatch();
    kickWatchRef.current = window.setTimeout(() => {
      if (!wasPlayingRef.current && !endedRef.current) {
        setInfo({ audioIssue: true });
      }
    }, 6000);
  }, [send, setInfo, clearKick, clearWatch, clearResume]);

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

    const markLoaded = () => {
      if (loadedRef.current) return;
      loadedRef.current = true;
      if (!kickedRef.current) setInfo({ state: "ready" });
      report();
      schedule();
    };

    // Never let one slow browser hold the room hostage.
    const watchdog = window.setTimeout(() => {
      if (!loadedRef.current) {
        setInfo({ state: "error", audioIssue: true });
        report();
      }
    }, 15000);

    const onMessage = (e: MessageEvent) => {
      if (cancelled) return;
      if (e.origin !== YANDEX_ORIGIN) return;
      if (e.source !== frameRef.current?.contentWindow) return;
      const m = e.data as {
        source?: string;
        type?: string;
        payload?: { status?: string; code?: string };
      } | null;
      if (!m || m.source !== "YANDEX_MUSIC") return;
      recvRef.current.add(
        m.type === "STATE"
          ? `STATE:${String(m.payload?.status ?? "?").toUpperCase()}`
          : String(m.type ?? "?"),
      );
      refreshDetail();
      // eslint-disable-next-line no-console
      console.warn("[yandex-widget]", m.type, m.payload ?? "");

      if (m.type === "READY") {
        markLoaded();
      } else if (m.type === "STATE") {
        const status = String(m.payload?.status ?? "").toUpperCase();
        if (status === "PLAYING" && !kickedRef.current) {
          // The fallback widget may autoplay before the shared start time:
          // silence it until the countdown ends (PLAY_SOURCE restarts at 0:00).
          send("PAUSE");
        } else if (status === "PLAYING" && kickedRef.current) {
          wasPlayingRef.current = true;
          clearWatch();
          clearResume();
          setInfo({ state: "playing", audioIssue: false });
        } else if (status === "ENDED" && kickedRef.current) {
          if (!endedRef.current) {
            endedRef.current = true;
            clearWatch();
            setInfo({ state: "ended" });
            cbRef.current.onEnded?.();
          }
        } else if (status === "ERROR") {
          setInfo({ state: "error", audioIssue: true });
          report();
        }
      } else if (m.type === "ERROR") {
        const code = m.payload?.code;
        if (code === "UNAVAILABLE" || code === "PLAYBACK_ERROR") {
          // Track is unavailable (region / rights) — tell the room not to wait.
          setInfo({ state: "error", audioIssue: true });
          report();
        }
      }
    };
    window.addEventListener("message", onMessage);

    const origin = encodeURIComponent(window.location.origin);
    const path = albumId ? `${trackId}/${albumId}` : trackId;
    // Primary: the official hash route. Fallback: the path route with
    // autoplay=1 — the combination other real-world integrations rely on.
    const buildUrl = (alt: boolean) =>
      alt
        ? `${YANDEX_ORIGIN}/iframe/track/${path}?parentOrigin=${origin}&autoplay=1`
        : `${YANDEX_ORIGIN}/iframe/?parentOrigin=${origin}#track/${path}`;

    const iframe = document.createElement("iframe");
    iframe.src = buildUrl(false);
    iframe.allow = "autoplay; encrypted-media";
    iframe.title = "audio";
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.style.cssText = "width:320px;height:120px;border:0";
    // If the widget doesn't announce READY (protocol change), fall back to
    // the plain "page loaded" signal a few seconds later.
    iframe.addEventListener("load", () => {
      window.setTimeout(() => {
        if (!cancelled && !loadedRef.current) {
          fallbackLoadedRef.current = true;
          refreshDetail();
          markLoaded();
        }
      }, 4000);
    });
    frameRef.current = iframe;
    host.appendChild(iframe);

    // Second chance: if the widget never says READY (blocked CDN, route
    // problem), remount it with the alternate URL — then report honestly.
    const remountTimer = window.setTimeout(() => {
      if (cancelled || recvRef.current.has("READY")) return;
      recvRef.current.add("перезапуск (path+autoplay)");
      refreshDetail();
      try {
        iframe.remove();
      } catch {
        /* noop */
      }
      const alt = document.createElement("iframe");
      alt.src = buildUrl(true);
      alt.allow = "autoplay; encrypted-media";
      alt.title = "audio";
      alt.setAttribute("aria-hidden", "true");
      alt.tabIndex = -1;
      alt.style.cssText = "width:320px;height:120px;border:0";
      alt.addEventListener("load", () => {
        window.setTimeout(() => {
          if (!cancelled && !loadedRef.current) {
            fallbackLoadedRef.current = true;
            refreshDetail();
            markLoaded();
          }
        }, 4000);
      });
      frameRef.current = alt;
      host.appendChild(alt);
    }, 6000);

    return () => {
      cancelled = true;
      window.clearTimeout(watchdog);
      window.clearTimeout(remountTimer);
      window.removeEventListener("message", onMessage);
      clearKick();
      clearWatch();
      clearResume();
      try {
        // Silence the widget before removing it.
        frameRef.current?.contentWindow?.postMessage(
          { source: "EXTERNAL_PLAYER", type: "PAUSE" },
          YANDEX_ORIGIN,
        );
      } catch {
        /* noop */
      }
      frameRef.current = null;
      host.innerHTML = "";
    };
  }, [
    trackId,
    albumId,
    report,
    schedule,
    setInfo,
    clearKick,
    clearWatch,
    clearResume,
    refreshDetail,
    send,
  ]);

  return (
    <div
      ref={hostRef}
      aria-hidden
      // Same trick as the Spotify engine: embedded SPAs may refuse to start
      // while parked off-screen, so keep it in the viewport but invisible.
      className="pointer-events-none fixed right-0 bottom-0 h-px w-px overflow-hidden opacity-[0.01]"
    />
  );
}
