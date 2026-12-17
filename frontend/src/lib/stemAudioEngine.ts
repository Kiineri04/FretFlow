/**
 * Sample-Accurate 6-Stem Web Audio API Engine
 *
 * Decodes all 6 Demucs stems into in-memory AudioBuffers and starts all 6
 * AudioBufferSourceNodes on the exact same Web Audio hardware sample timestamp
 * (0.000 ms inter-stem drift — studio-master phase coherence!).
 *
 * Features:
 *  - Exact 0.000 ms lock across Vocals, Guitar, Bass, Drums, Piano, Other
 *  - Instant zero-latency Volume / Mute / Solo & live per-stem VU meters
 *  - Gentle Master Limiter (DynamicsCompressorNode) preventing digital clipping
 *  - Pure direct bypass at 1.0x speed (zero DSP coloration)
 *  - Real-time Hann-windowed Pitch-Compensating AudioWorklet when speed != 1.0x
 *    so tempo changes (0.5x–1.25x) preserve original pitch with 0.000 ms stem drift
 *  - Synthesized wooden Metronome click synced to beat grid
 */

import { getStemAudioUrl, STEM_ORDER, StemName } from "./api";

export interface StemControlState {
  volume: number; // 0..1.25
  muted: boolean;
  solo: boolean;
}

export type MixerState = Record<StemName, StemControlState>;

export function createDefaultMixerState(): MixerState {
  return {
    vocals: { volume: 1, muted: false, solo: false },
    guitar: { volume: 1, muted: false, solo: false },
    bass: { volume: 1, muted: false, solo: false },
    drums: { volume: 1, muted: false, solo: false },
    piano: { volume: 1, muted: false, solo: false },
    other: { volume: 1, muted: false, solo: false },
  };
}

export type TrackKey = StemName | "original";

interface StemBufferTrack {
  name: TrackKey;
  buffer: AudioBuffer;
  gainNode: GainNode;
  analyser: AnalyserNode;
  meterBuf: Uint8Array<ArrayBuffer>;
  activeSource: AudioBufferSourceNode | null;
}

/**
 * Inline AudioWorklet code for real-time dual-head Hann-windowed pitch shifting.
 * Used ONLY when playbackRate !== 1.0 to restore exact original pitch while
 * keeping all 6 stems sample-locked at the requested speed.
 */
const PITCH_WORKLET_CODE = `
class PitchCompensatorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'pitchRatio', defaultValue: 1.0, minValue: 0.5, maxValue: 2.0, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.bufSize = 8192;
    this.mask = this.bufSize - 1;
    this.windowSize = 3072; // ~70ms at 44.1kHz — clean for guitar & vocals
    this.bufL = new Float32Array(this.bufSize);
    this.bufR = new Float32Array(this.bufSize);
    this.writeIdx = 0;
    this.phase = 0;
  }

  readInterp(buf, pos) {
    const idx0 = Math.floor(pos) & this.mask;
    const idx1 = (idx0 + 1) & this.mask;
    const frac = pos - Math.floor(pos);
    return buf[idx0] * (1 - frac) + buf[idx1] * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || output.length === 0) return true;

    const inL = input[0];
    const inR = input[1] || input[0];
    const outL = output[0];
    const outR = output[1];
    if (!inL) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const ratioArr = parameters.pitchRatio;
    const pitchRatio = ratioArr.length > 0 ? ratioArr[0] : 1.0;

    // Pure zero-latency passthrough when pitchRatio is 1.0
    if (Math.abs(pitchRatio - 1.0) < 0.002) {
      outL.set(inL);
      if (outR && inR) outR.set(inR);
      return true;
    }

    const W = this.windowSize;
    const step = (1.0 - pitchRatio) / W;

    for (let i = 0; i < outL.length; i++) {
      this.bufL[this.writeIdx] = inL[i];
      this.bufR[this.writeIdx] = inR ? inR[i] : inL[i];

      let pA = this.phase;
      let pB = pA + 0.5;
      if (pB >= 1.0) pB -= 1.0;

      const dA = pA * W + 16;
      const dB = pB * W + 16;

      // Hann windows sum to exactly 1.0 everywhere (pB = pA + 0.5)
      const wA = 0.5 * (1.0 - Math.cos(6.283185307179586 * pA));
      const wB = 1.0 - wA;

      const posA = this.writeIdx - dA + this.bufSize * 2;
      const posB = this.writeIdx - dB + this.bufSize * 2;

      const sL = this.readInterp(this.bufL, posA) * wA + this.readInterp(this.bufL, posB) * wB;
      outL[i] = sL;
      if (outR) {
        const sR = this.readInterp(this.bufR, posA) * wA + this.readInterp(this.bufR, posB) * wB;
        outR[i] = sR;
      }

      this.writeIdx = (this.writeIdx + 1) & this.mask;
      this.phase += step;
      if (this.phase >= 1.0) this.phase -= 1.0;
      else if (this.phase < 0.0) this.phase += 1.0;
    }

    return true;
  }
}
registerProcessor('pitch-compensator', PitchCompensatorProcessor);
`;

