"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Edit3,
  ExternalLink,
  FileMusic,
  Globe,
  Guitar,
  Hand,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Unlock,
  Wand2,
  X,
} from "lucide-react";
import { ChordBeat, GuitarProTabData, GuitarTabData, InternetChordMatch, MelodyTabData, SongSection } from "@/lib/api";
import { TabNote } from "@/lib/tabSheet";
import { COMMON_CHORD_OPTIONS, transposeChord } from "@/lib/musicTheory";
import GuitarTabView from "@/components/GuitarTabView";

interface ChordTimelineProps {
  beats: ChordBeat[];
  beatsPerBar: number;
  getCurrentTime: () => number;
  activeBeatIndex: number;
  isPlaying: boolean;
  displayShift: number; // transpose - capo
  preferFlats: boolean;
  simplifyChords: boolean;
  gridMultiplier: 0.5 | 1 | 2;
  detectedBpm: number;
  customBpm: number | null;
  barShift: number;
  rhythmFillMode: boolean;
  isReanalyzingRhythm?: boolean;
  internetMatch?: InternetChordMatch | null;
  currentCapo?: number;
  easyChordMode?: boolean;
  isOptimizingInternet?: boolean;
  sections?: SongSection[];
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  viewMode: "chords" | "tab";
  songTitle?: string;
  songArtist?: string;
  songDuration?: number;
  melodyTab?: MelodyTabData | null;
  isLoadingMelodyTab?: boolean;
  guitarTab?: GuitarTabData | null;
  isLoadingTab?: boolean;
  gpTab?: GuitarProTabData | null;
  isLoadingGpTab?: boolean;
  onChangeViewMode: (mode: "chords" | "tab") => void;
  onRequestMelodyTab?: () => void;
  onReanalyzeMelodyTab?: () => Promise<void>;
  onRequestInternetTab?: () => void;
  onSearchInternetTab?: (query: string) => Promise<void>;
  onUploadGpTab?: (file: File) => Promise<void>;
  onDeleteGpTab?: () => Promise<void>;
  onPreviewChord?: (chord: string) => void;
  onPreviewTabNotes?: (
    notes: TabNote[],
    tuningMidi: number[],
    capo: number,
    strum?: "down" | "up"
  ) => void;
  onLoopRange?: (startSec: number, endSec: number) => void;
  onToggleSimplify: () => void;
  onToggleRhythmFill: () => void;
  onReanalyzeRhythm?: () => void;
  onOptimizeInternet?: () => void;
  onToggleEasyChord?: () => void;
  onApplyCapo?: (capo: number) => void;
  onChangeGridMultiplier: (m: 0.5 | 1 | 2) => void;
  onSetCustomBpm: (bpm: number | null, phaseAnchorSec?: number | null) => void;
  onChangeBarShift: (delta: number) => void;
  onResetBeatGrid: () => void;
  onSeek: (timeSec: number) => void;
  onEditBeats: (updates: { index: number; chord: string }[]) => Promise<void>;
}

interface BarCardProps {
  barNumber: number;
  barBeats: ChordBeat[];
  prevBarLastChord: string | null;
  beatsPerBar: number;
  isCurrentBar: boolean;
  isPastBar: boolean;
  activeBeatIndexInBar: number;
  rhythmFillMode: boolean;
  sectionTag?: SongSection | null;
  displayShift: number;
  preferFlats: boolean;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  barRef?: React.Ref<HTMLDivElement>;
  onBeatClick: (beat: ChordBeat) => void;
}

