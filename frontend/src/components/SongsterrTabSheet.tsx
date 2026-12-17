"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { TabBeat, TabMeasure, TabNote, TabTrack } from "@/lib/tabSheet";

interface SongsterrTabSheetProps {
  track: TabTrack;
  getCurrentTime: () => number;
  isPlaying: boolean;
  autoScroll: boolean;
  paperTheme: "light" | "dark";
  zoom: number;
  timeOffsetSec?: number;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  onSeek: (timeSec: number) => void;
  onPreviewNotes?: (
    notes: TabNote[],
    tuningMidi: number[],
    capo: number,
    strum?: "down" | "up"
  ) => void;
  onLoopMeasure?: (startSec: number, endSec: number) => void;
}

interface Palette {
  paperBg: string;
  ink: string;
  mutedInk: string;
  staffLine: string;
  barLine: string;
  measureNum: string;
  sectionText: string;
  sectionBg: string;
  sectionBorder: string;
  chordText: string;
  pmColor: string;
  techColor: string;
  activeMeasureWash: string;
  playheadBoxFill: string;
  playheadLine: string;
  loopHighlight: string;
}

const LIGHT_PALETTE: Palette = {
  paperBg: "#fafafa",
  ink: "#18181b",
  mutedInk: "#71717a",
  staffLine: "#b4b4be",
  barLine: "#52525b",
  measureNum: "#e11d48",
  sectionText: "#0f172a",
  sectionBg: "#f1f5f9",
  sectionBorder: "#cbd5e1",
  chordText: "#0369a1",
  pmColor: "#475569",
  techColor: "#0284c7",
  activeMeasureWash: "rgba(14, 165, 233, 0.08)",
  playheadBoxFill: "rgba(14, 165, 233, 0.22)",
  playheadLine: "#0284c7",
  loopHighlight: "#10b981",
};

const DARK_PALETTE: Palette = {
  paperBg: "#11121d",
  ink: "#f4f4f5",
  mutedInk: "#71718a",
  staffLine: "#363854",
  barLine: "#6e7291",
  measureNum: "#fb7185",
  sectionText: "#fde047",
  sectionBg: "#1b1d30",
  sectionBorder: "#3f4363",
  chordText: "#38bdf8",
  pmColor: "#94a3b8",
  techColor: "#7dd3fc",
  activeMeasureWash: "rgba(56, 189, 248, 0.09)",
  playheadBoxFill: "rgba(56, 189, 248, 0.24)",
  playheadLine: "#38bdf8",
  loopHighlight: "#34d399",
};

interface ComputedBeatPos {
  beat: TabBeat;
  x: number;
  slotW: number;
}

interface ComputedMeasureLayout {
  measure: TabMeasure;
  x: number;
  w: number;
  beats: ComputedBeatPos[];
}

interface ComputedSystem {
  systemIdx: number;
  measures: ComputedMeasureLayout[];
  measureStartIdx: number;
  measureEndIdx: number;
}

function formatBendLabel(semitones: number): string {
  if (semitones <= 0.6) return "¼";
  if (semitones <= 1.25) return "½";
  if (semitones <= 1.75) return "¾";
  if (semitones <= 2.25) return "full";
  return `${Math.round((semitones / 2) * 10) / 10}`;
}

function formatNoteText(note: TabNote): string {
  if (note.fret === "x") return "×";
  const base = String(note.fret);
  if (note.harmonic) return `<${base}>`;
  if (note.ghost) return `(${base})`;
  return base;
}

function computeMeasureWeight(m: TabMeasure): number {
  const beatCount = Math.max(1, m.beats.length);
  return Math.max(4, Math.min(18, beatCount));
}

