"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ExternalLink,
  FileUp,
  Globe,
  Guitar,
  Loader2,
  Mic,
  Moon,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  ChordBeat,
  GuitarProTabData,
  GuitarTabData,
  MelodyTabData,
  SongSection,
} from "@/lib/api";
import {
  buildSyncedTabTrack,
  parseAsciiTabToTrack,
  shiftTrackBySemitones,
  TabNote,
  TabPlayStyle,
} from "@/lib/tabSheet";
import SongsterrTabSheet from "@/components/SongsterrTabSheet";

export type { TabPlayStyle } from "@/lib/tabSheet";

interface GuitarTabViewProps {
  bars: { barNumber: number; beats: ChordBeat[] }[];
  beatsPerBar: number;
  bpm: number;
  capo?: number;
  songTitle?: string;
  songArtist?: string;
  songDuration?: number;
  getCurrentTime: () => number;
  isPlaying: boolean;
  autoScroll: boolean;
  displayShift: number;
  preferFlats: boolean;
  easyChordMode?: boolean;
  sectionStartMap: Map<number, SongSection>;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  melodyTab?: MelodyTabData | null;
  isLoadingMelodyTab?: boolean;
  guitarTab?: GuitarTabData | null;
  isLoadingTab?: boolean;
  gpTab?: GuitarProTabData | null;
  isLoadingGpTab?: boolean;
  onSeek: (timeSec: number) => void;
  onPreviewTabNotes?: (
    notes: TabNote[],
    tuningMidi: number[],
    capo: number,
    strum?: "down" | "up"
  ) => void;
  onLoopMeasure?: (startSec: number, endSec: number) => void;
  onRequestMelodyTab?: () => void;
  onReanalyzeMelodyTab?: () => Promise<void>;
  onRequestInternetTab?: () => void;
  onSearchInternetTab?: (query: string) => Promise<void>;
  onUploadGpTab?: (file: File) => Promise<void>;
  onDeleteGpTab?: () => Promise<void>;
}

function buildCleanSongsterrQuery(title?: string, artist?: string): string {
  const raw = [artist, title]
    .filter(Boolean)
    .join(" ")
    .replace(/\([^)]*(?:official|mv|video|lyric|audio|live|hd|4k|ver)[^)]*\)/gi, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/【[^】]*】/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return raw || "guitar tab";
}