function getChordQualityColor(chord: string, isChordChange: boolean, isActive: boolean): string {
  if (!isChordChange) {
    return isActive ? "text-xs font-bold text-[#ffd43b]" : "text-[11px] font-medium text-zinc-500";
  }
  if (isActive) return "text-base font-black text-white";
  if (chord === "—" || chord === "N") return "text-sm font-bold text-zinc-500";
  if (/^[A-G][#b]?m(?!aj)/.test(chord)) return "text-sm font-bold text-[#93ddff]"; // Minor -> Ryo Blue tint
  if (/7/.test(chord)) return "text-sm font-bold text-[#ffe066]"; // 7th -> Nijika Yellow tint
  return "text-sm font-bold text-zinc-50"; // Major -> crisp white
}

const SECTION_BADGE_CLASS: Record<SongSection["kind"], string> = {
  intro: "bg-purple-500/20 text-purple-300 border-purple-400/35",
  verse: "bg-[#38bdf8]/15 text-[#7dd3fc] border-[#38bdf8]/35",
  "pre-chorus": "bg-[#ffd43b]/15 text-[#ffe066] border-[#ffd43b]/35",
  chorus: "bg-[#ff4fa3]/20 text-[#ff8ac2] border-[#ff4fa3]/45",
  interlude: "bg-teal-500/15 text-teal-300 border-teal-400/35",
  solo: "bg-orange-500/20 text-orange-300 border-orange-400/45",
  bridge: "bg-[#ff4d5a]/20 text-[#ff8a93] border-[#ff4d5a]/40",
  outro: "bg-white/10 text-zinc-300 border-white/20",
};

const BarCard = React.memo(function BarCard({
  barNumber,
  barBeats,
  prevBarLastChord,
  beatsPerBar,
  isCurrentBar,
  isPastBar,
  activeBeatIndexInBar,
  rhythmFillMode,
  sectionTag = null,
  displayShift,
  preferFlats,
  loopStart,
  loopEnd,
  loopEnabled,
  barRef,
  onBeatClick,
}: BarCardProps) {
  // Detect whether this bar is originally piano/synth/band without guitar
  const pianoCount = barBeats.filter((b) => b.fillRole === "piano").length;
  const bandCount = barBeats.filter((b) => b.fillRole === "band").length;
  const isReplacementBar =
    pianoCount + bandCount >= Math.ceil(barBeats.length / 2);
  const isPianoBar = pianoCount > 0 && pianoCount >= bandCount;
  const isDimmedNonGuitar = !rhythmFillMode && isReplacementBar && !isCurrentBar;

  return (
    <div
      ref={barRef}
      style={{
        contentVisibility: isCurrentBar ? "visible" : "auto",
        containIntrinsicSize: "96px",
      }}
      className={`rounded-xl border p-2 transition-colors ${
        isCurrentBar
          ? "border-[#ff4fa3]/70 bg-gradient-to-b from-[#20142a] to-[#131221] shadow-[0_0_20px_rgba(255,79,163,0.16)]"
          : isDimmedNonGuitar
          ? "border-dashed border-white/10 bg-[#0d0d16]/70 opacity-50 hover:opacity-100"
          : isPastBar
          ? "border-white/5 bg-[#0c0c14]/60 opacity-45 hover:opacity-100"
          : "border-white/10 bg-[#10101b] hover:border-white/20"
      }`}
    >
      <div className="mb-1.5 flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5">
          <span
            className={`font-mono text-[10px] font-bold ${
              isCurrentBar ? "text-[#ffd43b]" : "text-zinc-500"
            }`}
          >
            BAR {barNumber}
          </span>
          {sectionTag && (
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-extrabold uppercase tracking-wider ${
                SECTION_BADGE_CLASS[sectionTag.kind] ?? SECTION_BADGE_CLASS.verse
              }`}
            >
              {sectionTag.label}
            </span>
          )}
          {isReplacementBar && (
            <span
              className={`rounded px-1 py-0.5 font-mono text-[9px] font-bold ${
                rhythmFillMode
                  ? "border border-[#38bdf8]/35 bg-[#38bdf8]/15 text-[#7dd3fc]"
                  : "border border-white/10 bg-white/5 text-zinc-400"
              }`}
              title={
                rhythmFillMode
                  ? "Aslinya tanpa gitar — gitarmu menggantikan piano/instrumen di bar ini!"
                  : "Bagian non-gitar di lagu asli"
              }
            >
              {rhythmFillMode ? (isPianoBar ? "🎹→🎸" : "♪→🎸") : "Non-Gitar"}
            </span>
          )}
          {isCurrentBar && (
            <span className="flex items-center gap-0.5">
              {Array.from({ length: beatsPerBar }).map((_, pip) => (
                <span
                  key={pip}
                  className={`h-1.5 w-1.5 rounded-full ${
                    pip === activeBeatIndexInBar
                      ? "bg-[#ff4fa3] shadow-[0_0_6px_rgba(255,79,163,0.9)]"
                      : "bg-white/15"
                  }`}
                />
              ))}
            </span>
          )}
        </div>
        <span className="font-mono text-[10px] text-zinc-600">
          {barBeats[0]?.start.toFixed(1)}s
        </span>
      </div>

      <div
        className="grid gap-1.5"
        style={{
          gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))`,
        }}
      >
        {barBeats.map((beat, localIdx) => {
          const isActive = localIdx === activeBeatIndexInBar;
          const prevChord =
            localIdx > 0 ? barBeats[localIdx - 1].chord : prevBarLastChord;
          const isChordChange =
            prevChord === null ||
            prevChord !== beat.chord ||
            beat.beatInBar === 1;

          const displayChord =
            beat.chord === "N"
              ? "—"
              : transposeChord(beat.chord, displayShift, preferFlats);

          const inLoop =
            loopEnabled &&
            loopStart !== null &&
            loopEnd !== null &&
            beat.start >= loopStart - 0.05 &&
            beat.start < loopEnd;

          return (
            <button
              key={beat.index}
              onClick={() => onBeatClick(beat)}
              className={`group relative flex h-14 flex-col items-center justify-center overflow-hidden rounded-lg border text-center transition-colors ${
                isActive
                  ? "border-[#ff4fa3] bg-[#ff4fa3]/30 text-white shadow-[0_0_14px_rgba(255,79,163,0.45)]"
                  : inLoop
                  ? "border-[#38bdf8]/50 bg-[#38bdf8]/15 text-zinc-100 hover:border-[#38bdf8]"
                  : "border-white/[0.07] bg-[#161626] text-zinc-300 hover:border-[#ff4fa3]/40 hover:bg-[#1d1c32]"
              }`}
            >
              <span
                className={`relative z-10 font-mono leading-none ${getChordQualityColor(
                  displayChord,
                  isChordChange,
                  isActive
                )}`}
              >
                {isChordChange ? displayChord : "•"}
              </span>

              <span
                className={`relative z-10 mt-1 font-mono text-[9px] font-bold ${
                  beat.beatInBar === 1
                    ? isActive
                      ? "text-[#ffd43b]"
                      : "text-[#ffd43b]/70"
                    : "text-zinc-500"
                }`}
              >
                {beat.beatInBar}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
});

const ChordTimeline = React.memo(function ChordTimeline({
  beats,
  beatsPerBar,
  getCurrentTime,
  activeBeatIndex,
  isPlaying,
  displayShift,
  preferFlats,
  simplifyChords,
  gridMultiplier,
  detectedBpm,
  customBpm,
  barShift,
  rhythmFillMode,
  isReanalyzingRhythm = false,
  internetMatch = null,
  currentCapo = 0,
  easyChordMode = false,
  isOptimizingInternet = false,
  sections,
  loopStart,
  loopEnd,
  loopEnabled,
  viewMode,
  songTitle = "",
  songArtist = "",
  songDuration = 0,
  melodyTab = null,
  isLoadingMelodyTab = false,
  guitarTab = null,
  isLoadingTab = false,
  gpTab = null,
  isLoadingGpTab = false,
  onChangeViewMode,
  onRequestMelodyTab,
  onReanalyzeMelodyTab,
  onRequestInternetTab,
  onSearchInternetTab,
  onUploadGpTab,
  onDeleteGpTab,
  onPreviewChord,
  onPreviewTabNotes,
  onLoopRange,
  onToggleSimplify,
  onToggleRhythmFill,
  onReanalyzeRhythm,
  onOptimizeInternet,
  onToggleEasyChord,
  onApplyCapo,
  onChangeGridMultiplier,
  onSetCustomBpm,
  onChangeBarShift,
  onResetBeatGrid,
  onSeek,
  onEditBeats,
}: ChordTimelineProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [editMode, setEditMode] = useState(false);
  const [showBeatTools, setShowBeatTools] = useState(false);
  const [tapCount, setTapCount] = useState(0);
  const tapTimesRef = useRef<{ wallMs: number; songSec: number }[]>([]);
  const [editingBeat, setEditingBeat] = useState<ChordBeat | null>(null);

  const activeBpmValue = Math.round((customBpm ?? detectedBpm) * 10) / 10;

  const handleTapTempo = () => {
    const nowWall = performance.now();
    const list = tapTimesRef.current;
    // Reset sequence if pause > 2.2s between taps
    if (list.length > 0 && nowWall - list[list.length - 1].wallMs > 2200) {
      tapTimesRef.current = [];
    }
    tapTimesRef.current.push({ wallMs: nowWall, songSec: getCurrentTime() });
    if (tapTimesRef.current.length > 8) {
      tapTimesRef.current.shift();
    }
    setTapCount(tapTimesRef.current.length);

    if (tapTimesRef.current.length >= 3) {
      const taps = tapTimesRef.current;
      const intervals: number[] = [];
      for (let i = 1; i < taps.length; i++) {
        const dt = (taps[i].wallMs - taps[i - 1].wallMs) / 1000;
        if (dt >= 0.22 && dt <= 1.5) intervals.push(dt);
      }
      if (intervals.length >= 2) {
        const avgDt = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        const tappedBpm = Math.round((60 / avgDt) * 2) / 2; // round to nearest 0.5 BPM
        const anchorSongSec = taps[0].songSec;
        onSetCustomBpm(Math.max(50, Math.min(240, tappedBpm)), anchorSongSec);
      }
    }
  };
  const [customChordInput, setCustomChordInput] = useState("");
  const [applyToBar, setApplyToBar] = useState(true);
  const [saving, setSaving] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeBarRef = useRef<HTMLDivElement | null>(null);

  // Group beats into bars
  const bars = useMemo(() => {
    const grouped: { barNumber: number; beats: ChordBeat[] }[] = [];
    for (let i = 0; i < beats.length; i += beatsPerBar) {
      const slice = beats.slice(i, i + beatsPerBar);
      if (slice.length > 0) {
        grouped.push({ barNumber: slice[0].bar, beats: slice });
      }
    }
    return grouped;
  }, [beats, beatsPerBar]);

  const activeBarNumber =
    activeBeatIndex >= 0 && activeBeatIndex < beats.length
      ? beats[activeBeatIndex].bar
      : 1;

  const sectionStartMap = useMemo(() => {
    const map = new Map<number, SongSection>();
    if (sections) {
      for (const sec of sections) {
        map.set(sec.startBar, sec);
      }
    }
    return map;
  }, [sections]);

  // Smooth auto-scroll: pin active chord row right at the top so upcoming chords are clearly visible below
  useEffect(() => {
    if (!autoScroll || !activeBarRef.current || !containerRef.current) {
      return;
    }
    const container = containerRef.current;
    const el = activeBarRef.current;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const elTopInsideScroll =
      elRect.top - containerRect.top + container.scrollTop;
    const targetScroll = Math.max(0, elTopInsideScroll - 16);

    container.scrollTo({
      top: targetScroll,
      behavior: "smooth",
    });
  }, [activeBarNumber, autoScroll, isPlaying]);

  const editModeRef = useRef(editMode);
  editModeRef.current = editMode;

  const handleBeatClick = React.useCallback(
    (beat: ChordBeat) => {
      if (editModeRef.current) {
        setEditingBeat(beat);
        setCustomChordInput(beat.chord);
        setApplyToBar(beat.beatInBar === 1);
      } else {
        onSeek(beat.start);
      }
    },
    [onSeek]
  );

  const handleSaveEdit = async (newChordRaw: string) => {
    if (!editingBeat) return;
    const chordVal = newChordRaw.trim() || "N";
    setSaving(true);
    try {
      const updates: { index: number; chord: string }[] = [];
      if (applyToBar) {
        for (const b of beats) {
          if (b.bar === editingBeat.bar) {
            updates.push({ index: b.index, chord: chordVal });
          }
        }
      } else {
        updates.push({ index: editingBeat.index, chord: chordVal });
      }
      await onEditBeats(updates);
      setEditingBeat(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="starry-card flex h-full flex-col rounded-2xl">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Chord Timeline vs Guitar Tab View Toggle */}
          <div className="flex items-center gap-0.5 rounded-xl border border-white/15 bg-[#090912] p-0.5">
            <button
              type="button"
              onClick={() => onChangeViewMode("chords")}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-extrabold transition ${
                viewMode === "chords"
                  ? "bg-[#ff4fa3] text-white shadow-[0_0_14px_rgba(255,79,163,0.45)]"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Guitar className="h-3.5 w-3.5" />
              Timeline Chord
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode("tab")}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-extrabold transition ${
                viewMode === "tab"
                  ? "bg-[#38bdf8] text-zinc-950 shadow-[0_0_14px_rgba(56,189,248,0.45)]"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <FileMusic className="h-3.5 w-3.5" />
              Guitar Tab
            </button>
          </div>

          <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 font-mono text-[11px] text-zinc-400">
            {bars.length} bar · {beats.length} beat
          </span>

          {viewMode === "chords" && (
            <button
              onClick={onToggleRhythmFill}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                rhythmFillMode
                  ? "border-[#38bdf8]/60 bg-[#38bdf8]/15 text-[#93ddff] shadow-[0_0_12px_rgba(56,189,248,0.22)]"
                  : "border-white/10 bg-white/5 text-zinc-400 hover:border-white/25 hover:text-zinc-200"
              }`}
              title={
                rhythmFillMode
                  ? "Mode Gantiin Instrumen Aktif: gitarmu tetap mendapat chord & ritme saat bagian piano/synth tanpa gitar"
                  : "Mode Gitar Asli: bagian piano/non-gitar ditandai terpisah"
              }
            >
              <Guitar className="h-3.5 w-3.5" />
              <span>{rhythmFillMode ? "Gantiin Instrumen" : "Gitar Asli"}</span>
            </button>
          )}

          {viewMode === "chords" && onToggleEasyChord && (
            <button
              onClick={onToggleEasyChord}
              disabled={isOptimizingInternet}
              aria-pressed={easyChordMode}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-50 ${
                easyChordMode
                  ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.2)]"
                  : "border-white/10 bg-white/5 text-zinc-300 hover:border-white/25 hover:text-white"
              }`}
              title={
                easyChordMode
                  ? "Mode Chord Mudah AKTIF (Capo otomatis less-barre, chord 7/sus disederhanakan, posisi jari mudah). Klik untuk mematikan."
                  : "Aktifkan Mode Chord Mudah (Capo otomatis less-barre, sederhanakan chord 7/sus, & posisi jari mudah)"
              }
            >
              {isOptimizingInternet ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Globe className="h-3.5 w-3.5" />
              )}
              <span>Chord Mudah</span>
              <span
                className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                  easyChordMode ? "bg-emerald-400" : "bg-zinc-600"
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-white shadow transition-transform ${
                    easyChordMode ? "translate-x-3" : "translate-x-0"
                  }`}
                />
              </span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Beat Grid Tempo Multiplier (Half-time / Normal / Double-time) */}
          {viewMode === "chords" && (
            <>
              <div
                className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#0b0b13] p-0.5"
                title="Ubah kerapatan ketukan BPM (½x half-time / 1x asli / 2x double-time)"
              >
                <span className="px-1.5 text-[10px] font-bold text-zinc-500">
                  BPM
                </span>
                {([0.5, 1, 2] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => onChangeGridMultiplier(m)}
                    className={`rounded-md px-1.5 py-1 font-mono text-[11px] font-extrabold transition ${
                      gridMultiplier === m
                        ? "bg-[#ffd43b] text-zinc-950"
                        : "text-zinc-400 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {m === 0.5 ? "½x" : `${m}x`}
                  </button>
                ))}
              </div>

              <button
                onClick={() => setShowBeatTools((v) => !v)}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  showBeatTools || customBpm !== null || barShift !== 0
                    ? "border-[#ffd43b]/60 bg-[#ffd43b]/15 text-[#ffe066]"
                    : "border-white/10 bg-white/5 text-zinc-300 hover:border-white/25 hover:text-white"
                }`}
                title="Tap Tempo, atur BPM manual, atau geser awal bar"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Atur BPM
              </button>

              <button
                onClick={onToggleSimplify}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  simplifyChords
                    ? "border-[#38bdf8]/60 bg-[#38bdf8]/20 text-[#7dd3fc] shadow-[0_0_12px_rgba(56,189,248,0.2)]"
                    : "border-white/10 bg-white/5 text-zinc-300 hover:border-white/25 hover:text-white"
                }`}
                title="Sederhanakan menjadi 1 chord dasar per bar agar lebih mudah dimainkan"
              >
                <Wand2 className="h-3.5 w-3.5" />
                {simplifyChords ? "Simpel (1 Bar) Aktif" : "Simpel (1 Bar)"}
              </button>
            </>
          )}

          <button
            onClick={() => setAutoScroll((v) => !v)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              autoScroll
                ? "border-[#ff4fa3]/50 bg-[#ff4fa3]/15 text-[#ff86c1]"
                : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
            }`}
            title="Otomatis gulir mengikuti posisi lagu"
          >
            {autoScroll ? (
              <Lock className="h-3.5 w-3.5" />
            ) : (
              <Unlock className="h-3.5 w-3.5" />
            )}
            Auto-Scroll
          </button>

          {viewMode === "chords" && (
            <button
              onClick={() => {
                setEditMode((v) => !v);
                setEditingBeat(null);
              }}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                editMode
                  ? "border-[#ff4d5a]/60 bg-[#ff4d5a]/20 text-[#ff8a93]"
                  : "border-white/10 bg-white/5 text-zinc-400 hover:text-zinc-200"
              }`}
              title="Aktifkan untuk mengoreksi chord secara manual"
            >
              <Edit3 className="h-3.5 w-3.5" />
              {editMode ? "Mode Edit" : "Edit"}
            </button>
          )}
        </div>
      </div>

      {/* Internet Match / Less-Barre Status Strip */}
      {(easyChordMode ||
        (internetMatch &&
          ((internetMatch.found && internetMatch.verified) ||
            (internetMatch.recommendedCapo > 0 &&
              internetMatch.rawBarrePct > internetMatch.easyBarrePct)))) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0d121c] px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2 text-zinc-300">
            {easyChordMode && (
              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 font-bold text-emerald-300">
                Chord Mudah ON
              </span>
            )}
            {internetMatch && internetMatch.found && internetMatch.verified ? (
              <>
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                  <Globe className="h-3 w-3" />
                  Cocok dgn {internetMatch.source}
                </span>
                {internetMatch.url ? (
                  <a
                    href={internetMatch.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-zinc-400 underline-offset-2 hover:text-white hover:underline"
                  >
                    <span>{internetMatch.matchedTitle}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  <span className="text-zinc-400">
                    {internetMatch.matchedTitle}
                  </span>
                )}
              </>
            ) : internetMatch &&
              internetMatch.recommendedCapo > 0 &&
              internetMatch.rawBarrePct > internetMatch.easyBarrePct ? (
              <span className="inline-flex items-center gap-1 rounded bg-[#ffd43b]/15 px-1.5 py-0.5 font-semibold text-[#ffe066]">
                Optimasi Less-Barre
              </span>
            ) : (
              <span className="text-zinc-400">
                Capo otomatis less-barre, chord 7/sus disederhanakan, &amp; posisi jari mudah
              </span>
            )}
            {internetMatch && (
              <span className="font-mono text-zinc-400">
                Barre: <strong className="text-zinc-200">{internetMatch.rawBarrePct}%</strong>{" "}
                → <strong className="text-emerald-300">{internetMatch.easyBarrePct}%</strong>
              </span>
            )}
          </div>

          {((onApplyCapo && internetMatch && internetMatch.recommendedCapo > 0) ||
            onOptimizeInternet) && (
            <div className="flex items-center gap-1.5">
              {onApplyCapo && internetMatch && internetMatch.recommendedCapo > 0 && (
                <>
                  {currentCapo === internetMatch.recommendedCapo ? (
                    <>
                      <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono font-bold text-emerald-300">
                        Capo {internetMatch.recommendedCapo} Aktif
                      </span>
                      <button
                        onClick={() => onApplyCapo(0)}
                        className="rounded border border-white/15 bg-white/5 px-2 py-0.5 font-mono text-[10px] text-zinc-300 hover:bg-white/15"
                      >
                        Capo 0
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => onApplyCapo(internetMatch.recommendedCapo)}
                      className="rounded border border-[#ffd43b]/50 bg-[#ffd43b]/15 px-2 py-0.5 font-mono font-bold text-[#ffd43b] hover:bg-[#ffd43b]/25"
                    >
                      Pakai Capo {internetMatch.recommendedCapo}
                    </button>
                  )}
                </>
              )}
              {onOptimizeInternet && (
                <button
                  onClick={onOptimizeInternet}
                  disabled={isOptimizingInternet}
                  title="Cek ulang referensi chord gitar di internet"
                  className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-300 transition hover:bg-white/15 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-2.5 w-2.5 ${isOptimizingInternet ? "animate-spin" : ""}`} />
                  <span>Cek Internet</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {viewMode === "chords" && showBeatTools && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/10 bg-[#0d0d17] px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Tap Tempo */}
            <button
              onClick={handleTapTempo}
              className="flex items-center gap-1.5 rounded-lg bg-[#ffd43b] px-3 py-1.5 font-extrabold text-zinc-950 shadow-[0_0_14px_rgba(255,212,59,0.3)] transition active:scale-95 hover:bg-[#ffe066]"
              title="Klik 3–4 kali mengikuti ketukan lagu saat diputar untuk mengunci BPM & fase ketukan!"
            >
              <Hand className="h-3.5 w-3.5" />
              Tap Tempo {tapCount >= 1 ? `(${tapCount})` : ""}
            </button>

            {/* Manual BPM adjustment */}
            <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#141423] px-2 py-1">
              <span className="text-[11px] text-zinc-400">BPM:</span>
              <button
                onClick={() => onSetCustomBpm(Math.max(50, Math.round(activeBpmValue) - 1))}
                className="flex h-6 w-6 items-center justify-center rounded bg-white/10 font-mono text-zinc-200 hover:bg-white/20"
              >
                −
              </button>
              <span className="min-w-[46px] text-center font-mono font-bold text-[#ffd43b]">
                {activeBpmValue}
              </span>
              <button
                onClick={() => onSetCustomBpm(Math.min(240, Math.round(activeBpmValue) + 1))}
                className="flex h-6 w-6 items-center justify-center rounded bg-white/10 font-mono text-zinc-200 hover:bg-white/20"
              >
                +
              </button>
            </div>

            {/* Bar Downbeat Shift */}
            <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#141423] px-2 py-1">
              <span className="text-[11px] text-zinc-400">Awal Bar:</span>
              <button
                onClick={() => onChangeBarShift(-1)}
                className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-zinc-200 hover:bg-white/20"
                title="Geser Ketukan 1 mundur 1 ketukan"
              >
                −1
              </button>
              <span className="min-w-[24px] text-center font-mono text-[11px] text-[#38bdf8]">
                {barShift === 0 ? "0" : `+${barShift}`}
              </span>
              <button
                onClick={() => onChangeBarShift(1)}
                className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-zinc-200 hover:bg-white/20"
                title="Geser Ketukan 1 maju 1 ketukan"
              >
                +1
              </button>
            </div>

            {onReanalyzeRhythm && (
              <button
                onClick={onReanalyzeRhythm}
                disabled={isReanalyzingRhythm}
                className="flex items-center gap-1.5 rounded-lg border border-[#38bdf8]/40 bg-[#38bdf8]/10 px-2.5 py-1 text-[11px] font-semibold text-[#7dd3fc] transition hover:bg-[#38bdf8]/20 disabled:opacity-50"
                title="Pindai ulang chord & groove penuh untuk mengisi bagian piano/synth yang kosong"
              >
                {isReanalyzingRhythm ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                <span>Scan Chord Penuh</span>
              </button>
            )}
          </div>

          {(customBpm !== null || barShift !== 0 || gridMultiplier !== 1) && (
            <button
              onClick={() => {
                tapTimesRef.current = [];
                setTapCount(0);
                onResetBeatGrid();
              }}
              className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/15 hover:text-white"
            >
              <RotateCcw className="h-3 w-3" />
              Reset Otomatis
            </button>
          )}
        </div>
      )}

      {viewMode === "chords" && editMode && (
        <div className="border-b border-[#ff4d5a]/25 bg-[#ff4d5a]/10 px-4 py-2 text-xs text-[#ff9aa2]">
          Klik kotak ketukan mana saja di bawah untuk mengganti chord aslinya. Perubahan otomatis tersimpan.
        </div>
      )}

      {viewMode === "tab" ? (
        <GuitarTabView
          bars={bars}
          beatsPerBar={beatsPerBar}
          bpm={customBpm ?? detectedBpm}
          capo={currentCapo}
          songTitle={songTitle}
          songArtist={songArtist}
          songDuration={songDuration}
          getCurrentTime={getCurrentTime}
          isPlaying={isPlaying}
          autoScroll={autoScroll}
          displayShift={displayShift}
          preferFlats={preferFlats}
          easyChordMode={easyChordMode}
          sectionStartMap={sectionStartMap}
          loopStart={loopStart}
          loopEnd={loopEnd}
          loopEnabled={loopEnabled}
          melodyTab={melodyTab}
          isLoadingMelodyTab={isLoadingMelodyTab}
          guitarTab={guitarTab}
          isLoadingTab={isLoadingTab}
          gpTab={gpTab}
          isLoadingGpTab={isLoadingGpTab}
          onSeek={onSeek}
          onPreviewTabNotes={onPreviewTabNotes}
          onLoopMeasure={onLoopRange}
          onRequestMelodyTab={onRequestMelodyTab}
          onReanalyzeMelodyTab={onReanalyzeMelodyTab}
          onRequestInternetTab={onRequestInternetTab}
          onSearchInternetTab={onSearchInternetTab}
          onUploadGpTab={onUploadGpTab}
          onDeleteGpTab={onDeleteGpTab}
        />
      ) : (
        /* Chordify-style Grid */
        <div
          ref={containerRef}
          className="relative flex-1 overflow-y-auto p-4 pb-64"
          style={{ maxHeight: "62vh", minHeight: "380px" }}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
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

              return (
                <BarCard
                  key={bar.barNumber}
                  barNumber={bar.barNumber}
                  barBeats={bar.beats}
                  prevBarLastChord={prevBarLastChord}
                  beatsPerBar={beatsPerBar}
                  isCurrentBar={isCurrentBar}
                  isPastBar={isPastBar}
                  activeBeatIndexInBar={localActiveIdx}
                  rhythmFillMode={rhythmFillMode}
                  sectionTag={sectionStartMap.get(bar.barNumber) ?? null}
                  displayShift={displayShift}
                  preferFlats={preferFlats}
                  loopStart={loopStart}
                  loopEnd={loopEnd}
                  loopEnabled={loopEnabled}
                  barRef={isCurrentBar ? activeBarRef : undefined}
                  onBeatClick={handleBeatClick}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* Inline Chord Editor Modal (STARRY Theme) */}
      {editingBeat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-white/15 bg-[#12121f] shadow-2xl">
            <div className="kessoku-stripe h-[3px] w-full" />
            <div className="p-5">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-white">
                  Edit Chord — Bar {editingBeat.bar}, Ketukan {editingBeat.beatInBar}
                </h3>
                <button
                  onClick={() => setEditingBeat(null)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="mt-1 text-xs text-zinc-400">
                Masukkan nama chord asli lagu (sebelum Capo/Transpose), misal{" "}
                <code className="text-[#ff86c1]">G</code>,{" "}
                <code className="text-[#93ddff]">F#m</code>,{" "}
                <code className="text-[#ffe066]">Bb</code>, atau{" "}
                <code className="text-zinc-300">N</code> (kosong).
              </p>

              <div className="mt-4 flex gap-2">
                <input
                  type="text"
                  value={customChordInput}
                  onChange={(e) => setCustomChordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveEdit(customChordInput);
                  }}
                  placeholder="Contoh: Em, G, Cmaj7, D7..."
                  className="flex-1 rounded-xl border border-white/15 bg-[#09090f] px-3 py-2 font-mono text-sm text-white outline-none focus:border-[#ff4fa3]"
                  autoFocus
                />
                <button
                  disabled={saving}
                  onClick={() => handleSaveEdit(customChordInput)}
                  className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#ff4fa3] to-[#ff4d5a] px-4 py-2 text-sm font-bold text-white hover:brightness-110 disabled:opacity-50"
                >
                  <Check className="h-4 w-4" />
                  Simpan
                </button>
              </div>

              <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={applyToBar}
                  onChange={(e) => setApplyToBar(e.target.checked)}
                  className="h-4 w-4 rounded border-white/20 accent-[#ff4fa3]"
                />
                Terapkan ke seluruh Bar {editingBeat.bar} ({beatsPerBar} ketukan)
              </label>

              <div className="mt-4">
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                  Pilih Cepat
                </p>
                <div className="grid max-h-44 grid-cols-6 gap-1.5 overflow-y-auto pr-1">
                  {COMMON_CHORD_OPTIONS.map((ch) => (
                    <button
                      key={ch}
                      onClick={() => handleSaveEdit(ch)}
                      disabled={saving}
                      className={`rounded-lg border px-2 py-1.5 font-mono text-xs font-bold transition ${
                        ch === editingBeat.chord
                          ? "border-[#ff4fa3] bg-[#ff4fa3]/20 text-[#ff86c1]"
                          : "border-white/10 bg-[#0c0c14] text-zinc-300 hover:border-[#ff4fa3]/40 hover:bg-[#19182b]"
                      }`}
                    >
                      {ch}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export default ChordTimeline;