function buildSystemLayouts(
  measures: TabMeasure[],
  contentWidth: number,
  barsPerRow: number,
  leftMarginW: number
): ComputedSystem[] {
  const usableW = Math.max(260, contentWidth - leftMarginW - 10);
  const systems: ComputedSystem[] = [];

  for (let i = 0; i < measures.length; i += barsPerRow) {
    const slice = measures.slice(i, i + barsPerRow);
    const weights = slice.map(computeMeasureWeight);
    const sumW = weights.reduce((acc, v) => acc + v, 0);
    // Keep partial final rows from over-stretching absurdly wide
    const fillFactor = slice.length < barsPerRow ? slice.length / barsPerRow : 1;
    const rowWidth = Math.max(
      usableW * Math.min(1, fillFactor + 0.14),
      Math.min(usableW, slice.length * 190)
    );

    let cursorX = leftMarginW;
    const layouts: ComputedMeasureLayout[] = slice.map((m, localIdx) => {
      const mw = (weights[localIdx] / sumW) * rowWidth;
      const mx = cursorX;
      cursorX += mw;

      const padLeft =
        (m.repeatStart ? 10 : 0) + (m.timeSignature ? 18 : 0) + 12;
      const padRight = (m.repeatEnd ? 10 : 0) + 10;
      const innerW = Math.max(20, mw - padLeft - padRight);
      const bCount = Math.max(1, m.beats.length);
      const slotW = innerW / bCount;

      const beatPositions: ComputedBeatPos[] = m.beats.map((bt, bIdx) => ({
        beat: bt,
        x: mx + padLeft + (bIdx + 0.5) * slotW,
        slotW,
      }));

      return {
        measure: m,
        x: mx,
        w: mw,
        beats: beatPositions,
      };
    });

    systems.push({
      systemIdx: systems.length,
      measures: layouts,
      measureStartIdx: i,
      measureEndIdx: i + slice.length - 1,
    });
  }

  return systems;
}

interface TabSystemSvgProps {
  system: ComputedSystem;
  isFirstSystem: boolean;
  totalMeasures: number;
  strings: string[];
  tuningMidi: number[];
  capo: number;
  palette: Palette;
  width: number;
  leftMarginW: number;
  isDark: boolean;
  loopStart: number | null;
  loopEnd: number | null;
  loopEnabled: boolean;
  timeOffsetSec: number;
  activeMeasurePlayheadRef?: React.RefObject<SVGRectElement | null>;
  playheadBoxRef?: React.RefObject<SVGRectElement | null>;
  playheadLineRef?: React.RefObject<SVGLineElement | null>;
  onBeatClick: (beat: TabBeat) => void;
  onMeasureLoopClick?: (m: TabMeasure) => void;
  containerRefCallback?: (el: HTMLDivElement | null) => void;
}

