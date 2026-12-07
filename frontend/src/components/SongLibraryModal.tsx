"use client";

import React, { useRef, useState } from "react";
import {
  Disc3,
  Loader2,
  Music2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { JobStatus, SongSummary } from "@/lib/api";
import { formatTime } from "@/lib/musicTheory";

interface SongLibraryModalProps {
  open: boolean;
  songs: SongSummary[];
  activeSongId: string | null;
  activeJob: JobStatus | null;
  isCreatingDemo: boolean;
  gpuName: string | null;
  onClose: () => void;
  onUploadFile: (file: File) => void;
  onSelectSong: (songId: string) => void;
  onDeleteSong: (songId: string) => void;
  onLoadDemo: () => void;
}

export default function SongLibraryModal({
  open,
  songs,
  activeSongId,
  activeJob,
  isCreatingDemo,
  gpuName,
  onClose,
  onUploadFile,
  onSelectSong,
  onDeleteSong,
  onLoadDemo,
}: SongLibraryModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  if (!open) return null;

  const isBusy =
    activeJob?.status === "queued" || activeJob?.status === "processing";

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0 || isBusy) return;
    onUploadFile(files[0]);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#12121f] shadow-2xl">
        <div className="kessoku-stripe h-[3px] w-full" />
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#ff4fa3]/15 text-[#ff4fa3] ring-1 ring-[#ff4fa3]/30">
              <Music2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-white">
                Upload Lagu & Library STARRY
              </h2>
              <p className="text-xs text-zinc-400">
                Pemisahan 6-Stem AI (Demucs){" "}
                {gpuName ? `· Akselerasi ${gpuName}` : "· Mode CPU"}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {/* Upload Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFiles(e.dataTransfer.files);
            }}
            onClick={() => !isBusy && fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-7 text-center transition ${
              dragging
                ? "border-[#ff4fa3] bg-[#ff4fa3]/10"
                : isBusy
                ? "cursor-wait border-white/15 bg-[#0c0c15]"
                : "border-white/15 bg-[#0d0d17] hover:border-[#ff4fa3]/60 hover:bg-[#171528]"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.wav,.flac,.m4a,.ogg,.aac,audio/*"
              className="hidden"
              onChange={(e) => {
                handleFiles(e.target.files);
                e.target.value = "";
              }}
            />

            {isBusy && activeJob ? (
              <div className="w-full max-w-md">
                <div className="flex items-center justify-center gap-2 text-amber-400">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span className="text-sm font-semibold">
                    Memproses: {activeJob.title}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-slate-300">
                  {activeJob.message}
                </p>
                <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-300"
                    style={{ width: `${Math.max(4, activeJob.progress)}%` }}
                  />
                </div>
                <p className="mt-1.5 font-mono text-xs text-slate-400">
                  {activeJob.progress}%
                </p>
              </div>
            ) : (
              <>
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#ff4fa3]/15 text-[#ff4fa3]">
                  <Upload className="h-6 w-6" />
                </div>
                <p className="mt-3 text-sm font-semibold text-white">
                  Tarik file audio ke sini atau klik untuk memilih
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Mendukung MP3, WAV, FLAC, M4A, OGG — otomatis pisah 6 stem & deteksi chord
                </p>
              </>
            )}
          </div>

          {activeJob?.status === "failed" && (
            <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {activeJob.message}
            </div>
          )}

          {/* Quick Demo Button */}
          <div className="mt-4 flex items-center justify-between rounded-xl border border-[#38bdf8]/30 bg-[#38bdf8]/10 px-4 py-3">
            <div>
              <p className="text-xs font-bold text-[#7dd3fc]">
                Mau langsung tes semua fitur sekarang?
              </p>
              <p className="text-[11px] text-zinc-300/80">
                Coba lagu demo 6-stem bawaan (G – D – Em – C, 100 BPM) tanpa tunggu proses AI.
              </p>
            </div>
            <button
              disabled={isCreatingDemo || isBusy}
              onClick={onLoadDemo}
              className="flex shrink-0 items-center gap-1.5 rounded-xl bg-[#ffd43b] px-3.5 py-2 text-xs font-extrabold text-zinc-950 hover:bg-[#ffe066] disabled:opacity-50"
            >
              {isCreatingDemo ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Coba Lagu Demo
            </button>
          </div>

          {/* Saved Songs List */}
          <div className="mt-6">
            <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Lagu Tersimpan ({songs.length})
            </h3>

            {songs.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-6 text-center text-xs text-slate-500">
                Belum ada lagu tersimpan. Upload file MP3/WAV atau klik tombol demo di atas.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {songs.map((song) => {
                  const isActive = song.id === activeSongId;
                  return (
                    <div
                      key={song.id}
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 transition ${
                        isActive
                          ? "border-[#ff4fa3]/60 bg-[#ff4fa3]/12"
                          : "border-white/10 bg-[#0d0d17] hover:border-white/25"
                      }`}
                    >
                      <button
                        onClick={() => {
                          onSelectSong(song.id);
                          onClose();
                        }}
                        className="flex flex-1 items-center gap-3 text-left"
                      >
                        {song.thumbnail ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={song.thumbnail}
                            alt={song.title}
                            className="h-10 w-14 shrink-0 rounded-lg object-cover border border-slate-700"
                          />
                        ) : (
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                              isActive
                                ? "bg-amber-500 text-slate-950"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            <Disc3 className="h-4 w-4" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-white">
                            {song.title}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-400">
                            <span>{song.key}</span>
                            <span>·</span>
                            <span>{song.bpm} BPM</span>
                            <span>·</span>
                            <span>{formatTime(song.duration)}</span>
                          </div>
                        </div>
                      </button>

                      <button
                        onClick={() => onDeleteSong(song.id)}
                        className="rounded-lg p-2 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                        title="Hapus lagu"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
