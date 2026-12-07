import { parseChord, SHARP_NOTES } from "./musicTheory";

export interface GuitarVoicing {
  name: string;
  /** Fret numbers from low E (string 6) to high e (string 1). -1 = muted, 0 = open */
  frets: [number, number, number, number, number, number];
  /** Finger numbers 1-4 (0 = open or muted) */
  fingers: [number, number, number, number, number, number];
  /** First visible fret on diagram (1 = open position with nut) */
  baseFret: number;
  /** Optional barre info */
  barre?: {
    fret: number;
    fromString: number; // 0 = low E, 5 = high e
    toString: number;
    finger: number;
  };
  label?: string;
}

const CHORD_DB: Record<string, GuitarVoicing[]> = {
  // === C ===
  C: [
    { name: "C", frets: [-1, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0], baseFret: 1, label: "Open" },
    { name: "C", frets: [-1, 3, 5, 5, 5, 3], fingers: [0, 1, 2, 3, 4, 1], baseFret: 3, barre: { fret: 3, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  Cm: [
    { name: "Cm", frets: [-1, 3, 5, 5, 4, 3], fingers: [0, 1, 3, 4, 2, 1], baseFret: 3, barre: { fret: 3, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
    { name: "Cm", frets: [8, 10, 10, 8, 8, 8], fingers: [1, 3, 4, 1, 1, 1], baseFret: 8, barre: { fret: 8, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  C7: [
    { name: "C7", frets: [-1, 3, 2, 3, 1, 0], fingers: [0, 3, 2, 4, 1, 0], baseFret: 1, label: "Open" },
  ],
  Cmaj7: [
    { name: "Cmaj7", frets: [-1, 3, 2, 0, 0, 0], fingers: [0, 3, 2, 0, 0, 0], baseFret: 1, label: "Open" },
  ],
  Cm7: [
    { name: "Cm7", frets: [-1, 3, 5, 3, 4, 3], fingers: [0, 1, 3, 1, 2, 1], baseFret: 3, barre: { fret: 3, fromString: 1, toString: 5, finger: 1 }, label: "Barre" },
  ],

  // === C# / Db ===
  "C#": [
    { name: "C#", frets: [-1, 4, 6, 6, 6, 4], fingers: [0, 1, 2, 3, 4, 1], baseFret: 4, barre: { fret: 4, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  "C#m": [
    { name: "C#m", frets: [-1, 4, 6, 6, 5, 4], fingers: [0, 1, 3, 4, 2, 1], baseFret: 4, barre: { fret: 4, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  "C#7": [
    { name: "C#7", frets: [-1, 4, 6, 4, 6, 4], fingers: [0, 1, 3, 1, 4, 1], baseFret: 4, barre: { fret: 4, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],

  // === D ===
  D: [
    { name: "D", frets: [-1, -1, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2], baseFret: 1, label: "Open" },
    { name: "D", frets: [-1, 5, 7, 7, 7, 5], fingers: [0, 1, 2, 3, 4, 1], baseFret: 5, barre: { fret: 5, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  Dm: [
    { name: "Dm", frets: [-1, -1, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1], baseFret: 1, label: "Open" },
    { name: "Dm", frets: [-1, 5, 7, 7, 6, 5], fingers: [0, 1, 3, 4, 2, 1], baseFret: 5, barre: { fret: 5, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  D7: [
    { name: "D7", frets: [-1, -1, 0, 2, 1, 2], fingers: [0, 0, 0, 2, 1, 3], baseFret: 1, label: "Open" },
  ],
  Dmaj7: [
    { name: "Dmaj7", frets: [-1, -1, 0, 2, 2, 2], fingers: [0, 0, 0, 1, 1, 1], baseFret: 1, barre: { fret: 2, fromString: 3, toString: 5, finger: 1 }, label: "Open" },
  ],
  Dm7: [
    { name: "Dm7", frets: [-1, -1, 0, 2, 1, 1], fingers: [0, 0, 0, 2, 1, 1], baseFret: 1, barre: { fret: 1, fromString: 4, toString: 5, finger: 1 }, label: "Open" },
  ],

  // === D# / Eb ===
  "D#": [
    { name: "Eb", frets: [-1, 6, 8, 8, 8, 6], fingers: [0, 1, 2, 3, 4, 1], baseFret: 6, barre: { fret: 6, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
    { name: "Eb", frets: [-1, -1, 1, 3, 4, 3], fingers: [0, 0, 1, 2, 4, 3], baseFret: 1, label: "High" },
  ],
  "D#m": [
    { name: "Ebm", frets: [-1, 6, 8, 8, 7, 6], fingers: [0, 1, 3, 4, 2, 1], baseFret: 6, barre: { fret: 6, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  "D#7": [
    { name: "Eb7", frets: [-1, 6, 8, 6, 8, 6], fingers: [0, 1, 3, 1, 4, 1], baseFret: 6, barre: { fret: 6, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],

  // === E ===
  E: [
    { name: "E", frets: [0, 2, 2, 1, 0, 0], fingers: [0, 2, 3, 1, 0, 0], baseFret: 1, label: "Open" },
    { name: "E", frets: [-1, 7, 9, 9, 9, 7], fingers: [0, 1, 2, 3, 4, 1], baseFret: 7, barre: { fret: 7, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  Em: [
    { name: "Em", frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0], baseFret: 1, label: "Open" },
    { name: "Em", frets: [-1, 7, 9, 9, 8, 7], fingers: [0, 1, 3, 4, 2, 1], baseFret: 7, barre: { fret: 7, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  E7: [
    { name: "E7", frets: [0, 2, 0, 1, 0, 0], fingers: [0, 2, 0, 1, 0, 0], baseFret: 1, label: "Open" },
  ],
  Emaj7: [
    { name: "Emaj7", frets: [0, 2, 1, 1, 0, 0], fingers: [0, 3, 1, 2, 0, 0], baseFret: 1, label: "Open" },
  ],
  Em7: [
    { name: "Em7", frets: [0, 2, 2, 0, 3, 0], fingers: [0, 1, 2, 0, 3, 0], baseFret: 1, label: "Open" },
  ],

  // === F ===
  F: [
    { name: "F", frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1], baseFret: 1, barre: { fret: 1, fromString: 0, toString: 5, finger: 1 }, label: "Barre" },
    { name: "F", frets: [-1, -1, 3, 2, 1, 1], fingers: [0, 0, 3, 2, 1, 1], baseFret: 1, barre: { fret: 1, fromString: 4, toString: 5, finger: 1 }, label: "Easy" },
  ],
  Fm: [
    { name: "Fm", frets: [1, 3, 3, 1, 1, 1], fingers: [1, 3, 4, 1, 1, 1], baseFret: 1, barre: { fret: 1, fromString: 0, toString: 5, finger: 1 }, label: "Barre" },
  ],
  F7: [
    { name: "F7", frets: [1, 3, 1, 2, 1, 1], fingers: [1, 3, 1, 2, 1, 1], baseFret: 1, barre: { fret: 1, fromString: 0, toString: 5, finger: 1 }, label: "Barre" },
  ],
  Fmaj7: [
    { name: "Fmaj7", frets: [-1, -1, 3, 2, 1, 0], fingers: [0, 0, 3, 2, 1, 0], baseFret: 1, label: "Open" },
  ],

  // === F# / Gb ===
  "F#": [
    { name: "F#", frets: [2, 4, 4, 3, 2, 2], fingers: [1, 3, 4, 2, 1, 1], baseFret: 2, barre: { fret: 2, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  "F#m": [
    { name: "F#m", frets: [2, 4, 4, 2, 2, 2], fingers: [1, 3, 4, 1, 1, 1], baseFret: 2, barre: { fret: 2, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  "F#7": [
    { name: "F#7", frets: [2, 4, 2, 3, 2, 2], fingers: [1, 3, 1, 2, 1, 1], baseFret: 2, barre: { fret: 2, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],

  // === G ===
  G: [
    { name: "G", frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3], baseFret: 1, label: "Open" },
    { name: "G", frets: [3, 2, 0, 0, 3, 3], fingers: [2, 1, 0, 0, 3, 4], baseFret: 1, label: "4-Finger" },
    { name: "G", frets: [3, 5, 5, 4, 3, 3], fingers: [1, 3, 4, 2, 1, 1], baseFret: 3, barre: { fret: 3, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  Gm: [
    { name: "Gm", frets: [3, 5, 5, 3, 3, 3], fingers: [1, 3, 4, 1, 1, 1], baseFret: 3, barre: { fret: 3, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  G7: [
    { name: "G7", frets: [3, 2, 0, 0, 0, 1], fingers: [3, 2, 0, 0, 0, 1], baseFret: 1, label: "Open" },
  ],
  Gmaj7: [
    { name: "Gmaj7", frets: [3, 2, 0, 0, 0, 2], fingers: [3, 1, 0, 0, 0, 2], baseFret: 1, label: "Open" },
  ],

  // === G# / Ab ===
  "G#": [
    { name: "Ab", frets: [4, 6, 6, 5, 4, 4], fingers: [1, 3, 4, 2, 1, 1], baseFret: 4, barre: { fret: 4, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  "G#m": [
    { name: "G#m", frets: [4, 6, 6, 4, 4, 4], fingers: [1, 3, 4, 1, 1, 1], baseFret: 4, barre: { fret: 4, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  "G#7": [
    { name: "Ab7", frets: [4, 6, 4, 5, 4, 4], fingers: [1, 3, 1, 2, 1, 1], baseFret: 4, barre: { fret: 4, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],

  // === A ===
  A: [
    { name: "A", frets: [-1, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 2, 3, 0], baseFret: 1, label: "Open" },
    { name: "A", frets: [5, 7, 7, 6, 5, 5], fingers: [1, 3, 4, 2, 1, 1], baseFret: 5, barre: { fret: 5, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  Am: [
    { name: "Am", frets: [-1, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0], baseFret: 1, label: "Open" },
    { name: "Am", frets: [5, 7, 7, 5, 5, 5], fingers: [1, 3, 4, 1, 1, 1], baseFret: 5, barre: { fret: 5, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  A7: [
    { name: "A7", frets: [-1, 0, 2, 0, 2, 0], fingers: [0, 0, 2, 0, 3, 0], baseFret: 1, label: "Open" },
  ],
  Amaj7: [
    { name: "Amaj7", frets: [-1, 0, 2, 1, 2, 0], fingers: [0, 0, 2, 1, 3, 0], baseFret: 1, label: "Open" },
  ],
  Am7: [
    { name: "Am7", frets: [-1, 0, 2, 0, 1, 0], fingers: [0, 0, 2, 0, 1, 0], baseFret: 1, label: "Open" },
  ],

  // === A# / Bb ===
  "A#": [
    { name: "Bb", frets: [-1, 1, 3, 3, 3, 1], fingers: [0, 1, 2, 3, 4, 1], baseFret: 1, barre: { fret: 1, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
    { name: "Bb", frets: [6, 8, 8, 7, 6, 6], fingers: [1, 3, 4, 2, 1, 1], baseFret: 6, barre: { fret: 6, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  "A#m": [
    { name: "Bbm", frets: [-1, 1, 3, 3, 2, 1], fingers: [0, 1, 3, 4, 2, 1], baseFret: 1, barre: { fret: 1, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],
  "A#7": [
    { name: "Bb7", frets: [-1, 1, 3, 1, 3, 1], fingers: [0, 1, 3, 1, 4, 1], baseFret: 1, barre: { fret: 1, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
  ],

  // === B ===
  B: [
    { name: "B", frets: [-1, 2, 4, 4, 4, 2], fingers: [0, 1, 2, 3, 4, 1], baseFret: 2, barre: { fret: 2, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
    { name: "B", frets: [7, 9, 9, 8, 7, 7], fingers: [1, 3, 4, 2, 1, 1], baseFret: 7, barre: { fret: 7, fromString: 0, toString: 5, finger: 1 }, label: "E-Barre" },
  ],
  Bm: [
    { name: "Bm", frets: [-1, 2, 4, 4, 3, 2], fingers: [0, 1, 3, 4, 2, 1], baseFret: 2, barre: { fret: 2, fromString: 1, toString: 5, finger: 1 }, label: "A-Barre" },
    { name: "Bm", frets: [-1, -1, 4, 4, 3, 2], fingers: [0, 0, 3, 4, 2, 1], baseFret: 2, label: "Easy" },
  ],
  B7: [
    { name: "B7", frets: [-1, 2, 1, 2, 0, 2], fingers: [0, 2, 1, 3, 0, 4], baseFret: 1, label: "Open" },
  ],
  Bm7: [
    { name: "Bm7", frets: [-1, 2, 4, 2, 3, 2], fingers: [0, 1, 3, 1, 2, 1], baseFret: 2, barre: { fret: 2, fromString: 1, toString: 5, finger: 1 }, label: "Barre" },
  ],
};

/**
 * Generates an E-shape or A-shape barre voicing dynamically for any chord quality
 * not explicitly listed in CHORD_DB.
 */
function generateBarreFallback(chordName: string, rootIndex: number, quality: string): GuitarVoicing[] {
  // E-string root fret (E=4)
  const eFret = ((rootIndex - 4) + 12) % 12 || 12;
  const f = eFret <= 9 ? eFret : ((rootIndex - 9) + 12) % 12 || 12;
  const useEShape = eFret <= 9;

  const q = quality.toLowerCase();
  const isMinor = q.startsWith("m") && !q.startsWith("maj");
  const isMaj7 = q.includes("maj7");
  const is7 = !isMaj7 && q.includes("7");

  if (useEShape) {
    let frets: [number, number, number, number, number, number];
    let fingers: [number, number, number, number, number, number];
    if (isMinor && is7) {
      frets = [f, f + 2, f, f, f, f];
      fingers = [1, 3, 1, 1, 1, 1];
    } else if (isMinor) {
      frets = [f, f + 2, f + 2, f, f, f];
      fingers = [1, 3, 4, 1, 1, 1];
    } else if (is7) {
      frets = [f, f + 2, f, f + 1, f, f];
      fingers = [1, 3, 1, 2, 1, 1];
    } else {
      frets = [f, f + 2, f + 2, f + 1, f, f];
      fingers = [1, 3, 4, 2, 1, 1];
    }
    return [
      {
        name: chordName,
        frets,
        fingers,
        baseFret: f,
        barre: { fret: f, fromString: 0, toString: 5, finger: 1 },
        label: "Barre",
      },
    ];
  } else {
    let frets: [number, number, number, number, number, number];
    let fingers: [number, number, number, number, number, number];
    if (isMinor && is7) {
      frets = [-1, f, f + 2, f, f + 1, f];
      fingers = [0, 1, 3, 1, 2, 1];
    } else if (isMinor) {
      frets = [-1, f, f + 2, f + 2, f + 1, f];
      fingers = [0, 1, 3, 4, 2, 1];
    } else if (is7) {
      frets = [-1, f, f + 2, f, f + 2, f];
      fingers = [0, 1, 3, 1, 4, 1];
    } else {
      frets = [-1, f, f + 2, f + 2, f + 2, f];
      fingers = [0, 1, 2, 3, 4, 1];
    }
    return [
      {
        name: chordName,
        frets,
        fingers,
        baseFret: f,
        barre: { fret: f, fromString: 1, toString: 5, finger: 1 },
        label: "Barre",
      },
    ];
  }
}

export function getGuitarVoicings(chordName: string): GuitarVoicing[] {
  const parsed = parseChord(chordName);
  if (parsed.isNoChord) return [];

  const canonicalRoot = SHARP_NOTES[parsed.rootIndex];
  const key = `${canonicalRoot}${parsed.quality}`;

  if (CHORD_DB[key]) {
    return CHORD_DB[key].map((v) => ({ ...v, name: chordName }));
  }

  // Try base triad if extended quality isn't found
  const fallback = generateBarreFallback(chordName, parsed.rootIndex, parsed.quality);
  return fallback;
}