const TabSystemSvg = React.memo(function TabSystemSvg({
  system,
  isFirstSystem,
  totalMeasures,
  strings,
  tuningMidi,
  capo,
  palette,
  width,
  leftMarginW,
  loopStart,
  loopEnd,
  loopEnabled,
  timeOffsetSec,
  activeMeasurePlayheadRef,
  playheadBoxRef,
  playheadLineRef,
  onBeatClick,
  onMeasureLoopClick,
  containerRefCallback,
}: TabSystemSvgProps) {
  const numStrings = Math.max(4, strings.length);
  const lineGap = 14;
  const topBandH = 42;
  const staffHeight = (numStrings - 1) * lineGap;
  const staffTop = topBandH;
  const staffBottom = staffTop + staffHeight;
  const stemTopY = staffBottom + 11;
  const stemBottomY = stemTopY + 18;
  const totalHeight = stemBottomY + 16;

  const firstM = system.measures[0];
  const lastM = system.measures[system.measures.length - 1];
  const systemEndX = lastM.x + lastM.w;

  // Group 8th/16th/32nd non-rest beats per measure into connected beam runs
  const beamRuns = useMemo(() => {
    const runs: {
      measureNum: number;
      beats: ComputedBeatPos[];
      hasSixteenth: boolean;
    }[] = [];

    for (const ml of system.measures) {
      let currentRun: ComputedBeatPos[] = [];
      const flush = () => {
        if (currentRun.length > 0) {
          runs.push({
            measureNum: ml.measure.number,
            beats: currentRun,
            hasSixteenth: currentRun.some((bp) => bp.beat.duration >= 16),
          });
          currentRun = [];
        }
      };

      for (const bp of ml.beats) {
        if (!bp.beat.rest && bp.beat.duration >= 8) {
          currentRun.push(bp);
          if (currentRun.length >= 4) flush();
        } else {
          flush();
        }
      }
      flush();
    }
    return runs;
  }, [system.measures]);

  // Group contiguous palmMute runs in each measure for "P.M. - - -" spans
  const pmSpans = useMemo(() => {
    const spans: { x1: number; x2: number }[] = [];
    for (const ml of system.measures) {
      let startX: number | null = null;
      let endX = 0;
      for (const bp of ml.beats) {
        if (bp.beat.palmMute && !bp.beat.rest) {
          if (startX === null) startX = bp.x - 6;
          endX = bp.x + 12;
        } else if (startX !== null) {
          spans.push({ x1: startX, x2: endX });
          startX = null;
        }
      }
      if (startX !== null) {
        spans.push({ x1: startX, x2: endX });
      }
    }
    return spans;
  }, [system.measures]);

  return (
    <div ref={containerRefCallback} className="w-full select-none">
      <svg
        width="100%"
        viewBox={`0 0 ${width} ${totalHeight}`}
        className="block overflow-visible"
      >
        {/* Crisp Paper Surface */}
        <rect
          x={0}
          y={0}
          width={width}
          height={totalHeight}
          rx={6}
          fill={palette.paperBg}
        />

        {/* Active Measure Wash + Playhead Box + Cursor Line (updated smoothly via DOM refs!) */}
        {activeMeasurePlayheadRef && (
          <rect
            ref={activeMeasurePlayheadRef}
            x={-9999}
            y={staffTop - 4}
            width={0}
            height={staffHeight + 8}
            rx={3}
            fill={palette.activeMeasureWash}
            pointerEvents="none"
          />
        )}
        {playheadBoxRef && (
          <rect
            ref={playheadBoxRef}
            x={-9999}
            y={staffTop - 6}
            width={18}
            height={staffHeight + 12}
            rx={3}
            fill={palette.playheadBoxFill}
            pointerEvents="none"
          />
        )}

        {/* Left Margin: Vertical TAB clef + String tuning labels */}
        <rect
          x={leftMarginW}
          y={staffTop}
          width={1.5}
          height={staffHeight}
          fill={palette.barLine}
        />
        {["T", "A", "B"].map((letter, idx) => (
          <text
            key={letter}
            x={isFirstSystem ? 22 : 17}
            y={staffTop + staffHeight * (0.24 + idx * 0.28)}
            textAnchor="middle"
            dominantBaseline="central"
            fill={palette.mutedInk}
            fontSize={Math.max(10, Math.round(staffHeight * 0.21))}
            fontWeight={800}
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            {letter}
          </text>
        ))}
        {strings.map((sLabel, sIdx) => (
          <text
            key={`tun-${sIdx}`}
            x={leftMarginW - 6}
            y={staffTop + sIdx * lineGap}
            textAnchor="end"
            dominantBaseline="central"
            fill={palette.mutedInk}
            fontSize={9}
            fontWeight={700}
            fontFamily="ui-monospace, SFMono-Regular, monospace"
            opacity={isFirstSystem ? 0.95 : 0.45}
          >
            {sLabel}
          </text>
        ))}

        {/* Continuous Horizontal String Lines Across System */}
        {Array.from({ length: numStrings }).map((_, sIdx) => {
          const y = staffTop + sIdx * lineGap;
          return (
            <line
              key={`str-${sIdx}`}
              x1={firstM.x}
              y1={y}
              x2={systemEndX}
              y2={y}
              stroke={palette.staffLine}
              strokeWidth={1 + sIdx * 0.08}
            />
          );
        })}

        {/* Loop highlight bracket if any measure intersects A-B loop */}
        {loopEnabled &&
          loopStart !== null &&
          loopEnd !== null &&
          system.measures.map((ml) => {
            const ms = ml.measure.startSec + timeOffsetSec;
            const me = ml.measure.endSec + timeOffsetSec;
            if (me <= loopStart || ms >= loopEnd) return null;
            return (
              <rect
                key={`loop-${ml.measure.number}`}
                x={ml.x}
                y={staffTop - 8}
                width={ml.w}
                height={3}
                rx={1.5}
                fill={palette.loopHighlight}
              />
            );
          })}

        {/* Measure Barlines, Measure Numbers, Section Markers, Tempo, Time Sig */}
        {system.measures.map((ml, mIdx) => {
          const m = ml.measure;
          const isFinalBar = m.number === totalMeasures;
          const rightX = ml.x + ml.w;

          return (
            <g key={`meta-${m.number}`}>
              {/* Right vertical barline */}
              {isFinalBar && !m.repeatEnd ? (
                <>
                  <line
                    x1={rightX - 4}
                    y1={staffTop}
                    x2={rightX - 4}
                    y2={staffBottom}
                    stroke={palette.barLine}
                    strokeWidth={1.2}
                  />
                  <line
                    x1={rightX}
                    y1={staffTop}
                    x2={rightX}
                    y2={staffBottom}
                    stroke={palette.barLine}
                    strokeWidth={3.2}
                  />
                </>
              ) : (
                <line
                  x1={rightX}
                  y1={staffTop}
                  x2={rightX}
                  y2={staffBottom}
                  stroke={palette.barLine}
                  strokeWidth={m.repeatEnd ? 2.4 : 1.2}
                />
              )}

              {/* Repeat Open Dots */}
              {m.repeatStart && (
                <g>
                  <line
                    x1={ml.x + 2.5}
                    y1={staffTop}
                    x2={ml.x + 2.5}
                    y2={staffBottom}
                    stroke={palette.barLine}
                    strokeWidth={2.2}
                  />
                  <circle
                    cx={ml.x + 7}
                    cy={staffTop + staffHeight * 0.35}
                    r={2.2}
                    fill={palette.ink}
                  />
                  <circle
                    cx={ml.x + 7}
                    cy={staffTop + staffHeight * 0.65}
                    r={2.2}
                    fill={palette.ink}
                  />
                </g>
              )}

              {/* Repeat Close Dots */}
              {m.repeatEnd && m.repeatEnd > 0 && (
                <g>
                  <line
                    x1={rightX - 3.5}
                    y1={staffTop}
                    x2={rightX - 3.5}
                    y2={staffBottom}
                    stroke={palette.barLine}
                    strokeWidth={1.2}
                  />
                  <circle
                    cx={rightX - 7.5}
                    cy={staffTop + staffHeight * 0.35}
                    r={2.2}
                    fill={palette.ink}
                  />
                  <circle
                    cx={rightX - 7.5}
                    cy={staffTop + staffHeight * 0.65}
                    r={2.2}
                    fill={palette.ink}
                  />
                </g>
              )}

              {/* Time Signature */}
              {m.timeSignature && (
                <g
                  transform={`translate(${ml.x + (m.repeatStart ? 18 : 10)}, ${staffTop})`}
                >
                  <text
                    x={0}
                    y={staffHeight * 0.3}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={palette.ink}
                    fontSize={16}
                    fontWeight={800}
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {m.timeSignature[0]}
                  </text>
                  <text
                    x={0}
                    y={staffHeight * 0.72}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={palette.ink}
                    fontSize={16}
                    fontWeight={800}
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {m.timeSignature[1]}
                  </text>
                </g>
              )}

              {/* Clickable Measure Number (Songsterr coral/crimson style) -> Loops measure */}
              <g
                onClick={() => onMeasureLoopClick?.(m)}
                style={{ cursor: onMeasureLoopClick ? "pointer" : "default" }}
              >
                <title>{`Bar ${m.number} — Klik untuk Loop bar ini`}</title>
                <text
                  x={ml.x + (mIdx === 0 ? 4 : 6)}
                  y={staffTop - 10}
                  fill={palette.measureNum}
                  fontSize={10}
                  fontWeight={800}
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  {m.number}
                </text>
              </g>

              {/* Section Marker Badge */}
              {m.marker && (
                <g transform={`translate(${ml.x + 26}, ${staffTop - 22})`}>
                  <rect
                    x={0}
                    y={0}
                    width={Math.min(120, Math.max(42, m.marker.length * 6.8 + 12))}
                    height={15}
                    rx={3}
                    fill={palette.sectionBg}
                    stroke={palette.sectionBorder}
                    strokeWidth={0.9}
                  />
                  <text
                    x={6}
                    y={8}
                    dominantBaseline="central"
                    fill={palette.sectionText}
                    fontSize={9.5}
                    fontWeight={800}
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {m.marker}
                  </text>
                </g>
              )}

              {/* Tempo Mark */}
              {m.tempo && (
                <text
                  x={ml.x + (m.marker ? 105 : 26)}
                  y={staffTop - 11}
                  fill={palette.mutedInk}
                  fontSize={10}
                  fontWeight={700}
                  fontFamily="ui-sans-serif, system-ui, sans-serif"
                >
                  ♩= {m.tempo}
                </text>
              )}
            </g>
          );
        })}

        {/* Palm Mute "P.M. - - -" Bracket Spans */}
        {pmSpans.map((sp, i) => (
          <g key={`pm-${i}`}>
            <text
              x={sp.x1}
              y={staffTop - 26}
              fill={palette.pmColor}
              fontSize={9}
              fontWeight={800}
              fontFamily="ui-sans-serif, system-ui, sans-serif"
            >
              P.M.
            </text>
            {sp.x2 - sp.x1 > 26 && (
              <line
                x1={sp.x1 + 22}
                y1={staffTop - 29}
                x2={sp.x2}
                y2={staffTop - 29}
                stroke={palette.pmColor}
                strokeWidth={1.1}
                strokeDasharray="3 3"
              />
            )}
          </g>
        ))}

        {/* Rhythm Connecting Beams for Consecutive 8th / 16th Notes */}
        {beamRuns.map((run, rIdx) => {
          if (run.beats.length < 2) {
            // Single isolated 8th/16th flag
            const bp = run.beats[0];
            return (
              <g key={`flag-${rIdx}`} pointerEvents="none">
                <path
                  d={`M ${bp.x} ${stemBottomY} Q ${bp.x + 6} ${stemBottomY - 4} ${bp.x + 7} ${stemBottomY - 9}`}
                  fill="none"
                  stroke={palette.ink}
                  strokeWidth={1.8}
                />
                {bp.beat.duration >= 16 && (
                  <path
                    d={`M ${bp.x} ${stemBottomY - 4.5} Q ${bp.x + 6} ${stemBottomY - 8.5} ${bp.x + 7} ${stemBottomY - 13.5}`}
                    fill="none"
                    stroke={palette.ink}
                    strokeWidth={1.8}
                  />
                )}
              </g>
            );
          }
          const xFirst = run.beats[0].x;
          const xLast = run.beats[run.beats.length - 1].x;
          return (
            <g key={`beam-${rIdx}`} pointerEvents="none">
              <line
                x1={xFirst}
                y1={stemBottomY}
                x2={xLast}
                y2={stemBottomY}
                stroke={palette.ink}
                strokeWidth={2.8}
              />
              {run.hasSixteenth &&
                run.beats.map((bp, bIdx) => {
                  if (bIdx === run.beats.length - 1) return null;
                  const nextBp = run.beats[bIdx + 1];
                  if (bp.beat.duration >= 16 || nextBp.beat.duration >= 16) {
                    const segEnd =
                      bp.beat.duration >= 16 && nextBp.beat.duration >= 16
                        ? nextBp.x
                        : bp.x + (nextBp.x - bp.x) * 0.45;
                    return (
                      <line
                        key={`b16-${bIdx}`}
                        x1={bp.x}
                        y1={stemBottomY - 4.5}
                        x2={segEnd}
                        y2={stemBottomY - 4.5}
                        stroke={palette.ink}
                        strokeWidth={2.4}
                      />
                    );
                  }
                  return null;
                })}
            </g>
          );
        })}

        {/* Individual Beats: Click Zones, Chords, Fret Cutout Digits, Techniques & Stems */}
        {system.measures.map((ml) =>
          ml.beats.map((bp, bIdx) => {
            const bt = bp.beat;
            const prevBp = bIdx > 0 ? ml.beats[bIdx - 1] : null;
            const nextBp = bIdx < ml.beats.length - 1 ? ml.beats[bIdx + 1] : null;

            return (
              <g
                key={bt.id}
                onClick={() => onBeatClick(bt)}
                style={{ cursor: "pointer" }}
              >
                {/* Invisible generous click hit target */}
                <rect
                  x={bp.x - bp.slotW / 2}
                  y={staffTop - 16}
                  width={bp.slotW}
                  height={staffHeight + 48}
                  fill="transparent"
                />

                {/* Chord Label Above Staff */}
                {bt.chord && (
                  <text
                    x={bp.x}
                    y={staffTop - 25}
                    textAnchor="middle"
                    fill={palette.chordText}
                    fontSize={11}
                    fontWeight={800}
                    fontFamily="ui-sans-serif, system-ui, sans-serif"
                  >
                    {bt.chord}
                  </text>
                )}

                {/* Vibrato Squiggle Above Top String */}
                {bt.notes.some((n) => n.vibrato) && (
                  <text
                    x={bp.x}
                    y={staffTop - 9}
                    textAnchor="middle"
                    fill={palette.techColor}
                    fontSize={12}
                    fontWeight={700}
                  >
                    ∿
                  </text>
                )}

                {/* Rest Symbol or Vertical Rhythm Stem */}
                {bt.rest ? (
                  <text
                    x={bp.x}
                    y={staffTop + staffHeight * 0.5}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={palette.mutedInk}
                    fontSize={14}
                    fontWeight={700}
                  >
                    {bt.duration <= 2 ? "▬" : "𝄽"}
                  </text>
                ) : (
                  bt.duration >= 2 && (
                    <g pointerEvents="none">
                      <line
                        x1={bp.x}
                        y1={bt.duration === 2 ? stemTopY + 7 : stemTopY}
                        x2={bp.x}
                        y2={stemBottomY}
                        stroke={palette.ink}
                        strokeWidth={1.3}
                      />
                      {bt.dotted && (
                        <circle
                          cx={bp.x + 5}
                          cy={stemBottomY - 2}
                          r={1.7}
                          fill={palette.ink}
                        />
                      )}
                      {bt.strum && (
                        <text
                          x={bp.x + 7}
                          y={stemTopY + 8}
                          fill={palette.mutedInk}
                          fontSize={9}
                          fontWeight={700}
                        >
                          {bt.strum === "down" ? "↓" : "↑"}
                        </text>
                      )}
                    </g>
                  )
                )}

                {/* Notes on Strings (Solid Background Cutout + Bold Fret Text + Techniques) */}
                {!bt.rest &&
                  bt.notes.map((n, nIdx) => {
                    if (n.string < 0 || n.string >= numStrings) return null;
                    const y = staffTop + n.string * lineGap;
                    const label = formatNoteText(n);
                    const boxW = Math.max(10, label.length * 7 + 4);
                    const boxH = 12;

                    const hammerTarget =
                      n.hammer && nextBp
                        ? nextBp.beat.notes.find((nn) => nn.string === n.string)
                        : undefined;
                    const nextIsPullOff =
                      hammerTarget &&
                      typeof hammerTarget.fret === "number" &&
                      typeof n.fret === "number" &&
                      hammerTarget.fret < n.fret;

                    return (
                      <g key={`n-${nIdx}`}>
                        {/* Paper cutout rect so staff line cleanly breaks around fret digit */}
                        <rect
                          x={bp.x - boxW / 2}
                          y={y - boxH / 2}
                          width={boxW}
                          height={boxH}
                          rx={2}
                          fill={palette.paperBg}
                        />
                        <text
                          x={bp.x}
                          y={y}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill={n.tie ? palette.mutedInk : palette.ink}
                          fontSize={11.5}
                          fontWeight={n.tie ? 600 : 800}
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                        >
                          {label}
                        </text>

                        {/* Slide Indicator */}
                        {n.slide && (
                          <line
                            x1={bp.x + boxW / 2 + 1}
                            y1={n.slide === "up" ? y + 4 : y - 4}
                            x2={bp.x + boxW / 2 + 7}
                            y2={n.slide === "up" ? y - 4 : y + 4}
                            stroke={palette.techColor}
                            strokeWidth={1.4}
                          />
                        )}

                        {/* Bend Arrow Up + Amount */}
                        {typeof n.bend === "number" && n.bend > 0 && (
                          <g pointerEvents="none">
                            <path
                              d={`M ${bp.x + boxW / 2 + 1} ${y + 2} Q ${bp.x + boxW / 2 + 7} ${y} ${bp.x + boxW / 2 + 7} ${y - 10}`}
                              fill="none"
                              stroke={palette.techColor}
                              strokeWidth={1.3}
                            />
                            <path
                              d={`M ${bp.x + boxW / 2 + 4.5} ${y - 7.5} L ${bp.x + boxW / 2 + 7} ${y - 11.5} L ${bp.x + boxW / 2 + 9.5} ${y - 7.5}`}
                              fill="none"
                              stroke={palette.techColor}
                              strokeWidth={1.2}
                            />
                            <text
                              x={bp.x + boxW / 2 + 9}
                              y={y - 9}
                              fill={palette.techColor}
                              fontSize={8}
                              fontWeight={800}
                            >
                              {formatBendLabel(n.bend)}
                            </text>
                          </g>
                        )}

                        {/* Hammer-on / Pull-off Slur Arc */}
                        {n.hammer && nextBp && (
                          <g pointerEvents="none">
                            <path
                              d={`M ${bp.x + 3} ${y - 5} Q ${(bp.x + nextBp.x) / 2} ${y - 13} ${nextBp.x - 3} ${y - 5}`}
                              fill="none"
                              stroke={palette.techColor}
                              strokeWidth={1.2}
                            />
                            <text
                              x={(bp.x + nextBp.x) / 2}
                              y={y - 11}
                              textAnchor="middle"
                              fill={palette.techColor}
                              fontSize={7.5}
                              fontWeight={800}
                            >
                              {nextIsPullOff ? "P" : "H"}
                            </text>
                          </g>
                        )}

                        {/* Tie Arc From Previous Beat */}
                        {n.tie && prevBp && (
                          <path
                            d={`M ${prevBp.x + 3} ${y + 5} Q ${(prevBp.x + bp.x) / 2} ${y + 11} ${bp.x - 3} ${y + 5}`}
                            fill="none"
                            stroke={palette.mutedInk}
                            strokeWidth={1.1}
                            pointerEvents="none"
                          />
                        )}
                      </g>
                    );
                  })}
              </g>
            );
          })
        )}

        {/* Crisp Playhead Vertical Cursor Line (always above notes) */}
        {playheadLineRef && (
          <line
            ref={playheadLineRef}
            x1={-9999}
            y1={staffTop - 6}
            x2={-9999}
            y2={stemBottomY + 4}
            stroke={palette.playheadLine}
            strokeWidth={2}
            pointerEvents="none"
          />
        )}
      </svg>
    </div>
  );
});

