import { ChordBeat, SongSection } from "@/lib/api";
import { getGuitarVoicings } from "@/lib/guitarChords";
import { parseChord, transposeChord } from "@/lib/musicTheory";

export type TabPlayStyle = "strum" | "power" | "arpeggio";

export interface TabNote {
  string: number; // 0 = top line (high e), N-1 = bottom line (low E / B)
  fret: number | "x";
  tie?: boolean;
  ghost?: boolean;
  hammer?: boolean;
  slide?: "up" | "down";
  bend?: number; // bend pitch in semitones (1 = 1/2 step, 2 = full)
  vibrato?: boolean;
  palmMute?: boolean;
  harmonic?: boolean;
  letRing?: boolean;
}

export interface TabBeat {
  id: string;
  duration: 1 | 2 | 4 | 8 | 16 | 32;
  dotted?: boolean;
  rest?: boolean;
  chord?: string;
  strum?: "down" | "up";
  palmMute?: boolean;
  letRing?: boolean;
  startSec: number;
  endSec: number;
  notes: TabNote[];
}

export interface TabMeasure {
  number: number;
  isEmptyRest?: boolean;
  timeSignature?: [number, number];
  tempo?: number;
  marker?: string;
  markerKind?: SongSection["kind"] | "section";
  repeatStart?: boolean;
  repeatEnd?: number;
  startSec: number;
  endSec: number;
  beats: TabBeat[];
}

export interface TabTrack {
  id: string;
  name: string;
  instrument: string;
  strings: string[]; // top-to-bottom e.g. ["e", "B", "G", "D", "A", "E"]
  tuningMidi: number[]; // top-to-bottom e.g. [64, 59, 55, 50, 45, 40]
  capo?: number;
  measures: TabMeasure[];
}

export interface GuitarProTabData {
  found: boolean;
  format?: string;
  filename?: string;
  title?: string;
  artist?: string;
  tempo?: number;
  duration?: number;
  tracks: TabTrack[];
}

export interface MelodyTabData {
  found: boolean;
  melodyVersion?: number;
  usedStems?: boolean;
  tempo?: number;
  tracks: TabTrack[];
}

const STANDARD_STRINGS = ["e", "B", "G", "D", "A", "E"];
const STANDARD_TUNING_MIDI = [64, 59, 55, 50, 45, 40];

function pickChordFrets(chordName: string, easyChordMode: boolean): number[] {
  const voicings = getGuitarVoicings(chordName);
  if (!voicings || voicings.length === 0) return [-1, -1, -1, -1, -1, -1];
  const chosen =
    (easyChordMode
      ? voicings.find((v) => v.label?.toLowerCase() === "easy")
      : undefined) ?? voicings[0];
  return chosen.frets;
}

function fretsLowToTabNotes(
  lowToHighFrets: number[],
  palmMute = false
): TabNote[] {
  const notes: TabNote[] = [];
  // Convert low-E(0)..high-e(5) -> SVG string index 0=high-e .. 5=low-E
  for (let lowIdx = 0; lowIdx < lowToHighFrets.length; lowIdx++) {
    const f = lowToHighFrets[lowIdx];
    if (f >= 0) {
      notes.push({
        string: 5 - lowIdx,
        fret: f,
        palmMute: palmMute || undefined,
      });
    }
  }
  return notes;
}

function powerChordNotes(chordName: string, palmMute = false): TabNote[] {
  const parsed = parseChord(chordName);
  if (parsed.isNoChord) return [];
  const eDiff = (parsed.rootIndex - 4 + 12) % 12;
  const aDiff = (parsed.rootIndex - 9 + 12) % 12;

  if (eDiff <= 6) {
    // Low E (5), A (4), D (3)
    return [
      { string: 5, fret: eDiff, palmMute: palmMute || undefined },
      { string: 4, fret: eDiff + 2, palmMute: palmMute || undefined },
      { string: 3, fret: eDiff + 2, palmMute: palmMute || undefined },
    ];
  }
  if (aDiff <= 7) {
    // A (4), D (3), G (2)
    return [
      { string: 4, fret: aDiff, palmMute: palmMute || undefined },
      { string: 3, fret: aDiff + 2, palmMute: palmMute || undefined },
      { string: 2, fret: aDiff + 2, palmMute: palmMute || undefined },
    ];
  }
  return [
    { string: 5, fret: eDiff, palmMute: palmMute || undefined },
    { string: 4, fret: eDiff + 2, palmMute: palmMute || undefined },
    { string: 3, fret: eDiff + 2, palmMute: palmMute || undefined },
  ];
}

