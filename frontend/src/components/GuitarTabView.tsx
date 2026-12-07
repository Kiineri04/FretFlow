"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ExternalLink,
  Globe,
  Loader2,
  Music2,
  Play,
  Pause,
  Search,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ChordBeat, GuitarTabData, SongSection } from "@/lib/api";
import { getGuitarVoicings } from "@/lib/guitarChords";
import { parseChord, transposeChord } from "@/lib/musicTheory";

export type TabPlayStyle = "strum" | "power" | "arpeggio";

interface GuitarTabViewProps {
  bars: { barNumber: number; beats: ChordBeat[] }[];
  beatsPerBar: number;
  activeBeatIndex: number;
  activeBarNumber: number;
  isPlaying: boolean;
  autoScroll: boolean;
  displayShift: number;
  preferFlats: boolean;
  rhythmFillMode: boolean;
  sectionStartMap: Map<number, SongSection>;
  sectionBadgeClass: Record<SongSection["kind"], string>;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  guitarTab?: GuitarTabData | null;
  isLoadingTab?: boolean;
  onSeek: (timeSec: number) => void;
  onPreviewChord?: (chord: string) => void;
  onRequestInternetTab?: () => void;
  onSearchInternetTab?: (query: string) => Promise<void>;
}

// String rows displayed top-to-bottom (high e down to low E), matching indices [5..0] in GuitarVoicing.frets
const STRING_ROWS = [
  { label: "e", idx: 5 },
  { label: "B", idx: 4 },
  { label: "G", idx: 3 },
  { label: "D", idx: 2 },
  { label: "A", idx: 1 },
  { label: "E", idx: 0 },
] as const;

type FretCell = string; // "-", "x", or fret number "0".."20"
type FretColumn = [FretCell, FretCell, FretCell, FretCell, FretCell, FretCell]; // indexed [0]=E .. [5]=e

function chordToPowerFrets(chordName: string): FretColumn {
  const parsed = parseChord(chordName);
  if (parsed.isNoChord) return ["-", "-", "-", "-", "-", "-"];

  // Map rootIndex (0=C .. 11=B) cleanly to lowest comfortable rock power-chord root (frets 0..6)
  // Low E string open = 4 (E); A string open = 9 (A)
  const eDiff = (parsed.rootIndex - 4 + 12) % 12;
  const aDiff = (parsed.rootIndex - 9 + 12) % 12;

  if (eDiff <= 6) {
    // Root on Low E string (idx 0), 5th on A (idx 1), octave on D (idx 2)
    return [String(eDiff), String(eDiff + 2), String(eDiff + 2), "-", "-", "-"];
  }
  if (aDiff <= 7) {
    // Root on A string (idx 1), 5th on D (idx 2), octave on G (idx 3)
    return ["-", String(aDiff), String(aDiff + 2), String(aDiff + 2), "-", "-"];
  }
  // Fallback high E-string root
  return [String(eDiff), String(eDiff + 2), String(eDiff + 2), "-", "-", "-"];
}

function chordToVoicingFrets(chordName: string): FretColumn {
  const voicings = getGuitarVoicings(chordName);
  if (!voicings || voicings.length === 0) {
    return ["-", "-", "-", "-", "-", "-"];
  }
  const f = voicings[0].frets;
  return [
    f[0] < 0 ? "-" : String(f[0]),
    f[1] < 0 ? "-" : String(f[1]),
    f[2] < 0 ? "-" : String(f[2]),
    f[3] < 0 ? "-" : String(f[3]),
    f[4] < 0 ? "-" : String(f[4]),
    f[5] < 0 ? "-" : String(f[5]),
  ];
}

function buildArpeggioColumns(frets: FretColumn): { label: string; cols: FretColumn[] }[] {
  // Pick Bass -> G(3) -> B(4) -> e(5) -> B(4) -> G(3) pattern cleanly per chord voicing
  let bassIdx = 0;
  for (let i = 0; i <= 3; i++) {
    if (frets[i] !== "-") {
      bassIdx = i;
      break;
    }
  }
  const pickOrder = [bassIdx, 3, 4, 5];
  return pickOrder.map((strIdx, stepIdx) => {
    const col: FretColumn = ["-", "-", "-", "-", "-", "-"];
    const chosen = frets[strIdx] !== "-" ? frets[strIdx] : frets[bassIdx];
    const actualIdx = frets[strIdx] !== "-" ? strIdx : bassIdx;
    if (chosen !== "-") {
      col[actualIdx] = chosen;
    }
    return {
      label: stepIdx === 0 ? "B" : "•",
      cols: [col],
    };
  });
}