const SongsterrTabSheet = React.memo(function SongsterrTabSheet({
  track,
  getCurrentTime,
  autoScroll,
  paperTheme,
  zoom,
  timeOffsetSec = 0,
  loopStart,
  loopEnd,
  loopEnabled,
  onSeek,
  onPreviewNotes,
  onLoopMeasure,
}: SongsterrTabSheetProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const systemElemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const activeMeasurePlayheadRef = useRef<SVGRectElement | null>(null);
  const playheadBoxRef = useRef<SVGRectElement | null>(null);
  const playheadLineRef = useRef<SVGLineElement | null>(null);

  const [containerWidth, setContainerWidth] = useState(860);
  const [activeSystemIdx, setActiveSystemIdx] = useState(0);
  const lastScrolledSysRef = useRef(-1);

  const palette = paperTheme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
  const isDark = paperTheme === "dark";
  const leftMarginW = 46;

  // Observe sheet viewport width dynamically for responsive 2 / 3 / 4 bars per row
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const nextW = Math.max(320, el.clientWidth - 24);
      setContainerWidth(nextW);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const barsPerRow = useMemo(() => {
    const effectiveW = containerWidth / Math.max(0.75, zoom);
    if (effectiveW < 540) return 2;
    if (effectiveW < 880) return 3;
    return 4;
  }, [containerWidth, zoom]);

  const svgBaseWidth = useMemo(
    () => Math.max(320, Math.round(containerWidth / Math.max(0.75, zoom))),
    [containerWidth, zoom]
  );

  const systems = useMemo(
    () =>
      buildSystemLayouts(
        track.measures,
        svgBaseWidth,
        barsPerRow,
        leftMarginW
      ),
    [track.measures, svgBaseWidth, barsPerRow]
  );

  // Measure-index lookup for O(log N) binary search in 60fps RAF loop
  const measureTimeline = useMemo(() => {
    return track.measures.map((m, idx) => ({
      idx,
      systemIdx: Math.floor(idx / barsPerRow),
      startSec: m.startSec,
      endSec: m.endSec,
    }));
  }, [track.measures, barsPerRow]);

  // Precompute measure -> system layout lookup
  const measureLayoutLookup = useMemo(() => {
    const map = new Map<number, { sysIdx: number; layout: ComputedMeasureLayout }>();
    systems.forEach((sys) => {
      sys.measures.forEach((ml, i) => {
        map.set(sys.measureStartIdx + i, { sysIdx: sys.systemIdx, layout: ml });
      });
    });
    return map;
  }, [systems]);

  // 60fps Playhead Animation Loop — updates SVG playhead DOM attributes directly!
  useEffect(() => {
    if (measureTimeline.length === 0) return;
    let rafId = 0;

    const tick = () => {
      const tabTime = Math.max(0, getCurrentTime() - timeOffsetSec);

      // Binary search active measure index
      let lo = 0;
      let hi = measureTimeline.length - 1;
      let mIdx = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (measureTimeline[mid].startSec <= tabTime) {
          mIdx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      const mInfo = measureTimeline[mIdx];
      const sysIdx = mInfo.systemIdx;
      setActiveSystemIdx((prev) => (prev === sysIdx ? prev : sysIdx));

      const entry = measureLayoutLookup.get(mIdx);
      if (entry && entry.sysIdx === sysIdx) {
        const ml = entry.layout;
        // Update active measure background wash
        if (activeMeasurePlayheadRef.current) {
          activeMeasurePlayheadRef.current.setAttribute("x", String(ml.x));
          activeMeasurePlayheadRef.current.setAttribute("width", String(ml.w));
        }

        // Binary search active beat inside this measure
        const beats = ml.beats;
        if (beats.length > 0) {
          let bLo = 0;
          let bHi = beats.length - 1;
          let bIdx = 0;
          while (bLo <= bHi) {
            const bMid = (bLo + bHi) >> 1;
            if (beats[bMid].beat.startSec <= tabTime) {
              bIdx = bMid;
              bLo = bMid + 1;
            } else {
              bHi = bMid - 1;
            }
          }
          const bp = beats[bIdx];
          const dur = Math.max(0.04, bp.beat.endSec - bp.beat.startSec);
          const frac = Math.max(
            0,
            Math.min(1, (tabTime - bp.beat.startSec) / dur)
          );
          const nextBp = beats[bIdx + 1];
          const targetNextX = nextBp ? nextBp.x : bp.x + bp.slotW;
          const cursorX = bp.x + frac * (targetNextX - bp.x);

          const boxW = Math.max(14, Math.min(26, bp.slotW * 0.78));
          if (playheadBoxRef.current) {
            playheadBoxRef.current.setAttribute("x", String(bp.x - boxW / 2));
            playheadBoxRef.current.setAttribute("width", String(boxW));
          }
          if (playheadLineRef.current) {
            playheadLineRef.current.setAttribute("x1", String(cursorX));
            playheadLineRef.current.setAttribute("x2", String(cursorX));
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [getCurrentTime, timeOffsetSec, measureTimeline, measureLayoutLookup]);

  // Smooth auto-scroll only when moving into a new measure row
  useEffect(() => {
    if (!autoScroll) return;
    if (lastScrolledSysRef.current === activeSystemIdx) return;
    lastScrolledSysRef.current = activeSystemIdx;

    const container = scrollContainerRef.current;
    const rowEl = systemElemRefs.current.get(activeSystemIdx);
    if (!container || !rowEl) return;

    const cRect = container.getBoundingClientRect();
    const rRect = rowEl.getBoundingClientRect();
    const topInScroll = rRect.top - cRect.top + container.scrollTop;
    const targetScroll = Math.max(0, topInScroll - 24);
    if (Math.abs(container.scrollTop - targetScroll) > 10) {
      container.scrollTo({ top: targetScroll, behavior: "smooth" });
    }
  }, [activeSystemIdx, autoScroll]);

  const handleBeatClick = (bt: TabBeat) => {
    onSeek(Math.max(0, bt.startSec + timeOffsetSec));
    if (!bt.rest && bt.notes.length > 0 && onPreviewNotes) {
      onPreviewNotes(
        bt.notes,
        track.tuningMidi,
        track.capo ?? 0,
        bt.strum ?? "down"
      );
    }
  };

  const handleMeasureLoopClick = (m: TabMeasure) => {
    if (!onLoopMeasure) return;
    const s = Math.max(0, m.startSec + timeOffsetSec);
    const e = Math.max(s + 0.2, m.endSec + timeOffsetSec);
    onLoopMeasure(s, e);
  };

  return (
    <div
      ref={scrollContainerRef}
      className={`relative flex-1 overflow-y-auto px-3 py-3 pb-52 transition-colors ${
        paperTheme === "light"
          ? "bg-[#e9eaee] text-zinc-900"
          : "bg-[#0a0a12] text-zinc-100"
      }`}
      style={{ maxHeight: "62vh", minHeight: "380px" }}
    >
      <div className="mx-auto flex max-w-full flex-col gap-3">
        {systems.map((sys) => {
          const isActSys = sys.systemIdx === activeSystemIdx;
          return (
            <TabSystemSvg
              key={`sys-${sys.systemIdx}-${barsPerRow}`}
              system={sys}
              isFirstSystem={sys.systemIdx === 0}
              totalMeasures={track.measures.length}
              strings={track.strings}
              tuningMidi={track.tuningMidi}
              capo={track.capo ?? 0}
              palette={palette}
              width={svgBaseWidth}
              leftMarginW={leftMarginW}
              isDark={isDark}
              loopStart={loopStart}
              loopEnd={loopEnd}
              loopEnabled={loopEnabled}
              timeOffsetSec={timeOffsetSec}
              activeMeasurePlayheadRef={
                isActSys ? activeMeasurePlayheadRef : undefined
              }
              playheadBoxRef={isActSys ? playheadBoxRef : undefined}
              playheadLineRef={isActSys ? playheadLineRef : undefined}
              onBeatClick={handleBeatClick}
              onMeasureLoopClick={onLoopMeasure ? handleMeasureLoopClick : undefined}
              containerRefCallback={(el) => {
                if (el) systemElemRefs.current.set(sys.systemIdx, el);
                else systemElemRefs.current.delete(sys.systemIdx);
              }}
            />
          );
        })}
      </div>
    </div>
  );
});

export default SongsterrTabSheet;
