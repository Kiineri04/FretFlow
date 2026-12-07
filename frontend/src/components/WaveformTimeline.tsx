"use client";

import React, { useEffect, useRef, useState } from "react";
import { Repeat } from "lucide-react";
import { SongSection } from "@/lib/api";
import { formatTime } from "@/lib/musicTheory";

interface WaveformTimelineProps {
  peaks: number[];
  duration: number;
  currentTime: number;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  ecoMode?: boolean;
  sections?: SongSection[];
  onSeek: (timeSec: number) => void;
  onLoopSection?: (section: SongSection) => void;
}

const SECTION_PILL_STYLE: Record<
  SongSection["kind"],
  { idle: string; active: string }
> = {
  intro: {
    idle: "border-purple-400/25 bg-purple-500/10 text-purple-300 hover:border-purple-400/50",
    active: "border-purple-400 bg-purple-500/30 text-white shadow-[0_0_10px_rgba(168,85,247,0.35)]",
  },
  verse: {
    idle: "border-[#38bdf8]/25 bg-[#38bdf8]/10 text-[#7dd3fc] hover:border-[#38bdf8]/55",
    active: "border-[#38bdf8] bg-[#38bdf8]/25 text-white shadow-[0_0_10px_rgba(56,189,248,0.35)]",
  },
  "pre-chorus": {
    idle: "border-[#ffd43b]/30 bg-[#ffd43b]/10 text-[#ffe066] hover:border-[#ffd43b]/60",
    active: "border-[#ffd43b] bg-[#ffd43b]/25 text-white shadow-[0_0_10px_rgba(255,212,59,0.35)]",
  },
  chorus: {
    idle: "border-[#ff4fa3]/35 bg-[#ff4fa3]/12 text-[#ff8ac2] hover:border-[#ff4fa3]/70",
    active: "border-[#ff4fa3] bg-[#ff4fa3]/30 text-white shadow-[0_0_12px_rgba(255,79,163,0.45)]",
  },
  interlude: {
    idle: "border-teal-400/30 bg-teal-500/10 text-teal-300 hover:border-teal-400/60",
    active: "border-teal-400 bg-teal-500/25 text-white shadow-[0_0_10px_rgba(45,212,191,0.35)]",
  },
  solo: {
    idle: "border-orange-400/35 bg-orange-500/12 text-orange-300 hover:border-orange-400/70",
    active: "border-orange-400 bg-orange-500/30 text-white shadow-[0_0_12px_rgba(251,146,60,0.45)]",
  },
  bridge: {
    idle: "border-[#ff4d5a]/30 bg-[#ff4d5a]/10 text-[#ff8a93] hover:border-[#ff4d5a]/60",
    active: "border-[#ff4d5a] bg-[#ff4d5a]/30 text-white shadow-[0_0_10px_rgba(255,77,90,0.4)]",
  },
  outro: {
    idle: "border-white/15 bg-white/5 text-zinc-400 hover:border-white/30 hover:text-zinc-200",
    active: "border-white/50 bg-white/20 text-white",
  },
};

const HEIGHT = 66;

