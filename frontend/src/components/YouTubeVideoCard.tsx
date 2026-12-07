"use client";

import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { ChevronDown, ChevronUp, ExternalLink, Volume2, Youtube } from "lucide-react";

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  mute: () => void;
  unMute: () => void;
  setVolume: (vol: number) => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement,
        options: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (ev: { target: YTPlayerInstance }) => void;
            onStateChange?: (ev: { data: number; target?: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeAPI(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.async = true;
      document.head.appendChild(tag);
    }
  });
  return ytApiPromise;
}

export interface YouTubePlayerHandle {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  isReady: () => boolean;
}

interface YouTubeVideoCardProps {
  videoId: string;
  title: string;
  /** "youtube" = YouTube is the master unmuted audio source (Fast Mode). "stems" = muted passive video synced to 6-Stem Mixer. */
  audioMode: "youtube" | "stems";
  isPlaying: boolean;
  currentTime: number;
  playbackRate: number;
  seekSignal: { time: number; seq: number };
  onMasterStateChange?: (playing: boolean) => void;
  onMasterEnded?: () => void;
}

const YT_SUPPORTED_RATES = [0.5, 0.75, 1, 1.25, 1.5];
function nearestYtRate(rate: number): number {
  return YT_SUPPORTED_RATES.reduce((a, b) =>
    Math.abs(b - rate) < Math.abs(a - rate) ? b : a
  );
}

