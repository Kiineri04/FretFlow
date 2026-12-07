"use client";

import React from "react";
import { ArrowDown, ArrowUp, AudioWaveform, Sparkles, Volume2, X } from "lucide-react";
import { ChordBeat } from "@/lib/api";

export type StrumStep = "D" | "U" | "X" | "-";

export interface StrumPatternPreset {
  id: string;
  name: string;
  vibe: string;
  bpmRange: string;
  steps: [
    StrumStep,
    StrumStep,
    StrumStep,
    StrumStep,
    StrumStep,
    StrumStep,
    StrumStep,
    StrumStep,
  ];
}

export const STRUM_PATTERNS: StrumPatternPreset[] = [
  {
    id: "island",
    name: "Island / Pop",
    vibe: "Universal Pop & Akustik",
    bpmRange: "80–125 BPM",
    steps: ["D", "-", "D", "U", "-", "U", "D", "U"],
  },
  {
    id: "jrock",
    name: "J-Rock Drive",
    vibe: "Anisong & Kessoku Groove",
    bpmRange: "130+ BPM",
    steps: ["D", "D", "U", "-", "U", "D", "D", "U"],
  },
  {
    id: "rock-chuck",
    name: "Rock Chuck",
    vibe: "Aksen Mute Tajam",
    bpmRange: "100–145 BPM",
    steps: ["D", "-", "X", "U", "-", "U", "X", "U"],
  },
  {
    id: "ballad",
    name: "Ballad Gentle",
    vibe: "Lagu Pelan & Emosional",
    bpmRange: "< 85 BPM",
    steps: ["D", "-", "-", "-", "D", "U", "D", "-"],
  },
  {
    id: "alternate",
    name: "8th Alternate",
    vibe: "Kocokan Konstan Rapat",
    bpmRange: "All Tempo",
    steps: ["D", "U", "D", "U", "D", "U", "D", "U"],
  },
  {
    id: "basic",
    name: "4-Beat Basic",
    vibe: "Pemula / Downstroke",
    bpmRange: "All Tempo",
    steps: ["D", "-", "D", "-", "D", "-", "D", "U"],
  },
];

export function recommendStrumPatternId(bpm: number): string {
  if (!bpm || bpm <= 0) return "island";
  if (bpm < 85) return "ballad";
  if (bpm >= 132) return "jrock";
  return "island";
}

function normalizeStrumStep(raw: string | undefined): StrumStep {
  if (raw === "D" || raw === "U" || raw === "X") return raw;
  return "-";
}

/**
 * Resolve 8th-note strumming steps (6 slots for 3/4, 8 slots for 4/4) for a single bar.
 * When patternId === "auto", reads per-beat audio-detected subSteps (falling back cleanly
 * to the tempo-recommended preset if a beat lacks groove data).
 */
export function getStepsForBar(
  barBeats: ChordBeat[],
  patternId: string,
  beatsPerBar: number,
  fallbackBpm = 120
): StrumStep[] {
  const slotCount = beatsPerBar === 3 ? 6 : 8;
  const fallbackId = recommendStrumPatternId(fallbackBpm);
  const preset =
    STRUM_PATTERNS.find((p) => p.id === (patternId === "auto" ? fallbackId : patternId)) ??
    STRUM_PATTERNS[0];

  if (patternId !== "auto") {
    return preset.steps.slice(0, slotCount);
  }

  const out: StrumStep[] = [];
  const count = Math.min(beatsPerBar, barBeats.length);
  for (let i = 0; i < count; i++) {
    const b = barBeats[i];
    if (Array.isArray(b.subSteps) && b.subSteps.length === 2) {
      out.push(normalizeStrumStep(b.subSteps[0]));
      out.push(normalizeStrumStep(b.subSteps[1]));
    } else {
      out.push(preset.steps[(i * 2) % preset.steps.length]);
      out.push(preset.steps[(i * 2 + 1) % preset.steps.length]);
    }
  }
  while (out.length < slotCount) {
    out.push("-");
  }
  return out.slice(0, slotCount);
}

