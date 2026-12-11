"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Guitar, Volume2 } from "lucide-react";
import { getGuitarVoicings, GuitarVoicing } from "@/lib/guitarChords";

interface FretboardSvgProps {
  voicing: GuitarVoicing;
  size?: "lg" | "sm";
}

const STRING_COLORS = [
  "#d49f6a", // Low E (warm wound bronze)
  "#c69c72", // A
  "#b89c80", // D
  "#a3a9b8", // G (bright steel)
  "#cbd5e1", // B
  "#e2e8f0", // High e
];

const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15, 17]);

function FretboardSvg({ voicing, size = "lg" }: FretboardSvgProps) {
  const isLarge = size === "lg";
  const width = isLarge ? 176 : 126;
  const height = isLarge ? 202 : 148;

  const padLeft = isLarge ? 30 : 22;
  const padRight = isLarge ? 16 : 12;
  const padTop = isLarge ? 30 : 24;
  const padBottom = isLarge ? 24 : 18;

  const numStrings = 6;
  const numFrets = 5;
  const gridW = width - padLeft - padRight;
  const gridH = height - padTop - padBottom;
  const stringGap = gridW / (numStrings - 1);
  const fretGap = gridH / numFrets;

  const stringLabels = ["E", "A", "D", "G", "B", "e"];
  const showNut = voicing.baseFret <= 1;
  const rootStringIdx = voicing.frets.findIndex((f) => f >= 0);
  const gradId = `rosewood-${size}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={`h-auto w-full select-none overflow-visible ${
        isLarge ? "max-w-[176px]" : "max-w-[126px]"
      }`}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#261822" />
          <stop offset="55%" stopColor="#1c121b" />
          <stop offset="100%" stopColor="#140d15" />
        </linearGradient>
      </defs>

      {/* Rich rosewood fretboard */}
      <rect
        x={padLeft - 5}
        y={padTop}
        width={gridW + 10}
        height={gridH}
        rx={4}
        fill={`url(#${gradId})`}
        stroke="rgba(255,255,255,0.08)"
        strokeWidth={1}
      />

      {/* Authentic pearl dot inlays (frets 3, 5, 7, 9, 12...) */}
      {Array.from({ length: numFrets }).map((_, fIdx) => {
        const absFret = voicing.baseFret + fIdx;
        if (!INLAY_FRETS.has(absFret)) return null;
        const cy = padTop + (fIdx + 0.5) * fretGap;
        const r = isLarge ? 4.2 : 3;
        if (absFret === 12) {
          return (
            <g key={`inlay-${absFret}`} opacity={0.25}>
              <circle cx={padLeft + gridW * 0.3} cy={cy} r={r} fill="#ede4f5" />
              <circle cx={padLeft + gridW * 0.7} cy={cy} r={r} fill="#ede4f5" />
            </g>
          );
        }
        return (
          <circle
            key={`inlay-${absFret}`}
            cx={padLeft + gridW * 0.5}
            cy={cy}
            r={r}
            fill="#ede4f5"
            opacity={0.22}
          />
        );
      })}

      {/* Ivory nut or starting fret indicator */}
      {showNut ? (
        <rect
          x={padLeft - 5}
          y={padTop - 4}
          width={gridW + 10}
          height={6}
          rx={2}
          fill="#f4efe6"
        />
      ) : (
        <text
          x={padLeft - 9}
          y={padTop + fretGap * 0.65}
          textAnchor="end"
          fill="#ffd43b"
          fontSize={isLarge ? 12 : 10}
          fontWeight={800}
          fontFamily="var(--font-mono), monospace"
        >
          {voicing.baseFret}fr
        </text>
      )}

      {/* Metallic brushed-silver fret wires */}
      {Array.from({ length: numFrets + 1 }).map((_, fIdx) => (
        <g key={`f-${fIdx}`}>
          <line
            x1={padLeft - 4}
            y1={padTop + fIdx * fretGap}
            x2={padLeft + gridW + 4}
            y2={padTop + fIdx * fretGap}
            stroke={fIdx === 0 && !showNut ? "#9ca3af" : "#5c5775"}
            strokeWidth={fIdx === 0 ? 2 : 1.5}
          />
          <line
            x1={padLeft - 4}
            y1={padTop + fIdx * fretGap + 1}
            x2={padLeft + gridW + 4}
            y2={padTop + fIdx * fretGap + 1}
            stroke="rgba(0,0,0,0.45)"
            strokeWidth={0.8}
          />
        </g>
      ))}

      {/* Realistic graduated bronze/steel strings */}
      {Array.from({ length: numStrings }).map((_, sIdx) => (
        <line
          key={`s-${sIdx}`}
          x1={padLeft + sIdx * stringGap}
          y1={padTop}
          x2={padLeft + sIdx * stringGap}
          y2={padTop + gridH}
          stroke={STRING_COLORS[sIdx]}
          strokeOpacity={0.85}
          strokeWidth={isLarge ? 2.2 - sIdx * 0.24 : 1.7 - sIdx * 0.18}
        />
      ))}

      {/* Nijika Yellow Barre indicator */}
      {voicing.barre && (() => {
        const relFret = voicing.barre.fret - voicing.baseFret + 1;
        if (relFret < 1 || relFret > numFrets) return null;
        const x1 = padLeft + voicing.barre.fromString * stringGap;
        const x2 = padLeft + voicing.barre.toString * stringGap;
        const cy = padTop + (relFret - 0.5) * fretGap;
        const h = isLarge ? 18 : 13;
        return (
          <g>
            <rect
              x={x1 - h / 2}
              y={cy - h / 2}
              width={x2 - x1 + h}
              height={h}
              rx={h / 2}
              fill="#ffd43b"
            />
            <rect
              x={x1 - h / 2 + 2}
              y={cy - h / 2 + 1.5}
              width={x2 - x1 + h - 4}
              height={3}
              rx={1.5}
              fill="rgba(255,255,255,0.45)"
            />
          </g>
        );
      })()}

      {/* Open / Muted markers & Finger dots */}
      {voicing.frets.map((fret, sIdx) => {
        const cx = padLeft + sIdx * stringGap;

        if (fret < 0) {
          return (
            <text
              key={`m-${sIdx}`}
              x={cx}
              y={padTop - 10}
              textAnchor="middle"
              fill="#71718a"
              fontSize={isLarge ? 12 : 10}
              fontWeight={700}
            >
              ×
            </text>
          );
        }

        if (fret === 0) {
          return (
            <circle
              key={`o-${sIdx}`}
              cx={cx}
              cy={padTop - 14}
              r={isLarge ? 4.5 : 3.5}
              fill="none"
              stroke={sIdx === rootStringIdx ? "#ff4fa3" : "#cbd5e1"}
              strokeWidth={2}
            />
          );
        }

        const relFret = fret - voicing.baseFret + 1;
        if (relFret < 1 || relFret > numFrets) return null;
        const cy = padTop + (relFret - 0.5) * fretGap;
        const finger = voicing.fingers[sIdx];
        const isRoot = sIdx === rootStringIdx;
        const isBarreDot =
          voicing.barre &&
          voicing.barre.fret === fret &&
          sIdx >= voicing.barre.fromString &&
          sIdx <= voicing.barre.toString;

        return (
          <g key={`d-${sIdx}`}>
            {isRoot && !isBarreDot && (
              <circle
                cx={cx}
                cy={cy}
                r={isLarge ? 12.5 : 9}
                fill="#ff4fa3"
                fillOpacity={0.22}
              />
            )}
            {!isBarreDot && (
              <circle
                cx={cx}
                cy={cy}
                r={isLarge ? 9.5 : 7}
                fill={isRoot ? "#ff4fa3" : "#38bdf8"}
                stroke="#09090f"
                strokeWidth={1.6}
              />
            )}
            {finger > 0 && (
              <text
                x={cx}
                y={cy + (isLarge ? 3.8 : 2.8)}
                textAnchor="middle"
                fill="#09090f"
                fontSize={isLarge ? 10 : 8}
                fontWeight={900}
              >
                {finger}
              </text>
            )}
          </g>
        );
      })}

      {/* String names at bottom */}
      {stringLabels.map((label, sIdx) => (
        <text
          key={`lbl-${sIdx}`}
          x={padLeft + sIdx * stringGap}
          y={height - 5}
          textAnchor="middle"
          fill="#807e9e"
          fontSize={isLarge ? 10 : 8.5}
          fontFamily="var(--font-mono), monospace"
        >
          {label}
        </text>
      ))}
    </svg>
  );
}

