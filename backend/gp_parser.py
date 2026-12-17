"""
Guitar Pro (.gp3 / .gp4 / .gp5) Multi-Track Tab Parser for Korda.

Parses local Guitar Pro files using pyguitarpro, computes beat-accurate cumulative
timestamps across tempo and time signature changes, extracts all guitar/bass/string
tracks with techniques (hammer-on, pull-off, slide, bend, vibrato, palm mute,
harmonic, let ring, dead note, ghost note, ties), and outputs JSON tailored for
the Songsterr-style SVG tab viewer.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

import guitarpro as gp

SUPPORTED_GP_EXTENSIONS = {".gp3", ".gp4", ".gp5"}

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

VALID_DURATIONS = (1, 2, 4, 8, 16, 32)


def _gm_instrument_name(program: int) -> str:
    """Map General MIDI program number (0..127) to a readable instrument label."""
    if 0 <= program <= 7:
        return "Piano"
    if 8 <= program <= 15:
        return "Chromatic Percussion"
    if 16 <= program <= 23:
        return "Organ"
    if program == 24:
        return "Acoustic Guitar (Nylon)"
    if program == 25:
        return "Acoustic Guitar (Steel)"
    if program == 26:
        return "Electric Guitar (Jazz)"
    if program == 27:
        return "Electric Guitar (Clean)"
    if program == 28:
        return "Electric Guitar (Muted)"
    if program == 29:
        return "Overdriven Guitar"
    if program == 30:
        return "Distortion Guitar"
    if program == 31:
        return "Guitar Harmonics"
    if program == 32:
        return "Acoustic Bass"
    if program in (33, 34):
        return "Electric Bass"
    if program == 35:
        return "Fretless Bass"
    if program in (36, 37):
        return "Slap Bass"
    if program in (38, 39):
        return "Synth Bass"
    if 40 <= program <= 47:
        return "Strings"
    if 48 <= program <= 55:
        return "Ensemble / Choir"
    if 56 <= program <= 79:
        return "Brass / Reed / Pipe"
    if 80 <= program <= 95:
        return "Synth Lead / Pad"
    return "Guitar / String Track"


def _instrument_sort_key(program: int, num_strings: int, orig_index: int) -> tuple:
    """Sort guitar tracks first, then bass, then other melodic tracks."""
    if 24 <= program <= 31:
        group = 0  # Electric / Acoustic Guitar
    elif 32 <= program <= 39:
        group = 2  # Bass
    elif num_strings == 6:
        group = 1
    else:
        group = 3
    return (group, orig_index)


def _midi_to_string_labels(tuning_midi: List[int]) -> List[str]:
    """
    Convert string MIDI pitches (top string to bottom string) into readable labels.
    For standard 6-string guitar [64, 59, 55, 50, 45, 40], distinguish high 'e' vs low 'E'.
    """
    labels: List[str] = []
    for idx, midi in enumerate(tuning_midi):
        name = NOTE_NAMES[int(midi) % 12]
        # Lowercase 'e' for highest string when top & bottom share pitch E
        if idx == 0 and midi >= 64 and name == "E":
            labels.append("e")
        else:
            labels.append(name)
    return labels


def _clamp_duration(val: int) -> int:
    if val in VALID_DURATIONS:
        return val
    return min(VALID_DURATIONS, key=lambda d: abs(d - val))


def _guess_marker_kind(label: str) -> str:
    low = (label or "").strip().lower()
    if "intro" in low:
        return "intro"
    if "pre" in low and "chorus" in low:
        return "pre-chorus"
    if "chorus" in low or "reff" in low or "hook" in low:
        return "chorus"
    if "solo" in low:
        return "solo"
    if "bridge" in low:
        return "bridge"
    if "outro" in low or "ending" in low:
        return "outro"
    if "interlude" in low or "break" in low:
        return "interlude"
    if "verse" in low:
        return "verse"
    return "section"


def _compute_beat_seconds(beat: gp.Beat, tempo_bpm: float) -> float:
    dur = getattr(beat, "duration", None)
    val = max(1, int(getattr(dur, "value", 4) or 4))
    dotted = bool(getattr(dur, "isDotted", False))
    tuplet = getattr(dur, "tuplet", None)
    enters = max(1, int(getattr(tuplet, "enters", 1) or 1)) if tuplet else 1
    times = max(1, int(getattr(tuplet, "times", 1) or 1)) if tuplet else 1

    # Whole note = 4 quarter beats; quarter note = 60 / tempo_bpm seconds
    sec = (60.0 / max(20.0, tempo_bpm)) * (4.0 / val)
    if dotted:
        sec *= 1.5
    sec *= float(times) / float(enters)
    return max(0.02, sec)


def parse_guitar_pro_file(file_path: Path, original_filename: str = "") -> Dict[str, Any]:
    """Parse a .gp3/.gp4/.gp5 file into multi-track interactive tab JSON."""
    name_for_ext = original_filename or file_path.name
    ext = Path(name_for_ext).suffix.lower()

    if ext in {".gp", ".gpx", ".gp7"}:
        raise ValueError(
            "Format .gp3 / .gp4 / .gp5 didukung langsung. "
            "Untuk file .gpx / .gp7, ekspor dulu ke .gp5 via Guitar Pro atau TuxGuitar (gratis)."
        )
    if ext not in SUPPORTED_GP_EXTENSIONS:
        raise ValueError(
            f"Ekstensi file '{ext or '(kosong)'}' tidak didukung. Gunakan file .gp3, .gp4, atau .gp5."
        )

    try:
        song = gp.parse(str(file_path))
    except Exception as exc:
        raise ValueError(f"Gagal membaca file Guitar Pro: {exc}") from exc

    headers = list(getattr(song, "measureHeaders", []) or [])
    raw_tracks = list(getattr(song, "tracks", []) or [])

    eligible_tracks = []
    for orig_idx, trk in enumerate(raw_tracks):
        if getattr(trk, "isPercussionTrack", False):
            continue
        strings = list(getattr(trk, "strings", []) or [])
        if 4 <= len(strings) <= 7:
            eligible_tracks.append((orig_idx, trk))

    if not eligible_tracks:
        raise ValueError("Tidak ada track gitar atau bass yang ditemukan di file Guitar Pro ini.")

    base_tempo = float(getattr(song, "tempo", 120) or 120)

    # First pass: compute global master timeline across all measure headers so every
    # track stays strictly time-locked to tempo changes in any track's mixTableChange.
    num_measures = len(headers)
    measure_start_sec: List[float] = [0.0] * num_measures
    measure_end_sec: List[float] = [0.0] * num_measures
    measure_tempo: List[float] = [base_tempo] * num_measures
    measure_ts: List[List[int]] = [[4, 4]] * num_measures

    cur_time = 0.0
    cur_tempo = base_tempo
    prev_ts = [4, 4]

    for m_idx, header in enumerate(headers):
        ts_obj = getattr(header, "timeSignature", None)
        num = int(getattr(ts_obj, "numerator", 4) or 4)
        den_obj = getattr(ts_obj, "denominator", None)
        den = int(getattr(den_obj, "value", 4) or 4)
        measure_ts[m_idx] = [num, den]
        prev_ts = [num, den]

        # Check tempo updates in the first voice of any track at this measure
        step_tempo = cur_tempo
        for _, trk in eligible_tracks:
            measures_list = getattr(trk, "measures", []) or []
            if m_idx >= len(measures_list):
                continue
            voices = getattr(measures_list[m_idx], "voices", []) or []
            if not voices:
                continue
            for bt in getattr(voices[0], "beats", []) or []:
                eff = getattr(bt, "effect", None)
                mtc = getattr(eff, "mixTableChange", None) if eff else None
                t_change = getattr(mtc, "tempo", None) if mtc else None
                if t_change and getattr(t_change, "value", None):
                    step_tempo = float(t_change.value)
                    break
            if step_tempo != cur_tempo:
                break

        cur_tempo = max(25.0, min(320.0, step_tempo))
        measure_tempo[m_idx] = cur_tempo
        measure_start_sec[m_idx] = cur_time

        # Compute exact measure length from nominal time signature at cur_tempo
        nominal_dur = (60.0 / cur_tempo) * float(prev_ts[0]) * (4.0 / max(1, prev_ts[1]))
        # Use longest actual voice beat-sum if populated and close, else nominal
        voice_durs: List[float] = []
        for _, trk in eligible_tracks:
            measures_list = getattr(trk, "measures", []) or []
            if m_idx >= len(measures_list):
                continue
            voices = getattr(measures_list[m_idx], "voices", []) or []
            if voices and getattr(voices[0], "beats", None):
                bt_sum = sum(_compute_beat_seconds(b, cur_tempo) for b in voices[0].beats)
                if bt_sum > 0.05:
                    voice_durs.append(bt_sum)
        m_dur = max(voice_durs) if voice_durs else nominal_dur
        cur_time += max(0.1, m_dur)
        measure_end_sec[m_idx] = cur_time

    total_duration = cur_time

    parsed_tracks: List[Dict[str, Any]] = []

    # Sort eligible tracks: Guitars -> Bass -> Others
    sorted_eligible = sorted(
        eligible_tracks,
        key=lambda pair: _instrument_sort_key(
            int(getattr(getattr(pair[1], "channel", None), "instrument", 25) or 25),
            len(getattr(pair[1], "strings", []) or []),
            pair[0],
        ),
    )

    for trk_pos, (orig_idx, trk) in enumerate(sorted_eligible):
        channel = getattr(trk, "channel", None)
        program = int(getattr(channel, "instrument", 25) or 25)
        raw_strings = list(getattr(trk, "strings", []) or [])
        # pyguitarpro stores strings ordered top (1 = highest pitch) to bottom (N = lowest pitch)
        tuning_midi = [int(getattr(s, "value", 40) or 40) for s in raw_strings]
        string_labels = _midi_to_string_labels(tuning_midi)
        capo = int(getattr(trk, "offset", 0) or 0)
        capo = max(0, min(12, capo))

        trk_measures_raw = list(getattr(trk, "measures", []) or [])
        out_measures: List[Dict[str, Any]] = []
        last_ts: Optional[List[int]] = None
        last_tempo: Optional[int] = None

        for m_idx in range(num_measures):
            header = headers[m_idx]
            m_start = measure_start_sec[m_idx]
            m_end = measure_end_sec[m_idx]
            m_dur = max(0.05, m_end - m_start)
            m_tempo = measure_tempo[m_idx]
            ts = measure_ts[m_idx]

            voices = (
                list(getattr(trk_measures_raw[m_idx], "voices", []) or [])
                if m_idx < len(trk_measures_raw)
                else []
            )
            raw_beats = list(getattr(voices[0], "beats", []) or []) if voices else []

            # Compute beat timing scaled cleanly to m_start..m_end
            beat_secs = [_compute_beat_seconds(b, m_tempo) for b in raw_beats]
            sum_secs = sum(beat_secs)
            scale = (m_dur / sum_secs) if sum_secs > 1e-6 else 1.0

            out_beats: List[Dict[str, Any]] = []
            bt_cursor = m_start

            if not raw_beats:
                out_beats.append(
                    {
                        "id": f"t{trk_pos}-m{m_idx + 1}-b0",
                        "duration": 1,
                        "dotted": False,
                        "rest": True,
                        "startSec": round(m_start, 4),
                        "endSec": round(m_end, 4),
                        "notes": [],
                    }
                )
            else:
                for b_idx, bt in enumerate(raw_beats):
                    bt_len = beat_secs[b_idx] * scale
                    bt_start = bt_cursor
                    bt_end = min(m_end, bt_cursor + bt_len) if b_idx < len(raw_beats) - 1 else m_end
                    bt_cursor = bt_end

                    bt_dur_obj = getattr(bt, "duration", None)
                    dur_val = _clamp_duration(int(getattr(bt_dur_obj, "value", 4) or 4))
                    is_dotted = bool(getattr(bt_dur_obj, "isDotted", False))

                    b_eff = getattr(bt, "effect", None)
                    chord_obj = getattr(b_eff, "chord", None) if b_eff else None
                    chord_name = str(getattr(chord_obj, "name", "") or "").strip() or None

                    strum_dir: Optional[str] = None
                    if b_eff:
                        stroke_dir = getattr(getattr(b_eff, "stroke", None), "direction", None)
                        pick_dir = getattr(b_eff, "pickStroke", None)
                        chosen_dir = stroke_dir
                        if not chosen_dir or chosen_dir == gp.BeatStrokeDirection.none:
                            chosen_dir = pick_dir
                        if chosen_dir == gp.BeatStrokeDirection.down:
                            strum_dir = "down"
                        elif chosen_dir == gp.BeatStrokeDirection.up:
                            strum_dir = "up"

                    raw_notes = list(getattr(bt, "notes", []) or [])
                    is_rest_beat = (
                        getattr(bt, "status", None) == gp.BeatStatus.rest
                        or len(raw_notes) == 0
                    )

                    out_notes: List[Dict[str, Any]] = []
                    any_pm = False
                    any_let_ring = False

                    if not is_rest_beat:
                        for note in raw_notes:
                            s_idx = int(getattr(note, "string", 1) or 1) - 1
                            if not (0 <= s_idx < len(tuning_midi)):
                                continue
                            ntype = getattr(note, "type", gp.NoteType.normal)
                            if ntype == gp.NoteType.rest:
                                continue

                            eff = getattr(note, "effect", None)
                            if eff and getattr(eff, "palmMute", False):
                                any_pm = True
                            if eff and getattr(eff, "letRing", False):
                                any_let_ring = True

                            fret_val: Any = (
                                "x" if ntype == gp.NoteType.dead else int(getattr(note, "value", 0) or 0)
                            )

                            slide_dir: Optional[str] = None
                            slides = getattr(eff, "slides", None) if eff else None
                            if slides:
                                first_slide = slides[0]
                                if first_slide in (
                                    gp.SlideType.outDownwards,
                                    gp.SlideType.intoFromAbove,
                                ):
                                    slide_dir = "down"
                                else:
                                    slide_dir = "up"

                            bend_semitones: Optional[float] = None
                            bend_obj = getattr(eff, "bend", None) if eff else None
                            if bend_obj and getattr(bend_obj, "points", None):
                                peak_raw = max(
                                    float(getattr(p, "value", 0) or 0)
                                    for p in bend_obj.points
                                )
                                if peak_raw > 0:
                                    bend_semitones = round(peak_raw / 50.0, 2)

                            note_dict: Dict[str, Any] = {
                                "string": s_idx,
                                "fret": fret_val,
                            }
                            if ntype == gp.NoteType.tie:
                                note_dict["tie"] = True
                            if eff:
                                if getattr(eff, "ghostNote", False):
                                    note_dict["ghost"] = True
                                if getattr(eff, "hammer", False):
                                    note_dict["hammer"] = True
                                if slide_dir:
                                    note_dict["slide"] = slide_dir
                                if bend_semitones is not None:
                                    note_dict["bend"] = bend_semitones
                                if getattr(eff, "vibrato", False):
                                    note_dict["vibrato"] = True
                                if getattr(eff, "palmMute", False):
                                    note_dict["palmMute"] = True
                                if getattr(eff, "isHarmonic", False):
                                    note_dict["harmonic"] = True
                                if getattr(eff, "letRing", False):
                                    note_dict["letRing"] = True

                            out_notes.append(note_dict)

                    if len(out_notes) == 0:
                        is_rest_beat = True

                    beat_dict: Dict[str, Any] = {
                        "id": f"t{trk_pos}-m{m_idx + 1}-b{b_idx}",
                        "duration": dur_val,
                        "dotted": is_dotted,
                        "rest": is_rest_beat,
                        "startSec": round(bt_start, 4),
                        "endSec": round(bt_end, 4),
                        "notes": out_notes,
                    }
                    if chord_name:
                        beat_dict["chord"] = chord_name
                    if strum_dir:
                        beat_dict["strum"] = strum_dir
                    if any_pm:
                        beat_dict["palmMute"] = True
                    if any_let_ring:
                        beat_dict["letRing"] = True

                    out_beats.append(beat_dict)

            marker_obj = getattr(header, "marker", None)
            marker_title = (
                str(getattr(marker_obj, "title", "") or "").strip() if marker_obj else ""
            )
            rep_close = int(getattr(header, "repeatClose", -1) or -1)
            tempo_int = int(round(m_tempo))

            measure_dict: Dict[str, Any] = {
                "number": m_idx + 1,
                "startSec": round(m_start, 4),
                "endSec": round(m_end, 4),
                "beats": out_beats,
            }
            if last_ts != ts:
                measure_dict["timeSignature"] = ts
                last_ts = list(ts)
            if last_tempo != tempo_int:
                measure_dict["tempo"] = tempo_int
                last_tempo = tempo_int
            if marker_title:
                measure_dict["marker"] = marker_title
                measure_dict["markerKind"] = _guess_marker_kind(marker_title)
            if getattr(header, "isRepeatOpen", False):
                measure_dict["repeatStart"] = True
            if rep_close > 0:
                measure_dict["repeatEnd"] = rep_close

            out_measures.append(measure_dict)

        track_name = str(getattr(trk, "name", "") or "").strip() or _gm_instrument_name(program)
        parsed_tracks.append(
            {
                "id": f"gp-track-{orig_idx}",
                "name": track_name,
                "instrument": _gm_instrument_name(program),
                "strings": string_labels,
                "tuningMidi": tuning_midi,
                "capo": capo,
                "measures": out_measures,
            }
        )

    return {
        "found": True,
        "format": ext.lstrip("."),
        "filename": name_for_ext,
        "title": str(getattr(song, "title", "") or "").strip(),
        "artist": str(getattr(song, "artist", "") or "").strip(),
        "tempo": int(round(base_tempo)),
        "duration": round(total_duration, 3),
        "tracks": parsed_tracks,
    }
