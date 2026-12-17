import type { GuitarProTabData, MelodyTabData } from "@/lib/tabSheet";
export type { GuitarProTabData, MelodyTabData } from "@/lib/tabSheet";

// Use relative `/api/...` by default so Next.js proxies cleanly on localhost, LAN, and Cloudflare Tunnel HTTPS!
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || "";

export type StemName = "vocals" | "guitar" | "bass" | "drums" | "piano" | "other";

export const STEM_ORDER: StemName[] = [
  "vocals",
  "guitar",
  "bass",
  "drums",
  "piano",
  "other",
];

export interface ChordBeat {
  index: number;
  bar: number;
  beatInBar: number;
  start: number;
  end: number;
  chord: string;
  confidence: number;
  subSteps?: [string, string];
  energy?: number;
  fillRole?: "guitar" | "piano" | "band" | "rest";
}

export interface InternetChordMatch {
  found: boolean;
  verified: boolean;
  source?: string | null;
  matchedTitle?: string | null;
  url?: string | null;
  internetCapo: number;
  recommendedCapo: number;
  rawBarrePct: number;
  easyBarrePct: number;
  internetChords?: string[];
}

export interface SongSection {
  id: string;
  label: string;
  kind:
    | "intro"
    | "verse"
    | "pre-chorus"
    | "chorus"
    | "interlude"
    | "solo"
    | "bridge"
    | "outro";
  startBar: number;
  endBar: number;
  startTime: number;
  endTime: number;
}

export interface LyricLine {
  time: number;
  endTime: number;
  text: string;
}

export interface LyricsData {
  found: boolean;
  synced: boolean;
  lyricsVersion?: number;
  romajiMode?: "native" | "converted";
  autoOffsetSec?: number;
  source?: string;
  trackName?: string;
  artistName?: string;
  lines: LyricLine[];
  plainText?: string;
  sections?: SongSection[];
}

export interface GuitarTabData {
  found: boolean;
  tabVersion?: number;
  source?: string;
  matchedTitle?: string;
  url?: string;
  tuning?: string;
  capo?: number;
  difficulty?: string;
  votes?: number;
  content: string;
}

export interface SongMetadata {
  id: string;
  title: string;
  originalFilename: string;
  createdAt: number;
  processingSeconds: number;
  stems: StemName[];
  waveform: number[];
  bpm: number;
  timeSignature: string;
  beatsPerBar: number;
  key: string;
  useFlats: boolean;
  duration: number;
  tuningCents: number;
  rhythmVersion?: number;
  internetMatch?: InternetChordMatch;
  sections?: SongSection[];
  lyrics?: LyricsData;
  guitarTab?: GuitarTabData | null;
  hasGpTab?: boolean;
  uniqueChords: string[];
  beats: ChordBeat[];
  source?: string;
  mode?: "stems" | "youtube-stream";
  hasStems?: boolean;
  youtubeId?: string;
  youtubeUrl?: string;
  channel?: string;
  thumbnail?: string;
}

export interface SongSummary {
  id: string;
  title: string;
  bpm: number;
  key: string;
  duration: number;
  createdAt: number;
  uniqueChords: string[];
  mode?: "stems" | "youtube-stream";
  hasStems?: boolean;
  youtubeId?: string;
  thumbnail?: string;
  channel?: string;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channel: string;
  duration: number;
  thumbnail: string;
  url: string;
  cachedSongId: string | null;
  cachedHasStems?: boolean;
}

export interface YouTubeImportResponse {
  alreadyProcessed: boolean;
  songId: string;
  jobId?: string;
  title?: string;
  song?: SongMetadata;
}

export interface JobStatus {
  jobId: string;
  songId: string;
  title: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  message: string;
  error?: string;
  song?: SongMetadata;
}

export interface HealthResponse {
  status: string;
  cudaAvailable: boolean;
  gpuName: string | null;
  stems: StemName[];
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/api/health`);
  if (!res.ok) throw new Error("Backend tidak merespons");
  return res.json();
}

export async function fetchSongs(): Promise<SongSummary[]> {
  const res = await fetch(`${API_BASE}/api/songs`);
  if (!res.ok) throw new Error("Gagal mengambil daftar lagu");
  return res.json();
}

export async function fetchSong(songId: string): Promise<SongMetadata> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}`);
  if (!res.ok) throw new Error("Gagal mengambil detail lagu");
  return res.json();
}

