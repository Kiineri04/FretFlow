"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  Search,
  Sliders,
  X,
  Youtube,
  Zap,
} from "lucide-react";
import { searchYouTubeSongs, YouTubeSearchResult } from "@/lib/api";
import { formatTime } from "@/lib/musicTheory";

interface YouTubeSearchBarProps {
  disabled?: boolean;
  placeholder?: string;
  size?: "compact" | "hero";
  onSelectVideo: (item: YouTubeSearchResult) => void;
}

export default function YouTubeSearchBar({
  disabled = false,
  placeholder = "Cari judul lagu / artis atau tempel link YouTube...",
  size = "compact",
  onSelectVideo,
}: YouTubeSearchBarProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<YouTubeSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const wrapperRef = useRef<HTMLDivElement | null>(null);

  // Close dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q || searching) return;

    setSearching(true);
    setError(null);
    setOpen(true);
    try {
      const items = await searchYouTubeSongs(q);
      setResults(items);
      if (items.length === 0) {
        setError("Tidak ada lagu ditemukan. Coba kata kunci lain.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal mencari lagu di YouTube"
      );
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handlePick = (item: YouTubeSearchResult) => {
    setOpen(false);
    setQuery("");
    setResults([]);
    onSelectVideo(item);
  };

  const isHero = size === "hero";

  return (
    <div
      ref={wrapperRef}
      className={`relative w-full ${isHero ? "max-w-xl" : "max-w-md"}`}
    >
      <form
        onSubmit={runSearch}
        className={`flex items-center gap-2 rounded-xl border bg-[#12121f] transition focus-within:border-[#ff4fa3]/70 focus-within:ring-2 focus-within:ring-[#ff4fa3]/20 ${
          isHero
            ? "border-white/15 px-3.5 py-2.5 shadow-xl"
            : "border-white/10 px-3 py-1.5"
        }`}
      >
        <Youtube className="h-4 w-4 shrink-0 text-[#ff4d5a]" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (results.length > 0 || error) setOpen(true);
          }}
          placeholder={placeholder}
          disabled={disabled}
          className={`w-full bg-transparent text-zinc-100 placeholder-zinc-500 outline-none ${
            isHero ? "text-sm" : "text-xs"
          }`}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setResults([]);
              setError(null);
              setOpen(false);
            }}
            className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="submit"
          disabled={searching || !query.trim() || disabled}
          className={`flex shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#ff4fa3] to-[#ff4d5a] font-bold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50 ${
            isHero ? "px-3.5 py-1.5 text-xs" : "px-2.5 py-1 text-[11px]"
          }`}
        >
          {searching ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          Cari
        </button>
      </form>

      {/* Dropdown Search Results */}
      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-2 max-h-[420px] overflow-y-auto rounded-2xl border border-white/15 bg-[#12121f]/98 p-2 shadow-2xl backdrop-blur-xl">
          {searching ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
              Mencari lagu di YouTube...
            </div>
          ) : error ? (
            <div className="px-3 py-5 text-center text-xs text-rose-300">
              {error}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <span>Hasil Pencarian YouTube ({results.length})</span>
                <span>Mode Cepat — tanpa simpan file MP3</span>
              </div>
              {results.map((item) => (
                <button
                  key={item.videoId}
                  type="button"
                  onClick={() => handlePick(item)}
                  className="group flex items-center gap-3 rounded-xl border border-transparent p-2 text-left transition hover:border-[#ff4fa3]/40 hover:bg-[#1c1a30]"
                >
                  <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-zinc-900">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.thumbnail}
                      alt={item.title}
                      className="h-full w-full object-cover transition group-hover:scale-105"
                    />
                    {item.duration > 0 && (
                      <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 py-0.2 font-mono text-[9px] text-white">
                        {formatTime(item.duration)}
                      </span>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-1 text-xs font-semibold text-white group-hover:text-[#ff7bc0]">
                      {item.title}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                      {item.channel}
                    </p>
                  </div>

                  <div className="shrink-0">
                    {item.cachedSongId ? (
                      <span className="flex items-center gap-1 rounded-lg bg-[#38bdf8]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#7dd3fc]">
                        {item.cachedHasStems ? (
                          <>
                            <Sliders className="h-3.5 w-3.5" />
                            6-Stem
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Buka
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 rounded-lg bg-[#ff4fa3]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#ff86c1] group-hover:bg-[#ff4fa3] group-hover:text-white">
                        <Zap className="h-3 w-3 fill-current" />
                        Mainkan
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