function formatStrumHint(beat: ChordBeat, style: TabPlayStyle): string {
  if (beat.chord === "N" || beat.fillRole === "rest") return "×";
  if (style === "power") return "↓";
  const subs = beat.subSteps;
  if (Array.isArray(subs) && subs.length === 2) {
    const a = subs[0] === "down" ? "↓" : subs[0] === "up" ? "↑" : subs[0] === "mute" ? "×" : "";
    const b = subs[1] === "down" ? "↓" : subs[1] === "up" ? "↑" : subs[1] === "mute" ? "×" : "";
    return `${a}${b}` || "↓";
  }
  return beat.beatInBar === 1 ? "↓" : "↓↑";
}

interface TabBarCardProps {
  barNumber: number;
  barBeats: ChordBeat[];
  prevBarLastChord: string | null;
  isCurrentBar: boolean;
  isPastBar: boolean;
  activeBeatIndexInBar: number;
  styleMode: TabPlayStyle;
  rhythmFillMode: boolean;
  sectionTag: SongSection | null;
  displayShift: number;
  preferFlats: boolean;
  isInLoop: boolean;
  barRef?: React.Ref<HTMLDivElement>;
  onBeatClick: (beat: ChordBeat, displayChord: string) => void;
}

const TabBarCard = React.memo(function TabBarCard({
  barNumber,
  barBeats,
  prevBarLastChord,
  isCurrentBar,
  isPastBar,
  activeBeatIndexInBar,
  styleMode,
  rhythmFillMode,
  sectionTag,
  displayShift,
  preferFlats,
  isInLoop,
  barRef,
  onBeatClick,
}: TabBarCardProps) {
  return (
    <div
      ref={barRef}
      className={`group relative rounded-xl border p-3 transition-colors duration-150 ${
        isCurrentBar
          ? "border-[#38bdf8] bg-[#141a2b] shadow-[0_0_24px_rgba(56,189,248,0.22)]"
          : isInLoop
          ? "border-[#38bdf8]/40 bg-[#101828]"
          : isPastBar
          ? "border-white/5 bg-[#0d0d16]/75 opacity-80 hover:opacity-100"
          : "border-white/10 bg-[#11111d] hover:border-white/25"
      }`}
    >
      {/* Top Bar Metadata */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`font-mono text-[10px] font-bold ${
              isCurrentBar ? "text-[#38bdf8]" : "text-zinc-500"
            }`}
          >
            BAR {barNumber}
          </span>
          {sectionTag && (
            <span
              className={`truncate rounded border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${
                sectionBadgeClassFromKind(sectionTag.kind)
              }`}
            >
              {sectionTag.label}
            </span>
          )}
        </div>
        {isInLoop && (
          <span className="rounded bg-[#38bdf8]/20 px-1.5 py-0.5 text-[9px] font-bold text-[#7dd3fc]">
            LOOP
          </span>
        )}
      </div>

      {/* Beat Columns Stacked as 6-String Tablature */}
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${barBeats.length}, minmax(0, 1fr))` }}
      >
        {barBeats.map((beat, idx) => {
          const isActive = idx === activeBeatIndexInBar;
          const isRest = beat.chord === "N" || beat.fillRole === "rest";
          const displayChord = isRest
            ? "N"
            : transposeChord(beat.chord, displayShift, preferFlats);
          const prevRaw =
            idx === 0 ? prevBarLastChord : barBeats[idx - 1]?.chord ?? null;
          const prevDisplay =
            prevRaw && prevRaw !== "N"
              ? transposeChord(prevRaw, displayShift, preferFlats)
              : prevRaw;
          const showChordLabel =
            displayChord !== "N" &&
            (idx === 0 || displayChord !== prevDisplay);
          const isNonGuitarFill =
            beat.fillRole === "piano" || beat.fillRole === "band";

          const baseFrets: FretColumn = isRest
            ? ["x", "x", "x", "x", "x", "x"]
            : styleMode === "power"
            ? chordToPowerFrets(displayChord)
            : chordToVoicingFrets(displayChord);

          const arpNotes =
            styleMode === "arpeggio" && !isRest
              ? buildArpeggioColumns(baseFrets)
              : null;

          const strumHint = formatStrumHint(beat, styleMode);

          return (
            <button
              key={beat.index}
              type="button"
              onClick={() => onBeatClick(beat, displayChord)}
              title={`Bar ${barNumber} · Beat ${beat.beatInBar}${
                displayChord !== "N" ? ` (${displayChord})` : ""
              }`}
              className={`flex flex-col rounded-lg border px-1.5 py-1.5 text-left font-mono transition ${
                isActive
                  ? "border-[#ff4fa3] bg-[#2a1428] shadow-[inset_0_0_14px_rgba(255,79,163,0.3)] ring-1 ring-[#ff4fa3]"
                  : "border-white/5 bg-[#090912]/80 hover:border-white/20 hover:bg-[#151526]"
              }`}
            >
              {/* Chord name + strum direction header */}
              <div className="mb-1 flex h-4 items-center justify-between gap-1 text-[10px]">
                <span
                  className={`truncate font-extrabold ${
                    isActive
                      ? "text-[#ffd43b]"
                      : isNonGuitarFill && rhythmFillMode
                      ? "text-[#7dd3fc]"
                      : showChordLabel
                      ? "text-white"
                      : "text-zinc-600"
                  }`}
                >
                  {isRest
                    ? "—"
                    : showChordLabel
                    ? displayChord
                    : idx === 0
                    ? displayChord
                    : "·"}
                </span>
                <span
                  className={`shrink-0 text-[9px] font-bold ${
                    isActive ? "text-[#ff86c1]" : "text-zinc-500"
                  }`}
                >
                  {strumHint}
                </span>
              </div>

              {/* 6 horizontal guitar strings (e B G D A E) */}
              <div className="flex flex-col gap-[1px] text-[11px] leading-[13px]">
                {STRING_ROWS.map((sr) => {
                  if (arpNotes) {
                    return (
                      <div key={sr.label} className="flex items-center">
                        {idx === 0 && (
                          <span className="mr-1 w-2.5 text-[9px] text-zinc-500">
                            {sr.label}|
                          </span>
                        )}
                        <div className="relative flex flex-1 items-center justify-between">
                          <span className="pointer-events-none absolute inset-x-0 top-1/2 h-[1px] -translate-y-1/2 bg-white/15" />
                          {arpNotes.map((step, sIdx) => {
                            const val = step.cols[0][sr.idx];
                            const hasVal = val !== "-";
                            return (
                              <span
                                key={sIdx}
                                className={`relative z-10 px-[1px] text-[10px] ${
                                  hasVal
                                    ? isActive
                                      ? "bg-[#2a1428] font-bold text-[#ffd43b]"
                                      : "bg-[#090912] font-bold text-[#7dd3fc]"
                                    : "text-transparent"
                                }`}
                              >
                                {hasVal ? val : "-"}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }

                  const cellVal = baseFrets[sr.idx];
                  const hasNote = cellVal !== "-";
                  return (
                    <div key={sr.label} className="flex items-center">
                      {idx === 0 && (
                        <span className="mr-1 w-2.5 text-[9px] text-zinc-500">
                          {sr.label}|
                        </span>
                      )}
                      <div className="relative flex flex-1 items-center justify-center">
                        <span className="pointer-events-none absolute inset-x-0 top-1/2 h-[1px] -translate-y-1/2 bg-white/15" />
                        <span
                          className={`relative z-10 rounded px-1 text-[11px] ${
                            cellVal === "x"
                              ? "bg-[#090912] text-zinc-500"
                              : hasNote
                              ? isActive
                                ? "bg-[#ff4fa3] font-black text-white"
                                : "bg-[#090912] font-bold text-zinc-100"
                              : "text-transparent"
                          }`}
                        >
                          {hasNote ? cellVal : "-"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
});

function sectionBadgeClassFromKind(kind: SongSection["kind"]): string {
  switch (kind) {
    case "intro":
      return "bg-purple-500/20 text-purple-300 border-purple-400/35";
    case "verse":
      return "bg-[#38bdf8]/15 text-[#7dd3fc] border-[#38bdf8]/35";
    case "pre-chorus":
      return "bg-[#ffd43b]/15 text-[#ffe066] border-[#ffd43b]/35";
    case "chorus":
      return "bg-[#ff4fa3]/20 text-[#ff8ac2] border-[#ff4fa3]/45";
    case "interlude":
      return "bg-teal-500/15 text-teal-300 border-teal-400/35";
    case "solo":
      return "bg-orange-500/20 text-orange-300 border-orange-400/45";
    case "bridge":
      return "bg-[#ff4d5a]/20 text-[#ff8a93] border-[#ff4d5a]/40";
    default:
      return "bg-white/10 text-zinc-300 border-white/20";
  }
}

const GuitarTabView = React.memo(function GuitarTabView({
  bars,
  activeBeatIndex,
  activeBarNumber,
  isPlaying,
  autoScroll,
  displayShift,
  preferFlats,
  rhythmFillMode,
  sectionStartMap,
  loopStart,
  loopEnd,
  loopEnabled,
  guitarTab = null,
  isLoadingTab = false,
  onSeek,
  onPreviewChord,
  onRequestInternetTab,
  onSearchInternetTab,
}: GuitarTabViewProps) {
  const [subMode, setSubMode] = useState<"synced" | "internet">("synced");
  const [styleMode, setStyleMode] = useState<TabPlayStyle>("strum");
  const [fontSizePx, setFontSizePx] = useState(12);
  const [asciiAutoScroll, setAsciiAutoScroll] = useState(false);
  const [scrollSpeed, setScrollSpeed] = useState<1 | 2 | 3>(2);
  const [customQuery, setCustomQuery] = useState("");
  const [searchingTab, setSearchingTab] = useState(false);

  const syncedContainerRef = useRef<HTMLDivElement | null>(null);
  const activeBarRef = useRef<HTMLDivElement | null>(null);
  const asciiContainerRef = useRef<HTMLDivElement | null>(null);

  // Synced Tab auto-scroll pinned near top so upcoming bars remain visible
  useEffect(() => {
    if (
      subMode !== "synced" ||
      !autoScroll ||
      !activeBarRef.current ||
      !syncedContainerRef.current
    ) {
      return;
    }
    const container = syncedContainerRef.current;
    const el = activeBarRef.current;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const elTopInsideScroll =
      elRect.top - containerRect.top + container.scrollTop;
    const targetScroll = Math.max(0, elTopInsideScroll - 16);
    if (Math.abs(container.scrollTop - targetScroll) > 8) {
      container.scrollTo({ top: targetScroll, behavior: "smooth" });
    }
  }, [activeBarNumber, autoScroll, subMode]);

  // Trigger internet tab fetch when user switches to Tab Internet
  useEffect(() => {
    if (subMode === "internet" && guitarTab === null && !isLoadingTab) {
      onRequestInternetTab?.();
    }
  }, [subMode, guitarTab, isLoadingTab, onRequestInternetTab]);

  // Smooth teleprompter scroll for Ultimate Guitar ASCII tab while playing
  useEffect(() => {
    if (subMode !== "internet" || !asciiAutoScroll || !isPlaying) return;
    const pxPerTick = scrollSpeed === 1 ? 0.65 : scrollSpeed === 2 ? 1.15 : 1.85;
    const timer = setInterval(() => {
      const el = asciiContainerRef.current;
      if (el) {
        el.scrollTop += pxPerTick;
      }
    }, 50);
    return () => clearInterval(timer);
  }, [subMode, asciiAutoScroll, isPlaying, scrollSpeed]);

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

  const handleBeatClick = (beat: ChordBeat, displayChord: string) => {
    onSeek(beat.start);
    if (!isPlaying && displayChord !== "N" && onPreviewChord) {
      onPreviewChord(displayChord);
    }
  };

  const parsedAsciiLines = useMemo(() => {
    if (!guitarTab?.found || !guitarTab.content) return [];
    return guitarTab.content.split("\n");
  }, [guitarTab]);

  return (
    <div className="flex flex-1 flex-col">
      {/* Sub-mode & Style Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0d0d18] px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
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
            Synced Tab (6-Senar · 0 ms)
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
        </div>

        {subMode === "synced" ? (
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#090912] p-0.5 text-[11px]">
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
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setAsciiAutoScroll((v) => !v)}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1 font-semibold transition ${
                asciiAutoScroll
                  ? "border-[#38bdf8]/50 bg-[#38bdf8]/15 text-[#7dd3fc]"
                  : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10"
              }`}
              title="Gulir tab otomatis saat lagu diputar"
            >
              {asciiAutoScroll && isPlaying ? (
                <Pause className="h-3 w-3" />
              ) : (
                <Play className="h-3 w-3" />
              )}
              Scroll Tab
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
                        : "text-zinc-400 hover:text-white"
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
              className="rounded-lg border border-white/10 bg-white/5 p-1 text-zinc-300 hover:bg-white/10"
              title="Perkecil ukuran teks tab"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFontSizePx((s) => Math.min(18, s + 1))}
              className="rounded-lg border border-white/10 bg-white/5 p-1 text-zinc-300 hover:bg-white/10"
              title="Perbesar ukuran teks tab"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Main Tab Body */}
      {subMode === "synced" ? (
        <div
          ref={syncedContainerRef}
          className="relative flex-1 overflow-y-auto p-4 pb-64"
          style={{ maxHeight: "62vh", minHeight: "380px" }}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {bars.map((bar, barIdx) => {
              const isCurrentBar = bar.barNumber === activeBarNumber;
              const isPastBar = bar.barNumber < activeBarNumber;
              const prevBarLastChord =
                barIdx > 0
                  ? bars[barIdx - 1].beats[bars[barIdx - 1].beats.length - 1]
                      ?.chord ?? null
                  : null;
              const localActiveIdx = isCurrentBar
                ? bar.beats.findIndex((b) => b.index === activeBeatIndex)
                : -1;
              const barStart = bar.beats[0]?.start ?? 0;
              const barEnd = bar.beats[bar.beats.length - 1]?.end ?? 0;
              const isInLoop = Boolean(
                loopEnabled &&
                  loopStart !== null &&
                  loopEnd !== null &&
                  barEnd > loopStart &&
                  barStart < loopEnd
              );

              return (
                <TabBarCard
                  key={bar.barNumber}
                  barNumber={bar.barNumber}
                  barBeats={bar.beats}
                  prevBarLastChord={prevBarLastChord}
                  isCurrentBar={isCurrentBar}
                  isPastBar={isPastBar}
                  activeBeatIndexInBar={localActiveIdx}
                  styleMode={styleMode}
                  rhythmFillMode={rhythmFillMode}
                  sectionTag={sectionStartMap.get(bar.barNumber) ?? null}
                  displayShift={displayShift}
                  preferFlats={preferFlats}
                  isInLoop={isInLoop}
                  barRef={isCurrentBar ? activeBarRef : undefined}
                  onBeatClick={handleBeatClick}
                />
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col">
          {/* Manual Search Bar + Source Info */}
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
                  Cari tablature asli di Ultimate Guitar atau pakai Synced Tab 6-senar.
                </span>
              )}
            </div>

            <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5">
              <input
                type="text"
                value={customQuery}
                onChange={(e) => setCustomQuery(e.target.value)}
                placeholder="Cari tab manual (judul/artis)..."
                className="w-44 rounded-lg border border-white/15 bg-[#12121f] px-2.5 py-1 text-[11px] text-zinc-100 placeholder-zinc-500 outline-none focus:border-[#38bdf8] sm:w-56"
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

          <div
            ref={asciiContainerRef}
            className="flex-1 overflow-auto bg-[#090911] p-4"
            style={{ maxHeight: "58vh", minHeight: "360px" }}
          >
            {isLoadingTab || searchingTab ? (
              <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 className="h-6 w-6 animate-spin text-[#ffd43b]" />
                <span>Mengambil Guitar Tab dari Ultimate Guitar...</span>
              </div>
            ) : guitarTab?.found && parsedAsciiLines.length > 0 ? (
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
            ) : (
              <div className="flex h-64 flex-col items-center justify-center gap-3 text-center">
                <Music2 className="h-9 w-9 text-zinc-600" />
                <div>
                  <p className="text-sm font-bold text-zinc-200">
                    Tab Internet belum ditemukan otomatis untuk lagu ini
                  </p>
                  <p className="mt-1 text-xs text-zinc-400">
                    Coba cari manual dengan judul Romaji/Inggris di atas, atau gunakan Synced Tab 6-Senar yang selalu sinkron 0 ms!
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSubMode("synced")}
                  className="rounded-xl border border-[#38bdf8]/45 bg-[#38bdf8]/15 px-4 py-2 text-xs font-bold text-[#7dd3fc] hover:bg-[#38bdf8]/25"
                >
                  Kembali ke Synced Tab (6-Senar)
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default GuitarTabView;