export class StemAudioEngine {
  private ctx: AudioContext | null = null;
  private mixBus: GainNode | null = null;
  private pitchNode: AudioWorkletNode | null = null;
  private pitchWorkletLoaded = false;
  private pitchBypassed = true;
  private limiter: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;

  private tracks: Map<TrackKey, StemBufferTrack> = new Map();
  private liveSources: Set<AudioBufferSourceNode> = new Set();
  private loadSeq = 0;
  private playSeq = 0;
  private loadAbort: AbortController | null = null;
  private loadedSongId: string | null = null;
  private clickNoiseBuf: AudioBuffer | null = null;
  private chuckNoiseBuf: AudioBuffer | null = null;
  private isLoaded = false;
  private isPlaying = false;
  private playbackRate = 1.0;
  private mixerState: MixerState = createDefaultMixerState();

  // Sample-accurate transport clock
  private duration = 0;
  private offsetAtPlay = 0; // song seconds at start of current segment
  private ctxStartTime = 0; // AudioContext.currentTime at start of current segment
  private endTimer: ReturnType<typeof setTimeout> | null = null;

  public onEnded?: () => void;

  public getLoadedSongId(): string | null {
    return this.loadedSongId;
  }

  private disconnectTrackNodes(track: StemBufferTrack): void {
    try {
      track.gainNode.disconnect();
      track.analyser.disconnect();
    } catch {
      // ignore
    }
  }

  private clearTracksInternal(): void {
    this.playSeq++;
    this.stopActiveSources();
    this.isPlaying = false;
    this.offsetAtPlay = 0;
    this.duration = 0;
    this.isLoaded = false;
    this.loadedSongId = null;
    for (const track of this.tracks.values()) {
      this.disconnectTrackNodes(track);
    }
    this.tracks.clear();
  }

  private async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();

      this.mixBus = this.ctx.createGain();
      this.mixBus.gain.value = 1.0;

      // Gentle master limiter so loud mastered tracks + boosted stems never distort
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.5;
      this.limiter.knee.value = 6;
      this.limiter.ratio.value = 12;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.12;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.96;

