"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  EyeOff,
  Loader2,
  Mic2,
  RotateCcw,
  Search,
  Target,
} from "lucide-react";
import { LyricsData } from "@/lib/api";

interface SyncedLyricsBarProps {
  lyrics: LyricsData | null;
  isLoading: boolean;
  activeLineIndex: number;
  offsetSec: number;
  onChangeOffset: (deltaSec: number) => void;
  onResetOffset: () => void;
  onSyncLineNow?: (lineTimeSec: number) => void;
  onSeek: (timeSec: number) => void;
  onSearchCustom: (query: string) => Promise<void>;
}

const SyncedLyricsBar = React.memo(function SyncedLyricsBar({
  lyrics,
  isLoading,
  activeLineIndex,
  offsetSec,
  onChangeOffset,
  onResetOffset,
  onSyncLineNow,
  onSeek,
  onSearchCustom,
}: SyncedLyricsBarProps) {
  const [hidden, setHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [queryInput, setQueryInput] = useState("");
  const [searching, setSearching] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!expanded || !listRef.current) return;
    const container = listRef.current;
    if (activeLineIndex < 0 || !activeItemRef.current) {
      container.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const el = activeItemRef.current;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const elTopInsideScroll =
      elRect.top - containerRect.top + container.scrollTop;
    const targetScroll =
      elTopInsideScroll - (container.clientHeight - elRect.height) * 0.45;
    container.scrollTo({
      top: Math.max(0, targetScroll),
      behavior: "smooth",
    });
  }, [activeLineIndex, expanded]);

  const handleSubmitSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = queryInput.trim();
    if (!q || searching) return;
    setSearching(true);
    try {
      await onSearchCustom(q);
      setSearchOpen(false);
    } finally {
      setSearching(false);
    }
  };

  if (hidden) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#10101b] px-4 py-2 text-xs">
        <span className="flex items-center gap-2 font-semibold text-zinc-400">
          <Mic2 className="h-3.5 w-3.5 text-[#ff4fa3]" />
          Lirik Disembunyikan
        </span>
        <button
          onClick={() => setHidden(false)}
          className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-zinc-200 hover:bg-white/15"
        >
          Tampilkan Lirik
        </button>
      </div>
    );
  }

  const lines = lyrics?.lines ?? [];
  const hasSynced = Boolean(lyrics?.found && lyrics.synced && lines.length > 0);
  const hasPlain = Boolean(lyrics?.found && !lyrics.synced && lyrics.plainText);

  const currentLine =
    hasSynced && activeLineIndex >= 0 && activeLineIndex < lines.length
      ? lines[activeLineIndex]
      : null;
  const nextLine =
    hasSynced && activeLineIndex + 1 < lines.length
      ? lines[activeLineIndex + 1]
      : null;

  return (
    <div className="starry-card rounded-2xl px-4 py-3">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[#38bdf8] shadow-[0_0_8px_rgba(56,189,248,0.85)]" />
          <Mic2 className="h-3.5 w-3.5 shrink-0 text-[#38bdf8]" />
          <span className="text-xs font-extrabold uppercase tracking-wider text-white">
            Lirik Sinkron
          </span>
          {lyrics?.found && lyrics.romajiMode && (
            <span className="rounded border border-[#ff4fa3]/40 bg-[#ff4fa3]/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[#ff8ac2]">
              Romaji
            </span>
          )}
          {lyrics?.found &&
            typeof lyrics.autoOffsetSec === "number" &&
            Math.abs(lyrics.autoOffsetSec) >= 0.4 && (
              <span
                className="rounded border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-emerald-300"
                title="Timing lirik otomatis disesuaikan dengan vokal lagu ini"
              >
                Auto-Sync {lyrics.autoOffsetSec > 0 ? "+" : ""}
                {lyrics.autoOffsetSec.toFixed(1)}s
              </span>
            )}
          {lyrics?.found && lyrics.trackName && (
            <span className="truncate rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-400">
              {lyrics.artistName ? `${lyrics.artistName} · ` : ""}
              {lyrics.trackName}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasSynced && (
            <div
              className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#0b0b13] px-1 py-0.5 font-mono text-[10px]"
              title="− memajukan lirik (muncul lebih cepat), + memundurkan lirik (muncul lebih lambat)"
            >
              <button
                onClick={() => onChangeOffset(-2)}
                className="rounded px-1 py-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                −2s
              </button>
              <button
                onClick={() => onChangeOffset(-0.5)}
                className="rounded px-1 py-0.5 text-zinc-300 hover:bg-white/10"
              >
                −0.5s
              </button>
              <button
                onClick={onResetOffset}
                className={`px-1 font-bold ${
                  offsetSec === 0 ? "text-zinc-500" : "text-[#ffd43b]"
                }`}
                title="Reset geser manual lirik ke 0s"
              >
                {offsetSec === 0
                  ? "0.0s"
                  : `${offsetSec > 0 ? "+" : ""}${offsetSec.toFixed(1)}s`}
              </button>
              <button
                onClick={() => onChangeOffset(0.5)}
                className="rounded px-1 py-0.5 text-zinc-300 hover:bg-white/10"
              >
                +0.5s
              </button>
              <button
                onClick={() => onChangeOffset(2)}
                className="rounded px-1 py-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                +2s
              </button>
              {offsetSec !== 0 && (
                <button
                  onClick={onResetOffset}
                  className="rounded p-0.5 text-zinc-400 hover:text-white"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
          )}

          <button
            onClick={() => setSearchOpen((v) => !v)}
            className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
              searchOpen
                ? "border-[#ffd43b]/50 bg-[#ffd43b]/15 text-[#ffe066]"
                : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15"
            }`}
            title="Cari lirik manual (misal pakai judul Romaji / Kanji)"
          >
            <Search className="h-3 w-3" />
            <span className="hidden sm:inline">Cari Lirik</span>
          </button>

          {(hasSynced || hasPlain) && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-semibold text-zinc-300 hover:bg-white/15"
            >
              {expanded ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>Ringkas</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>Semua</span>
                </>
              )}
            </button>
          )}

          <button
            onClick={() => setHidden(true)}
            className="flex items-center rounded-lg border border-white/10 bg-white/5 p-1 text-zinc-400 hover:bg-white/15 hover:text-zinc-200"
            title="Sembunyikan lirik"
          >
            <EyeOff className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Inline Custom Lyric Search */}
      {(searchOpen || (!isLoading && lyrics && !lyrics.found)) && (
        <form
          onSubmit={handleSubmitSearch}
          className="mt-2.5 flex items-center gap-2 rounded-xl border border-white/10 bg-[#0b0b14] px-2.5 py-1.5"
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <input
            type="text"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder={
              lyrics && !lyrics.found
                ? "Lirik otomatis belum ketemu — ketik judul / Romaji lalu Enter..."
                : "Ketik judul / artis / Romaji..."
            }
            className="w-full bg-transparent text-xs text-zinc-100 placeholder-zinc-500 outline-none"
          />
          <button
            type="submit"
            disabled={searching || !queryInput.trim()}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-[#38bdf8] px-2.5 py-1 text-[11px] font-extrabold text-zinc-950 transition hover:bg-[#7dd3fc] disabled:opacity-50"
          >
            {searching ? <Loader2 className="h-3 w-3 animate-spin" /> : "Cari"}
          </button>
        </form>
      )}

      {/* Body */}
      {isLoading ? (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-zinc-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38bdf8]" />
          <span>Mencari lirik tersinkronisasi...</span>
        </div>
      ) : hasSynced ? (
        expanded ? (
          <div
            ref={listRef}
            className="relative mt-2.5 max-h-52 space-y-1 overflow-y-auto pr-1"
          >
            {lines.map((line, idx) => {
              const isActive = idx === activeLineIndex;
              const isPast = activeLineIndex >= 0 && idx < activeLineIndex;
              return (
                <div
                  key={`${line.time}-${idx}`}
                  className={`group flex items-center gap-1.5 rounded-lg transition-colors ${
                    isActive
                      ? "border border-[#ff4fa3]/50 bg-[#ff4fa3]/20 text-white"
                      : isPast
                      ? "text-zinc-500 hover:bg-white/5 hover:text-zinc-300"
                      : "text-zinc-300 hover:bg-white/5 hover:text-white"
                  }`}
                >
                  <button
                    ref={isActive ? activeItemRef : undefined}
                    onClick={() => onSeek(Math.max(0, line.time + offsetSec))}
                    className="flex min-w-0 flex-1 items-baseline gap-2.5 px-2.5 py-1.5 text-left"
                  >
                    <span className="w-10 shrink-0 font-mono text-[10px] text-zinc-500">
                      {Math.floor(line.time / 60)}:
                      {Math.floor(line.time % 60)
                        .toString()
                        .padStart(2, "0")}
                    </span>
                    <span
                      className={`text-sm ${
                        isActive ? "font-extrabold text-white" : "font-medium"
                      }`}
                    >
                      {line.text}
                    </span>
                  </button>
                  {onSyncLineNow && (
                    <button
                      onClick={() => onSyncLineNow(line.time)}
                      title="Pas-kan lirik: baris ini sedang dinyanyikan SEKARANG!"
                      className="mr-1.5 flex shrink-0 items-center gap-1 rounded border border-[#38bdf8]/30 bg-[#38bdf8]/10 px-1.5 py-0.5 font-mono text-[9px] font-bold text-[#7dd3fc] opacity-75 transition hover:opacity-100 hover:bg-[#38bdf8]/25 sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <Target className="h-2.5 w-2.5" />
                      <span>Pas-kan</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mt-2.5 flex flex-col gap-0.5 rounded-xl border border-white/[0.06] bg-[#0b0b14]/80 px-3.5 py-2.5">
            <p className="text-sm font-extrabold leading-snug text-white sm:text-base">
              {currentLine ? (
                currentLine.text
              ) : (
                <span className="font-mono text-xs font-semibold text-zinc-500">
                  ♪ Instrumental / Intro...
                </span>
              )}
            </p>
            {nextLine && (
              <p className="truncate text-xs font-medium text-zinc-400">
                {nextLine.text}
              </p>
            )}
          </div>
        )
      ) : hasPlain ? (
        <div className="mt-2.5">
          <div
            className={`whitespace-pre-line rounded-xl border border-white/[0.06] bg-[#0b0b14]/80 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-300 ${
              expanded ? "max-h-56 overflow-y-auto" : "max-h-20 overflow-y-auto"
            }`}
          >
            {lyrics?.plainText}
          </div>
        </div>
      ) : null}
    </div>
  );
});

export default SyncedLyricsBar;