const WaveformTimeline = React.memo(function WaveformTimeline({
  peaks,
  duration,
  currentTime,
  loopStart,
  loopEnd,
  loopEnabled,
  ecoMode = false,
  sections,
  onSeek,
  onLoopSection,
}: WaveformTimelineProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Offscreen cached canvases so we draw the 200+ bars ONCE per song/resize (50x lighter!)
  const cacheRef = useRef<{
    width: number;
    dpr: number;
    peaksRef: number[] | null;
    unplayed: HTMLCanvasElement | null;
    played: HTMLCanvasElement | null;
  }>({ width: 0, dpr: 1, peaksRef: null, unplayed: null, played: null });

  const lastDrawKeyRef = useRef<string>("");
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number>(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = ecoMode ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const rect = container.getBoundingClientRect();
    const width = Math.max(200, Math.floor(rect.width));
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(HEIGHT * dpr);

    // Rebuild offscreen bar caches ONLY when song peaks or container width changes!
    const cache = cacheRef.current;
    if (
      cache.width !== width ||
      cache.dpr !== dpr ||
      cache.peaksRef !== peaks ||
      !cache.unplayed ||
      !cache.played
    ) {
      const makeLayer = (fill: string | CanvasGradient) => {
        const off = document.createElement("canvas");
        off.width = targetW;
        off.height = targetH;
        const octx = off.getContext("2d");
        if (!octx) return off;
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);

        octx.strokeStyle = "rgba(255, 255, 255, 0.05)";
        octx.lineWidth = 1;
        octx.beginPath();
        octx.moveTo(0, HEIGHT / 2);
        octx.lineTo(width, HEIGHT / 2);
        octx.stroke();

        const numBars = Math.min(peaks.length || 120, Math.floor(width / 3));
        const barGap = width / numBars;
        const barWidth = Math.max(1.5, barGap - 1.2);
        const midY = HEIGHT / 2;
        octx.fillStyle = fill;

        for (let i = 0; i < numBars; i++) {
          const srcIdx = Math.floor((i / numBars) * peaks.length);
          const amp = Math.max(0.06, peaks[srcIdx] ?? 0.12);
          const barH = amp * (HEIGHT - 14);
          octx.fillRect(i * barGap, midY - barH / 2, barWidth, barH);
        }
        return off;
      };

      const unplayed = makeLayer("#2a2b42");
      const tempCtx = unplayed.getContext("2d")!;
      const playedGrad = tempCtx.createLinearGradient(0, 0, width, 0);
      playedGrad.addColorStop(0, "#ff4fa3");
      playedGrad.addColorStop(0.55, "#ff5c77");
      playedGrad.addColorStop(1, "#ffd43b");
      const played = makeLayer(playedGrad);

      cache.width = width;
      cache.dpr = dpr;
      cache.peaksRef = peaks;
      cache.unplayed = unplayed;
      cache.played = played;
      lastDrawKeyRef.current = "";
    }

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${HEIGHT}px`;
      lastDrawKeyRef.current = "";
    }

    const safeDur = Math.max(duration, 0.1);
    const playRatio = Math.max(0, Math.min(1, currentTime / safeDur));
    const playPx = Math.round(playRatio * width);

    // Skip redundant canvas paint if playhead pixel & loop markers haven't changed
    const drawKey = `${playPx}|${loopStart}|${loopEnd}|${loopEnabled}|${width}|${sections?.length ?? 0}`;
    if (drawKey === lastDrawKeyRef.current) return;
    lastDrawKeyRef.current = drawKey;

    const ctx = canvas.getContext("2d");
    if (!ctx || !cache.unplayed || !cache.played) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, HEIGHT);

    // Blit cached unplayed waveform
    ctx.drawImage(cache.unplayed, 0, 0, width, HEIGHT);

    // Blit cached played waveform clipped to playPx
    if (playPx > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, playPx, HEIGHT);
      ctx.clip();
      ctx.drawImage(cache.played, 0, 0, width, HEIGHT);
      ctx.restore();
    }

    // Ryo Blue A-B Loop Region Overlay
    if (loopStart !== null && loopEnd !== null && loopEnd > loopStart) {
      const xA = (loopStart / safeDur) * width;
      const xB = (loopEnd / safeDur) * width;
      ctx.fillStyle = loopEnabled
        ? "rgba(56, 189, 248, 0.22)"
        : "rgba(56, 189, 248, 0.09)";
      ctx.fillRect(xA, 0, xB - xA, HEIGHT);

      ctx.strokeStyle = loopEnabled ? "#38bdf8" : "#0369a1";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xA, 0);
      ctx.lineTo(xA, HEIGHT);
      ctx.moveTo(xB, 0);
      ctx.lineTo(xB, HEIGHT);
      ctx.stroke();
    } else if (loopStart !== null) {
      const xA = (loopStart / safeDur) * width;
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xA, 0);
      ctx.lineTo(xA, HEIGHT);
      ctx.stroke();
    }

    // Subtle section dividers along waveform
    if (sections && sections.length > 1) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      for (let i = 1; i < sections.length; i++) {
        const xSec = (sections[i].startTime / safeDur) * width;
        ctx.beginPath();
        ctx.moveTo(xSec, 0);
        ctx.lineTo(xSec, HEIGHT);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Crisp Playhead Needle
    ctx.strokeStyle = "#fff5f9";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playPx, 0);
    ctx.lineTo(playPx, HEIGHT);
    ctx.stroke();
  }, [peaks, duration, currentTime, loopStart, loopEnd, loopEnabled, ecoMode, sections]);

  const handlePointer = (e: React.MouseEvent<HTMLDivElement>, doSeek: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const t = (x / rect.width) * Math.max(duration, 0);
    setHoverX(x);
    setHoverTime(t);
    if (doSeek) onSeek(t);
  };

  return (
    <div className="starry-card rounded-2xl px-4 py-3">
      <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] text-zinc-400">
        <span className="font-semibold text-[#ff6eb4]">{formatTime(currentTime)}</span>
        <div className="flex items-center gap-3">
          {loopStart !== null && (
            <span className="rounded bg-[#38bdf8]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#38bdf8]">
              Loop A: {formatTime(loopStart)}
              {loopEnd !== null ? ` → B: ${formatTime(loopEnd)}` : ""}
            </span>
          )}
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      <div
        ref={containerRef}
        onClick={(e) => handlePointer(e, true)}
        onMouseMove={(e) => handlePointer(e, false)}
        onMouseLeave={() => setHoverTime(null)}
        className="relative h-[66px] w-full cursor-pointer select-none overflow-hidden rounded-xl border border-white/5 bg-[#0b0b13]"
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        {hoverTime !== null && (
          <div
            className="pointer-events-none absolute top-1 -translate-x-1/2 rounded-md border border-[#ff4fa3]/40 bg-[#12121f]/95 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#ffd43b] shadow-lg"
            style={{
              left: Math.max(
                24,
                Math.min(hoverX, (containerRef.current?.clientWidth || 300) - 24)
              ),
            }}
          >
            {formatTime(hoverTime)}
          </div>
        )}
      </div>

      {/* Auto Song Structure Quick-Jump & Section Loop Pills */}
      {sections && sections.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {sections.map((sec) => {
              const isActive =
                currentTime >= sec.startTime - 0.05 &&
                currentTime < sec.endTime;
              const style = SECTION_PILL_STYLE[sec.kind] ?? SECTION_PILL_STYLE.verse;
              return (
                <button
                  key={sec.id}
                  onClick={() => onSeek(sec.startTime)}
                  title={`Lompat ke ${sec.label} (Bar ${sec.startBar}–${sec.endBar})`}
                  className={`rounded-lg border px-2 py-1 font-mono text-[10px] font-bold transition ${
                    isActive ? style.active : style.idle
                  }`}
                >
                  {sec.label}
                </button>
              );
            })}
          </div>

          {onLoopSection &&
            (() => {
              const activeSec =
                sections.find(
                  (sec) =>
                    currentTime >= sec.startTime - 0.05 &&
                    currentTime < sec.endTime
                ) ?? sections[0];
              if (!activeSec) return null;
              return (
                <button
                  onClick={() => onLoopSection(activeSec)}
                  title={`Putar ulang terus bagian ${activeSec.label} (Bar ${activeSec.startBar}–${activeSec.endBar})`}
                  className="flex shrink-0 items-center gap-1 rounded-lg border border-[#38bdf8]/40 bg-[#38bdf8]/10 px-2.5 py-1 font-mono text-[10px] font-bold text-[#7dd3fc] transition hover:bg-[#38bdf8]/20"
                >
                  <Repeat className="h-3 w-3" />
                  <span>Loop {activeSec.label}</span>
                </button>
              );
            })()}
        </div>
      )}
    </div>
  );
});

export default WaveformTimeline;