const GuitarTabView = React.memo(function GuitarTabView({
  bars,
  beatsPerBar,
  bpm,
  capo = 0,
  songTitle = "",
  songArtist = "",
  songDuration = 0,
  getCurrentTime,
  isPlaying,
  autoScroll,
  displayShift,
  preferFlats,
  easyChordMode = false,
  sectionStartMap,
  loopStart,
  loopEnd,
  loopEnabled,
  melodyTab = null,
  isLoadingMelodyTab = false,
  guitarTab = null,
  isLoadingTab = false,
  gpTab = null,
  isLoadingGpTab = false,
  onSeek,
  onPreviewTabNotes,
  onLoopMeasure,
  onRequestMelodyTab,
  onReanalyzeMelodyTab,
  onRequestInternetTab,
  onSearchInternetTab,
  onUploadGpTab,
  onDeleteGpTab,
}: GuitarTabViewProps) {
  const [subMode, setSubMode] = useState<"melody" | "synced" | "internet" | "gp">(
    "melody"
  );
  const [selectedMelodyTrackIdx, setSelectedMelodyTrackIdx] = useState(0);
  const [reanalyzingMelody, setReanalyzingMelody] = useState(false);
  const [showChordsOnMelody, setShowChordsOnMelody] = useState(false);
  const [styleMode, setStyleMode] = useState<TabPlayStyle>("strum");
  const [paperTheme, setPaperTheme] = useState<"light" | "dark">("dark");
  const [sheetZoom, setSheetZoom] = useState(1.0);
  const [internetViewStyle, setInternetViewStyle] = useState<"songsterr" | "ascii">(
    "songsterr"
  );
  const [selectedGpTrackIdx, setSelectedGpTrackIdx] = useState(0);
  const [gpOffsetSec, setGpOffsetSec] = useState(0);
  const [uploadingGp, setUploadingGp] = useState(false);
  const [gpError, setGpError] = useState<string | null>(null);
  const [asciiAutoScroll, setAsciiAutoScroll] = useState(false);
  const [scrollSpeed, setScrollSpeed] = useState<1 | 2 | 3>(2);
  const [fontSizePx, setFontSizePx] = useState(12);
  const [customQuery, setCustomQuery] = useState("");
  const [searchingTab, setSearchingTab] = useState(false);

  const asciiContainerRef = useRef<HTMLDivElement | null>(null);
  const gpFileInputRef = useRef<HTMLInputElement | null>(null);

  // Trigger AI melody transcription when user enters Tab Melodi (default!)
  useEffect(() => {
    if (subMode === "melody" && melodyTab === null && !isLoadingMelodyTab) {
      onRequestMelodyTab?.();
    }
  }, [subMode, melodyTab, isLoadingMelodyTab, onRequestMelodyTab]);

  // Reset selected melody track index when song changes
  useEffect(() => {
    setSelectedMelodyTrackIdx(0);
  }, [melodyTab?.tracks?.length, songTitle]);

  const activeMelodyTrack = useMemo(() => {
    if (!melodyTab?.found || !melodyTab.tracks || melodyTab.tracks.length === 0) {
      return null;
    }
    const baseTrack =
      melodyTab.tracks[selectedMelodyTrackIdx] ?? melodyTab.tracks[0];
    return shiftTrackBySemitones(baseTrack, displayShift);
  }, [melodyTab, selectedMelodyTrackIdx, displayShift]);

  // Build Songsterr-formatted track for Tab Ritmik (0 ms chord patterns)
  const syncedTrack = useMemo(
    () =>
      buildSyncedTabTrack({
        bars,
        beatsPerBar,
        bpm,
        capo,
        displayShift,
        preferFlats,
        easyChordMode,
        styleMode,
        sectionStartMap,
      }),
    [
      bars,
      beatsPerBar,
      bpm,
      capo,
      displayShift,
      preferFlats,
      easyChordMode,
      styleMode,
      sectionStartMap,
    ]
  );

  // Parse Ultimate Guitar ASCII tab into interactive Songsterr sheet when possible
  const parsedUgTrack = useMemo(() => {
    if (!guitarTab?.found || !guitarTab.content) return null;
    return parseAsciiTabToTrack(
      guitarTab.content,
      guitarTab.matchedTitle || songTitle || "Ultimate Guitar",
      guitarTab.tuning,
      guitarTab.capo ?? 0,
      songDuration
    );
  }, [guitarTab, songTitle, songDuration]);

  // Reset GP track index when GP tab changes
  useEffect(() => {
    setSelectedGpTrackIdx(0);
    setGpError(null);
  }, [gpTab?.filename]);

  // Auto-fetch Ultimate Guitar tab when user opens Tab Internet
  useEffect(() => {
    if (subMode === "internet" && guitarTab === null && !isLoadingTab) {
      onRequestInternetTab?.();
    }
  }, [subMode, guitarTab, isLoadingTab, onRequestInternetTab]);

  // Smooth teleprompter scroll for raw ASCII fallback mode
  useEffect(() => {
    if (
      subMode !== "internet" ||
      internetViewStyle !== "ascii" ||
      !asciiAutoScroll ||
      !isPlaying
    ) {
      return;
    }
    const pxPerTick = scrollSpeed === 1 ? 0.65 : scrollSpeed === 2 ? 1.15 : 1.85;
    const timer = setInterval(() => {
      const el = asciiContainerRef.current;
      if (el) el.scrollTop += pxPerTick;
    }, 50);
    return () => clearInterval(timer);
  }, [subMode, internetViewStyle, asciiAutoScroll, isPlaying, scrollSpeed]);

  const handleReanalyzeMelody = async () => {
    if (!onReanalyzeMelodyTab || reanalyzingMelody) return;
    setReanalyzingMelody(true);
    try {
      await onReanalyzeMelodyTab();
    } finally {
      setReanalyzingMelody(false);
    }
  };

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = customQuery.trim();
    if (!q || !onSearchInternetTab || searchingTab) return;
    setSearchingTab(true);
    try {
      await onSearchInternetTab(q);
    } finally {
      setSearchingTab(false);
    }
  };

  const handleGpFileChosen = async (file: File | undefined | null) => {
    if (!file || !onUploadGpTab) return;
    setGpError(null);
    setUploadingGp(true);
    try {
      await onUploadGpTab(file);
      setSubMode("gp");
    } catch (err) {
      setGpError(
        err instanceof Error ? err.message : "Gagal membaca file Guitar Pro"
      );
    } finally {
      setUploadingGp(false);
      if (gpFileInputRef.current) gpFileInputRef.current.value = "";
    }
  };

  const parsedAsciiLines = useMemo(() => {
    if (!guitarTab?.found || !guitarTab.content) return [];
    return guitarTab.content.split("\n");
  }, [guitarTab]);

  const songsterrUrl = useMemo(() => {
    const q = buildCleanSongsterrQuery(songTitle, songArtist);
    return `https://www.songsterr.com/?pattern=${encodeURIComponent(q)}`;
  }, [songTitle, songArtist]);

  const activeGpTrack =
    gpTab?.found && gpTab.tracks.length > 0
      ? gpTab.tracks[selectedGpTrackIdx] ?? gpTab.tracks[0]
      : null;

  return (
    <div className="flex flex-1 flex-col">
      {/* Main Toolbar: 4 Tab Modes + Open Songsterr + Paper Theme & Zoom */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0d0d18] px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubMode("melody")}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
              subMode === "melody"
                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-300"
                : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Music2 className="h-3 w-3" />
            Tab Melodi (AI)
          </button>

          <button
            type="button"
            onClick={() => setSubMode("synced")}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
              subMode === "synced"
                ? "border-[#38bdf8]/60 bg-[#38bdf8]/20 text-[#7dd3fc]"
                : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Sparkles className="h-3 w-3" />
            Tab Ritmik
          </button>

          <button
            type="button"
            onClick={() => setSubMode("internet")}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
              subMode === "internet"
                ? "border-[#ffd43b]/60 bg-[#ffd43b]/15 text-[#ffe066]"
                : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Globe className="h-3 w-3" />
            Tab Internet (UG)
          </button>

          <button
            type="button"
            onClick={() => setSubMode("gp")}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
              subMode === "gp"
                ? "border-[#ff4fa3]/60 bg-[#ff4fa3]/20 text-[#ff86c1]"
                : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <FileUp className="h-3 w-3" />
            Guitar Pro (.gp)
            {gpTab?.found && (
              <span className="rounded bg-emerald-500/20 px-1 text-[9px] font-extrabold text-emerald-300">
                {gpTab.tracks.length}
              </span>
            )}
          </button>
        </div>

        {/* Right Controls: Open in Songsterr + Paper Theme + Sheet Zoom */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <a
            href={songsterrUrl}
            target="_blank"
            rel="noreferrer"
            title="Buka pencarian lagu ini langsung di Songsterr.com (Songsterr membatasi pengambilan tab otomatis)"
            className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 font-bold text-sky-300 transition hover:bg-sky-500/25 hover:text-white"
          >
            <span>Buka di Songsterr</span>
            <ExternalLink className="h-3 w-3" />
          </a>

          <div className="flex items-center rounded-lg border border-white/10 bg-[#090912] p-0.5">
            <button
              type="button"
              onClick={() => setPaperTheme("dark")}
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold transition ${
                paperTheme === "dark"
                  ? "bg-[#23243b] text-zinc-100"
                  : "text-zinc-400 hover:text-white"
              }`}
              title="Tampilan gelap persis Songsterr"
            >
              <Moon className="h-3 w-3" />
              <span className="hidden sm:inline">Gelap</span>
            </button>
            <button
              type="button"
              onClick={() => setPaperTheme("light")}
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold transition ${
                paperTheme === "light"
                  ? "bg-white text-zinc-900"
                  : "text-zinc-400 hover:text-white"
              }`}
              title="Tampilan kertas putih"
            >
              <Sun className="h-3 w-3" />
              <span className="hidden sm:inline">Kertas</span>
            </button>
          </div>

          <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#090912] px-1 py-0.5">
            <button
              type="button"
              onClick={() =>
                setSheetZoom((z) => Math.max(0.85, Math.round((z - 0.1) * 100) / 100))
              }
              className="rounded p-0.5 text-zinc-400 hover:text-white"
              title="Perkecil tab"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[34px] text-center font-mono text-[10px] font-bold text-zinc-300">
              {Math.round(sheetZoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() =>
                setSheetZoom((z) => Math.min(1.35, Math.round((z + 0.1) * 100) / 100))
              }
              className="rounded p-0.5 text-zinc-400 hover:text-white"
              title="Perbesar tab"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Sub-mode Secondary Context Bar */}
      {subMode === "melody" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0b0b14] px-4 py-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {melodyTab?.found && melodyTab.tracks.length > 0 ? (
              melodyTab.tracks.map((trk, idx) => {
                const isVocal = trk.id.includes("vocal");
                return (
                  <button
                    key={trk.id}
                    type="button"
                    onClick={() => setSelectedMelodyTrackIdx(idx)}
                    className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-bold transition ${
                      selectedMelodyTrackIdx === idx
                        ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                        : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {isVocal ? (
                      <Mic className="h-3 w-3 text-emerald-300" />
                    ) : (
                      <Guitar className="h-3 w-3 text-[#ff86c1]" />
                    )}
                    <span>{trk.name}</span>
                  </button>
                );
              })
            ) : (
              <span className="text-zinc-400">
                Ekstraksi otomatis not melodi tunggal (vokal &amp; lead gitar) langsung dari audio lagu
              </span>
            )}

            {melodyTab?.found && (
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  melodyTab.usedStems
                    ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-300"
                    : "border-white/10 bg-white/5 text-zinc-400"
                }`}
              >
                {melodyTab.usedStems ? "Demucs AI (Vokal & Lead Murni)" : "Audio Cepat"}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowChordsOnMelody((v) => !v)}
              className={`rounded-lg border px-2 py-1 font-semibold transition ${
                showChordsOnMelody
                  ? "border-sky-400/50 bg-sky-500/15 text-sky-300"
                  : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
              }`}
              title="Tampilkan atau sembunyikan label chord di atas tab melodi"
            >
              Chord
            </button>

            {onReanalyzeMelodyTab && (
              <button
                type="button"
                onClick={handleReanalyzeMelody}
                disabled={reanalyzingMelody || isLoadingMelodyTab}
                className="flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
                title="Ekstrak ulang melodi vokal & lead gitar dari audio"
              >
                <RefreshCw
                  className={`h-3 w-3 ${
                    reanalyzingMelody || isLoadingMelodyTab ? "animate-spin" : ""
                  }`}
                />
                <span>Transkripsi Ulang</span>
              </button>
            )}
          </div>
        </div>
      )}

      {subMode === "synced" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0b0b14] px-4 py-1.5 text-[11px]">
          <span className="text-zinc-400">
            Tab pola ritmik pengiring sinkron chord &amp; groove · Klik nomor bar untuk Loop 1 bar
          </span>
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#090912] p-0.5">
            {(
              [
                { id: "strum", label: "Strum" },
                { id: "power", label: "Power Chord" },
                { id: "arpeggio", label: "Arpeggio" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStyleMode(opt.id)}
                className={`rounded-md px-2 py-0.5 font-bold transition ${
                  styleMode === opt.id
                    ? "bg-[#ff4fa3] text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {subMode === "internet" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0b0b14] px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            {guitarTab?.found ? (
              <>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                  {guitarTab.source || "Ultimate Guitar"}
                </span>
                {guitarTab.url ? (
                  <a
                    href={guitarTab.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-zinc-200 hover:underline"
                  >
                    <span>{guitarTab.matchedTitle}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  <span className="text-zinc-200">{guitarTab.matchedTitle}</span>
                )}
                {guitarTab.tuning && (
                  <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                    Tuning: {guitarTab.tuning}
                  </span>
                )}
                {typeof guitarTab.capo === "number" && guitarTab.capo > 0 && (
                  <span className="rounded border border-[#ffd43b]/40 bg-[#ffd43b]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#ffd43b]">
                    Capo {guitarTab.capo}
                  </span>
                )}
              </>
            ) : (
              <span className="text-zinc-400">
                Cari tablature di Ultimate Guitar atau buka langsung di Songsterr.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {parsedUgTrack && (
              <div className="flex items-center rounded-lg border border-white/10 bg-[#090912] p-0.5">
                <button
                  type="button"
                  onClick={() => setInternetViewStyle("songsterr")}
                  className={`rounded px-2 py-0.5 font-bold ${
                    internetViewStyle === "songsterr"
                      ? "bg-[#38bdf8] text-zinc-950"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  Staff Interaktif
                </button>
                <button
                  type="button"
                  onClick={() => setInternetViewStyle("ascii")}
                  className={`rounded px-2 py-0.5 font-bold ${
                    internetViewStyle === "ascii"
                      ? "bg-[#ffd43b] text-zinc-950"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  Teks Asli
                </button>
              </div>
            )}

            {internetViewStyle === "ascii" && guitarTab?.found && (
              <>
                <button
                  type="button"
                  onClick={() => setAsciiAutoScroll((v) => !v)}
                  className={`flex items-center gap-1 rounded-lg border px-2 py-1 font-semibold ${
                    asciiAutoScroll
                      ? "border-[#38bdf8]/50 bg-[#38bdf8]/15 text-[#7dd3fc]"
                      : "border-white/10 bg-white/5 text-zinc-300"
                  }`}
                >
                  {asciiAutoScroll && isPlaying ? (
                    <Pause className="h-3 w-3" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  Scroll
                </button>
                {asciiAutoScroll && (
                  <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#090912] p-0.5">
                    {([1, 2, 3] as const).map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setScrollSpeed(sp)}
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          scrollSpeed === sp
                            ? "bg-[#38bdf8] text-zinc-950"
                            : "text-zinc-400"
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setFontSizePx((s) => Math.max(9, s - 1))}
                  className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-zinc-300"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => setFontSizePx((s) => Math.min(18, s + 1))}
                  className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-zinc-300"
                >
                  A+
                </button>
              </>
            )}

            <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5">
              <input
                type="text"
                value={customQuery}
                onChange={(e) => setCustomQuery(e.target.value)}
                placeholder="Cari tab manual..."
                className="w-36 rounded-lg border border-white/15 bg-[#12121f] px-2.5 py-1 text-[11px] text-zinc-100 placeholder-zinc-500 outline-none focus:border-[#38bdf8] sm:w-48"
              />
              <button
                type="submit"
                disabled={searchingTab || !customQuery.trim()}
                className="flex items-center gap-1 rounded-lg bg-[#38bdf8] px-2.5 py-1 font-bold text-zinc-950 hover:bg-[#7dd3fc] disabled:opacity-50"
              >
                {searchingTab ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Search className="h-3 w-3" />
                )}
                Cari
              </button>
            </form>
          </div>
        </div>
      )}

      {subMode === "gp" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0b0b14] px-4 py-2 text-[11px]">
          <input
            ref={gpFileInputRef}
            type="file"
            accept=".gp3,.gp4,.gp5"
            className="hidden"
            onChange={(e) => handleGpFileChosen(e.target.files?.[0])}
          />

          {gpTab?.found && gpTab.tracks.length > 0 ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {gpTab.tracks.map((trk, idx) => (
                  <button
                    key={trk.id}
                    type="button"
                    onClick={() => setSelectedGpTrackIdx(idx)}
                    className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 font-semibold transition ${
                      selectedGpTrackIdx === idx
                        ? "border-[#ff4fa3]/60 bg-[#ff4fa3]/20 text-white"
                        : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
                    }`}
                    title={`${trk.instrument} · Tuning ${trk.strings.join(" ")}${
                      trk.capo ? ` · Capo ${trk.capo}` : ""
                    }`}
                  >
                    <Guitar className="h-3 w-3 text-[#ff86c1]" />
                    <span>{trk.name}</span>
                    <span className="font-mono text-[9px] text-zinc-400">
                      ({trk.strings.length}str)
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#090912] px-2 py-0.5 font-mono text-[10px]">
                  <span className="text-zinc-500">Sync:</span>
                  <button
                    type="button"
                    onClick={() =>
                      setGpOffsetSec((v) => Math.round((v - 0.1) * 10) / 10)
                    }
                    className="rounded px-1 text-zinc-300 hover:bg-white/10"
                  >
                    -0.1s
                  </button>
                  <span
                    className={`min-w-[38px] text-center font-bold ${
                      gpOffsetSec === 0 ? "text-zinc-400" : "text-[#ffd43b]"
                    }`}
                  >
                    {gpOffsetSec > 0 ? `+${gpOffsetSec}s` : `${gpOffsetSec}s`}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setGpOffsetSec((v) => Math.round((v + 0.1) * 10) / 10)
                    }
                    className="rounded px-1 text-zinc-300 hover:bg-white/10"
                  >
                    +0.1s
                  </button>
                  {gpOffsetSec !== 0 && (
                    <button
                      type="button"
                      onClick={() => setGpOffsetSec(0)}
                      className="rounded px-1 text-zinc-400 hover:text-white"
                      title="Reset offset"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => gpFileInputRef.current?.click()}
                  disabled={uploadingGp}
                  className="flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-zinc-200 hover:bg-white/15 disabled:opacity-50"
                >
                  <Upload className="h-3 w-3" />
                  Ganti .gp
                </button>

                {onDeleteGpTab && (
                  <button
                    type="button"
                    onClick={async () => {
                      await onDeleteGpTab();
                      setGpOffsetSec(0);
                    }}
                    className="flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-1 text-red-300 hover:bg-red-500/20"
                    title="Hapus file Guitar Pro"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            </>
          ) : (
            <span className="text-zinc-400">
              Import file Guitar Pro (<strong>.gp3 / .gp4 / .gp5</strong>) dari
              komputer/HP untuk tab multi-track lengkap persis Songsterr.
            </span>
          )}
        </div>
      )}

      {gpError && subMode === "gp" && (
        <div className="flex items-center gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{gpError}</span>
        </div>
      )}

      {/* Main Content Area */}
      {subMode === "melody" && (
        <>
          {isLoadingMelodyTab || reanalyzingMelody ? (
            <div className="flex h-72 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
              <span className="font-semibold text-zinc-200">
                Memisahkan vokal &amp; gitar lead dengan AI GPU lalu menyusun tab melodi...
              </span>
              <span className="text-[11px] text-zinc-500">
                Pembuatan pertama butuh ~10–18 detik dan otomatis tersimpan agar pembukaan berikutnya instan.
              </span>
            </div>
          ) : activeMelodyTrack ? (
            <SongsterrTabSheet
              track={activeMelodyTrack}
              getCurrentTime={getCurrentTime}
              isPlaying={isPlaying}
              autoScroll={autoScroll}
              paperTheme={paperTheme}
              zoom={sheetZoom}
              showChords={showChordsOnMelody}
              loopStart={loopStart}
              loopEnd={loopEnd}
              loopEnabled={loopEnabled}
              onSeek={onSeek}
              onPreviewNotes={onPreviewTabNotes}
              onLoopMeasure={onLoopMeasure}
            />
          ) : (
            <div className="flex h-72 flex-col items-center justify-center gap-3 px-4 text-center">
              <Music2 className="h-9 w-9 text-zinc-600" />
              <div>
                <p className="text-sm font-bold text-zinc-200">
                  Tab Melodi AI siap dibuat untuk lagu ini
                </p>
                <p className="mt-1 text-xs text-zinc-400">
                  Klik tombol di bawah untuk mengekstrak not melodi vokal &amp; lead gitar dari audio.
                </p>
              </div>
              {onReanalyzeMelodyTab && (
                <button
                  type="button"
                  onClick={handleReanalyzeMelody}
                  className="rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-4 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30"
                >
                  Ekstrak Tab Melodi Sekarang
                </button>
              )}
            </div>
          )}
        </>
      )}

      {subMode === "synced" && (
        <SongsterrTabSheet
          track={syncedTrack}
          getCurrentTime={getCurrentTime}
          isPlaying={isPlaying}
          autoScroll={autoScroll}
          paperTheme={paperTheme}
          zoom={sheetZoom}
          loopStart={loopStart}
          loopEnd={loopEnd}
          loopEnabled={loopEnabled}
          onSeek={onSeek}
          onPreviewNotes={onPreviewTabNotes}
          onLoopMeasure={onLoopMeasure}
        />
      )}

      {subMode === "internet" && (
        <>
          {isLoadingTab || searchingTab ? (
            <div className="flex h-72 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-[#ffd43b]" />
              <span>Mengambil Guitar Tab dari Ultimate Guitar...</span>
            </div>
          ) : guitarTab?.found &&
            parsedUgTrack &&
            internetViewStyle === "songsterr" ? (
            <SongsterrTabSheet
              track={parsedUgTrack}
              getCurrentTime={getCurrentTime}
              isPlaying={isPlaying}
              autoScroll={autoScroll}
              paperTheme={paperTheme}
              zoom={sheetZoom}
              loopStart={loopStart}
              loopEnd={loopEnd}
              loopEnabled={loopEnabled}
              onSeek={onSeek}
              onPreviewNotes={onPreviewTabNotes}
              onLoopMeasure={onLoopMeasure}
            />
          ) : guitarTab?.found && parsedAsciiLines.length > 0 ? (
            <div
              ref={asciiContainerRef}
              className="flex-1 overflow-auto bg-[#090911] p-4"
              style={{ maxHeight: "58vh", minHeight: "360px" }}
            >
              <pre
                className="whitespace-pre font-mono leading-relaxed text-zinc-200"
                style={{ fontSize: `${fontSizePx}px` }}
              >
                {parsedAsciiLines.map((line, i) => {
                  const trimmed = line.trim();
                  const isHeader = /^\[.+\]$/.test(trimmed);
                  const isStaff = /^[eBGDAEebgdae]\|/.test(trimmed);
                  return (
                    <span
                      key={i}
                      className={`block ${
                        isHeader
                          ? "mt-2 font-extrabold text-[#ff86c1]"
                          : isStaff
                          ? "text-zinc-100"
                          : "text-zinc-400"
                      }`}
                    >
                      {line || " "}
                    </span>
                  );
                })}
              </pre>
            </div>
          ) : (
            <div className="flex h-72 flex-col items-center justify-center gap-3 px-4 text-center">
              <Music2 className="h-9 w-9 text-zinc-600" />
              <div>
                <p className="text-sm font-bold text-zinc-200">
                  Tab Internet belum ditemukan otomatis untuk lagu ini
                </p>
                <p className="mt-1 text-xs text-zinc-400">
                  Cari manual di kotak atas, klik <strong>Buka di Songsterr</strong>,
                  import file <strong>.gp5</strong>, atau pakai{" "}
                  <strong>Tab Melodi (AI)</strong>.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setSubMode("melody")}
                  className="rounded-xl border border-emerald-400/45 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
                >
                  Tab Melodi (AI)
                </button>
                <a
                  href={songsterrUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-4 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/25"
                >
                  <span>Buka di Songsterr</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>
          )}
        </>
      )}

      {subMode === "gp" && (
        <>
          {isLoadingGpTab || uploadingGp ? (
            <div className="flex h-72 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-[#ff4fa3]" />
              <span>
                {uploadingGp
                  ? "Memproses file Guitar Pro multi-track..."
                  : "Memuat file Guitar Pro tersimpan..."}
              </span>
            </div>
          ) : activeGpTrack ? (
            <SongsterrTabSheet
              track={activeGpTrack}
              getCurrentTime={getCurrentTime}
              isPlaying={isPlaying}
              autoScroll={autoScroll}
              paperTheme={paperTheme}
              zoom={sheetZoom}
              timeOffsetSec={gpOffsetSec}
              loopStart={loopStart}
              loopEnd={loopEnd}
              loopEnabled={loopEnabled}
              onSeek={onSeek}
              onPreviewNotes={onPreviewTabNotes}
              onLoopMeasure={onLoopMeasure}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
              <div
                onClick={() => gpFileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  handleGpFileChosen(e.dataTransfer.files?.[0]);
                }}
                className="flex w-full max-w-lg cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-[#ff4fa3]/40 bg-[#121122] p-8 transition hover:border-[#ff4fa3] hover:bg-[#19162e]"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#ff4fa3]/20 text-[#ff86c1]">
                  <Upload className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-bold text-white">
                    Upload File Guitar Pro (.gp3 / .gp4 / .gp5)
                  </p>
                  <p className="mt-1 text-xs text-zinc-400">
                    Pilih file dari komputer/HP atau seret ke sini untuk menampilkan
                    tab multi-track (Lead, Rhythm, Bass) lengkap dengan bend, slide,
                    hammer-on &amp; palm mute.
                  </p>
                </div>
                <span className="rounded-lg bg-[#ff4fa3] px-4 py-1.5 text-xs font-bold text-white shadow">
                  Pilih File .gp3 / .gp4 / .gp5
                </span>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
});

export default GuitarTabView;
