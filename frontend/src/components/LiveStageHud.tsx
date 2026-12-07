"use client";

import React from "react";
import { Maximize2, Minimize2, Sparkles } from "lucide-react";

interface LiveStageHudProps {
  title: string;
  channel?: string;
  thumbnail?: string;
  displayKey: string;
  effectiveBpm: number;
  originalBpm: number;
  capo: number;
  isPlaying: boolean;
  hasSixStems: boolean;
  stageFocus: boolean;
  onToggleStageFocus: () => void;
}

const LiveStageHud = React.memo(function LiveStageHud({
  title,
  channel,
  thumbnail,
  displayKey,
  effectiveBpm,
  originalBpm,
  capo,
  isPlaying,
  hasSixStems,
  stageFocus,
  onToggleStageFocus,
}: LiveStageHudProps) {
  return (
    <div className="stage-hud relative overflow-hidden rounded-2xl px-4 py-3">
      {/* Subtle stylized electric guitar silhouette watermark */}
      <svg
        aria-hidden="true"
        viewBox="0 0 220 120"
        className="pointer-events-none absolute -right-6 -top-4 h-36 w-56 opacity-[0.06]"
        fill="none"
      >
        <path
          d="M15 95 C25 60, 62 52, 84 62 C95 45, 118 40, 132 54 L196 14 L208 26 L144 68 C154 88, 132 114, 96 112 C62 110, 24 118, 15 95 Z"
          fill="#ff4fa3"
        />
        <circle cx="88" cy="84" r="14" stroke="#ffd43b" strokeWidth="3" />
      </svg>

      {/* Livehouse Song Ticket + Amp-Faceplate Specs + Focus Mode Toggle */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-3">
          {thumbnail ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={thumbnail}
              alt={title}
              className="h-10 w-16 shrink-0 rounded-lg border border-white/15 object-cover shadow-md"
            />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#ff4fa3]/40 bg-[#ff4fa3]/15 font-mono text-xs font-black text-[#ff7bc0]">
              LIVE
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[9px] font-black uppercase tracking-widest ${
                  isPlaying
                    ? "bg-[#ff4fa3] text-white shadow-[0_0_10px_rgba(255,79,163,0.7)]"
                    : "bg-white/10 text-zinc-400"
                }`}
              >
                {isPlaying ? "● ON STAGE" : "STANDBY"}
              </span>
              {hasSixStems && (
                <span className="inline-flex items-center gap-1 rounded bg-[#ffd43b]/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-[#ffe066]">
                  <Sparkles className="h-2.5 w-2.5" />
                  6-STEM AI
                </span>
              )}
            </div>
            <h2 className="mt-0.5 truncate text-sm font-black tracking-tight text-white sm:text-base">
              {title}
            </h2>
            {channel && (
              <p className="truncate text-[11px] text-zinc-400">{channel}</p>
            )}
          </div>
        </div>

        {/* Amp-Faceplate Specs + Focus Toggle */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#0b0b14]/80 px-2.5 py-1.5 font-mono text-xs">
            <span className="text-[10px] font-bold text-zinc-500">KEY</span>
            <span className="font-black text-[#ff7bc0]">{displayKey}</span>
            <span className="text-white/15">|</span>
            <span className="text-[10px] font-bold text-zinc-500">BPM</span>
            <span className="font-black text-[#ffd43b]">{effectiveBpm}</span>
            {effectiveBpm !== Math.round(originalBpm) && (
              <span className="text-[10px] text-zinc-500">({originalBpm})</span>
            )}
            {capo > 0 && (
              <>
                <span className="text-white/15">|</span>
                <span className="font-extrabold text-[#38bdf8]">CAPO {capo}</span>
              </>
            )}
          </div>

          <button
            onClick={onToggleStageFocus}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
              stageFocus
                ? "border-[#ffd43b]/60 bg-[#ffd43b]/20 text-[#ffe066]"
                : "border-white/15 bg-white/5 text-zinc-200 hover:border-[#ff4fa3]/50 hover:bg-[#ff4fa3]/15 hover:text-white"
            }`}
            title="Mode Panggung Fokus (F) — perbesar area chord & fretboard"
          >
            {stageFocus ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {stageFocus ? "Keluar Fokus" : "Mode Panggung"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
});

export default LiveStageHud;
