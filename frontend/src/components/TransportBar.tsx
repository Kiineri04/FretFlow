"use client";

import React, { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Gauge,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";

interface TransportBarProps {
  isPlaying: boolean;
  isLoadingAudio: boolean;
  playbackRate: number;
  capo: number;
  transpose: number;
  syncOffsetMs: number;
  recommendedCapo: number;
  metronomeEnabled: boolean;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  onTogglePlay: () => void;
  onSeekRelative: (deltaSec: number) => void;
  onRestart: () => void;
  onChangeRate: (rate: number) => void;
  onChangeCapo: (capo: number) => void;
  onChangeTranspose: (semitones: number) => void;
  onChangeSyncOffset: (ms: number) => void;
  onToggleMetronome: () => void;
  onSetLoopA: () => void;
  onSetLoopB: () => void;
  onToggleLoop: () => void;
  onClearLoop: () => void;
}

const SPEED_OPTIONS = [0.5, 0.65, 0.75, 0.85, 1.0, 1.15, 1.25];

const TransportBar = React.memo(function TransportBar({
  isPlaying,
  isLoadingAudio,
  playbackRate,
  capo,
  transpose,
  syncOffsetMs,
  recommendedCapo,
  metronomeEnabled,
  loopStart,
  loopEnd,
  loopEnabled,
  onTogglePlay,
  onSeekRelative,
  onRestart,
  onChangeRate,
  onChangeCapo,
  onChangeTranspose,
  onChangeSyncOffset,
  onToggleMetronome,
  onSetLoopA,
  onSetLoopB,
  onToggleLoop,
  onClearLoop,
}: TransportBarProps) {
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);

  return (
    <div className="sticky bottom-0 z-30 md:px-4 md:pb-3">
      <div className="mx-auto max-w-[1600px] overflow-hidden border-t border-white/10 bg-[#0d0d17] shadow-[0_-10px_40px_rgba(0,0,0,0.75)] md:rounded-2xl md:border">
        {/* 4-Member Kessoku Cable-Tie Top Hairline */}
        <div className="kessoku-stripe h-[2px] w-full opacity-90" />
        <div className="px-3 py-2.5 md:px-4 md:py-3">
          <div className="flex flex-col gap-2.5 md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-3">
          {/* Primary Row: Playback Transport + Mobile Controls Toggle */}
          <div className="flex w-full items-center justify-between gap-2 md:w-auto md:justify-start">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                onClick={onRestart}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white"
                title="Mulai dari awal"
              >
                <RotateCcw className="h-4 w-4" />
              </button>

              <button
                onClick={() => onSeekRelative(-5)}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white"
                title="Mundur 5 detik (←)"
              >
                <SkipBack className="h-4 w-4" />
              </button>

              <button
                disabled={isLoadingAudio}
                onClick={onTogglePlay}
                className={`flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-[#ff4fa3] to-[#ff4d5a] text-white transition hover:scale-105 hover:brightness-110 disabled:opacity-50 ${
                  isPlaying
                    ? "ring-4 ring-[#ff4fa3]/30 shadow-[0_0_28px_rgba(255,79,163,0.75)]"
                    : "shadow-[0_0_20px_rgba(255,79,163,0.45)]"
                }`}
                title="Play / Pause (Space)"
              >
                {isPlaying ? (
                  <Pause className="h-5 w-5 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                )}
              </button>

              <button
                onClick={() => onSeekRelative(5)}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white"
                title="Maju 5 detik (→)"
              >
                <SkipForward className="h-4 w-4" />
              </button>

              {/* Metronome Toggle */}
              <button
                onClick={onToggleMetronome}
                className={`ml-0.5 flex h-9 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-bold transition sm:px-3 ${
                  metronomeEnabled
                    ? "border-[#ffd43b]/60 bg-[#ffd43b]/20 text-[#ffe066] shadow-[0_0_12px_rgba(255,212,59,0.2)]"
                    : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
                }`}
                title="Klik Metronome di setiap ketukan (M)"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span className="hidden xs:inline sm:inline">Click</span>
              </button>
            </div>

            {/* Mobile Drawer Toggle for Speed / Loop / Capo */}
            <button
              onClick={() => setMobileControlsOpen((v) => !v)}
              className={`flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition md:hidden ${
                mobileControlsOpen ||
                capo > 0 ||
                transpose !== 0 ||
                playbackRate !== 1 ||
                loopEnabled
                  ? "border-[#ff4fa3]/60 bg-[#ff4fa3]/15 text-[#ff86c1]"
                  : "border-white/10 bg-white/5 text-zinc-300"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Kontrol
              {mobileControlsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {/* Center: Speed (Pitch-Preserved) & A-B Loop */}
          <div
            className={`${
              mobileControlsOpen ? "flex" : "hidden"
            } flex-wrap items-center gap-2 md:flex md:gap-3`}
          >
            {/* Speed */}
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#131322] px-2.5 py-1.5">
              <Gauge className="h-3.5 w-3.5 text-[#ff4fa3]" />
              <span className="text-[11px] font-medium text-zinc-400">Speed</span>
              <div className="flex items-center gap-0.5">
                {SPEED_OPTIONS.map((rate) => (
                  <button
                    key={rate}
                    onClick={() => onChangeRate(rate)}
                    className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold transition ${
                      Math.abs(playbackRate - rate) < 0.01
                        ? "bg-[#ff4fa3] text-white"
                        : "text-zinc-400 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {rate === 1 ? "1x" : `${rate}x`}
                  </button>
                ))}
              </div>
            </div>

            {/* A-B Loop */}
            <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-[#131322] px-2 py-1.5">
              <span className="px-1 text-[11px] font-medium text-zinc-400">
                A-B Loop
              </span>
              <button
                onClick={onSetLoopA}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-bold transition ${
                  loopStart !== null
                    ? "border border-[#38bdf8]/50 bg-[#38bdf8]/20 text-[#7dd3fc]"
                    : "bg-white/10 text-zinc-300 hover:bg-white/20"
                }`}
                title="Tandai awal loop di posisi sekarang (A)"
              >
                Set A
              </button>
              <button
                onClick={onSetLoopB}
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-bold transition ${
                  loopEnd !== null
                    ? "border border-[#38bdf8]/50 bg-[#38bdf8]/20 text-[#7dd3fc]"
                    : "bg-white/10 text-zinc-300 hover:bg-white/20"
                }`}
                title="Tandai akhir loop di posisi sekarang (B)"
              >
                Set B
              </button>
              <button
                disabled={loopStart === null || loopEnd === null}
                onClick={onToggleLoop}
                className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-extrabold transition disabled:opacity-40 ${
                  loopEnabled
                    ? "bg-[#38bdf8] text-zinc-950"
                    : "bg-white/10 text-zinc-300 hover:bg-white/20"
                }`}
                title="Aktifkan/Matikan A-B Loop (L)"
              >
                <Repeat className="h-3 w-3" />
                {loopEnabled ? "ON" : "OFF"}
              </button>
              {(loopStart !== null || loopEnd !== null) && (
                <button
                  onClick={onClearLoop}
                  className="rounded-md p-1 text-zinc-400 hover:bg-white/10 hover:text-[#ff4d5a]"
                  title="Hapus A-B Loop"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {/* Right: Capo, Transpose & Sync */}
          <div
            className={`${
              mobileControlsOpen ? "flex" : "hidden"
            } flex-wrap items-center gap-2 md:flex`}
          >
            {/* Capo */}
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#131322] px-2.5 py-1.5">
              <span className="text-[11px] font-medium text-zinc-400">Capo</span>
              <button
                onClick={() => onChangeCapo(Math.max(0, capo - 1))}
                className="flex h-6 w-6 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-zinc-200 hover:bg-white/20"
              >
                −
              </button>
              <span className="min-w-[26px] text-center font-mono text-xs font-extrabold text-[#ffd43b]">
                {capo}
              </span>
              <button
                onClick={() => onChangeCapo(Math.min(11, capo + 1))}
                className="flex h-6 w-6 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-zinc-200 hover:bg-white/20"
              >
                +
              </button>
              {recommendedCapo > 0 && capo !== recommendedCapo && (
                <button
                  onClick={() => onChangeCapo(recommendedCapo)}
                  className="ml-1 flex items-center gap-1 rounded-md bg-[#ffd43b]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#ffe066] hover:bg-[#ffd43b]/25"
                  title="Pasang Capo otomatis agar chord lebih mudah dimainkan"
                >
                  <Sparkles className="h-3 w-3" />
                  Fret {recommendedCapo}
                </button>
              )}
            </div>

            {/* Transpose */}
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#131322] px-2.5 py-1.5">
              <span className="text-[11px] font-medium text-zinc-400">Transpose</span>
              <button
                onClick={() => onChangeTranspose(Math.max(-6, transpose - 1))}
                className="flex h-6 w-6 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-zinc-200 hover:bg-white/20"
              >
                −
              </button>
              <span className="min-w-[28px] text-center font-mono text-xs font-extrabold text-[#ff7bc0]">
                {transpose > 0 ? `+${transpose}` : transpose}
              </span>
              <button
                onClick={() => onChangeTranspose(Math.min(6, transpose + 1))}
                className="flex h-6 w-6 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-zinc-200 hover:bg-white/20"
              >
                +
              </button>
            </div>

            {/* Sync ±ms Offset */}
            <div
              className="flex items-center gap-1 rounded-xl border border-white/10 bg-[#131322] px-2 py-1.5"
              title="Geser fase ketukan ±ms jika terasa sedikit cepat/lambat"
            >
              <span className="text-[11px] font-medium text-zinc-400">Sync</span>
              <button
                onClick={() => onChangeSyncOffset(Math.max(-300, syncOffsetMs - 25))}
                className="flex h-6 w-6 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-zinc-200 hover:bg-white/20"
              >
                −
              </button>
              <button
                onClick={() => onChangeSyncOffset(0)}
                className="min-w-[42px] text-center font-mono text-[11px] font-bold text-[#38bdf8] hover:text-white"
                title="Klik untuk reset ke 0ms"
              >
                {syncOffsetMs > 0 ? `+${syncOffsetMs}` : syncOffsetMs}ms
              </button>
              <button
                onClick={() => onChangeSyncOffset(Math.min(300, syncOffsetMs + 25))}
                className="flex h-6 w-6 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-zinc-200 hover:bg-white/20"
              >
                +
              </button>
            </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

export default TransportBar;