const SUB_BEAT_LABELS = ["1", "&", "2", "&", "3", "&", "4", "&"];

interface StrummingPatternBarProps {
  patternId: string;
  onSelectPattern: (id: string) => void;
  activeSubBeat: number; // 0..7 when playing, -1 when paused
  beatsPerBar: number;
  bpm: number;
  currentChord: string;
  hasAutoGroove?: boolean;
  currentBarSteps?: StrumStep[] | null;
  onPreviewPattern: (steps: StrumStep[]) => void;
}

const StrummingPatternBar = React.memo(function StrummingPatternBar({
  patternId,
  onSelectPattern,
  activeSubBeat,
  beatsPerBar,
  bpm,
  currentChord,
  hasAutoGroove = false,
  currentBarSteps = null,
  onPreviewPattern,
}: StrummingPatternBarProps) {
  const recommendedId = recommendStrumPatternId(bpm);
  const isAutoMode = patternId === "auto" && hasAutoGroove;
  const currentPreset =
    STRUM_PATTERNS.find((p) => p.id === (isAutoMode ? recommendedId : patternId)) ??
    STRUM_PATTERNS[0];

  // For non-4/4 meters (like 3/4 waltz = 6 slots), adapt gracefully
  const slotCount = beatsPerBar === 3 ? 6 : 8;
  const visibleSteps =
    isAutoMode && currentBarSteps && currentBarSteps.length > 0
      ? currentBarSteps.slice(0, slotCount)
      : currentPreset.steps.slice(0, slotCount);
  const clampedActiveSub =
    activeSubBeat >= 0 ? activeSubBeat % slotCount : -1;

  return (
    <div className="starry-card rounded-2xl px-4 py-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        {/* Left: Pattern Header & Preset Pills */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 pr-1">
            <span className="h-2.5 w-2.5 rounded-full bg-[#ffd43b] shadow-[0_0_8px_rgba(255,212,59,0.9)]" />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-extrabold uppercase tracking-wider text-white">
                  Pola Strumming
                </span>
                <span className="rounded-md bg-[#ffd43b]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#ffd43b]">
                  {Math.round(bpm)} BPM
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">
                {isAutoMode
                  ? "Groove Asli Bar Aktif (Deteksi Audio)"
                  : currentPreset.vibe}{" "}
                · Ketukan{" "}
                <span className="font-mono font-semibold text-zinc-200">
                  {beatsPerBar === 3 ? "3/4" : "4/4"}
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {hasAutoGroove && (
              <button
                onClick={() => onSelectPattern("auto")}
                title="Pola genjrengan dinamis per bar hasil deteksi groove audio lagu"
                className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold transition-colors ${
                  isAutoMode
                    ? "border-[#38bdf8]/80 bg-[#38bdf8]/20 text-[#93ddff] shadow-[0_0_12px_rgba(56,189,248,0.28)]"
                    : "border-white/10 bg-[#141423] text-zinc-300 hover:border-[#38bdf8]/50 hover:text-white"
                }`}
              >
                <AudioWaveform className="h-3 w-3 text-[#38bdf8]" />
                <span>Auto Groove</span>
              </button>
            )}
            {STRUM_PATTERNS.map((preset) => {
              const isSelected = !isAutoMode && preset.id === currentPreset.id;
              const isRecommended = preset.id === recommendedId;
              return (
                <button
                  key={preset.id}
                  onClick={() => onSelectPattern(preset.id)}
                  title={`${preset.name} — ${preset.vibe} (${preset.bpmRange})`}
                  className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                    isSelected
                      ? "border-[#ff4fa3]/70 bg-[#ff4fa3]/20 text-white shadow-[0_0_12px_rgba(255,79,163,0.22)]"
                      : "border-white/10 bg-[#141423] text-zinc-400 hover:border-white/25 hover:text-zinc-200"
                  }`}
                >
                  {isRecommended && (
                    <Sparkles className="h-3 w-3 text-[#ffd43b]" />
                  )}
                  <span>{preset.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: 8-slot Visual Arrow Guide + Audio Preview Button */}
        <div className="flex flex-wrap items-center gap-2.5 sm:flex-nowrap">
          <div
            className="grid flex-1 gap-1.5 sm:flex-initial"
            style={{
              gridTemplateColumns: `repeat(${slotCount}, minmax(34px, 1fr))`,
            }}
          >
            {visibleSteps.map((step, idx) => {
              const isDownbeat = idx % 2 === 0;
              const isActive = idx === clampedActiveSub;
              const label = SUB_BEAT_LABELS[idx] ?? String(idx + 1);

              let stepStyle =
                "border-white/[0.07] bg-[#141423] text-zinc-600";
              if (step === "D") {
                stepStyle = isActive
                  ? "border-[#ff4fa3] bg-[#ff4fa3]/30 text-white shadow-[0_0_14px_rgba(255,79,163,0.5)]"
                  : isDownbeat
                  ? "border-[#ffd43b]/30 bg-[#ffd43b]/10 text-[#ffd43b]"
                  : "border-[#ff4fa3]/30 bg-[#ff4fa3]/10 text-[#ff8ac2]";
              } else if (step === "U") {
                stepStyle = isActive
                  ? "border-[#38bdf8] bg-[#38bdf8]/30 text-white shadow-[0_0_14px_rgba(56,189,248,0.5)]"
                  : "border-[#38bdf8]/30 bg-[#38bdf8]/10 text-[#7dd3fc]";
              } else if (step === "X") {
                stepStyle = isActive
                  ? "border-[#ff4d5a] bg-[#ff4d5a]/30 text-white shadow-[0_0_14px_rgba(255,77,90,0.5)]"
                  : "border-[#ff4d5a]/30 bg-[#ff4d5a]/10 text-[#ff8891]";
              } else if (isActive) {
                stepStyle =
                  "border-white/30 bg-white/10 text-zinc-300 shadow-[0_0_10px_rgba(255,255,255,0.18)]";
              }

              return (
                <div
                  key={idx}
                  className={`flex h-11 flex-col items-center justify-center rounded-lg border px-1.5 transition-colors ${stepStyle}`}
                >
                  <span className="flex h-5 items-center justify-center">
                    {step === "D" ? (
                      <ArrowDown className="h-4 w-4 stroke-[2.6]" />
                    ) : step === "U" ? (
                      <ArrowUp className="h-4 w-4 stroke-[2.6]" />
                    ) : step === "X" ? (
                      <X className="h-4 w-4 stroke-[2.6]" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-600/70" />
                    )}
                  </span>
                  <span
                    className={`font-mono text-[9px] font-bold leading-none ${
                      isActive
                        ? "text-white"
                        : isDownbeat
                        ? "text-zinc-300"
                        : "text-zinc-500"
                    }`}
                  >
                    {label}
                  </span>
                </div>
              );
            })}
          </div>

          <button
            onClick={() => onPreviewPattern(visibleSteps)}
            title={`Dengar contoh pola ${
              isAutoMode ? "Auto Groove" : currentPreset.name
            }${
              currentChord && currentChord !== "N"
                ? ` di chord ${currentChord}`
                : ""
            }`}
            className="flex shrink-0 items-center gap-1.5 rounded-xl border border-[#ffd43b]/40 bg-[#ffd43b]/15 px-3 py-2 text-xs font-bold text-[#ffd43b] transition hover:bg-[#ffd43b]/25 active:scale-95"
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>Dengar Pola</span>
          </button>
        </div>
      </div>
    </div>
  );
});

export default StrummingPatternBar;
