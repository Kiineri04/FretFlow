"use client";

import React, { useEffect, useRef } from "react";
import {
  Drum,
  Guitar,
  HardDrive,
  Loader2,
  Mic,
  Music,
  Piano,
  Radio,
  RotateCcw,
  Sliders,
  Sparkles,
  Zap,
} from "lucide-react";
import { STEM_ORDER, StemName } from "@/lib/api";
import { createDefaultMixerState, MixerState } from "@/lib/stemAudioEngine";

interface StemMixerProps {
  mixer: MixerState;
  isPlaying: boolean;
  getLevels?: () => Record<StemName, number>;
  hasStems?: boolean;
  canUpgradeToStems?: boolean;
  isUpgrading?: boolean;
  canClearCache?: boolean;
  ecoMode?: boolean;
  onChange: (next: MixerState) => void;
  onUpgradeToStems?: () => void;
  onClearCache?: () => void;
}

const STEM_META: Record<
  StemName,
  {
    label: string;
    memberTag?: string;
    hex: string;
    color: string;
    accentBorder: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  vocals: {
    label: "Vokal",
    memberTag: "Kita",
    hex: "#ff4d5a",
    color: "text-[#ff4d5a]",
    accentBorder: "border-l-[#ff4d5a]",
    icon: Mic,
  },
  guitar: {
    label: "Gitar",
    memberTag: "Bocchi",
    hex: "#ff4fa3",
    color: "text-[#ff4fa3]",
    accentBorder: "border-l-[#ff4fa3]",
    icon: Guitar,
  },
  bass: {
    label: "Bass",
    memberTag: "Ryo",
    hex: "#38bdf8",
    color: "text-[#38bdf8]",
    accentBorder: "border-l-[#38bdf8]",
    icon: Radio,
  },
  drums: {
    label: "Drum",
    memberTag: "Nijika",
    hex: "#ffd43b",
    color: "text-[#ffd43b]",
    accentBorder: "border-l-[#ffd43b]",
    icon: Drum,
  },
  piano: {
    label: "Piano",
    hex: "#a855f7",
    color: "text-purple-400",
    accentBorder: "border-l-purple-500",
    icon: Piano,
  },
  other: {
    label: "Lainnya",
    hex: "#2dd4bf",
    color: "text-teal-400",
    accentBorder: "border-l-teal-400",
    icon: Music,
  },
};

interface PresetDef {
  id: string;
  label: string;
  desc: string;
  build: () => MixerState;
}

const PRESETS: PresetDef[] = [
  {
    id: "original",
    label: "Full Band",
    desc: "Semua instrumen 100%",
    build: () => createDefaultMixerState(),
  },
  {
    id: "guitar-minus-one",
    label: "Guitar Minus-One",
    desc: "Matikan gitar asli, saatnya kamu solo!",
    build: () => ({
      ...createDefaultMixerState(),
      guitar: { volume: 0, muted: true, solo: false },
    }),
  },
  {
    id: "no-vocals",
    label: "Tanpa Vokal",
    desc: "Instrumental penuh tanpa vokal",
    build: () => ({
      ...createDefaultMixerState(),
      vocals: { volume: 0, muted: true, solo: false },
    }),
  },
  {
    id: "backing-drums-bass",
    label: "Drum + Bass",
    desc: "Nijika & Ryo rhythm section only",
    build: () => ({
      vocals: { volume: 0.25, muted: true, solo: false },
      guitar: { volume: 0, muted: true, solo: false },
      bass: { volume: 1.0, muted: false, solo: false },
      drums: { volume: 1.0, muted: false, solo: false },
      piano: { volume: 0.4, muted: false, solo: false },
      other: { volume: 0.3, muted: false, solo: false },
    }),
  },
  {
    id: "guitar-only",
    label: "Fokus Gitar",
    desc: "Solo stem gitar untuk ngulik part susah",
    build: () => ({
      ...createDefaultMixerState(),
      guitar: { volume: 1.15, muted: false, solo: true },
    }),
  },
];