      this.mixBus.connect(this.limiter);
      this.limiter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this.pitchBypassed = true;
    }

    return this.ctx;
  }

  /** Lazily load & splice the Pitch-Compensator AudioWorklet ONLY when speed != 1.0x (0% JS audio CPU at 1.0x!) */
  private async ensurePitchRouting(needPitchShift: boolean): Promise<void> {
    if (!this.ctx || !this.mixBus || !this.limiter) return;

    if (!needPitchShift) {
      if (!this.pitchBypassed) {
        try {
          this.mixBus.disconnect();
          this.pitchNode?.disconnect();
          this.mixBus.connect(this.limiter);
          this.pitchBypassed = true;
        } catch {
          // ignore
        }
      }
      return;
    }

    // Load worklet lazily only on first non-1.0x speed change
    if (!this.pitchWorkletLoaded && this.ctx.audioWorklet) {
      try {
        const blob = new Blob([PITCH_WORKLET_CODE], {
          type: "application/javascript",
        });
        const url = URL.createObjectURL(blob);
        await this.ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);

        this.pitchNode = new AudioWorkletNode(this.ctx, "pitch-compensator", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        this.pitchWorkletLoaded = true;
      } catch {
        this.pitchNode = null;
      }
    }

    if (this.pitchNode && this.pitchBypassed) {
      try {
        this.mixBus.disconnect();
        this.mixBus.connect(this.pitchNode);
        this.pitchNode.connect(this.limiter);
        this.pitchBypassed = false;
      } catch {
        // ignore
      }
    }
  }

  public async loadSong(
    songId: string,
    stems: TrackKey[] = STEM_ORDER,
    onProgress?: (loadedCount: number, total: number) => void
  ): Promise<number> {
    const mySeq = ++this.loadSeq;
    this.loadAbort?.abort();
    const controller = new AbortController();
    this.loadAbort = controller;

    this.clearTracksInternal();

    const decodedTracks: StemBufferTrack[] = [];
    const cleanupDecoded = () => {
      for (const t of decodedTracks) {
        this.disconnectTrackNodes(t);
      }
      decodedTracks.length = 0;
    };

    try {
      const ctx = await this.ensureContext();
      if (mySeq !== this.loadSeq || controller.signal.aborted) {
        return 0;
      }

      let loadedCount = 0;
      const total = stems.length;

      // Decode in small batches of 2 instead of all 6 at once to slash peak RAM & CPU spikes on phones!
      const BATCH_SIZE = 2;
      for (let i = 0; i < stems.length; i += BATCH_SIZE) {
        if (mySeq !== this.loadSeq || controller.signal.aborted) {
          cleanupDecoded();
          return 0;
        }
        const batch = stems.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.all(
          batch.map(async (stemName) => {
            const url = getStemAudioUrl(songId, stemName);
            const resp = await fetch(url, { signal: controller.signal });
            if (!resp.ok) {
              throw new Error(`Gagal mengunduh stem ${stemName}`);
            }
            if (mySeq !== this.loadSeq || controller.signal.aborted) {
              return null;
            }
            const arrayBuf = await resp.arrayBuffer();
            if (mySeq !== this.loadSeq || controller.signal.aborted) {
              return null;
            }
            const audioBuffer = await ctx.decodeAudioData(arrayBuf);
            if (mySeq !== this.loadSeq || controller.signal.aborted || !this.mixBus) {
              return null;
            }

            const gainNode = ctx.createGain();
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 128; // lighter FFT for VU meters
            analyser.smoothingTimeConstant = 0.72;

            gainNode.connect(analyser);
            analyser.connect(this.mixBus);

            loadedCount++;
            if (mySeq === this.loadSeq && !controller.signal.aborted) {
              onProgress?.(loadedCount, total);
            }

            return {
              name: stemName,
              buffer: audioBuffer,
              gainNode,
              analyser,
              meterBuf: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
              activeSource: null,
            } as StemBufferTrack;
          })
        );
        for (const r of batchResults) {
          if (r) decodedTracks.push(r);
        }
        if (mySeq !== this.loadSeq || controller.signal.aborted) {
          cleanupDecoded();
          return 0;
        }
      }

      if (mySeq !== this.loadSeq || controller.signal.aborted) {
        cleanupDecoded();
        return 0;
      }

      // Hard invariant guarantee: ensure tracks map & sources are strictly empty before committing
      this.clearTracksInternal();

      let maxDur = 0;
      for (const t of decodedTracks) {
        this.tracks.set(t.name, t);
        if (t.buffer.duration > maxDur) maxDur = t.buffer.duration;
      }

      this.duration = maxDur;
      this.offsetAtPlay = 0;
      this.isLoaded = true;
      this.loadedSongId = songId;
      this.applyMixerGains();
      this.updatePitchWorkletParam();
      if (this.loadAbort === controller) {
        this.loadAbort = null;
      }
      return this.duration;
    } catch (err) {
      cleanupDecoded();
      if (
        mySeq !== this.loadSeq ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return 0;
      }
      throw err;
    }
  }

  public getDuration(): number {
    return this.duration;
  }

  public getCurrentTime(): number {
    if (!this.isPlaying || !this.ctx) {
      return this.offsetAtPlay;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.ctxStartTime);
    const pos = this.offsetAtPlay + elapsed * this.playbackRate;
    return Math.min(this.duration, pos);
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  private stopActiveSources(): void {
    if (this.endTimer) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    for (const src of this.liveSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.liveSources.clear();

    for (const track of this.tracks.values()) {
      if (track.activeSource) {
        try {
          track.activeSource.onended = null;
          track.activeSource.stop();
          track.activeSource.disconnect();
        } catch {
          // already stopped
        }
        track.activeSource = null;
      }
    }
  }

  private startSourcesFrom(offsetSec: number): void {
    if (!this.ctx || !this.isLoaded) return;
    this.stopActiveSources();

    const clamped = Math.max(0, Math.min(offsetSec, Math.max(0, this.duration - 0.02)));
    // Schedule all 6 sources on the EXACT same hardware clock timestamp (0.000 ms drift!)
    const startWhen = this.ctx.currentTime + 0.025;

    for (const track of this.tracks.values()) {
      const src = this.ctx.createBufferSource();
      src.buffer = track.buffer;
      src.playbackRate.setValueAtTime(this.playbackRate, startWhen);
      src.connect(track.gainNode);
      this.liveSources.add(src);
      src.onended = () => {
        this.liveSources.delete(src);
        if (track.activeSource === src) {
          track.activeSource = null;
        }
      };
      if (clamped < track.buffer.duration) {
        src.start(startWhen, clamped);
      } else {
        this.liveSources.delete(src);
        src.onended = null;
      }
      track.activeSource = src;
    }

    this.offsetAtPlay = clamped;
    this.ctxStartTime = startWhen;
    this.isPlaying = true;
    this.updatePitchWorkletParam();
    this.scheduleEndWatcher();
  }

  private scheduleEndWatcher(): void {
    if (this.endTimer) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    const remainingSongSec = Math.max(0, this.duration - this.offsetAtPlay);
    const remainingWallMs = (remainingSongSec / Math.max(0.25, this.playbackRate)) * 1000 + 80;
    this.endTimer = setTimeout(() => {
      if (this.isPlaying && this.getCurrentTime() >= this.duration - 0.05) {
        this.stopActiveSources();
        this.isPlaying = false;
        this.offsetAtPlay = 0;
        this.onEnded?.();
      }
    }, remainingWallMs);
  }

  public async play(): Promise<boolean> {
    if (!this.isLoaded || this.tracks.size === 0) return false;
    const myLoadSeq = this.loadSeq;
    const myPlaySeq = ++this.playSeq;
    const ctx = await this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (
      myLoadSeq !== this.loadSeq ||
      myPlaySeq !== this.playSeq ||
      !this.isLoaded ||
      this.tracks.size === 0
    ) {
      return false;
    }
    const startOffset =
      this.offsetAtPlay >= this.duration - 0.05 ? 0 : this.offsetAtPlay;
    this.startSourcesFrom(startOffset);
    return true;
  }

  public pause(): void {
    this.playSeq++;
    if (this.isPlaying) {
      this.offsetAtPlay = this.getCurrentTime();
    }
    this.stopActiveSources();
    this.isPlaying = false;
  }

  public seek(seconds: number): void {
    if (!this.isLoaded) return;
    const clamped = Math.max(0, Math.min(seconds, Math.max(0, this.duration - 0.02)));
    if (this.isPlaying) {
      this.startSourcesFrom(clamped);
    } else {
      this.offsetAtPlay = clamped;
    }
  }

  public setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(1.5, rate));
    if (Math.abs(clamped - this.playbackRate) < 0.001) return;

    if (this.isPlaying && this.ctx) {
      // Anchor current song position before changing rate so timeline stays exact
      const nowPos = this.getCurrentTime();
      const nowCtx = this.ctx.currentTime;
      this.offsetAtPlay = nowPos;
      this.ctxStartTime = nowCtx;
      this.playbackRate = clamped;

      for (const track of this.tracks.values()) {
        if (track.activeSource) {
          track.activeSource.playbackRate.setValueAtTime(clamped, nowCtx);
        }
      }
      this.updatePitchWorkletParam();
      this.scheduleEndWatcher();
    } else {
      this.playbackRate = clamped;
      this.updatePitchWorkletParam();
    }
  }

  private updatePitchWorkletParam(): void {
    const needPitchShift = Math.abs(this.playbackRate - 1.0) >= 0.002;
    this.ensurePitchRouting(needPitchShift).then(() => {
      if (!this.pitchNode || !this.ctx) return;
      const param = this.pitchNode.parameters.get("pitchRatio");
      if (param) {
        const targetRatio = needPitchShift ? 1.0 / this.playbackRate : 1.0;
        param.setValueAtTime(targetRatio, this.ctx.currentTime);
      }
    });
  }

  public updateMixer(state: MixerState): void {
    this.mixerState = state;
    this.applyMixerGains();
  }

  private applyMixerGains(): void {
    const anySolo = Object.values(this.mixerState).some((s) => s.solo);
    const now = this.ctx ? this.ctx.currentTime : 0;

    for (const [name, track] of this.tracks.entries()) {
      let targetGain = 1.0;
      if (name !== "original") {
        const cfg = this.mixerState[name];
        if (!cfg) continue;
        targetGain = cfg.volume;
        if (cfg.muted || (anySolo && !cfg.solo)) {
          targetGain = 0;
        }
      }
      if (this.ctx) {
        const param = track.gainNode.gain;
        // Cancel previous automation events so rapid slider drags NEVER accumulate an event storm!
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(targetGain, now + 0.015);
      } else {
        track.gainNode.gain.value = targetGain;
      }
    }
  }

  public getStemLevels(): Record<StemName, number> {
    const levels: Record<StemName, number> = {
      vocals: 0,
      guitar: 0,
      bass: 0,
      drums: 0,
      piano: 0,
      other: 0,
    };
    if (!this.isPlaying) return levels;

    for (const [name, track] of this.tracks.entries()) {
      if (name === "original") continue;
      track.analyser.getByteTimeDomainData(track.meterBuf);
      let sumSq = 0;
      for (let i = 0; i < track.meterBuf.length; i++) {
        const v = (track.meterBuf[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / track.meterBuf.length);
      levels[name] = Math.min(1, rms * 3.4);
    }
    return levels;
  }

  /**
   * Pure pitchless studio click ("tik") — identical on every beat (no musical pitch to clash with song key!)
   * Built from a short bandpass-filtered noise burst + crisp transient snap.
   */
  public playMetronomeClick(_isDownbeat: boolean, delaySec = 0): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    // Create cached 18ms percussive noise impulse buffer once (zero pitch!)
    if (!this.clickNoiseBuf || this.clickNoiseBuf.sampleRate !== this.ctx.sampleRate) {
      const sr = this.ctx.sampleRate;
      const len = Math.floor(sr * 0.018);
      const buf = this.ctx.createBuffer(1, len, sr);
      const data = buf.getChannelData(0);
      // Deterministic crisp impulse + exponentially decaying white noise
      let seed = 1337;
      for (let i = 0; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        const rnd = (seed / 1073741823.5) - 1.0;
        const env = Math.exp(-i / (sr * 0.0032));
        data[i] = rnd * env;
      }
      this.clickNoiseBuf = buf;
    }

    const now = this.ctx.currentTime + Math.max(0, delaySec);

    const src = this.ctx.createBufferSource();
    src.buffer = this.clickNoiseBuf;

    // Bandpass around 2.2 kHz (wide Q=1.1 so it stays purely pitchless, crisp & woody)
    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(2200, now);
    filter.Q.setValueAtTime(1.1, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(1.8, now);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);

    src.start(now);
    src.stop(now + 0.02);
  }

  /**
   * Playable acoustic guitar chord strum preview!
   * Takes 6 fret numbers [E2, A2, D3, G3, B3, E4] (-1 = muted) and strums them
   * cleanly through Web Audio so guitarists can hear chords or strumming patterns!
   */
  public playGuitarStrum(
    frets: [number, number, number, number, number, number],
    capo = 0,
    direction: "down" | "up" | "mute" = "down",
    delaySec = 0
  ): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    const now = this.ctx.currentTime + 0.01 + Math.max(0, delaySec);

    // Percussive muted string "chuck" (×)
    if (direction === "mute") {
      if (
        !this.chuckNoiseBuf ||
        this.chuckNoiseBuf.sampleRate !== this.ctx.sampleRate
      ) {
        const sr = this.ctx.sampleRate;
        const len = Math.floor(sr * 0.04);
        const buf = this.ctx.createBuffer(1, len, sr);
        const data = buf.getChannelData(0);
        let seed = 4242;
        for (let i = 0; i < len; i++) {
          seed = (seed * 16807) % 2147483647;
          const rnd = seed / 1073741823.5 - 1.0;
          const env = Math.exp(-i / (sr * 0.008));
          data[i] = rnd * env;
        }
        this.chuckNoiseBuf = buf;
      }

      const src = this.ctx.createBufferSource();
      src.buffer = this.chuckNoiseBuf;

      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1400, now);
      bp.Q.setValueAtTime(1.6, now);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.5, now + 0.004);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.038);

      src.connect(bp);
      bp.connect(env);
      env.connect(this.ctx.destination);
      src.start(now);
      src.stop(now + 0.04);
      return;
    }

    // Standard tuning MIDI notes for strings 6..1: E2(40), A2(45), D3(50), G3(55), B3(59), E4(64)
    const openMidi = [40, 45, 50, 55, 59, 64];
    const stringOrder = direction === "up" ? [5, 4, 3, 2] : [0, 1, 2, 3, 4, 5];
    const stagger = direction === "up" ? 0.018 : 0.024;
    const peakGain = direction === "up" ? 0.11 : 0.16;
    const decaySec = direction === "up" ? 0.95 : 1.35;
    let strumIndex = 0;

    for (const s of stringOrder) {
      const fret = frets[s];
      if (fret < 0) continue;
      const midi = openMidi[s] + fret + capo;
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      const tStart = now + strumIndex * stagger;
      strumIndex++;

      // Warm guitar string synthesis: triangle body + lowpass-swept sawtooth pluck
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = "triangle";
      osc2.type = "sawtooth";
      osc1.frequency.setValueAtTime(freq, tStart);
      osc2.frequency.setValueAtTime(freq, tStart);

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(Math.min(5200, freq * 7), tStart);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(420, freq * 1.9),
        tStart + 0.75
      );

      const g1 = this.ctx.createGain();
      const g2 = this.ctx.createGain();
      g1.gain.value = 0.75;
      g2.gain.value = 0.25;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0008, tStart);
      env.gain.linearRampToValueAtTime(peakGain, tStart + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0008, tStart + decaySec);

      osc1.connect(g1);
      osc2.connect(g2);
      g1.connect(filter);
      g2.connect(filter);
      filter.connect(env);
      env.connect(this.ctx.destination);

      osc1.start(tStart);
      osc2.start(tStart);
      osc1.stop(tStart + decaySec + 0.05);
      osc2.stop(tStart + decaySec + 0.05);
    }
  }

  /**
   * Play arbitrary tab notes (supports 4-string bass, 6/7-string guitar, single notes or chords).
   */
  public playTabNotes(
    notes: { string: number; fret: number | "x" }[],
    tuningMidi: number[] = [64, 59, 55, 50, 45, 40],
    capo = 0,
    direction: "down" | "up" = "down"
  ): void {
    if (!notes || notes.length === 0) return;

    const nonMuted = notes.filter(
      (n): n is { string: number; fret: number } =>
        typeof n.fret === "number" && n.fret >= 0
    );
    if (nonMuted.length === 0) {
      this.playGuitarStrum([-1, -1, 0, 0, -1, -1], capo, "mute");
      return;
    }

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    const ordered = [...nonMuted].sort((a, b) =>
      direction === "up" ? a.string - b.string : b.string - a.string
    );
    const now = this.ctx.currentTime + 0.01;
    const stagger = ordered.length > 1 ? 0.022 : 0;
    const peakGain = ordered.length === 1 ? 0.22 : 0.15;
    const decaySec = ordered.length === 1 ? 1.15 : 1.3;

    ordered.forEach((n, idx) => {
      if (!this.ctx) return;
      const baseMidi = tuningMidi[n.string] ?? 40;
      const midi = baseMidi + n.fret + capo;
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      const tStart = now + idx * stagger;

      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = "triangle";
      osc2.type = "sawtooth";
      osc1.frequency.setValueAtTime(freq, tStart);
      osc2.frequency.setValueAtTime(freq, tStart);

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(Math.min(5200, freq * 7), tStart);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(260, freq * 1.9),
        tStart + 0.75
      );

      const g1 = this.ctx.createGain();
      const g2 = this.ctx.createGain();
      g1.gain.value = 0.75;
      g2.gain.value = 0.25;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0008, tStart);
      env.gain.linearRampToValueAtTime(peakGain, tStart + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0008, tStart + decaySec);

      osc1.connect(g1);
      osc2.connect(g2);
      g1.connect(filter);
      g2.connect(filter);
      filter.connect(env);
      env.connect(this.ctx.destination);

      osc1.start(tStart);
      osc2.start(tStart);
      osc1.stop(tStart + decaySec + 0.05);
      osc2.stop(tStart + decaySec + 0.05);
    });
  }

  public disposeTracks(): void {
    this.loadSeq++;
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.clearTracksInternal();
  }

  public destroy(): void {
    this.disposeTracks();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.mixBus = null;
      this.pitchNode = null;
      this.pitchWorkletLoaded = false;
      this.limiter = null;
      this.masterGain = null;
      this.clickNoiseBuf = null;
      this.chuckNoiseBuf = null;
    }
  }
}
