"use client";

/* eslint-disable @typescript-eslint/no-explicit-any */

import { loadYouTubeApi } from "@/components/play/synced-yt";

/**
 * "Will this track actually play?" checks, run the moment a song is added.
 *
 *  - YouTube: we really start the video (muted, hidden) and see whether the
 *    player reaches PLAYING or throws an error (deleted / embedding disabled /
 *    region-blocked). This is exactly what would happen during the game.
 *  - Spotify / Yandex: the track's existence is already verified server-side
 *    (oEmbed / page fetch), so here we only probe that the service is reachable
 *    from THIS browser (the common "blocked in my network" case).
 */

export type PlaybackCheck =
  | { state: "checking" }
  | { state: "ok"; note: string }
  | { state: "warn"; note: string }
  | { state: "fail"; note: string };

const YT_ERRORS: Record<number, string> = {
  2: "некорректная ссылка — видео не найдено",
  5: "браузер не может воспроизвести это видео",
  100: "видео удалено или сделано приватным",
  101: "автор запретил встраивание — в игре этот трек не запустится",
  150: "видео недоступно в вашем регионе или встраивание запрещено",
};

function fmtDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** True when the URL answers at all (catches blocked domains). */
export async function probeReachability(
  url: string,
  timeoutMs = 6000,
): Promise<boolean> {
  try {
    await fetch(url, {
      mode: "no-cors",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts the real YouTube player for `videoId` (muted, off-screen) and reports
 * whether it plays. Always resolves within `timeoutMs` — the form never hangs.
 */
export function testYouTubePlayback(
  videoId: string,
  timeoutMs = 9000,
): Promise<PlaybackCheck> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: PlaybackCheck) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        player?.destroy?.();
      } catch {
        /* noop */
      }
      host.remove();
      resolve(result);
    };

    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none";
    document.body.appendChild(host);

    const timer = window.setTimeout(() => {
      done({
        state: "warn",
        note: "Не удалось проверить: поток YouTube не доходит за 9 секунд. Если треки не звучат — включи VPN.",
      });
    }, timeoutMs);

    let player: any = null;

    loadYouTubeApi(8000)
      .then(() => {
        if (settled) return;
        const YT = (window as { YT?: any }).YT;
        if (!YT?.Player) {
          done({
            state: "warn",
            note: "YouTube-плеер не загрузился — проверить не смог.",
          });
          return;
        }
        player = new YT.Player(host, {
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
              try {
                // Muted autoplay is always allowed — this is the only way to
                // verify playback without a user gesture.
                player?.mute?.();
                player?.playVideo?.();
              } catch {
                /* noop */
              }
            },
            onStateChange: (e: { data: number }) => {
              const S = YT.PlayerState;
              if (e.data === S.PLAYING) {
                let note = "Будет играть ✓";
                try {
                  const dur = player?.getDuration?.();
                  if (dur && dur > 0) note += ` · ${fmtDuration(dur)}`;
                } catch {
                  /* noop */
                }
                done({ state: "ok", note });
              }
            },
            onError: (e: { data: number }) => {
              done({
                state: "fail",
                note:
                  YT_ERRORS[e.data] ??
                  "это видео не сможет воспроизвести плеер",
              });
            },
          },
        });
      })
      .catch(() => {
        done({
          state: "warn",
          note: "YouTube не отвечает из твоей сети — проверить не смог. Включи VPN, иначе трек не заиграет.",
        });
      });
  });
}