const StemMixer = React.memo(function StemMixer({
  mixer,
  isPlaying,
  getLevels,
  hasStems = true,
  canUpgradeToStems = false,
  isUpgrading = false,
  canClearCache = false,
  ecoMode = false,
  onChange,
  onUpgradeToStems,
  onClearCache,
}: StemMixerProps) {
  const anySolo = Object.values(mixer).some((s) => s.solo);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isVisibleRef = useRef(true);
  const vuBarRefs = useRef<Partial<Record<StemName, HTMLDivElement | null>>>({});
  const mixerRef = useRef(mixer);
  mixerRef.current = mixer;

  // Pause VU analyser reads when scrolled off-screen (huge mobile battery saver!)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        isVisibleRef.current = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.01 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasStems]);

  // Drive segmented LED VU meters directly via GPU transform: scaleX() — ZERO React re-renders!
  useEffect(() => {
    if (!isPlaying || !hasStems || !getLevels) {
      for (const name of STEM_ORDER) {
        const el = vuBarRefs.current[name];
        if (el) el.style.transform = "scaleX(0)";
      }
      return;
    }

    const intervalMs = ecoMode ? 180 : 90;
    const timer = setInterval(() => {
      if (document.hidden || !isVisibleRef.current) return;
      const lvls = getLevels();
      const curMixer = mixerRef.current;
      const soloActive = Object.values(curMixer).some((s) => s.solo);
      for (const name of STEM_ORDER) {
        const el = vuBarRefs.current[name];
        if (!el) continue;
        const st = curMixer[name];
        const muted = st.muted || (soloActive && !st.solo);
        const val = muted ? 0 : Math.min(1, lvls[name] || 0);
        el.style.transform = `scaleX(${val.toFixed(3)})`;
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [isPlaying, hasStems, getLevels, ecoMode]);

  const updateStem = (
    name: StemName,
    patch: Partial<{ volume: number; muted: boolean; solo: boolean }>
  ) => {
    onChange({
      ...mixer,
      [name]: { ...mixer[name], ...patch },
    });
  };

  if (!hasStems) {
    return (
      <div className="starry-card zine-diagonal flex flex-col gap-3 rounded-2xl p-4">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#38bdf8]/15 text-[#38bdf8] ring-1 ring-[#38bdf8]/30">
            <Zap className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
              Mode Cepat (Audio Presisi 0 ms)
            </h2>
            <p className="text-[11px] font-medium text-[#38bdf8]">
              Sinkronisasi hardware 100% — siap nge-jam langsung
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#0b0b14]/90 p-3.5 text-xs text-zinc-300">
          <p className="leading-relaxed text-zinc-400">
            Audio lagu & metronome berjalan di satu jam Web Audio yang sama. Mau{" "}
            <strong className="text-[#ff7bc0]">
              matikan gitar asli (Minus-One)
            </strong>{" "}
            atau atur volume vokal, bass, & drum? Aktifkan konsol 6-Stem AI di bawah:
          </p>

          {canUpgradeToStems && onUpgradeToStems && (
            <button
              disabled={isUpgrading}
              onClick={onUpgradeToStems}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#ff4fa3] via-[#ff5c77] to-[#ffd43b] px-4 py-2.5 text-xs font-extrabold text-zinc-950 shadow-[0_0_22px_rgba(255,79,163,0.35)] transition hover:brightness-110 disabled:opacity-60"
            >
              {isUpgrading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Memisahkan 6-Stem AI...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Aktifkan Konsol 6-Stem AI
                </>
              )}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="starry-card flex flex-col gap-3 rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#ffd43b]/15 text-[#ffd43b] ring-1 ring-[#ffd43b]/30">
            <Sliders className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200">
              STARRY Console · 6-Stem
            </h2>
            <p className="text-[11px] text-zinc-500">
              Fader instrumen & segmented LED meter
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {canClearCache && onClearCache && (
            <button
              onClick={onClearCache}
              className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-zinc-400 hover:border-[#ff4d5a]/40 hover:bg-[#ff4d5a]/10 hover:text-[#ff7b85]"
              title="Hapus file MP3 6-stem (~30 MB) dan kembali ke Mode Cepat"
            >
              <HardDrive className="h-3 w-3" />
              Hapus Stem
            </button>
          )}
          <button
            onClick={() => onChange(createDefaultMixerState())}
            className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10 hover:text-white"
            title="Reset semua stem ke 100%"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
        </div>
      </div>

      {/* Quick Presets */}
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            onClick={() => onChange(p.build())}
            title={p.desc}
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
              p.id === "guitar-minus-one"
                ? "border-[#ff4fa3]/50 bg-[#ff4fa3]/15 text-[#ff86c1] shadow-[0_0_12px_rgba(255,79,163,0.18)] hover:bg-[#ff4fa3]/25"
                : "border-white/10 bg-[#141422] text-zinc-300 hover:border-white/25 hover:text-white"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* 6 Hardware Console Channel Strips */}
      <div className="flex flex-col gap-2">
        {STEM_ORDER.map((stemName) => {
          const meta = STEM_META[stemName];
          const Icon = meta.icon;
          const st = mixer[stemName];
          const effectivelyMuted = st.muted || (anySolo && !st.solo);
          const pct = Math.round(st.volume * 100);
          const fillPct = Math.min(100, (pct / 125) * 100);

          return (
            <div
              key={stemName}
              className={`rounded-xl border border-l-[3px] px-3 py-2.5 transition ${
                meta.accentBorder
              } ${
                effectivelyMuted
                  ? "border-white/5 bg-[#0b0b13]/75 opacity-50"
                  : "border-white/10 bg-[#0d0d17]"
              }`}
            >
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex min-w-[96px] items-center gap-2">
                  <Icon className={`h-4 w-4 shrink-0 ${meta.color}`} />
                  <div className="leading-tight">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-100">
                      <span>{meta.label}</span>
                      {meta.memberTag && (
                        <span className="rounded bg-white/5 px-1 py-0.2 text-[9px] font-bold uppercase tracking-wider text-zinc-500">
                          {meta.memberTag}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[10px] font-semibold text-zinc-400">
                      {pct}%
                    </div>
                  </div>
                </div>

                {/* Illuminated Console Fader Track + Segmented LED VU Meter */}
                <div className="flex flex-1 flex-col gap-1.5">
                  <div className="relative flex h-4 items-center">
                    {/* Hardware rail */}
                    <div className="pointer-events-none absolute inset-x-0 h-2 overflow-hidden rounded-full bg-[#19192b] ring-1 ring-white/5">
                      <div
                        className="h-full rounded-full opacity-85"
                        style={{
                          width: `${fillPct}%`,
                          backgroundColor: meta.hex,
                        }}
                      />
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={125}
                      value={pct}
                      onChange={(e) =>
                        updateStem(stemName, {
                          volume: Number(e.target.value) / 100,
                          muted: Number(e.target.value) === 0,
                        })
                      }
                      className="console-fader relative z-10 w-full"
                      aria-label={`Volume ${meta.label}`}
                    />
                  </div>

                  {/* Segmented Hardware LED VU Meter */}
                  <div className="relative h-1.5 w-full overflow-hidden rounded-sm bg-[#151524]">
                    <div
                      ref={(el) => {
                        vuBarRefs.current[stemName] = el;
                      }}
                      className="led-meter-mask h-full w-full origin-left bg-gradient-to-r from-emerald-400 via-[#ffd43b] to-[#ff4fa3] will-change-transform"
                      style={{ transform: "scaleX(0)" }}
                    />
                  </div>
                </div>

                {/* Glowing Tactile M / S LED Switches */}
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => updateStem(stemName, { muted: !st.muted })}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg border font-mono text-[11px] font-black transition ${
                      st.muted
                        ? "border-[#ff4d5a]/80 bg-[#ff4d5a]/25 text-[#ff8a93] shadow-[0_0_12px_rgba(255,77,90,0.45)]"
                        : "border-white/10 bg-white/5 text-zinc-400 hover:border-white/25 hover:text-white"
                    }`}
                    title={`Mute ${meta.label}`}
                  >
                    M
                  </button>
                  <button
                    onClick={() => updateStem(stemName, { solo: !st.solo })}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg border font-mono text-[11px] font-black transition ${
                      st.solo
                        ? "border-[#ffd43b]/80 bg-[#ffd43b]/25 text-[#ffe066] shadow-[0_0_12px_rgba(255,212,59,0.45)]"
                        : "border-white/10 bg-white/5 text-zinc-400 hover:border-white/25 hover:text-white"
                    }`}
                    title={`Solo ${meta.label}`}
                  >
                    S
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

export default StemMixer;