function arpeggioStepsFromFrets(lowToHighFrets: number[]): { string: number; fret: number }[] {
  // Bass (lowest pitched active string), then G (idx 3 -> tab 2), B (idx 4 -> tab 1), e (idx 5 -> tab 0)
  let bassLow = 0;
  for (let i = 0; i <= 3; i++) {
    if (lowToHighFrets[i] >= 0) {
      bassLow = i;
      break;
    }
  }
  const pickLowIndices = [bassLow, 3, 4, 5];
  return pickLowIndices.map((li) => {
    const activeLi = lowToHighFrets[li] >= 0 ? li : bassLow;
    return {
      string: 5 - activeLi,
      fret: Math.max(0, lowToHighFrets[activeLi] ?? 0),
    };
  });
}

function mutedChuckNotes(): TabNote[] {
  return [
    { string: 4, fret: "x" },
    { string: 3, fret: "x" },
    { string: 2, fret: "x" },
  ];
}

/**
 * Convert chord-beat bars into a rich rhythmic Songsterr-ready TabTrack (0 ms sync).
 */
export function buildSyncedTabTrack(params: {
  bars: { barNumber: number; beats: ChordBeat[] }[];
  beatsPerBar: number;
  bpm: number;
  capo?: number;
  displayShift: number;
  preferFlats: boolean;
  easyChordMode: boolean;
  styleMode: TabPlayStyle;
  sectionStartMap: Map<number, SongSection>;
}): TabTrack {
  const {
    bars,
    beatsPerBar,
    bpm,
    capo = 0,
    displayShift,
    preferFlats,
    easyChordMode,
    styleMode,
    sectionStartMap,
  } = params;

  let prevChordShown: string | null = null;

  const measures: TabMeasure[] = bars.map((bar, barIdx) => {
    const secTag = sectionStartMap.get(bar.barNumber);
    const barStart = bar.beats[0]?.start ?? 0;
    const barEnd = bar.beats[bar.beats.length - 1]?.end ?? barStart + 2;
    const tabBeats: TabBeat[] = [];

    for (const bt of bar.beats) {
      const isRest = bt.chord === "N" || bt.fillRole === "rest";
      const displayChord = isRest
        ? "N"
        : transposeChord(bt.chord, displayShift, preferFlats);

      const chordLabel =
        !isRest && displayChord !== prevChordShown ? displayChord : undefined;
      if (!isRest) {
        prevChordShown = displayChord;
      } else {
        prevChordShown = null;
      }

      const bStart = bt.start;
      const bEnd = Math.max(bt.start + 0.05, bt.end);
      const bMid = (bStart + bEnd) / 2;

      if (isRest) {
        tabBeats.push({
          id: `sync-m${bar.barNumber}-b${bt.index}`,
          duration: 4,
          rest: true,
          startSec: bStart,
          endSec: bEnd,
          notes: [],
        });
        continue;
      }

      if (styleMode === "power") {
        // Classic rock 8th-note driving power chords with subtle P.M. on off-beats
        const isDownbeat = bt.beatInBar === 1;
        tabBeats.push({
          id: `sync-m${bar.barNumber}-b${bt.index}-1`,
          duration: 8,
          chord: chordLabel,
          strum: "down",
          palmMute: !isDownbeat,
          startSec: bStart,
          endSec: bMid,
          notes: powerChordNotes(displayChord, !isDownbeat),
        });
        tabBeats.push({
          id: `sync-m${bar.barNumber}-b${bt.index}-2`,
          duration: 8,
          strum: "down",
          palmMute: true,
          startSec: bMid,
          endSec: bEnd,
          notes: powerChordNotes(displayChord, true),
        });
        continue;
      }

      const frets = pickChordFrets(displayChord, easyChordMode);

      if (styleMode === "arpeggio") {
        const arpSteps = arpeggioStepsFromFrets(frets);
        const subs = bt.subSteps;
        if (Array.isArray(subs) && subs.length === 2) {
          const step0 = arpSteps[bt.beatInBar % 2 === 1 ? 0 : 2];
          const step1 = arpSteps[bt.beatInBar % 2 === 1 ? 1 : 3];
          tabBeats.push({
            id: `sync-m${bar.barNumber}-b${bt.index}-a1`,
            duration: 8,
            chord: chordLabel,
            letRing: true,
            startSec: bStart,
            endSec: bMid,
            notes: [{ string: step0.string, fret: step0.fret, letRing: true }],
          });
          tabBeats.push({
            id: `sync-m${bar.barNumber}-b${bt.index}-a2`,
            duration: 8,
            letRing: true,
            startSec: bMid,
            endSec: bEnd,
            notes: [{ string: step1.string, fret: step1.fret, letRing: true }],
          });
        } else {
          const q = (bEnd - bStart) / 4;
          arpSteps.forEach((step, idx) => {
            tabBeats.push({
              id: `sync-m${bar.barNumber}-b${bt.index}-s${idx}`,
              duration: 16,
              chord: idx === 0 ? chordLabel : undefined,
              letRing: true,
              startSec: bStart + idx * q,
              endSec: bStart + (idx + 1) * q,
              notes: [{ string: step.string, fret: step.fret, letRing: true }],
            });
          });
        }
        continue;
      }

      // Default: "strum" style honoring beat.subSteps groove
      const subs = bt.subSteps;
      if (Array.isArray(subs) && subs.length === 2 && subs[1] !== "hold") {
        const s0 = subs[0];
        const s1 = subs[1];
        tabBeats.push({
          id: `sync-m${bar.barNumber}-b${bt.index}-1`,
          duration: 8,
          chord: chordLabel,
          strum: s0 === "up" ? "up" : "down",
          startSec: bStart,
          endSec: bMid,
          notes: s0 === "mute" ? mutedChuckNotes() : fretsLowToTabNotes(frets),
        });
        tabBeats.push({
          id: `sync-m${bar.barNumber}-b${bt.index}-2`,
          duration: 8,
          strum: s1 === "up" ? "up" : "down",
          startSec: bMid,
          endSec: bEnd,
          notes: s1 === "mute" ? mutedChuckNotes() : fretsLowToTabNotes(frets),
        });
      } else {
        const s0 = Array.isArray(subs) && subs[0] ? subs[0] : "down";
        tabBeats.push({
          id: `sync-m${bar.barNumber}-b${bt.index}`,
          duration: 4,
          chord: chordLabel,
          strum: s0 === "up" ? "up" : "down",
          startSec: bStart,
          endSec: bEnd,
          notes: s0 === "mute" ? mutedChuckNotes() : fretsLowToTabNotes(frets),
        });
      }
    }

    return {
      number: bar.barNumber,
      timeSignature: barIdx === 0 ? [beatsPerBar, 4] : undefined,
      tempo: barIdx === 0 && bpm > 0 ? Math.round(bpm) : undefined,
      marker: secTag?.label,
      markerKind: secTag?.kind,
      startSec: barStart,
      endSec: barEnd,
      beats: tabBeats,
    };
  });

  const styleLabel =
    styleMode === "power"
      ? "Power Chord"
      : styleMode === "arpeggio"
      ? "Arpeggio"
      : "Rhythm Guitar";

  return {
    id: `synced-${styleMode}`,
    name: `Synced Tab (${styleLabel})`,
    instrument: styleLabel,
    strings: STANDARD_STRINGS,
    tuningMidi: STANDARD_TUNING_MIDI,
    capo,
    measures,
  };
}

