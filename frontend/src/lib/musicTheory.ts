export const SHARP_NOTES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

export const FLAT_NOTES = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
] as const;

const NOTE_TO_INDEX: Record<string, number> = {
  C: 0,
  "B#": 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

export interface ParsedChord {
  raw: string;
  isNoChord: boolean;
  rootIndex: number;
  rootName: string;
  quality: string;
  bassIndex: number | null;
}

export function parseChord(chord: string): ParsedChord {
  const trimmed = (chord || "").trim();
  if (!trimmed || trimmed === "N" || trimmed === "N.C." || trimmed === "-") {
    return {
      raw: "N",
      isNoChord: true,
      rootIndex: -1,
      rootName: "N",
      quality: "",
      bassIndex: null,
    };
  }

  const [mainPart, bassPart] = trimmed.split("/");
  const match = mainPart.match(/^([A-G][#b]?)(.*)$/);
  if (!match) {
    return {
      raw: trimmed,
      isNoChord: true,
      rootIndex: -1,
      rootName: trimmed,
      quality: "",
      bassIndex: null,
    };
  }

  const rootName = match[1];
  const quality = match[2] || "";
  const rootIndex = NOTE_TO_INDEX[rootName] ?? -1;
  const bassIndex =
    bassPart && NOTE_TO_INDEX[bassPart] !== undefined
      ? NOTE_TO_INDEX[bassPart]
      : null;

  return {
    raw: trimmed,
    isNoChord: rootIndex < 0,
    rootIndex,
    rootName,
    quality,
    bassIndex,
  };
}

export function shiftNoteIndex(index: number, semitones: number): number {
  return (((index + semitones) % 12) + 12) % 12;
}

export function transposeChord(
  chord: string,
  semitones: number,
  preferFlats = false
): string {
  const parsed = parseChord(chord);
  if (parsed.isNoChord) return "N";
  if (semitones === 0) return chord;

  const scale = preferFlats ? FLAT_NOTES : SHARP_NOTES;
  const newRoot = scale[shiftNoteIndex(parsed.rootIndex, semitones)];
  let result = `${newRoot}${parsed.quality}`;
  if (parsed.bassIndex !== null) {
    const newBass = scale[shiftNoteIndex(parsed.bassIndex, semitones)];
    result += `/${newBass}`;
  }
  return result;
}

export function transposeKeyLabel(
  keyLabel: string,
  semitones: number,
  preferFlats = false
): string {
  const parts = keyLabel.split(" ");
  if (parts.length < 2) return keyLabel;
  const rootIdx = NOTE_TO_INDEX[parts[0]];
  if (rootIdx === undefined) return keyLabel;
  const scale = preferFlats ? FLAT_NOTES : SHARP_NOTES;
  return `${scale[shiftNoteIndex(rootIdx, semitones)]} ${parts.slice(1).join(" ")}`;
}

/** Simplify 7th / maj7 / m7 / sus / slash chords down to basic Major or Minor triads */
export function simplifyChordQuality(chord: string): string {
  const parsed = parseChord(chord);
  if (parsed.isNoChord) return "N";
  const q = parsed.quality.toLowerCase();
  const isMinor = q.startsWith("m") && !q.startsWith("maj");
  return isMinor ? `${parsed.rootName}m` : parsed.rootName;
}

/**
 * Collapse each bar to 1 dominant basic chord (1 bar = 1 chord) for easy play-along.
 */
export function simplifyBeatsToOnePerBar<
  T extends { chord: string; confidence?: number }
>(beats: T[], beatsPerBar = 4): T[] {
  const result: T[] = [];
  for (let i = 0; i < beats.length; i += beatsPerBar) {
    const barBeats = beats.slice(i, i + beatsPerBar);
    const scores = new Map<string, number>();
    let nonEmptyCount = 0;

    barBeats.forEach((b, idxInBar) => {
      const simple = simplifyChordQuality(b.chord);
      if (simple !== "N") nonEmptyCount++;
      const weight = (idxInBar === 0 ? 1.35 : 1.0) * (b.confidence ?? 0.8);
      scores.set(simple, (scores.get(simple) || 0) + weight);
    });

    let bestChord = "N";
    let bestScore = -1;
    for (const [ch, sc] of scores.entries()) {
      if (ch === "N" && nonEmptyCount >= Math.ceil(barBeats.length / 2)) {
        continue;
      }
      if (sc > bestScore) {
        bestScore = sc;
        bestChord = ch;
      }
    }

    for (const b of barBeats) {
      result.push({ ...b, chord: bestChord });
    }
  }
  return result;
}

/**
 * Rescale beat grid density by 0.5x (half-time) or 2x (double-time) instantaneously
 * without changing audio playback speed.
 */
export function rescaleBeatGrid<
  T extends {
    index: number;
    bar: number;
    beatInBar: number;
    start: number;
    end: number;
    chord: string;
    confidence: number;
  }
>(beats: T[], factor: 0.5 | 1 | 2, beatsPerBar = 4): T[] {
  if (factor === 1 || beats.length === 0) return beats;

  const out: T[] = [];
  if (factor === 2) {
    // Split every beat into 2 equal half-beats (double-time feel)
    let idx = 0;
    for (const b of beats) {
      const mid = Number(((b.start + b.end) / 2).toFixed(3));
      out.push({
        ...b,
        index: idx,
        bar: Math.floor(idx / beatsPerBar) + 1,
        beatInBar: (idx % beatsPerBar) + 1,
        start: b.start,
        end: mid,
      });
      idx++;
      out.push({
        ...b,
        index: idx,
        bar: Math.floor(idx / beatsPerBar) + 1,
        beatInBar: (idx % beatsPerBar) + 1,
        start: mid,
        end: b.end,
      });
      idx++;
    }
    return out;
  }

  // factor === 0.5: merge every 2 beats into 1 beat (half-time feel)
  let idx = 0;
  for (let i = 0; i < beats.length; i += 2) {
    const first = beats[i];
    const second = beats[i + 1];
    out.push({
      ...first,
      index: idx,
      bar: Math.floor(idx / beatsPerBar) + 1,
      beatInBar: (idx % beatsPerBar) + 1,
      start: first.start,
      end: second ? second.end : first.end,
    });
    idx++;
  }
  return out;
}

/**
 * Rebuild beat grid for a user-chosen BPM (via Tap Tempo or manual entry)
 * and optional phase anchor, mapping each new beat to the chord sounding at that timestamp.
 */
export function remapBeatsToCustomBpm<
  T extends {
    index: number;
    bar: number;
    beatInBar: number;
    start: number;
    end: number;
    chord: string;
    confidence: number;
  }
>(
  sourceBeats: T[],
  duration: number,
  customBpm: number,
  phaseAnchorSec: number | null,
  beatsPerBar = 4
): T[] {
  if (sourceBeats.length === 0 || customBpm < 40 || customBpm > 260) {
    return sourceBeats;
  }
  const period = 60 / customBpm;
  const rawAnchor = phaseAnchorSec !== null ? phaseAnchorSec : sourceBeats[0].start;
  const startPhase = ((rawAnchor % period) + period) % period;

  const findSourceAt = (t: number): T => {
    let lo = 0;
    let hi = sourceBeats.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sourceBeats[mid].start <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return sourceBeats[ans];
  };

  const out: T[] = [];
  let idx = 0;
  for (let t = startPhase; t < duration - 0.05; t += period) {
    const tEnd = Math.min(duration, t + period);
    const midT = (t + tEnd) * 0.5;
    const src = findSourceAt(midT);
    out.push({
      ...src,
      index: idx,
      bar: Math.floor(idx / beatsPerBar) + 1,
      beatInBar: (idx % beatsPerBar) + 1,
      start: Number(t.toFixed(3)),
      end: Number(tEnd.toFixed(3)),
    });
    idx++;
  }
  return out;
}

/**
 * Shift bar downbeat alignment by 0..(beatsPerBar-1) beats so Beat 1 lands on real chord changes.
 */
export function shiftBarDownbeat<
  T extends {
    index: number;
    bar: number;
    beatInBar: number;
  }
>(beats: T[], shiftBeats: number, beatsPerBar = 4): T[] {
  const s = ((shiftBeats % beatsPerBar) + beatsPerBar) % beatsPerBar;
  if (s === 0 || beats.length <= s) return beats;
  return beats.slice(s).map((b, idx) => ({
    ...b,
    index: idx,
    bar: Math.floor(idx / beatsPerBar) + 1,
    beatInBar: (idx % beatsPerBar) + 1,
  }));
}

// Easy open guitar shapes that beginners & acoustic players love
const EASY_GUITAR_SHAPES = new Set([
  "C",
  "D",
  "E",
  "G",
  "A",
  "Am",
  "Dm",
  "Em",
  "A7",
  "D7",
  "E7",
  "G7",
  "C7",
  "Am7",
  "Em7",
  "Dm7",
  "Cmaj7",
  "Gmaj7",
]);

/**
 * Recommends the easiest Capo fret (0..7) so the guitarist plays maximum open chords.
 */
export function recommendEasyCapo(
  chords: string[]
): { capo: number; easyRatio: number } {
  const valid = chords.filter((c) => c && c !== "N");
  if (valid.length === 0) return { capo: 0, easyRatio: 1 };

  let bestCapo = 0;
  let bestScore = -1;

  for (let capo = 0; capo <= 7; capo++) {
    let easyCount = 0;
    for (const c of valid) {
      // Capo N lowers the played shape by N semitones
      const playedSharp = transposeChord(c, -capo, false);
      const playedFlat = transposeChord(c, -capo, true);
      if (EASY_GUITAR_SHAPES.has(playedSharp) || EASY_GUITAR_SHAPES.has(playedFlat)) {
        easyCount++;
      }
    }
    const ratio = easyCount / valid.length;
    // Slight preference for lower capo if tied
    const score = ratio - capo * 0.008;
    if (score > bestScore) {
      bestScore = score;
      bestCapo = capo;
    }
  }

  let bestEasy = 0;
  for (const c of valid) {
    const playedSharp = transposeChord(c, -bestCapo, false);
    const playedFlat = transposeChord(c, -bestCapo, true);
    if (EASY_GUITAR_SHAPES.has(playedSharp) || EASY_GUITAR_SHAPES.has(playedFlat)) {
      bestEasy++;
    }
  }

  return { capo: bestCapo, easyRatio: bestEasy / valid.length };
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * In Guitar Rhythm Replacement mode, fill short mid-song "N" gaps (<= 4 beats
 * between audible chords) with the preceding chord and tag fillRole="band" so the
 * guitarist keeps strumming smoothly without awkward dead beats.
 */
export function fillSilentGapsForRhythmCover<
  T extends { chord: string; fillRole?: "guitar" | "piano" | "band" | "rest" }
>(beats: T[]): T[] {
  if (beats.length === 0) return beats;
  const out = beats.map((b) => ({ ...b }));
  const n = out.length;

  let i = 0;
  while (i < n) {
    if (out[i].chord !== "N") {
      i++;
      continue;
    }
    let j = i;
    while (j < n && out[j].chord === "N") {
      j++;
    }
    const gapLen = j - i;
    const hasPrev = i > 0 && out[i - 1].chord !== "N";
    const hasNext = j < n && out[j].chord !== "N";

    if (hasPrev && hasNext && gapLen <= 4) {
      const carryChord = out[i - 1].chord;
      for (let k = i; k < j; k++) {
        out[k].chord = carryChord;
        out[k].fillRole = "band";
      }
    }
    i = j;
  }
  return out;
}

export const COMMON_CHORD_OPTIONS = [
  "N",
  "C", "Cm", "C7", "Cmaj7", "Cm7",
  "C#", "C#m", "Db",
  "D", "Dm", "D7", "Dmaj7", "Dm7",
  "Eb", "Ebm", "D#m",
  "E", "Em", "E7", "Em7",
  "F", "Fm", "F7", "Fmaj7",
  "F#", "F#m", "F#7",
  "G", "Gm", "G7", "Gmaj7",
  "Ab", "G#m",
  "A", "Am", "A7", "Amaj7", "Am7",
  "Bb", "Bbm", "Bb7",
  "B", "Bm", "B7",
];