const YouTubeVideoCard = forwardRef<YouTubePlayerHandle, YouTubeVideoCardProps>(
  function YouTubeVideoCard(
    {
      videoId,
      title,
      audioMode,
      isPlaying,
      currentTime,
      playbackRate,
      seekSignal,
      onMasterStateChange,
      onMasterEnded,
    },
    ref
  ) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const readyRef = useRef(false);
    const audioModeRef = useRef(audioMode);
    audioModeRef.current = audioMode;

    // 60fps smooth clock interpolation (YouTube IFrame getCurrentTime() only ticks every ~200-250ms!)
    const ytClockRef = useRef({
      lastRaw: 0,
      anchorTime: 0,
      anchorPerfMs: 0,
      playing: false,
      rate: 1.0,
    });
    ytClockRef.current.rate = nearestYtRate(playbackRate);

    const callbacksRef = useRef({ onMasterStateChange, onMasterEnded });
    callbacksRef.current = { onMasterStateChange, onMasterEnded };

    const [collapsed, setCollapsed] = useState(false);

    useImperativeHandle(ref, () => ({
      play: () => {
        const p = playerRef.current;
        if (!p || !readyRef.current) return;
        if (audioModeRef.current === "youtube") {
          p.unMute();
          p.setVolume(100);
        } else {
          p.mute();
        }
        // Do NOT start extrapolating clock yet — wait until YouTube actually enters PLAYING state (1)!
        p.playVideo();
      },
      pause: () => {
        const p = playerRef.current;
        if (!p || !readyRef.current) return;
        ytClockRef.current.playing = false;
        try {
          const raw = p.getCurrentTime() || 0;
          ytClockRef.current.lastRaw = raw;
          ytClockRef.current.anchorTime = raw;
          ytClockRef.current.anchorPerfMs = performance.now();
        } catch {
          // ignore
        }
        p.pauseVideo();
      },
      seekTo: (sec: number) => {
        const p = playerRef.current;
        if (!p || !readyRef.current) return;
        ytClockRef.current.lastRaw = sec;
        ytClockRef.current.anchorTime = sec;
        ytClockRef.current.anchorPerfMs = performance.now();
        p.seekTo(sec, true);
      },
      setPlaybackRate: (rate: number) => {
        const p = playerRef.current;
        if (!p || !readyRef.current) return;
        const nr = nearestYtRate(rate);
        const nowPerf = performance.now();
        if (ytClockRef.current.playing) {
          const dt = Math.min(0.28, Math.max(0, (nowPerf - ytClockRef.current.anchorPerfMs) / 1000));
          ytClockRef.current.anchorTime += dt * ytClockRef.current.rate;
          ytClockRef.current.anchorPerfMs = nowPerf;
        }
        ytClockRef.current.rate = nr;
        p.setPlaybackRate(nr);
      },
      getCurrentTime: () => {
        const p = playerRef.current;
        if (!p || !readyRef.current) return 0;
        try {
          const raw = p.getCurrentTime() || 0;
          const state = p.getPlayerState();
          const clk = ytClockRef.current;
          const nowPerf = performance.now();

          // Only extrapolate when YouTube is genuinely in PLAYING state (1), NEVER while buffering (3)!
          if (state !== 1) {
            clk.playing = false;
            clk.lastRaw = raw;
            clk.anchorTime = raw;
            clk.anchorPerfMs = nowPerf;
            return raw;
          }

          if (!clk.playing) {
            clk.playing = true;
            clk.lastRaw = raw;
            clk.anchorTime = raw;
            clk.anchorPerfMs = nowPerf;
            return raw;
          }

          // Always re-anchor directly to YouTube's authoritative audio clock whenever a fresh tick arrives!
          if (Math.abs(raw - clk.lastRaw) > 0.0005) {
            clk.lastRaw = raw;
            clk.anchorTime = raw;
            clk.anchorPerfMs = nowPerf;
          }

          // Smooth 60fps interpolation between YouTube's ~200ms ticks (strictly capped at 0.28s)
          const dtSec = Math.min(0.28, Math.max(0, (nowPerf - clk.anchorPerfMs) / 1000));
          return clk.anchorTime + dtSec * clk.rate;
        } catch {
          return 0;
        }
      },
      getDuration: () => {
        const p = playerRef.current;
        if (!p || !readyRef.current) return 0;
        try {
          return p.getDuration() || 0;
        } catch {
          return 0;
        }
      },
      isReady: () => readyRef.current,
    }));

    // Mount YouTube IFrame player whenever videoId changes — UNMOUNT when collapsed to free ~150MB RAM!
    useEffect(() => {
      if (collapsed) {
        readyRef.current = false;
        try {
          playerRef.current?.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
        if (mountRef.current) mountRef.current.innerHTML = "";
        return;
      }

      let destroyed = false;
      const mountEl = mountRef.current;
      readyRef.current = false;
      // Reset 60fps interpolated clock cleanly whenever switching songs
      ytClockRef.current = {
        lastRaw: 0,
        anchorTime: 0,
        anchorPerfMs: performance.now(),
        playing: false,
        rate: nearestYtRate(playbackRate),
      };

      loadYouTubeIframeAPI().then(() => {
        if (destroyed || !mountRef.current || !window.YT?.Player) return;
        mountRef.current.innerHTML = "";
        const inner = document.createElement("div");
        mountRef.current.appendChild(inner);

        const player = new window.YT.Player(inner, {
          videoId,
          playerVars: {
            autoplay: 0,
            mute: audioModeRef.current === "stems" ? 1 : 0,
            controls: audioModeRef.current === "youtube" ? 1 : 0,
            disablekb: 1,
            modestbranding: 1,
            rel: 0,
            playsinline: 1,
            fs: 0,
          },
          events: {
            onReady: (ev) => {
              if (destroyed) return;
              readyRef.current = true;
              if (audioModeRef.current === "stems") {
                ev.target.mute();
              } else {
                ev.target.unMute();
                ev.target.setVolume(100);
              }
              ev.target.setPlaybackRate(nearestYtRate(playbackRate));
              if (currentTime > 0.2) {
                ev.target.seekTo(currentTime, true);
                ytClockRef.current.lastRaw = currentTime;
                ytClockRef.current.anchorTime = currentTime;
                ytClockRef.current.anchorPerfMs = performance.now();
              }
              if (isPlaying) {
                ytClockRef.current.playing = true;
                ev.target.playVideo();
              }
            },
            onStateChange: (ev) => {
              if (destroyed) return;
              if (audioModeRef.current !== "youtube") {
                if (audioModeRef.current === "stems") {
                  try {
                    ev.target?.mute?.();
                  } catch {
                    // ignore
                  }
                }
                return;
              }
              // 1 = PLAYING, 2 = PAUSED, 0 = ENDED, 3 = BUFFERING
              if (ev.data === 1) {
                try {
                  const raw = playerRef.current?.getCurrentTime() || 0;
                  ytClockRef.current.lastRaw = raw;
                  ytClockRef.current.anchorTime = raw;
                  ytClockRef.current.anchorPerfMs = performance.now();
                } catch {
                  // ignore
                }
                ytClockRef.current.playing = true;
                callbacksRef.current.onMasterStateChange?.(true);
              } else if (ev.data === 3) {
                ytClockRef.current.playing = false;
              } else if (ev.data === 2) {
                ytClockRef.current.playing = false;
                callbacksRef.current.onMasterStateChange?.(false);
              } else if (ev.data === 0) {
                ytClockRef.current.playing = false;
                callbacksRef.current.onMasterStateChange?.(false);
                callbacksRef.current.onMasterEnded?.();
              }
            },
          },
        });
        playerRef.current = player;
      });

      return () => {
        destroyed = true;
        readyRef.current = false;
        try {
          playerRef.current?.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
        if (mountEl) mountEl.innerHTML = "";
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [videoId, collapsed]);

    // Toggle mute/unmute dynamically if audioMode upgrades from "youtube" -> "stems" (or vice versa)
    useEffect(() => {
      const p = playerRef.current;
      if (!p || !readyRef.current) return;
      if (audioMode === "stems") {
        p.mute();
      } else {
        p.unMute();
        p.setVolume(100);
      }
    }, [audioMode]);

    // Passive sync ONLY when in "stems" mode (6-Stem Mixer is master clock)
    useEffect(() => {
      if (audioMode !== "stems") return;
      const p = playerRef.current;
      if (!p || !readyRef.current) return;
      p.mute();
      if (isPlaying) {
        p.seekTo(currentTime, true);
        p.playVideo();
      } else {
        p.pauseVideo();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isPlaying, audioMode]);

    useEffect(() => {
      if (audioMode !== "stems") return;
      const p = playerRef.current;
      if (!p || !readyRef.current) return;
      p.seekTo(seekSignal.time, true);
    }, [seekSignal, audioMode]);

    useEffect(() => {
      const p = playerRef.current;
      if (!p || !readyRef.current) return;
      p.setPlaybackRate(nearestYtRate(playbackRate));
    }, [playbackRate]);

    const lastDriftCheckRef = useRef(0);

    useEffect(() => {
      if (audioMode !== "stems" || !isPlaying) return;
      const nowMs = performance.now();
      // Throttle cross-origin YouTube IPC drift check to once every 750ms (not 60x/sec!)
      if (nowMs - lastDriftCheckRef.current < 750) return;
      lastDriftCheckRef.current = nowMs;

      const p = playerRef.current;
      if (!p || !readyRef.current) return;
      try {
        const ytTime = p.getCurrentTime();
        if (Math.abs(ytTime - currentTime) > 0.5) {
          p.seekTo(currentTime, true);
        }
      } catch {
        // ignore
      }
    }, [currentTime, isPlaying, audioMode]);

    return (
      <div className="starry-card overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Youtube className="h-4 w-4 shrink-0 text-[#ff4d5a]" />
            <span className="truncate text-xs font-bold text-zinc-200">
              Live Video
            </span>
            {audioMode === "youtube" ? (
              <span className="flex items-center gap-1 rounded bg-[#38bdf8]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#7dd3fc]">
                <Volume2 className="h-3 w-3" />
                Stream Langsung
              </span>
            ) : (
              <span className="hidden rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-zinc-400 sm:inline">
                Sync 0 ms · Web Audio
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <a
              href={`https://www.youtube.com/watch?v=${videoId}`}
              target="_blank"
              rel="noreferrer"
              title={`Buka "${title}" di YouTube`}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              onClick={() => setCollapsed((v) => !v)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              title={collapsed ? "Tampilkan video" : "Sembunyikan video"}
            >
              {collapsed ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronUp className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {!collapsed ? (
          <div className="relative aspect-video w-full bg-black">
            <div
              ref={mountRef}
              className={`h-full w-full [&>iframe]:h-full [&>iframe]:w-full ${
                audioMode === "stems" ? "pointer-events-none" : ""
              }`}
            />
          </div>
        ) : (
          <div className="border-t border-white/5 px-3.5 py-2 text-[11px] text-zinc-500">
            Video dimatikan (Mode Hemat RAM & Baterai) — klik panah untuk tampilkan lagi.
          </div>
        )}
      </div>
    );
  }
);

export default React.memo(YouTubeVideoCard);