function parseTuningHeader(tuningLabel?: string): {
  strings: string[];
  tuningMidi: number[];
} {
  const low = (tuningLabel || "").toLowerCase();
  if (low.includes("drop d")) {
    return {
      strings: ["e", "B", "G", "D", "A", "D"],
      tuningMidi: [64, 59, 55, 50, 45, 38],
    };
  }
  if (low.includes("half") || low.includes("eb") || low.includes("d#")) {
    return {
      strings: ["eb", "Bb", "Gb", "Db", "Ab", "Eb"],
      tuningMidi: [63, 58, 54, 49, 44, 39],
    };
  }
  return {
    strings: STANDARD_STRINGS,
    tuningMidi: STANDARD_TUNING_MIDI,
  };
}

const SECTION_LINE_RE = /^\[([^\]]{2,40})\]$/;
const TAB_STAFF_LINE_RE = /^\s*([A-Ga-g][#b]?)\s*\|([-0-9xXhHpPbBsS/\\~^()*|.\s]+)\|?\s*$/;
const CHORD_LINE_TOKEN_RE = /^(?:[A-G](?:#|b)?(?:m|maj7|m7|dim|aug|sus[24]?|add9|7|6|5)?(?:\/[A-G](?:#|b)?)?)$/;

function looksLikeChordBanner(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.includes("|") || trimmed.length > 100) return false;
  const tokens = trimmed.split(/\s+/);
  if (tokens.length === 0 || tokens.length > 14) return false;
  const matched = tokens.filter((t) => CHORD_LINE_TOKEN_RE.test(t)).length;
  return matched >= 1 && matched / tokens.length >= 0.6;
}

function splitStaffLineByMeasures(line: string): { prefix: string; segments: string[] } | null {
  const firstPipe = line.indexOf("|");
  if (firstPipe < 0) return null;
  const prefix = line.slice(0, firstPipe).trim().slice(0, 2) || "e";
  let body = line.slice(firstPipe + 1);
  if (body.endsWith("|")) {
    body = body.slice(0, -1);
  }
  // Double bars || collapse to empty segment; filter empty segments out
  const segments = body.split("|").map((s) => s).filter((s) => s.length >= 2);
  if (segments.length === 0) return null;
  return { prefix, segments };
}

function parseAsciiMeasureColumns(
  sixSegments: string[],
  measureNumber: number,
  marker: string | undefined,
  pendingChords: { col: number; chord: string }[]
): TabBeat[] {
  const maxLen = Math.max(...sixSegments.map((s) => s.length), 1);
  const cols: { col: number; notes: TabNote[] }[] = [];

  // Track string-wise digits already consumed (for 2-digit frets like 12, 14)
  const consumed: boolean[][] = sixSegments.map(() => new Array(maxLen).fill(false));

  for (let c = 0; c < maxLen; c++) {
    const colNotes: TabNote[] = [];

    for (let s = 0; s < 6; s++) {
      if (consumed[s][c]) continue;
      const seg = sixSegments[s] || "";
      const ch = seg[c] ?? "-";

      if (ch >= "0" && ch <= "9") {
        let fretStr = ch;
        const nextCh = seg[c + 1] ?? "";
        if (nextCh >= "0" && nextCh <= "9") {
          const val2 = parseInt(ch + nextCh, 10);
          if (val2 <= 24) {
            fretStr = ch + nextCh;
            consumed[s][c + 1] = true;
          }
        }
        const fretNum = parseInt(fretStr, 10);
        const afterIdx = c + fretStr.length;
        const afterCh = seg[afterIdx] ?? "";
        const beforeCh = c > 0 ? seg[c - 1] ?? "" : "";

        const note: TabNote = { string: s, fret: fretNum };
        if (beforeCh === "h" || beforeCh === "p" || afterCh === "h" || afterCh === "p") {
          note.hammer = true;
        }
        if (afterCh === "/" || beforeCh === "/") {
          note.slide = "up";
        } else if (afterCh === "\\" || beforeCh === "\\") {
          note.slide = "down";
        }
        if (afterCh === "b" || afterCh === "^") {
          note.bend = 2;
        }
        if (afterCh === "~") {
          note.vibrato = true;
        }
        if (beforeCh === "(" && seg[afterIdx] === ")") {
          note.ghost = true;
        }
        if (beforeCh === "<" && seg[afterIdx] === ">") {
          note.harmonic = true;
        }
        colNotes.push(note);
      } else if (ch === "x" || ch === "X") {
        colNotes.push({ string: s, fret: "x" });
      }
    }

    if (colNotes.length > 0) {
      cols.push({ col: c, notes: colNotes });
    }
  }

  if (cols.length === 0) {
    return [
      {
        id: `ug-m${measureNumber}-rest`,
        duration: 1,
        rest: true,
        chord: pendingChords[0]?.chord,
        startSec: 0,
        endSec: 1,
        notes: [],
      },
    ];
  }

  // Group into beat durations from column density within the measure
  const dur: 4 | 8 | 16 =
    cols.length <= 4 ? 4 : cols.length <= 8 ? 8 : 16;

  return cols.map((entry, idx) => {
    // Attach chord annotation closest in X position
    let chordHere: string | undefined;
    if (idx === 0 && pendingChords.length > 0) {
      chordHere = pendingChords[0].chord;
    } else if (pendingChords.length > 1) {
      const approx = pendingChords.find(
        (pc) => Math.abs(pc.col - entry.col) <= 2 && idx > 0
      );
      if (approx) chordHere = approx.chord;
    }
    if (!marker && idx === 0 && chordHere) {
      // keep chordHere
    }
    return {
      id: `ug-m${measureNumber}-b${idx}`,
      duration: dur,
      chord: chordHere,
      startSec: 0,
      endSec: 0,
      notes: entry.notes,
    };
  });
}

/**
 * Parse Ultimate Guitar plain-text ASCII guitar tabs into Songsterr-renderable TabTrack.
 * Returns null if fewer than 2 valid 6-string measures are detected.
 */
export function parseAsciiTabToTrack(
  content: string,
  title: string,
  tuningLabel?: string,
  capo = 0,
  songDuration = 0
): TabTrack | null {
  if (!content || content.trim().length < 20) return null;

  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const { strings, tuningMidi } = parseTuningHeader(tuningLabel);

  const measures: TabMeasure[] = [];
  let pendingSection: string | undefined;
  let pendingChords: { col: number; chord: string }[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    const secMatch = trimmed.match(SECTION_LINE_RE);
    if (secMatch) {
      pendingSection = secMatch[1].trim();
      i++;
      continue;
    }

    if (looksLikeChordBanner(line)) {
      pendingChords = [];
      const regex = /\S+/g;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(line)) !== null) {
        if (CHORD_LINE_TOKEN_RE.test(m[0])) {
          pendingChords.push({ col: m.index, chord: m[0] });
        }
      }
      i++;
      continue;
    }

    // Check for a 6-line guitar tab block starting at i
    if (i + 5 < lines.length && TAB_STAFF_LINE_RE.test(line)) {
      const block = lines.slice(i, i + 6);
      const allTabLines = block.every((l) => TAB_STAFF_LINE_RE.test(l));
      if (allTabLines) {
        const splitLines = block.map(splitStaffLineByMeasures);
        if (splitLines.every((s) => s !== null)) {
          const parsedLines = splitLines as { prefix: string; segments: string[] }[];
          const mCount = Math.min(...parsedLines.map((p) => p.segments.length));

          for (let mIdx = 0; mIdx < mCount; mIdx++) {
            const sixSegs = parsedLines.map((p) => p.segments[mIdx]);
            const mNumber = measures.length + 1;
            const beats = parseAsciiMeasureColumns(
              sixSegs,
              mNumber,
              mIdx === 0 ? pendingSection : undefined,
              mIdx === 0 ? pendingChords : []
            );

            measures.push({
              number: mNumber,
              timeSignature: measures.length === 0 ? [4, 4] : undefined,
              marker: mIdx === 0 ? pendingSection : undefined,
              startSec: 0,
              endSec: 0,
              beats,
            });
          }

          pendingSection = undefined;
          pendingChords = [];
          i += 6;
          continue;
        }
      }
    }

    i++;
  }

  if (measures.length < 2) return null;

  // Proportionally spread timestamps over songDuration (fallback: 2.0s/measure)
  const totalSec = songDuration > 10 ? songDuration : measures.length * 2.0;
  const secPerMeasure = totalSec / measures.length;

  measures.forEach((m, idx) => {
    m.startSec = idx * secPerMeasure;
    m.endSec = (idx + 1) * secPerMeasure;
    const btCount = Math.max(1, m.beats.length);
    const step = secPerMeasure / btCount;
    m.beats.forEach((b, bIdx) => {
      b.startSec = m.startSec + bIdx * step;
      b.endSec = bIdx === btCount - 1 ? m.endSec : m.startSec + (bIdx + 1) * step;
    });
  });

  return {
    id: "ug-parsed-guitar",
    name: title || "Ultimate Guitar Tab",
    instrument: "Guitar Tab",
    strings,
    tuningMidi,
    capo,
    measures,
  };
}

/**
 * Shift all played frets on a TabTrack by `semitones` (for Transpose / Capo display).
 * Keeps frets inside 0..20 and cleanly moves notes to adjacent strings when out of range.
 */
export function shiftTrackBySemitones(track: TabTrack, semitones: number): TabTrack {
  if (!semitones) return track;
  const tuning = track.tuningMidi;
  const numStrings = tuning.length;

  const shiftNotePos = (sIdx: number, fret: number): { string: number; fret: number } => {
    const newFretDirect = fret + semitones;
    if (newFretDirect >= 0 && newFretDirect <= 19) {
      return { string: sIdx, fret: newFretDirect };
    }
    const baseMidi = tuning[sIdx] ?? 55;
    const targetMidi = baseMidi + fret + semitones;
    let bestS = sIdx;
    let bestF = newFretDirect;
    let bestDist = 999;

    for (let candS = 0; candS < numStrings; candS++) {
      const f = targetMidi - tuning[candS];
      if (f >= 0 && f <= 20) {
        const dist = Math.abs(candS - sIdx) * 3 + Math.abs(f - 7);
        if (dist < bestDist) {
          bestDist = dist;
          bestS = candS;
          bestF = f;
        }
      }
    }
    return {
      string: bestS,
      fret: Math.max(0, Math.min(24, bestF)),
    };
  };

  return {
    ...track,
    measures: track.measures.map((m) => ({
      ...m,
      beats: m.beats.map((b) => ({
        ...b,
        chord: b.chord ? transposeChord(b.chord, semitones, false) : undefined,
        notes: b.notes.map((n) => {
          if (typeof n.fret !== "number") return n;
          const pos = shiftNotePos(n.string, n.fret);
          return { ...n, string: pos.string, fret: pos.fret };
        }),
      })),
    })),
  };
}
