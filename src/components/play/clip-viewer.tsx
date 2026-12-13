"use client";

/** Visible YouTube player used on the reveal screen to watch the music video. */
export function ClipViewer({ videoId }: { videoId: string }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/10 bg-black shadow-[0_20px_60px_-20px_rgba(0,0,0,0.9)]">
      <div className="relative aspect-video w-full">
        <iframe
          className="absolute inset-0 size-full border-0"
          src={`https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0&playsinline=1&modestbranding=1`}
          title="Клип на YouTube"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
      </div>
    </div>
  );
}
