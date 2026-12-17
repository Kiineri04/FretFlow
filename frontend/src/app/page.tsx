"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cpu,
  FolderOpen,
  Guitar,
  Keyboard,
  Leaf,
  Loader2,
  Sparkles,
  Upload,
  WifiOff,
  Youtube,
} from "lucide-react";
import {
  clearSongStemsCache,
  createDemoSong,
  deleteSong,
  deleteSongGpTab,
  fetchHealth,
  fetchJobStatus,
  fetchSong,
  fetchSongGpTab,
  fetchSongLyrics,
  fetchSongMelodyTab,
  fetchSongTab,
  fetchSongs,
  GuitarProTabData,
  GuitarTabData,
  HealthResponse,
  importYouTubeSong,
  JobStatus,
  LyricsData,
  MelodyTabData,
  optimizeSongWithInternet,
  reanalyzeSongMelodyTab,
  reanalyzeSongRhythm,
  searchSongLyrics,
  searchSongTab,
  SongMetadata,
  SongSection,
  SongSummary,
  StemName,
  updateSongChords,
  upgradeSongToStems,
  uploadSongFile,
  uploadSongGpTab,
  YouTubeSearchResult,
} from "@/lib/api";
import type { TabNote } from "@/lib/tabSheet";
import {
  fillSilentGapsForRhythmCover,
  recommendEasyCapo,
  remapBeatsToCustomBpm,
  rescaleBeatGrid,
  shiftBarDownbeat,
  simplifyBeatsToOnePerBar,
  simplifyChordQuality,
  transposeChord,
  transposeKeyLabel,
} from "@/lib/musicTheory";
import {
  createDefaultMixerState,
  MixerState,
  StemAudioEngine,
} from "@/lib/stemAudioEngine";
import { getGuitarVoicings } from "@/lib/guitarChords";
import ChordTimeline from "@/components/ChordTimeline";
import GuitarChordCard from "@/components/GuitarChordCard";
import LiveStageHud from "@/components/LiveStageHud";
import SongLibraryModal from "@/components/SongLibraryModal";
import StemMixer from "@/components/StemMixer";
import StrummingPatternBar, {
  getStepsForBar,
  recommendStrumPatternId,
  StrumStep,
} from "@/components/StrummingPatternBar";
import SyncedLyricsBar from "@/components/SyncedLyricsBar";
import TransportBar from "@/components/TransportBar";
import WaveformTimeline from "@/components/WaveformTimeline";
import YouTubeSearchBar from "@/components/YouTubeSearchBar";
import YouTubeVideoCard, {
  YouTubePlayerHandle,
} from "@/components/YouTubeVideoCard";

const ZERO_LEVELS: Record<StemName, number> = {
  vocals: 0,
  guitar: 0,
  bass: 0,
  drums: 0,
  piano: 0,
  other: 0,
};

