"use client";

import type { MutableRefObject } from "react";
import { YouTubeEngine, type EngineInfo } from "./synced-yt";
import { SpotifyEngine } from "./spotify-engine";
import { YandexEngine } from "./yandex-engine";

export interface TrackEngineProps {
  provider: string;
  providerId: string;
  albumId: string | null;
  startAtMs: number | null;
  offsetRef: MutableRefObject<number>;
  resyncNonce: number;
  onLoaded?: () => void;
  onEnded?: () => void;
  onInfo?: (info: EngineInfo) => void;
}

/**
 * One audio engine per service, one identical contract. Everything the player
 * sees during the guessing phase is rendered by the caller and is the same
 * for every service — only this invisible component differs.
 */
export function TrackEngine({
  provider,
  providerId,
  albumId,
  ...rest
}: TrackEngineProps) {
  if (provider === "spotify") {
    return <SpotifyEngine trackId={providerId} {...rest} />;
  }
  if (provider === "yandex") {
    return <YandexEngine trackId={providerId} albumId={albumId} {...rest} />;
  }
  return <YouTubeEngine videoId={providerId} {...rest} />;
}