interface GuitarChordCardProps {
  currentChord: string;
  nextChord: string | null;
  capo: number;
  beatInBar: number;
  beatsPerBar: number;
  easyChordMode?: boolean;
  onStrumChord?: (frets: [number, number, number, number, number, number]) => void;
}

const MEMBER_BEAT_COLORS = [
  { bg: "bg-[#ffd43b]", shadow: "shadow-[0_0_12px_rgba(255,212,59,0.95)]" },
  { bg: "bg-[#ff4fa3]", shadow: "shadow-[0_0_12px_rgba(255,79,163,0.95)]" },
  { bg: "bg-[#38bdf8]", shadow: "shadow-[0_0_12px_rgba(56,189,248,0.95)]" },
  { bg: "bg-[#ff4d5a]", shadow: "shadow-[0_0_12px_rgba(255,77,90,0.95)]" },
];

const GuitarChordCard = React.memo(function GuitarChordCard({
  currentChord,
  nextChord,
  capo,
  beatInBar,
  beatsPerBar,
  easyChordMode = false,
  onStrumChord,
}: GuitarChordCardProps) {
  const [voicingIdx, setVoicingIdx] = useState(0);
  const voicings = useMemo(() => getGuitarVoicings(currentChord), [currentChord]);
  const nextVoicings = useMemo(
    () => (nextChord ? getGuitarVoicings(nextChord) : []),
    [nextChord]
  );

  const defaultIdx = useMemo(() => {
    if (!easyChordMode) return 0;
    const easyIdx = voicings.findIndex((v) => v.label?.toLowerCase() === "easy");
    return easyIdx >= 0 ? easyIdx : 0;
  }, [easyChordMode, voicings]);

  const nextDefaultIdx = useMemo(() => {
    if (!easyChordMode) return 0;
    const easyIdx = nextVoicings.findIndex((v) => v.label?.toLowerCase() === "easy");
    return easyIdx >= 0 ? easyIdx : 0;
  }, [easyChordMode, nextVoicings]);

  useEffect(() => {
    setVoicingIdx(defaultIdx);
  }, [currentChord, defaultIdx]);

  const activeVoicing = voicings[voicingIdx] ?? voicings[0] ?? null;
  const nextVoicing = nextVoicings[nextDefaultIdx] ?? nextVoicings[0] ?? null;

  return (
    <div className="starry-card flex flex-col gap-3 rounded-2xl p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#ff4fa3]/15 text-[#ff4fa3] ring-1 ring-[#ff4fa3]/30">
            <Guitar className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
              Fretboard Rosewood
            </h2>
            {capo > 0 && (
              <p className="text-[11px] font-semibold text-[#ffd43b]">
                Bentuk chord (Capo Fret {capo})
              </p>
            )}
          </div>
        </div>

        {/* 4-Member Kessoku Beat Pulse Dots */}
        <div className="flex items-center gap-1.5" title="Ketukan 1–4 (Kessoku Beat Pulse)">
          {Array.from({ length: beatsPerBar }).map((_, idx) => {
            const active = beatInBar === idx + 1;
            const col = MEMBER_BEAT_COLORS[idx % MEMBER_BEAT_COLORS.length];
            return (
              <span
                key={idx}
                className={`h-2.5 w-2.5 rounded-full transition-all duration-100 ${
                  active ? `scale-125 ${col.bg} ${col.shadow}` : "bg-zinc-700/80"
                }`}
              />
            );
          })}
        </div>
      </div>

      {/* Main Current + Next Chord Layout */}
      <div className="grid grid-cols-5 gap-2.5 sm:gap-3">
        {/* Current Chord (3 cols) */}
        <div className="col-span-3 flex flex-col items-center justify-between rounded-xl border border-[#ff4fa3]/40 bg-gradient-to-b from-[#ff4fa3]/12 via-[#151324] to-[#0d0d16] p-2.5 shadow-[inset_0_1px_0_rgba(255,79,163,0.2)] sm:p-3">
          <div className="flex w-full items-center justify-between gap-1">
            <span className="rounded-md bg-[#ff4fa3]/20 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-[#ff7bc0]">
              Sekarang
            </span>
            {voicings.length > 1 && (
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() =>
                    setVoicingIdx((i) => (i - 1 + voicings.length) % voicings.length)
                  }
                  className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                  title="Variasi posisi jari sebelumnya"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="font-mono text-[10px] text-zinc-300">
                  {activeVoicing?.label || `${voicingIdx + 1}/${voicings.length}`}
                </span>
                <button
                  onClick={() => setVoicingIdx((i) => (i + 1) % voicings.length)}
                  className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                  title="Variasi posisi jari berikutnya"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="my-1 flex items-center gap-2 text-center">
            <span className="font-mono text-3xl font-black tracking-tight text-white drop-shadow-[0_0_12px_rgba(255,79,163,0.45)] sm:text-4xl">
              {currentChord === "N" ? "—" : currentChord}
            </span>
            {activeVoicing && onStrumChord && (
              <button
                type="button"
                onClick={() => onStrumChord(activeVoicing.frets)}
                title="Klik untuk mendengar genjrengan chord ini!"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-[#ff4fa3]/50 bg-[#ff4fa3]/20 text-[#ff86c1] transition hover:scale-110 hover:bg-[#ff4fa3] hover:text-white"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {activeVoicing ? (
            <FretboardSvg voicing={activeVoicing} size="lg" />
          ) : (
            <div className="flex h-[170px] flex-col items-center justify-center text-center text-xs text-zinc-500 sm:h-[202px]">
              <p className="font-medium text-zinc-400">No Chord / Istirahat</p>
              <p className="mt-1 text-[11px]">Siapkan jari untuk chord berikutnya</p>
            </div>
          )}
        </div>

        {/* Next Chord Preview (2 cols) */}
        <div className="col-span-2 flex flex-col items-center justify-between rounded-xl border border-white/10 bg-[#0d0d17] p-2.5 sm:p-3">
          <div className="flex w-full items-center justify-between">
            <span className="rounded-md bg-white/5 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
              Next
            </span>
            {nextVoicing && onStrumChord && (
              <button
                type="button"
                onClick={() => onStrumChord(nextVoicing.frets)}
                title="Dengar preview chord berikutnya"
                className="rounded-full p-1 text-zinc-500 hover:bg-white/10 hover:text-[#38bdf8]"
              >
                <Volume2 className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="my-1 text-center">
            <span className="font-mono text-xl font-extrabold text-zinc-100 sm:text-2xl">
              {!nextChord || nextChord === "N" ? "—" : nextChord}
            </span>
          </div>

          {nextVoicing ? (
            <div className="opacity-90">
              <FretboardSvg voicing={nextVoicing} size="sm" />
            </div>
          ) : (
            <div className="flex h-[130px] items-center justify-center text-xs text-zinc-600 sm:h-[148px]">
              Akhir lagu
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <span className="mr-1 inline-block h-2 w-2 rounded-full bg-[#ff4fa3]" />
            Root
          </span>
          <span>
            <span className="mr-1 inline-block h-2 w-2 rounded-full bg-[#38bdf8]" />
            Jari (1–4)
          </span>
          <span>
            <span className="mr-1 inline-block h-2 w-2 rounded-full bg-[#ffd43b]" />
            Barre
          </span>
        </div>
        <span className="text-[10px] text-zinc-500">Klik 🔊 untuk dengar chord</span>
      </div>
    </div>
  );
});

export default GuitarChordCard;