export default function KordaStudioPage() {
  const engineRef = useRef<StemAudioEngine | null>(null);
  const ytPlayerRef = useRef<YouTubePlayerHandle | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [songs, setSongs] = useState<SongSummary[]>([]);
  const [activeSong, setActiveSong] = useState<SongMetadata | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);

  const [activeJob, setActiveJob] = useState<JobStatus | null>(null);
  const [pendingSong, setPendingSong] = useState<YouTubeSearchResult | null>(
    null
  );
  const [isCreatingDemo, setIsCreatingDemo] = useState(false);

  // Audio playback state
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioLoadProgress, setAudioLoadProgress] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1.0);

  // Guitar practice controls
  const [capo, setCapo] = useState(0);
  const [transpose, setTranspose] = useState(0);
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [simplifyChords, setSimplifyChords] = useState(false);
  const [easyChordMode, setEasyChordMode] = useState(false);
  const [gridMultiplier, setGridMultiplier] = useState<0.5 | 1 | 2>(1);
  const [customBpm, setCustomBpm] = useState<number | null>(null);
  const [customPhaseSec, setCustomPhaseSec] = useState<number | null>(null);
  const [barShift, setBarShift] = useState(0);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [strumPatternId, setStrumPatternId] = useState<string>("island");
  const [rhythmFillMode, setRhythmFillMode] = useState(true);
  const [isReanalyzingRhythm, setIsReanalyzingRhythm] = useState(false);
  const [isOptimizingInternet, setIsOptimizingInternet] = useState(false);
  const [lyrics, setLyrics] = useState<LyricsData | null>(null);
  const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);
  const [lyricsOffsetSec, setLyricsOffsetSec] = useState(0);
  const [timelineView, setTimelineView] = useState<"chords" | "tab">("chords");
  const [melodyTab, setMelodyTab] = useState<MelodyTabData | null>(null);
  const [isLoadingMelodyTab, setIsLoadingMelodyTab] = useState(false);
  const [guitarTab, setGuitarTab] = useState<GuitarTabData | null>(null);
  const [isLoadingTab, setIsLoadingTab] = useState(false);
  const [gpTab, setGpTab] = useState<GuitarProTabData | null>(null);
  const [isLoadingGpTab, setIsLoadingGpTab] = useState(false);
  const activeSongIdRef = useRef<string | null>(null);
  const loadGenRef = useRef(0);
  const selectSeqRef = useRef(0);
  const [loopStart, setLoopStart] = useState<number | null>(null);
  const [loopEnd, setLoopEnd] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);

  // 6-Stem Mixer state (VU meters animate directly via DOM refs inside StemMixer — ZERO React re-renders!)
  const [mixer, setMixer] = useState<MixerState>(createDefaultMixerState);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [stageFocus, setStageFocus] = useState(false);
  const [ecoMode, setEcoMode] = useState(false);
  const [showVideoInEco, setShowVideoInEco] = useState(false);
  const [seekSignal, setSeekSignal] = useState<{ time: number; seq: number }>({
    time: 0,
    seq: 0,
  });

  const capoRef = useRef(capo);
  capoRef.current = capo;
  const easyChordModeRef = useRef(easyChordMode);
  easyChordModeRef.current = easyChordMode;
  const preEasyCapoRef = useRef(0);
  const ecoModeRef = useRef(ecoMode);
  ecoModeRef.current = ecoMode;
  const syncedTimeRef = useRef(0);
  const currentChordRef = useRef<string>("N");
  const effectiveBpmRef = useRef<number>(120);

  const getSyncedTime = useCallback(() => syncedTimeRef.current, []);

  const getStemLevels = useCallback(() => {
    return engineRef.current?.getStemLevels() ?? ZERO_LEVELS;
  }, []);

  // Refs synced for requestAnimationFrame & stable callbacks (prevents re-render storms on mixer drag!)
  const loopRef = useRef({ loopStart, loopEnd, loopEnabled });
  loopRef.current = { loopStart, loopEnd, loopEnabled };
  const metronomeRef = useRef(metronomeEnabled);
  metronomeRef.current = metronomeEnabled;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const mixerRef = useRef(mixer);
  mixerRef.current = mixer;
  const syncOffsetRef = useRef(syncOffsetMs);
  syncOffsetRef.current = syncOffsetMs;
  const lastClickedBeatRef = useRef<number>(-1);

  // Auto-enable Mobile Eco Mode ("Mode Hemat") on phones/tablets, persist user override
  useEffect(() => {
    try {
      const saved = localStorage.getItem("korda_eco_mode") ?? localStorage.getItem("fretflow_eco_mode");
      if (saved === "1" || saved === "0") {
        setEcoMode(saved === "1");
      } else {
        const isMobile =
          window.innerWidth < 768 ||
          window.matchMedia("(pointer: coarse)").matches;
        setEcoMode(isMobile);
      }
      const savedEasy = localStorage.getItem("korda_easy_chord_mode");
      if (savedEasy === "1") {
        easyChordModeRef.current = true;
        setEasyChordMode(true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("eco-mode", ecoMode);
  }, [ecoMode]);

  // Initialize audio engine once
  useEffect(() => {
    const engine = new StemAudioEngine();
    engine.onEnded = () => {
      setIsPlaying(false);
    };
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  // Load a song into the studio — BOTH Fast Mode ("original") and 6-Stem Mode run on Web Audio API for exact 0.000 ms sync!
  const activateSong = useCallback(async (meta: SongMetadata) => {
    const engine = engineRef.current;
    if (!engine) return;

    const gen = ++loadGenRef.current;
    engine.pause();
    engine.disposeTracks();
    ytPlayerRef.current?.pause();
    setIsPlaying(false);
    setPendingSong(null);
    setActiveSong(meta);
    activeSongIdRef.current = meta.id;
    setMelodyTab(null);
    setIsLoadingMelodyTab(false);
    setGuitarTab(meta.guitarTab ?? null);
    setIsLoadingTab(false);
    setGpTab(null);
    if (meta.hasGpTab) {
      setIsLoadingGpTab(true);
      fetchSongGpTab(meta.id)
        .then((res) => {
          if (activeSongIdRef.current === meta.id) {
            setGpTab(res?.found ? res : null);
          }
        })
        .catch(() => {
          if (activeSongIdRef.current === meta.id) {
            setGpTab(null);
          }
        })
        .finally(() => {
          if (activeSongIdRef.current === meta.id) {
            setIsLoadingGpTab(false);
          }
        });
    } else {
      setIsLoadingGpTab(false);
    }
    let savedOff = 0;
    try {
      const rawOff = localStorage.getItem(`korda_lyric_offset_${meta.id}`) ?? localStorage.getItem(`fretflow_lyric_offset_${meta.id}`);
      if (rawOff !== null) {
        const parsed = Number(rawOff);
        if (Number.isFinite(parsed)) savedOff = parsed;
      }
    } catch {
      // ignore
    }
    setLyricsOffsetSec(savedOff);
    if (meta.lyrics && (meta.lyrics.lyricsVersion ?? 0) >= 3) {
      setLyrics(meta.lyrics);
      setIsLoadingLyrics(false);
    } else {
      setLyrics(null);
      setIsLoadingLyrics(true);
      fetchSongLyrics(meta.id)
        .then((lyr) => {
          if (activeSongIdRef.current === meta.id) {
            setLyrics(lyr);
            if (lyr.sections && lyr.sections.length > 0) {
              setActiveSong((prev) =>
                prev && prev.id === meta.id
                  ? { ...prev, sections: lyr.sections }
                  : prev
              );
            }
          }
        })
        .catch(() => {
          if (activeSongIdRef.current === meta.id) {
            setLyrics({ found: false, synced: false, lines: [] });
          }
        })
        .finally(() => {
          if (activeSongIdRef.current === meta.id) {
            setIsLoadingLyrics(false);
          }
        });
    }
    setCurrentTime(0);
    setDuration(meta.duration);
    preEasyCapoRef.current = 0;
    if (easyChordModeRef.current) {
      const inetCapo = meta.internetMatch?.recommendedCapo ?? 0;
      const bestCapo =
        inetCapo > 0 ? inetCapo : recommendEasyCapo(meta.uniqueChords).capo;
      setCapo(bestCapo);
    } else {
      setCapo(0);
    }
    setTranspose(0);
    setGridMultiplier(1);
    setCustomBpm(null);
    setCustomPhaseSec(null);
    setBarShift(0);
    const hasGroove =
      Array.isArray(meta.beats) &&
      meta.beats.some(
        (b) => Array.isArray(b.subSteps) && b.subSteps.length === 2
      );
    setStrumPatternId(hasGroove ? "auto" : recommendStrumPatternId(meta.bpm));
    setLoopStart(null);
    setLoopEnd(null);
    setLoopEnabled(false);
    lastClickedBeatRef.current = -1;

    const hasSixStems = meta.hasStems !== false && meta.stems.length > 0;
    const tracksToLoad = hasSixStems ? meta.stems : (["original"] as const);

    setIsLoadingAudio(true);
    setAudioLoadProgress(
      hasSixStems
        ? "Memuat 6 stem audio (0/6)..."
        : "Memuat audio presisi tinggi (Sync 0 ms)..."
    );
    try {
      const actualDur = await engine.loadSong(
        meta.id,
        [...tracksToLoad],
        (done, total) => {
          if (gen !== loadGenRef.current) return;
          if (hasSixStems) {
            setAudioLoadProgress(`Memuat 6 stem audio (${done}/${total})...`);
          }
        }
      );
      if (gen !== loadGenRef.current || activeSongIdRef.current !== meta.id) {
        return;
      }
      if (actualDur > 0) setDuration(actualDur);
      engine.setPlaybackRate(playbackRateRef.current);
      engine.updateMixer(mixerRef.current);
    } catch (err) {
      if (gen === loadGenRef.current) {
        console.error(err);
        setBackendError(
          err instanceof Error ? err.message : "Gagal memuat audio lagu"
        );
      }
    } finally {
      if (gen === loadGenRef.current) {
        setIsLoadingAudio(false);
        setAudioLoadProgress("");
      }
    }
  }, []);

  // Initial backend health check & load song list
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const h = await fetchHealth();
        if (cancelled) return;
        setHealth(h);
        setBackendError(null);

        const list = await fetchSongs();
        if (cancelled) return;
        setSongs(list);

        if (list.length > 0) {
          const full = await fetchSong(list[0].id);
          if (!cancelled) {
            await activateSong(full);
          }
        }
      } catch {
        if (!cancelled) {
          setBackendError(
            "Backend AI Python belum aktif di http://127.0.0.1:8000. Jalankan server backend dulu ya!"
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync mixer changes to engine
  const handleMixerChange = useCallback((next: MixerState) => {
    setMixer(next);
    engineRef.current?.updateMixer(next);
  }, []);

  // Poll active AI job progress (keyed ONLY on jobId so progress ticks & completion cleanup don't cancel activateSong!)
  const pollingJobId =
    activeJob &&
    activeJob.status !== "completed" &&
    activeJob.status !== "failed"
      ? activeJob.jobId
      : null;

  useEffect(() => {
    if (!pollingJobId) return;

    const jobId = pollingJobId;
    let active = true;
    let completedHandled = false;

    const timer = setInterval(async () => {
      try {
        const status = await fetchJobStatus(jobId);
        if (!active) return;

        if (status.status === "completed" && status.song && !completedHandled) {
          completedHandled = true;
          clearInterval(timer);
          setActiveJob(status);
          setLibraryOpen(false);
          fetchSongs()
            .then((list) => setSongs(list))
            .catch(() => {});
          void activateSong(status.song);
        } else {
          setActiveJob(status);
        }
      } catch {
        // retry on next tick
      }
    }, 600);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pollingJobId, activateSong]);

  // Effective beats: optional custom BPM / Tap Tempo -> 0.5x/2x rescale -> bar shift -> simplify (1 chord per bar)
  const effectiveBeats = useMemo(() => {
    if (!activeSong) return [];
    const bpb = activeSong.beatsPerBar || 4;
    const baseBeats =
      customBpm !== null
        ? remapBeatsToCustomBpm(
            activeSong.beats,
            activeSong.duration,
            customBpm,
            customPhaseSec,
            bpb
          )
        : activeSong.beats;
    const scaled = rescaleBeatGrid(baseBeats, gridMultiplier, bpb);
    const shifted = shiftBarDownbeat(scaled, barShift, bpb);
    const simplified = simplifyChords
      ? simplifyBeatsToOnePerBar(shifted, bpb)
      : easyChordMode
        ? shifted.map((b) => ({ ...b, chord: simplifyChordQuality(b.chord) }))
        : shifted;
    return rhythmFillMode
      ? fillSilentGapsForRhythmCover(simplified)
      : simplified;
  }, [
    activeSong,
    customBpm,
    customPhaseSec,
    gridMultiplier,
    barShift,
    simplifyChords,
    easyChordMode,
    rhythmFillMode,
  ]);

  const effectiveBpm = activeSong
    ? Math.round((customBpm ?? activeSong.bpm) * gridMultiplier * playbackRate)
    : 0;

  const effectiveUniqueChords = useMemo(() => {
    if (!activeSong) return [];
    if (!simplifyChords && !easyChordMode) return activeSong.uniqueChords;
    return Array.from(
      new Set(effectiveBeats.map((b) => b.chord).filter((c) => c && c !== "N"))
    );
  }, [activeSong, simplifyChords, easyChordMode, effectiveBeats]);

  // Active beat computation (incorporates user Sync ±ms fine-tuning)
  const syncedTime = Math.max(0, currentTime + syncOffsetMs / 1000);
  syncedTimeRef.current = syncedTime;
  effectiveBpmRef.current = effectiveBpm;

  const activeBeatIndex = useMemo(() => {
    if (effectiveBeats.length === 0) return -1;
    const beats = effectiveBeats;
    // Binary search for current beat
    let lo = 0;
    let hi = beats.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (beats[mid].start <= syncedTime) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }, [effectiveBeats, syncedTime]);

  const activeBeat =
    activeBeatIndex >= 0 && activeBeatIndex < effectiveBeats.length
      ? effectiveBeats[activeBeatIndex]
      : null;

  // Find next DIFFERENT chord for fretboard preview
  const nextRawChord = useMemo(() => {
    if (effectiveBeats.length === 0 || activeBeatIndex < 0) {
      return null;
    }
    const cur = effectiveBeats[activeBeatIndex]?.chord;
    for (let i = activeBeatIndex + 1; i < effectiveBeats.length; i++) {
      const candidate = effectiveBeats[i].chord;
      if (candidate !== cur && candidate !== "N") {
        return candidate;
      }
    }
    return null;
  }, [effectiveBeats, activeBeatIndex]);

  // Net chord display shift: Transpose adds semitones, Capo subtracts shape semitones
  const displayShift = transpose - capo;
  const preferFlats = activeSong?.useFlats ?? false;

  const displayCurrentChord = activeBeat
    ? transposeChord(activeBeat.chord, displayShift, preferFlats)
    : "N";
  const displayNextChord = nextRawChord
    ? transposeChord(nextRawChord, displayShift, preferFlats)
    : null;

  const displayKey = activeSong
    ? transposeKeyLabel(activeSong.key, displayShift, preferFlats)
    : "—";

  currentChordRef.current = displayCurrentChord;

  // Binary search active lyric line index (changes only once every ~3-5s!)
  const activeLyricIndex = useMemo(() => {
    const lines = lyrics?.lines;
    if (!lyrics?.found || !lyrics.synced || !lines || lines.length === 0) {
      return -1;
    }
    const t = currentTime - lyricsOffsetSec;
    if (t < lines[0].time) return -1;
    let lo = 0;
    let hi = lines.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }, [lyrics, currentTime, lyricsOffsetSec]);

  // Live 8th-note sub-beat index (0..7 for 4/4, 0..5 for 3/4) for StrummingPatternBar
  let activeSubBeat = -1;
  if (isPlaying && activeBeat && activeBeat.end > activeBeat.start) {
    const bpb = activeSong?.beatsPerBar || 4;
    const beatPos = Math.max(0, Math.min(bpb - 1, activeBeat.beatInBar - 1));
    const beatFrac = Math.max(
      0,
      Math.min(
        0.999,
        (syncedTime - activeBeat.start) / (activeBeat.end - activeBeat.start)
      )
    );
    activeSubBeat = beatPos * 2 + (beatFrac >= 0.5 ? 1 : 0);
  }

  const hasAutoGroove = useMemo(
    () =>
      effectiveBeats.some(
        (b) => Array.isArray(b.subSteps) && b.subSteps.length === 2
      ),
    [effectiveBeats]
  );

  const activeBarNumber = activeBeat?.bar ?? 1;
  const currentBarSteps = useMemo(() => {
    const bpb = activeSong?.beatsPerBar || 4;
    const barBeats = effectiveBeats.filter((b) => b.bar === activeBarNumber);
    return getStepsForBar(
      barBeats,
      strumPatternId,
      bpb,
      effectiveBpm || activeSong?.bpm || 120
    );
  }, [
    effectiveBeats,
    activeBarNumber,
    strumPatternId,
    activeSong?.beatsPerBar,
    activeSong?.bpm,
    effectiveBpm,
  ]);

  const easyCapoRec = useMemo(() => {
    if (!activeSong) return { capo: 0, easyRatio: 1 };
    return recommendEasyCapo(effectiveUniqueChords);
  }, [activeSong, effectiveUniqueChords]);

  // Always use Web Audio API (StemAudioEngine) as the single hardware-locked master clock!
  const isYouTubeStreamMode = false;
  const hasSixStems = Boolean(
    activeSong && activeSong.hasStems !== false && activeSong.stems.length > 0
  );

  // 60fps animation loop for playhead, A-B loop & hardware-scheduled metronome
  useEffect(() => {
    if (!isPlaying) {
      lastClickedBeatRef.current = -1;
      return;
    }

    let rafId = 0;
    const LOOKAHEAD_SEC = 0.09; // schedule clicks 90ms ahead onto Web Audio hardware clock!
    let lastUiCommitMs = 0;

    const tick = () => {
      const engine = engineRef.current;
      let t = 0;

      if (isYouTubeStreamMode) {
        const yt = ytPlayerRef.current;
        if (!yt) return;
        t = yt.getCurrentTime();
        const { loopStart: a, loopEnd: b, loopEnabled: on } = loopRef.current;
        if (on && a !== null && b !== null && b > a + 0.1 && t >= b) {
          yt.seekTo(a);
          t = a;
          lastClickedBeatRef.current = -1;
        }
      } else {
        if (!engine || !engine.getIsPlaying()) return;
        t = engine.getCurrentTime();
        const { loopStart: a, loopEnd: b, loopEnabled: on } = loopRef.current;
        if (on && a !== null && b !== null && b > a + 0.1 && t >= b) {
          engine.seek(a);
          t = a;
          lastClickedBeatRef.current = -1;
          setSeekSignal((prev) => ({ time: a, seq: prev.seq + 1 }));
        }
      }

      // Keep syncedTimeRef fresh every rAF so RhythmRunway canvas glides smoothly even in Eco Mode
      syncedTimeRef.current = Math.max(0, t + syncOffsetRef.current / 1000);

      // Throttle React state updates (~9fps in Mode Hemat, ~16fps desktop) and skip while tab is hidden
      const nowMs = performance.now();
      const uiCommitMs = ecoModeRef.current ? 110 : 60;
      if (!document.hidden && nowMs - lastUiCommitMs >= uiCommitMs) {
        lastUiCommitMs = nowMs;
        setCurrentTime(t);
      }

      // Hardware-precision lookahead metronome scheduler (0ms jitter, locked exactly to visual beat!)
      const tBeat = Math.max(0, t + syncOffsetRef.current / 1000);
      if (metronomeRef.current && engine && effectiveBeats.length > 0) {
        const beats = effectiveBeats;
        const rate = Math.max(0.25, playbackRateRef.current);

        // Initialize pointer cleanly on first frame after play/seek without firing stale past beats
        if (lastClickedBeatRef.current < 0) {
          let lo = 0;
          let hi = beats.length - 1;
          let curIdx = -1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (beats[mid].start <= tBeat) {
              curIdx = mid;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          // If we landed right on a beat (within 25ms), click it now; otherwise wait for next beat
          if (curIdx >= 0 && tBeat - beats[curIdx].start < 0.025) {
            engine.playMetronomeClick(beats[curIdx].beatInBar === 1, 0);
          }
          lastClickedBeatRef.current = curIdx;
        } else {
          // Schedule any upcoming beats within the next 90ms window at their EXACT hardware timestamp!
          let nextIdx = lastClickedBeatRef.current + 1;
          while (
            nextIdx < beats.length &&
            beats[nextIdx].start <= tBeat + LOOKAHEAD_SEC
          ) {
            const songDelta = beats[nextIdx].start - tBeat;
            // Only schedule if not already deeply in the past (e.g. tab switch)
            if (songDelta >= -0.04) {
              const wallDelaySec = Math.max(0, songDelta / rate);
              engine.playMetronomeClick(
                beats[nextIdx].beatInBar === 1,
                wallDelaySec
              );
            }
            lastClickedBeatRef.current = nextIdx;
            nextIdx++;
          }
        }
      } else {
        lastClickedBeatRef.current = -1;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeSong, isYouTubeStreamMode, effectiveBeats]);

  // Playback handlers
  const handleTogglePlay = useCallback(async () => {
    if (!activeSong || isLoadingAudio) return;
    if (isYouTubeStreamMode) {
      const yt = ytPlayerRef.current;
      if (!yt) return;
      if (isPlaying) {
        yt.pause();
        setIsPlaying(false);
      } else {
        yt.play();
        setIsPlaying(true);
      }
      return;
    }

    const engine = engineRef.current;
    if (!engine) return;
    if (engine.getIsPlaying()) {
      engine.pause();
      setIsPlaying(false);
    } else {
      if (engine.getLoadedSongId() !== activeSong.id) return;
      const started = await engine.play();
      setIsPlaying(started && engine.getIsPlaying());
    }
  }, [activeSong, isLoadingAudio, isYouTubeStreamMode, isPlaying]);

  const handleSeek = useCallback(
    (sec: number) => {
      if (isYouTubeStreamMode) {
        ytPlayerRef.current?.seekTo(sec);
        setCurrentTime(sec);
        lastClickedBeatRef.current = -1;
        return;
      }
      const engine = engineRef.current;
      if (!engine) return;
      engine.seek(sec);
      setCurrentTime(sec);
      setSeekSignal((prev) => ({ time: sec, seq: prev.seq + 1 }));
      lastClickedBeatRef.current = -1;
    },
    [isYouTubeStreamMode]
  );

  const handleSeekRelative = useCallback(
    (delta: number) => {
      handleSeek(Math.max(0, Math.min(duration, currentTime + delta)));
    },
    [currentTime, duration, handleSeek]
  );

  const handleChangeRate = useCallback(
    (rate: number) => {
      setPlaybackRate(rate);
      if (isYouTubeStreamMode) {
        ytPlayerRef.current?.setPlaybackRate(rate);
      } else {
        engineRef.current?.setPlaybackRate(rate);
      }
    },
    [isYouTubeStreamMode]
  );

  const handleSetLoopA = useCallback(() => {
    const t = isYouTubeStreamMode
      ? ytPlayerRef.current?.getCurrentTime() ?? currentTime
      : engineRef.current?.getCurrentTime() ?? currentTime;
    setLoopStart(t);
    if (loopEnd !== null && loopEnd <= t) {
      setLoopEnd(null);
      setLoopEnabled(false);
    }
  }, [currentTime, loopEnd, isYouTubeStreamMode]);

  const handleSetLoopB = useCallback(() => {
    const t = isYouTubeStreamMode
      ? ytPlayerRef.current?.getCurrentTime() ?? currentTime
      : engineRef.current?.getCurrentTime() ?? currentTime;
    if (loopStart === null) {
      setLoopStart(Math.max(0, t - 4));
      setLoopEnd(t);
      setLoopEnabled(true);
    } else if (t > loopStart + 0.25) {
      setLoopEnd(t);
      setLoopEnabled(true);
    }
  }, [currentTime, loopStart, isYouTubeStreamMode]);

  const handleRestart = useCallback(() => handleSeek(0), [handleSeek]);
  const handleToggleMetronome = useCallback(
    () => setMetronomeEnabled((v) => !v),
    []
  );
  const handleToggleLoop = useCallback(() => setLoopEnabled((v) => !v), []);
  const handleClearLoop = useCallback(() => {
    setLoopStart(null);
    setLoopEnd(null);
    setLoopEnabled(false);
  }, []);

  // Upload & Demo handlers
  const handleUploadFile = async (file: File) => {
    try {
      const res = await uploadSongFile(file);
      setActiveJob({
        jobId: res.jobId,
        songId: res.songId,
        title: res.title,
        status: "queued",
        progress: 2,
        message: "Mengunggah audio & memulai AI Demucs...",
      });
    } catch (err) {
      setActiveJob({
        jobId: "err",
        songId: "",
        title: file.name,
        status: "failed",
        progress: 0,
        message: err instanceof Error ? err.message : "Upload gagal",
      });
    }
  };

  const handleSelectYouTube = async (item: YouTubeSearchResult) => {
    const seq = ++selectSeqRef.current;
    ++loadGenRef.current;

    engineRef.current?.pause();
    engineRef.current?.disposeTracks();
    ytPlayerRef.current?.pause();
    setIsPlaying(false);

    setBackendError(null);
    setActiveJob(null);
    setActiveSong(null);
    activeSongIdRef.current = null;
    setLyrics(null);
    setIsLoadingLyrics(false);
    setCurrentTime(0);
    setDuration(item.duration || 0);
    setLoopStart(null);
    setLoopEnd(null);
    setLoopEnabled(false);
    setLibraryOpen(false);
    setPendingSong(item);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }

    try {
      const res = await importYouTubeSong(
        {
          videoId: item.videoId,
          title: item.title,
          channel: item.channel,
          thumbnail: item.thumbnail,
        },
        "fast"
      );
      if (seq !== selectSeqRef.current) return;
      if (res.alreadyProcessed && res.song) {
        const list = await fetchSongs();
        if (seq !== selectSeqRef.current) return;
        setSongs(list);
        await activateSong(res.song);
        setLibraryOpen(false);
        return;
      }
      if (res.jobId) {
        setActiveJob({
          jobId: res.jobId,
          songId: res.songId,
          title: res.title || item.title,
          status: "queued",
          progress: 2,
          message:
            "Mengunduh & menganalisis chord, struktur lagu, dan lirik...",
        });
      }
    } catch (err) {
      if (seq !== selectSeqRef.current) return;
      setActiveJob({
        jobId: "yt-err",
        songId: "",
        title: item.title,
        status: "failed",
        progress: 0,
        message:
          err instanceof Error ? err.message : "Gagal memuat lagu dari YouTube",
      });
    }
  };

  const handleUpgradeToStems = async () => {
    if (!activeSong) return;
    setBackendError(null);
    try {
      const res = await upgradeSongToStems(activeSong.id);
      if (res.alreadyProcessed && res.song) {
        await activateSong(res.song);
        return;
      }
      if (res.jobId) {
        setActiveJob({
          jobId: res.jobId,
          songId: res.songId,
          title: activeSong.title,
          status: "queued",
          progress: 2,
          message: "Mengaktifkan 6-Stem AI Mixer (Demucs GPU)...",
        });
      }
    } catch (err) {
      setBackendError(
        err instanceof Error ? err.message : "Gagal mengaktifkan 6-Stem AI"
      );
    }
  };

  const handleClearStemsCache = async () => {
    if (!activeSong) return;
    try {
      engineRef.current?.pause();
      setIsPlaying(false);
      const updated = await clearSongStemsCache(activeSong.id);
      const list = await fetchSongs();
      setSongs(list);
      await activateSong(updated);
    } catch (err) {
      setBackendError(
        err instanceof Error ? err.message : "Gagal menghapus cache audio"
      );
    }
  };

  const handleLoadDemo = async () => {
    setIsCreatingDemo(true);
    try {
      const meta = await createDemoSong();
      const list = await fetchSongs();
      setSongs(list);
      await activateSong(meta);
      setLibraryOpen(false);
    } catch (err) {
      setBackendError(
        err instanceof Error ? err.message : "Gagal memuat lagu demo"
      );
    } finally {
      setIsCreatingDemo(false);
    }
  };

  const handleSelectSong = async (songId: string) => {
    const seq = ++selectSeqRef.current;
    engineRef.current?.pause();
    ytPlayerRef.current?.pause();
    setIsPlaying(false);
    try {
      const full = await fetchSong(songId);
      if (seq !== selectSeqRef.current) return;
      await activateSong(full);
    } catch (err) {
      if (seq === selectSeqRef.current) {
        setBackendError(
          err instanceof Error ? err.message : "Gagal membuka lagu"
        );
      }
    }
  };

  const handleDeleteSong = async (songId: string) => {
    await deleteSong(songId);
    const list = await fetchSongs();
    setSongs(list);
    if (activeSong?.id === songId) {
      engineRef.current?.disposeTracks();
      setActiveSong(null);
      setIsPlaying(false);
    }
  };

  const handleEditBeats = useCallback(
    async (updates: { index: number; chord: string }[]) => {
      if (!activeSong) return;
      const updated = await updateSongChords(activeSong.id, updates);
      setActiveSong(updated);
    },
    [activeSong]
  );

  const handleToggleSimplify = useCallback(
    () => setSimplifyChords((v) => !v),
    []
  );

  const handleChangeGridMultiplier = useCallback((m: 0.5 | 1 | 2) => {
    setGridMultiplier(m);
    lastClickedBeatRef.current = -1;
  }, []);

  const handleSetCustomBpm = useCallback(
    (bpm: number | null, phase?: number | null) => {
      setCustomBpm(bpm);
      if (phase !== undefined) setCustomPhaseSec(phase);
      setGridMultiplier(1);
      lastClickedBeatRef.current = -1;
    },
    []
  );

  const handleChangeBarShift = useCallback(
    (delta: number) => {
      const bpb = activeSong?.beatsPerBar || 4;
      setBarShift((prev) => (((prev + delta) % bpb) + bpb) % bpb);
    },
    [activeSong?.beatsPerBar]
  );

  const handleResetBeatGrid = useCallback(() => {
    setCustomBpm(null);
    setCustomPhaseSec(null);
    setGridMultiplier(1);
    setBarShift(0);
    lastClickedBeatRef.current = -1;
  }, []);

  const handleToggleStageFocus = useCallback(
    () => setStageFocus((v) => !v),
    []
  );

  const handleToggleEcoMode = useCallback(() => {
    setEcoMode((prev) => {
      const next = !prev;
      if (next) setShowVideoInEco(false);
      try {
        localStorage.setItem("korda_eco_mode", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleToggleRhythmFill = useCallback(
    () => setRhythmFillMode((v) => !v),
    []
  );

  const handleReanalyzeRhythm = useCallback(async () => {
    if (!activeSong) return;
    setIsReanalyzingRhythm(true);
    try {
      const updated = await reanalyzeSongRhythm(activeSong.id);
      setActiveSong(updated);
      setStrumPatternId("auto");
    } catch (err) {
      setBackendError(
        err instanceof Error ? err.message : "Gagal memindai ulang chord"
      );
    } finally {
      setIsReanalyzingRhythm(false);
    }
  }, [activeSong]);

  const handleOptimizeInternet = useCallback(async () => {
    if (!activeSong) return;
    setIsOptimizingInternet(true);
    try {
      const updated = await optimizeSongWithInternet(activeSong.id);
      setActiveSong(updated);
      setStrumPatternId("auto");
      const recCapo = updated.internetMatch?.recommendedCapo ?? 0;
      if (easyChordModeRef.current && recCapo > 0) {
        setCapo(recCapo);
      }
    } catch (err) {
      setBackendError(
        err instanceof Error
          ? err.message
          : "Gagal membandingkan chord dengan internet"
      );
    } finally {
      setIsOptimizingInternet(false);
    }
  }, [activeSong]);

  const handleToggleEasyChord = useCallback(() => {
    const next = !easyChordMode;
    easyChordModeRef.current = next;
    setEasyChordMode(next);
    try {
      localStorage.setItem("korda_easy_chord_mode", next ? "1" : "0");
    } catch {
      // ignore
    }
    if (next) {
      preEasyCapoRef.current = capoRef.current;
      if (activeSong) {
        const inetCapo = activeSong.internetMatch?.recommendedCapo ?? 0;
        const bestCapo =
          inetCapo > 0
            ? inetCapo
            : recommendEasyCapo(activeSong.uniqueChords).capo;
        setCapo(bestCapo);
        if (!activeSong.internetMatch && !isOptimizingInternet) {
          const songId = activeSong.id;
          setIsOptimizingInternet(true);
          optimizeSongWithInternet(songId)
            .then((updated) => {
              if (activeSongIdRef.current !== songId) return;
              setActiveSong(updated);
              setStrumPatternId("auto");
              if (easyChordModeRef.current) {
                const recCapo = updated.internetMatch?.recommendedCapo ?? 0;
                if (recCapo > 0) setCapo(recCapo);
              }
            })
            .catch((err) => {
              setBackendError(
                err instanceof Error
                  ? err.message
                  : "Gagal membandingkan chord dengan internet"
              );
            })
            .finally(() => {
              setIsOptimizingInternet(false);
            });
        }
      }
    } else {
      setCapo(preEasyCapoRef.current);
    }
  }, [easyChordMode, activeSong, isOptimizingInternet]);

  const handleLoopSection = useCallback(
    (sec: SongSection) => {
      setLoopStart(sec.startTime);
      setLoopEnd(sec.endTime);
      setLoopEnabled(true);
      handleSeek(sec.startTime);
    },
    [handleSeek]
  );

  const handleSearchLyrics = useCallback(
    async (query: string) => {
      if (!activeSong) return;
      const songId = activeSong.id;
      const res = await searchSongLyrics(songId, query);
      if (activeSongIdRef.current === songId) {
        setLyrics(res);
        if (res.sections && res.sections.length > 0) {
          setActiveSong((prev) =>
            prev && prev.id === songId
              ? { ...prev, sections: res.sections }
              : prev
          );
        }
      }
    },
    [activeSong]
  );

  const handleChangeLyricsOffset = useCallback(
    (delta: number) => {
      setLyricsOffsetSec((v) => {
        const next = Math.round((v + delta) * 10) / 10;
        if (activeSong?.id) {
          try {
            localStorage.setItem(`korda_lyric_offset_${activeSong.id}`, String(next));
          } catch {
            // ignore
          }
        }
        return next;
      });
    },
    [activeSong?.id]
  );

  const handleResetLyricsOffset = useCallback(() => {
    setLyricsOffsetSec(0);
    if (activeSong?.id) {
      try {
        localStorage.removeItem(`korda_lyric_offset_${activeSong.id}`);
        localStorage.removeItem(`fretflow_lyric_offset_${activeSong.id}`);
      } catch {
        // ignore
      }
    }
  }, [activeSong?.id]);

  const handleSyncLineNow = useCallback(
    (lineTimeSec: number) => {
      const nowSec = engineRef.current?.getCurrentTime() ?? currentTime;
      const next = Math.round((nowSec - lineTimeSec) * 10) / 10;
      setLyricsOffsetSec(next);
      if (activeSong?.id) {
        try {
          localStorage.setItem(`korda_lyric_offset_${activeSong.id}`, String(next));
        } catch {
          // ignore
        }
      }
    },
    [activeSong?.id, currentTime]
  );

  const handleStrumChord = useCallback(
    (frets: [number, number, number, number, number, number]) => {
      engineRef.current?.playGuitarStrum(frets, capoRef.current);
    },
    []
  );

  const handlePreviewChordByName = useCallback((chordName: string) => {
    const engine = engineRef.current;
    if (!engine || !chordName || chordName === "N") return;
    const voicings = getGuitarVoicings(chordName);
    if (voicings.length > 0) {
      const chosen =
        (easyChordModeRef.current
          ? voicings.find((v) => v.label?.toLowerCase() === "easy")
          : undefined) ?? voicings[0];
      engine.playGuitarStrum(chosen.frets, capoRef.current);
    }
  }, []);

  const handleRequestMelodyTab = useCallback(async () => {
    if (!activeSong) return;
    const songId = activeSong.id;
    setIsLoadingMelodyTab(true);
    try {
      const tab = await fetchSongMelodyTab(songId);
      if (activeSongIdRef.current === songId) {
        setMelodyTab(tab);
      }
    } catch {
      if (activeSongIdRef.current === songId) {
        setMelodyTab({ found: false, tracks: [] });
      }
    } finally {
      if (activeSongIdRef.current === songId) {
        setIsLoadingMelodyTab(false);
      }
    }
  }, [activeSong]);

  const handleReanalyzeMelodyTab = useCallback(async () => {
    if (!activeSong) return;
    const songId = activeSong.id;
    setIsLoadingMelodyTab(true);
    try {
      const tab = await reanalyzeSongMelodyTab(songId);
      if (activeSongIdRef.current === songId) {
        setMelodyTab(tab);
      }
    } catch {
      if (activeSongIdRef.current === songId) {
        setMelodyTab({ found: false, tracks: [] });
      }
    } finally {
      if (activeSongIdRef.current === songId) {
        setIsLoadingMelodyTab(false);
      }
    }
  }, [activeSong]);

  const handleRequestInternetTab = useCallback(async () => {
    if (!activeSong) return;
    const songId = activeSong.id;
    setIsLoadingTab(true);
    try {
      const tab = await fetchSongTab(songId);
      if (activeSongIdRef.current === songId) {
        setGuitarTab(tab);
      }
    } catch {
      if (activeSongIdRef.current === songId) {
        setGuitarTab({ found: false, content: "" });
      }
    } finally {
      if (activeSongIdRef.current === songId) {
        setIsLoadingTab(false);
      }
    }
  }, [activeSong]);

  const handleSearchInternetTab = useCallback(
    async (query: string) => {
      if (!activeSong) return;
      const songId = activeSong.id;
      const res = await searchSongTab(songId, query);
      if (activeSongIdRef.current === songId) {
        setGuitarTab(res);
      }
    },
    [activeSong]
  );

  const handleUploadGpTab = useCallback(
    async (file: File) => {
      if (!activeSong) return;
      const songId = activeSong.id;
      const parsed = await uploadSongGpTab(songId, file);
      if (activeSongIdRef.current === songId) {
        setGpTab(parsed);
        setActiveSong((prev) =>
          prev && prev.id === songId ? { ...prev, hasGpTab: true } : prev
        );
      }
    },
    [activeSong]
  );

  const handleDeleteGpTab = useCallback(async () => {
    if (!activeSong) return;
    const songId = activeSong.id;
    await deleteSongGpTab(songId);
    if (activeSongIdRef.current === songId) {
      setGpTab(null);
      setActiveSong((prev) =>
        prev && prev.id === songId ? { ...prev, hasGpTab: false } : prev
      );
    }
  }, [activeSong]);

  const handlePreviewTabNotes = useCallback(
    (
      notes: TabNote[],
      tuningMidi: number[],
      capoOffset: number,
      strum: "down" | "up" = "down"
    ) => {
      engineRef.current?.playTabNotes(
        notes,
        tuningMidi,
        capoOffset ?? capoRef.current,
        strum
      );
    },
    []
  );

  const handleLoopRange = useCallback(
    (startSec: number, endSec: number) => {
      setLoopStart(startSec);
      setLoopEnd(endSec);
      setLoopEnabled(true);
      handleSeek(startSec);
    },
    [handleSeek]
  );

  const handlePreviewStrumPattern = useCallback((steps: StrumStep[]) => {
    const engine = engineRef.current;
    if (!engine) return;
    const rawChord = currentChordRef.current;
    const chordForVoicing = rawChord && rawChord !== "N" ? rawChord : "G";
    const voicings = getGuitarVoicings(chordForVoicing);
    const frets = voicings[0]?.frets ?? [3, 2, 0, 0, 0, 3];
    const bpm = Math.max(60, Math.min(200, effectiveBpmRef.current || 120));
    const eighthSec = 60 / bpm / 2;

    steps.forEach((step, idx) => {
      if (step === "-") return;
      const dir = step === "D" ? "down" : step === "U" ? "up" : "mute";
      engine.playGuitarStrum(frets, capoRef.current, dir, idx * eighthSec);
    });
  }, []);

  // Global keyboard shortcuts for hands-free guitar practice!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        handleSeekRelative(-5);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        handleSeekRelative(5);
      } else if (e.key.toLowerCase() === "a") {
        handleSetLoopA();
      } else if (e.key.toLowerCase() === "b") {
        handleSetLoopB();
      } else if (e.key.toLowerCase() === "l") {
        if (loopStart !== null && loopEnd !== null) setLoopEnabled((v) => !v);
      } else if (e.key.toLowerCase() === "m") {
        setMetronomeEnabled((v) => !v);
      } else if (e.key.toLowerCase() === "f") {
        setStageFocus((v) => !v);
      } else if (e.key.toLowerCase() === "g") {
        // Quick toggle Guitar Minus-One!
        const cur = mixerRef.current;
        handleMixerChange({
          ...cur,
          guitar: { ...cur.guitar, muted: !cur.guitar.muted },
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleTogglePlay,
    handleSeekRelative,
    handleSetLoopA,
    handleSetLoopB,
    handleMixerChange,
    loopStart,
    loopEnd,
  ]);

  return (
    <div className="flex min-h-screen flex-col">
      {/* Top Studio Navbar with Signature 4-Member Kessoku Cable-Tie Stripe */}
      <header className="sticky top-0 z-30 bg-[#0b0b14] shadow-md">
        <div className="kessoku-stripe h-[3px] w-full" />
        <div className="border-b border-white/10 px-4 py-3">
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3">
            {/* Kessoku-Inspired Brand Mark + Bocchi Twin-Cube Hairclip */}
            <div className="flex items-center gap-3">
              <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#ff4fa3] to-[#ff4d5a] text-white shadow-[0_0_20px_rgba(255,79,163,0.45)]">
                <Guitar className="h-5 w-5" />
                {/* Bocchi's iconic yellow + blue twin-cube hairclip */}
                <span
                  className="absolute -right-1 -top-1 flex flex-col gap-[2px] rounded bg-[#09090f] p-[2px]"
                  title="Kessoku Band Edition"
                >
                  <span className="h-1.5 w-1.5 rounded-[1px] bg-[#ffd43b]" />
                  <span className="h-1.5 w-1.5 rounded-[1px] bg-[#38bdf8]" />
                </span>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-base font-black tracking-tight text-white">
                    Korda
                  </h1>
                  <span className="rounded bg-[#ff4fa3]/20 px-1.5 py-0.5 font-mono text-[10px] font-extrabold uppercase tracking-widest text-[#ff86c1] ring-1 ring-[#ff4fa3]/40">
                    STARRY
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  Kessoku Guitar Play-Along & 6-Stem Studio
                </p>
              </div>
            </div>

            {/* Global YouTube Song Search Bar */}
            <div className="order-3 w-full md:order-2 md:max-w-md lg:max-w-lg xl:max-w-xl">
              <YouTubeSearchBar
                disabled={
                  activeJob?.status === "queued" ||
                  activeJob?.status === "processing"
                }
                onSelectVideo={handleSelectYouTube}
              />
            </div>

            {/* Actions */}
            <div className="order-2 flex items-center gap-2 md:order-3">
              {health?.cudaAvailable && (
                <span
                  className="hidden items-center gap-1.5 rounded-lg border border-[#38bdf8]/35 bg-[#38bdf8]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#7dd3fc] xl:flex"
                  title={`GPU CUDA Aktif: ${health.gpuName}`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  RTX GPU
                </span>
              )}

              <button
                onClick={handleToggleEcoMode}
                className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  ecoMode
                    ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300"
                    : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white"
                }`}
                title={
                  ecoMode
                    ? "Mode Hemat Aktif: mematikan video YouTube, backdrop-blur, dan menstabilkan FPS agar HP tetap adem"
                    : "Aktifkan Mode Hemat untuk mengurangi panas & baterai di HP"
                }
              >
                <Leaf className="h-4 w-4" />
                <span className="hidden sm:inline">
                  {ecoMode ? "Mode Hemat" : "Hemat"}
                </span>
              </button>

              <button
                onClick={() => setShowShortcuts((v) => !v)}
                className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-300 hover:bg-white/15 hover:text-white"
                title="Pintasan keyboard"
              >
                <Keyboard className="h-4 w-4" />
                <span className="hidden sm:inline">Shortcut</span>
              </button>

              <button
                onClick={() => setLibraryOpen(true)}
                className="flex items-center gap-2 rounded-xl bg-[#ffd43b] px-4 py-2 text-xs font-extrabold text-zinc-950 shadow-[0_0_18px_rgba(255,212,59,0.28)] transition hover:bg-[#ffe066]"
              >
                <Upload className="h-4 w-4" />
                Library
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Shortcut Strip */}
      {showShortcuts && (
        <div className="border-b border-white/10 bg-[#12121f] px-4 py-2 text-center text-xs text-zinc-300">
          <span className="mx-2"><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#ff86c1]">Space</kbd> Play/Pause</span>
          <span className="mx-2"><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#ffd43b]">← / →</kbd> ±5 detik</span>
          <span className="mx-2"><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#ff4fa3]">G</kbd> Mute/Unmute Gitar</span>
          <span className="mx-2"><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#38bdf8]">A</kbd> / <kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#38bdf8]">B</kbd> / <kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#38bdf8]">L</kbd> A-B Loop</span>
          <span className="mx-2"><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#ff4d5a]">M</kbd> Metronome</span>
          <span className="mx-2"><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[#ffd43b]">F</kbd> Mode Panggung</span>
        </div>
      )}

      {/* Backend Offline Banner */}
      {backendError && (
        <div className="mx-auto mt-4 flex w-full max-w-4xl items-center gap-3 rounded-xl border border-[#ff4d5a]/40 bg-[#ff4d5a]/10 px-4 py-3 text-xs text-[#ff9aa2]">
          <WifiOff className="h-4 w-4 shrink-0 text-[#ff4d5a]" />
          <span>{backendError}</span>
        </div>
      )}

      {/* Live AI Processing Banner (Upload / 6-Stem Upgrade) */}
      {!pendingSong &&
        activeJob &&
        (activeJob.status === "queued" ||
          activeJob.status === "processing" ||
          activeJob.status === "failed") && (
          <div className="mx-auto mt-3 w-full max-w-[1600px] px-4">
            <div
              className={`rounded-2xl border px-4 py-3 shadow-lg ${
                activeJob.status === "failed"
                  ? "border-[#ff4d5a]/40 bg-[#ff4d5a]/10"
                  : "border-[#ff4fa3]/40 bg-[#151324]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {activeJob.status !== "failed" && (
                    <Loader2 className="h-4 w-4 animate-spin text-[#ff4fa3]" />
                  )}
                  <div>
                    <p className="text-xs font-bold text-white">
                      {activeJob.status === "failed"
                        ? `Gagal memproses: ${activeJob.title}`
                        : `Sedang menyiapkan: ${activeJob.title}`}
                    </p>
                    <p
                      className={`text-[11px] ${
                        activeJob.status === "failed"
                          ? "text-[#ff8a93]"
                          : "text-zinc-300"
                      }`}
                    >
                      {activeJob.message}
                    </p>
                  </div>
                </div>
                {activeJob.status !== "failed" ? (
                  <span className="font-mono text-xs font-extrabold text-[#ffd43b]">
                    {activeJob.progress}%
                  </span>
                ) : (
                  <button
                    onClick={() => setActiveJob(null)}
                    className="rounded-lg bg-[#ff4d5a]/20 px-2.5 py-1 text-[11px] font-semibold text-[#ff9aa2] hover:bg-[#ff4d5a]/30"
                  >
                    Tutup
                  </button>
                )}
              </div>
              {activeJob.status !== "failed" && (
                <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="kessoku-stripe h-full rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(4, activeJob.progress)}%` }}
                  />
                </div>
              )}
            </div>
          </div>
        )}

      {/* Main Workspace */}
      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-4 p-4">
        {pendingSong ? (
          /* Instant Standby Studio View for Chosen Song */
          <div className="starry-card relative flex flex-1 flex-col items-center justify-center overflow-hidden rounded-3xl p-6 text-center sm:p-10">
            <div className="kessoku-stripe absolute inset-x-0 top-0 h-1.5" />

            <div
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-[11px] font-extrabold uppercase tracking-wider ${
                activeJob?.status === "failed"
                  ? "border-[#ff4d5a]/45 bg-[#ff4d5a]/15 text-[#ff8a93]"
                  : "border-[#ff4fa3]/45 bg-[#ff4fa3]/15 text-[#ff86c1]"
              }`}
            >
              {activeJob?.status !== "failed" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              {activeJob?.status === "failed"
                ? "GAGAL MEMPROSES LAGU"
                : "STANDBY · MENYIAPKAN LAGU"}
            </div>

            {/* Thumbnail Preview */}
            <div className="mt-5 w-full max-w-sm overflow-hidden rounded-2xl border border-white/15 bg-black/50 shadow-2xl">
              {pendingSong.thumbnail ? (
                <img
                  src={pendingSong.thumbnail}
                  alt={pendingSong.title}
                  className="aspect-video w-full object-cover"
                />
              ) : (
                <div className="flex aspect-video w-full items-center justify-center bg-[#12121f]">
                  <Youtube className="h-12 w-12 text-[#ff4d5a]" />
                </div>
              )}
            </div>

            <h2 className="mt-5 max-w-2xl text-xl font-black tracking-tight text-white sm:text-2xl">
              {pendingSong.title}
            </h2>
            {pendingSong.channel && (
              <p className="mt-1 text-xs font-semibold text-zinc-400">
                {pendingSong.channel}
              </p>
            )}

            {/* Progress Card */}
            <div className="mt-6 w-full max-w-xl rounded-2xl border border-white/10 bg-[#12121f]/90 p-4 text-left">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span
                  className={
                    activeJob?.status === "failed"
                      ? "font-semibold text-[#ff8a93]"
                      : "font-semibold text-zinc-200"
                  }
                >
                  {activeJob?.message ||
                    "Menghubungkan ke server & memeriksa library..."}
                </span>
                {activeJob?.status !== "failed" && (
                  <span className="shrink-0 font-mono text-sm font-black text-[#ffd43b]">
                    {activeJob?.progress ?? 5}%
                  </span>
                )}
              </div>

              {activeJob?.status !== "failed" && (
                <>
                  <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="kessoku-stripe h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.max(5, activeJob?.progress ?? 5)}%` }}
                    />
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px] font-semibold">
                    <div
                      className={`rounded-lg border px-2 py-1.5 ${
                        (activeJob?.progress ?? 0) >= 15
                          ? "border-[#38bdf8]/45 bg-[#38bdf8]/15 text-[#7dd3fc]"
                          : "border-white/10 bg-white/5 text-zinc-400"
                      }`}
                    >
                      1. Audio & Beat
                    </div>
                    <div
                      className={`rounded-lg border px-2 py-1.5 ${
                        (activeJob?.progress ?? 0) >= 55
                          ? "border-[#ffd43b]/45 bg-[#ffd43b]/15 text-[#ffe066]"
                          : "border-white/10 bg-white/5 text-zinc-400"
                      }`}
                    >
                      2. Chord & Struktur
                    </div>
                    <div
                      className={`rounded-lg border px-2 py-1.5 ${
                        (activeJob?.progress ?? 0) >= 92
                          ? "border-[#ff4fa3]/45 bg-[#ff4fa3]/15 text-[#ff86c1]"
                          : "border-white/10 bg-white/5 text-zinc-400"
                      }`}
                    >
                      3. Siap Dimainkan
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              {activeJob?.status === "failed" && (
                <button
                  onClick={() => {
                    setPendingSong(null);
                    setActiveJob(null);
                  }}
                  className="rounded-xl bg-[#ff4d5a]/20 px-4 py-2 text-xs font-bold text-[#ff9aa2] hover:bg-[#ff4d5a]/30"
                >
                  Tutup
                </button>
              )}
              {songs.length > 0 && (
                <button
                  onClick={() => setLibraryOpen(true)}
                  className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-zinc-300 transition hover:bg-white/15 hover:text-white"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Buka Library ({songs.length})
                </button>
              )}
            </div>
          </div>
        ) : !activeSong ? (
          /* STARRY Livehouse Concert Poster Hero */
          <div className="starry-card zine-diagonal relative flex flex-1 flex-col items-center justify-center overflow-hidden rounded-3xl p-7 text-center sm:p-12">
            <div className="kessoku-stripe absolute inset-x-0 top-0 h-1.5" />

            {/* Diagonal Corner Band Ribbon */}
            <div className="pointer-events-none absolute -right-12 top-6 rotate-45 bg-[#ff4fa3]/20 px-12 py-1 font-mono text-[10px] font-black uppercase tracking-[0.25em] text-[#ff86c1] ring-1 ring-[#ff4fa3]/40">
              LIVE AT STARRY
            </div>

            {/* Custom Electric Guitar Poster Artwork */}
            <div className="relative flex items-center justify-center">
              <div className="absolute h-28 w-28 rounded-full bg-[#ff4fa3]/20 blur-2xl" />
              <div className="relative flex h-20 w-20 items-center justify-center rounded-2xl border border-[#ff4fa3]/40 bg-gradient-to-br from-[#ff4fa3]/25 via-[#181326] to-[#0e0e18] shadow-[0_0_36px_rgba(255,79,163,0.35)]">
                <svg viewBox="0 0 64 64" className="h-12 w-12" fill="none">
                  <path
                    d="M12 48 C15 35, 28 32, 34 36 C37 30, 44 28, 48 32 L57 20 L60 23 L48 36 C51 43, 45 53, 34 53 C24 53, 15 55, 12 48 Z"
                    fill="url(#hero-gtr)"
                    stroke="#ff86c1"
                    strokeWidth="1.5"
                  />
                  <circle cx="33" cy="43" r="4.5" fill="#09090f" stroke="#ffd43b" strokeWidth="1.8" />
                  <defs>
                    <linearGradient id="hero-gtr" x1="12" y1="20" x2="60" y2="55" gradientUnits="userSpaceOnUse">
                      <stop stopColor="#ff4fa3" />
                      <stop offset="1" stopColor="#ff4d5a" />
                    </linearGradient>
                  </defs>
                </svg>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <span className="rounded-full border border-[#ff4fa3]/40 bg-[#ff4fa3]/15 px-2.5 py-0.5 font-mono text-[10px] font-extrabold text-[#ff86c1]">
                BOCCHI · GUITAR
              </span>
              <span className="rounded-full border border-[#ffd43b]/40 bg-[#ffd43b]/15 px-2.5 py-0.5 font-mono text-[10px] font-extrabold text-[#ffe066]">
                NIJIKA · DRUMS
              </span>
              <span className="rounded-full border border-[#38bdf8]/40 bg-[#38bdf8]/15 px-2.5 py-0.5 font-mono text-[10px] font-extrabold text-[#7dd3fc]">
                RYO · BASS
              </span>
              <span className="rounded-full border border-[#ff4d5a]/40 bg-[#ff4d5a]/15 px-2.5 py-0.5 font-mono text-[10px] font-extrabold text-[#ff8a93]">
                KITA · VOCALS
              </span>
            </div>

            <h2 className="mt-5 text-2xl font-black tracking-tight text-white sm:text-4xl">
              Saatnya Naik Panggung di{" "}
              <span className="bg-gradient-to-r from-[#ff4fa3] via-[#ffd43b] to-[#38bdf8] bg-clip-text text-transparent">
                STARRY Studio
              </span>
            </h2>
            <p className="mt-2.5 max-w-xl text-sm text-zinc-400">
              Cari lagu YouTube atau upload MP3 — dapatkan teleprompter chord berjalan presisi 0 ms, fretboard rosewood yang bisa dibunyikan, serta konsol 6-stem AI untuk mematikan gitar asli!
            </p>

            <div className="mt-6 flex w-full justify-center">
              <YouTubeSearchBar
                size="hero"
                disabled={
                  activeJob?.status === "queued" ||
                  activeJob?.status === "processing"
                }
                onSelectVideo={handleSelectYouTube}
              />
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                onClick={() => setLibraryOpen(true)}
                className="flex items-center gap-2 rounded-xl bg-[#ffd43b] px-6 py-3 text-sm font-extrabold text-zinc-950 shadow-[0_0_22px_rgba(255,212,59,0.3)] transition hover:bg-[#ffe066]"
              >
                <Upload className="h-4 w-4" />
                Upload MP3 / WAV
              </button>

              <button
                disabled={isCreatingDemo}
                onClick={handleLoadDemo}
                className="flex items-center gap-2 rounded-xl border border-[#ff4fa3]/45 bg-[#ff4fa3]/15 px-6 py-3 text-sm font-bold text-[#ff86c1] transition hover:bg-[#ff4fa3]/25 disabled:opacity-50"
              >
                {isCreatingDemo ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                Coba Lagu Demo 6-Stem
              </button>

              {songs.length > 0 && (
                <button
                  onClick={() => setLibraryOpen(true)}
                  className="flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-5 py-3 text-sm font-semibold text-zinc-200 transition hover:bg-white/15"
                >
                  <FolderOpen className="h-4 w-4" />
                  Buka Library ({songs.length})
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Audio loading indicator */}
            {isLoadingAudio && (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-[#ff4fa3]/35 bg-[#ff4fa3]/10 py-2 text-xs font-semibold text-[#ff86c1]">
                <Loader2 className="h-4 w-4 animate-spin" />
                {audioLoadProgress}
              </div>
            )}

            {/* Compact Stage Header Bar */}
            <LiveStageHud
              title={activeSong.title}
              channel={activeSong.channel}
              thumbnail={activeSong.thumbnail}
              displayKey={displayKey}
              effectiveBpm={effectiveBpm}
              originalBpm={activeSong.bpm}
              capo={capo}
              isPlaying={isPlaying}
              hasSixStems={hasSixStems}
              stageFocus={stageFocus}
              onToggleStageFocus={handleToggleStageFocus}
            />

            {/* Waveform Scrubber + Song Structure Quick-Jump */}
            <WaveformTimeline
              peaks={activeSong.waveform}
              duration={duration}
              currentTime={currentTime}
              loopStart={loopStart}
              loopEnd={loopEnd}
              loopEnabled={loopEnabled}
              ecoMode={ecoMode}
              sections={activeSong.sections}
              onSeek={handleSeek}
              onLoopSection={handleLoopSection}
            />

            {/* Strumming Pattern Live Guide (1 & 2 & 3 & 4 &) */}
            <StrummingPatternBar
              patternId={strumPatternId}
              onSelectPattern={setStrumPatternId}
              activeSubBeat={activeSubBeat}
              beatsPerBar={activeSong.beatsPerBar || 4}
              bpm={effectiveBpm || activeSong.bpm}
              currentChord={displayCurrentChord}
              hasAutoGroove={hasAutoGroove}
              currentBarSteps={currentBarSteps}
              onPreviewPattern={handlePreviewStrumPattern}
            />

            {/* Main Studio Grid: Left Lyrics + Chordify Timeline (8 cols) + Right Video/Fretboard/Mixer (4 cols) */}
            <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="flex flex-col gap-4 lg:col-span-8">
                <SyncedLyricsBar
                  lyrics={lyrics}
                  isLoading={isLoadingLyrics}
                  activeLineIndex={activeLyricIndex}
                  offsetSec={lyricsOffsetSec}
                  onChangeOffset={handleChangeLyricsOffset}
                  onResetOffset={handleResetLyricsOffset}
                  onSyncLineNow={handleSyncLineNow}
                  onSeek={handleSeek}
                  onSearchCustom={handleSearchLyrics}
                />

                <ChordTimeline
                  beats={effectiveBeats}
                  beatsPerBar={activeSong.beatsPerBar || 4}
                  getCurrentTime={getSyncedTime}
                  activeBeatIndex={activeBeatIndex}
                  isPlaying={isPlaying}
                  displayShift={displayShift}
                  preferFlats={preferFlats}
                  simplifyChords={simplifyChords}
                  gridMultiplier={gridMultiplier}
                  detectedBpm={activeSong.bpm}
                  customBpm={customBpm}
                  barShift={barShift}
                  rhythmFillMode={rhythmFillMode}
                  isReanalyzingRhythm={isReanalyzingRhythm}
                  internetMatch={activeSong.internetMatch}
                  currentCapo={capo}
                  easyChordMode={easyChordMode}
                  isOptimizingInternet={isOptimizingInternet}
                  sections={activeSong.sections}
                  loopStart={loopStart}
                  loopEnd={loopEnd}
                  loopEnabled={loopEnabled}
                  viewMode={timelineView}
                  songTitle={activeSong.title}
                  songArtist={activeSong.channel}
                  songDuration={activeSong.duration}
                  melodyTab={melodyTab}
                  isLoadingMelodyTab={isLoadingMelodyTab}
                  guitarTab={guitarTab}
                  isLoadingTab={isLoadingTab}
                  gpTab={gpTab}
                  isLoadingGpTab={isLoadingGpTab}
                  onChangeViewMode={setTimelineView}
                  onRequestMelodyTab={handleRequestMelodyTab}
                  onReanalyzeMelodyTab={handleReanalyzeMelodyTab}
                  onRequestInternetTab={handleRequestInternetTab}
                  onSearchInternetTab={handleSearchInternetTab}
                  onUploadGpTab={handleUploadGpTab}
                  onDeleteGpTab={handleDeleteGpTab}
                  onPreviewChord={handlePreviewChordByName}
                  onPreviewTabNotes={handlePreviewTabNotes}
                  onLoopRange={handleLoopRange}
                  onToggleSimplify={handleToggleSimplify}
                  onToggleRhythmFill={handleToggleRhythmFill}
                  onReanalyzeRhythm={handleReanalyzeRhythm}
                  onOptimizeInternet={handleOptimizeInternet}
                  onToggleEasyChord={handleToggleEasyChord}
                  onApplyCapo={setCapo}
                  onChangeGridMultiplier={handleChangeGridMultiplier}
                  onSetCustomBpm={handleSetCustomBpm}
                  onChangeBarShift={handleChangeBarShift}
                  onResetBeatGrid={handleResetBeatGrid}
                  onSeek={handleSeek}
                  onEditBeats={handleEditBeats}
                />
              </div>

              <div className="flex flex-col gap-4 lg:col-span-4">
                {!stageFocus && activeSong.youtubeId && (
                  ecoMode && !showVideoInEco ? (
                    <div className="starry-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30">
                          <Youtube className="h-4 w-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-zinc-100">
                            Video YouTube Dijeda (Mode Hemat)
                          </p>
                          <p className="text-[11px] text-zinc-400">
                            Audio tetap sinkron 0 ms, HP jauh lebih adem.
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => setShowVideoInEco(true)}
                        className="shrink-0 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-200 hover:bg-white/15"
                      >
                        Tampilkan
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      <YouTubeVideoCard
                        ref={ytPlayerRef}
                        videoId={activeSong.youtubeId}
                        title={activeSong.title}
                        audioMode="stems"
                        isPlaying={isPlaying}
                        currentTime={currentTime}
                        playbackRate={playbackRate}
                        seekSignal={seekSignal}
                      />
                      {ecoMode && (
                        <button
                          onClick={() => setShowVideoInEco(false)}
                          className="self-end text-[11px] font-medium text-emerald-300/80 hover:text-emerald-200"
                        >
                          Sembunyikan Video (Mode Hemat)
                        </button>
                      )}
                    </div>
                  )
                )}

                <GuitarChordCard
                  currentChord={displayCurrentChord}
                  nextChord={displayNextChord}
                  capo={capo}
                  easyChordMode={easyChordMode}
                  beatInBar={activeBeat?.beatInBar ?? 1}
                  beatsPerBar={activeSong.beatsPerBar || 4}
                  onStrumChord={handleStrumChord}
                />

                <StemMixer
                  mixer={mixer}
                  isPlaying={isPlaying}
                  getLevels={getStemLevels}
                  hasStems={hasSixStems}
                  canUpgradeToStems={Boolean(activeSong.youtubeId)}
                  isUpgrading={
                    activeJob?.songId === activeSong.id &&
                    (activeJob.status === "queued" ||
                      activeJob.status === "processing")
                  }
                  canClearCache={Boolean(activeSong.youtubeId && hasSixStems)}
                  ecoMode={ecoMode}
                  onChange={handleMixerChange}
                  onUpgradeToStems={handleUpgradeToStems}
                  onClearCache={handleClearStemsCache}
                />
              </div>
            </div>
          </>
        )}
      </main>

      {/* Bottom Transport Dock */}
      {activeSong && (
        <TransportBar
          isPlaying={isPlaying}
          isLoadingAudio={isLoadingAudio}
          playbackRate={playbackRate}
          capo={capo}
          transpose={transpose}
          syncOffsetMs={syncOffsetMs}
          recommendedCapo={easyCapoRec.capo}
          metronomeEnabled={metronomeEnabled}
          loopStart={loopStart}
          loopEnd={loopEnd}
          loopEnabled={loopEnabled}
          onTogglePlay={handleTogglePlay}
          onSeekRelative={handleSeekRelative}
          onRestart={handleRestart}
          onChangeRate={handleChangeRate}
          onChangeCapo={setCapo}
          onChangeTranspose={setTranspose}
          onChangeSyncOffset={setSyncOffsetMs}
          onToggleMetronome={handleToggleMetronome}
          onSetLoopA={handleSetLoopA}
          onSetLoopB={handleSetLoopB}
          onToggleLoop={handleToggleLoop}
          onClearLoop={handleClearLoop}
        />
      )}

      {/* Upload & Song Library Modal */}
      <SongLibraryModal
        open={libraryOpen}
        songs={songs}
        activeSongId={activeSong?.id ?? null}
        activeJob={activeJob}
        isCreatingDemo={isCreatingDemo}
        gpuName={health?.gpuName ?? null}
        onClose={() => setLibraryOpen(false)}
        onUploadFile={handleUploadFile}
        onSelectSong={handleSelectSong}
        onDeleteSong={handleDeleteSong}
        onLoadDemo={handleLoadDemo}
      />
    </div>
  );
}