export async function uploadSongFile(
  file: File
): Promise<{ jobId: string; songId: string; title: string }> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/songs/upload`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Upload audio gagal");
  }
  return res.json();
}

export async function fetchJobStatus(jobId: string): Promise<JobStatus> {
  const res = await fetch(`${API_BASE}/api/jobs/${jobId}`);
  if (!res.ok) throw new Error("Gagal cek status proses");
  return res.json();
}

export async function createDemoSong(): Promise<SongMetadata> {
  const res = await fetch(`${API_BASE}/api/songs/demo`, { method: "POST" });
  if (!res.ok) throw new Error("Gagal membuat lagu demo");
  return res.json();
}

export async function searchYouTubeSongs(
  query: string
): Promise<YouTubeSearchResult[]> {
  const res = await fetch(
    `${API_BASE}/api/youtube/search?q=${encodeURIComponent(query)}`
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Gagal mencari lagu di YouTube");
  }
  const data = await res.json();
  return data.results || [];
}

export async function importYouTubeSong(
  item: Pick<YouTubeSearchResult, "videoId" | "title" | "channel" | "thumbnail">,
  mode: "fast" | "stems" = "fast"
): Promise<YouTubeImportResponse> {
  const res = await fetch(`${API_BASE}/api/songs/youtube`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...item, mode }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Gagal mengimpor lagu YouTube");
  }
  return res.json();
}

export async function upgradeSongToStems(
  songId: string
): Promise<YouTubeImportResponse> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/separate-stems`, {
    method: "POST",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Gagal memulai pemisahan 6-Stem AI");
  }
  return res.json();
}

export async function clearSongStemsCache(songId: string): Promise<SongMetadata> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/stems`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Gagal menghapus cache audio stem");
  }
  return res.json();
}

export async function deleteSong(songId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("Gagal menghapus lagu");
}

export async function updateSongChords(
  songId: string,
  updates: { index: number; chord: string }[]
): Promise<SongMetadata> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/chords`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ updates }),
  });
  if (!res.ok) throw new Error("Gagal menyimpan perubahan chord");
  return res.json();
}

export async function reanalyzeSongRhythm(
  songId: string
): Promise<SongMetadata> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/reanalyze-rhythm`, {
    method: "POST",
  });
  if (!res.ok) throw new Error("Gagal memindai ulang chord ritmik");
  return res.json();
}

export async function optimizeSongWithInternet(
  songId: string
): Promise<SongMetadata> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/optimize-internet`, {
    method: "POST",
  });
  if (!res.ok) throw new Error("Gagal membandingkan chord dengan internet");
  return res.json();
}

export async function fetchSongLyrics(songId: string): Promise<LyricsData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/lyrics`);
  if (!res.ok) throw new Error("Gagal memuat lirik lagu");
  return res.json();
}

export async function searchSongLyrics(
  songId: string,
  query: string
): Promise<LyricsData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/lyrics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error("Gagal mencari lirik lagu");
  return res.json();
}

export async function fetchSongTab(songId: string): Promise<GuitarTabData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab`);
  if (!res.ok) throw new Error("Gagal memuat guitar tab");
  return res.json();
}

export async function searchSongTab(
  songId: string,
  query: string
): Promise<GuitarTabData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error("Gagal mencari guitar tab");
  return res.json();
}

export async function fetchSongGpTab(songId: string): Promise<GuitarProTabData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab/gp`);
  if (!res.ok) throw new Error("Gagal memuat file Guitar Pro");
  return res.json();
}

export async function uploadSongGpTab(
  songId: string,
  file: File
): Promise<GuitarProTabData> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab/upload-gp`, {
    method: "POST",
    body: fd,
  });
  if (!res.ok) {
    let detail = "Gagal membaca file Guitar Pro";
    try {
      const errData = await res.json();
      if (errData?.detail) detail = String(errData.detail);
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function deleteSongGpTab(songId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab/gp`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("Gagal menghapus Guitar Pro tab");
}

export async function fetchSongMelodyTab(songId: string): Promise<MelodyTabData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab/melody`);
  if (!res.ok) throw new Error("Gagal mengekstrak tab melodi");
  return res.json();
}

export async function reanalyzeSongMelodyTab(songId: string): Promise<MelodyTabData> {
  const res = await fetch(`${API_BASE}/api/songs/${songId}/tab/melody`, {
    method: "POST",
  });
  if (!res.ok) throw new Error("Gagal memindai ulang tab melodi");
  return res.json();
}

export function getStemAudioUrl(songId: string, stem: StemName | "original"): string {
  return `${API_BASE}/api/songs/${songId}/stems/${stem}`;
}
