#!/usr/bin/env python3
"""DMApp STT sidecar — continuous pseudo-streaming transcription.

Captures microphone and/or system audio via parec (pipewire-pulse), segments
speech with Silero VAD, transcribes segments with NVIDIA parakeet-tdt-0.6b-v3
(int8 ONNX, sherpa-onnx) and emits newline-delimited JSON on stdout.

stdout protocol (one JSON object per line, nothing else ever goes to stdout):
  {"type": "status",  "state": "loading" | "ready" | "error", ...}
  {"type": "segment", "source": "mic"|"sys", "t0": float, "t1": float,
   "text": str, "wall": str, "dur_decode": float}
  {"type": "source",  "source": "mic"|"sys", "state": "up"|"down"|"off", "device": str}

t0/t1 are seconds since sidecar start (monotonic) — the main process anchors
them to its own clock. Diagnostics go to stderr only.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import re
import signal
import select
import subprocess
import sys
import threading
from collections import deque
import time
from datetime import datetime, timezone

import numpy as np

RATE = 16000
WINDOW = 512  # silero vad window in samples (32 ms @ 16 kHz)
BYTES_PER_WINDOW = WINDOW * 2  # s16le

# segmentation tuning — conversational speech
MIN_SILENCE_S = 0.7       # pause length that closes a segment
MIN_SPEECH_S = 0.3        # shorter segments are dropped as noise
MAX_SEGMENT_S = 14.0      # force-close so latency stays bounded
PAD_S = 0.25              # audio kept around detected boundaries


DEBUG_LOG = os.path.expanduser("~/.config/dmapp/stt-sidecar.log")


def log_err(msg: str) -> None:
    line = f"[sidecar] {msg}"
    print(line, file=sys.stderr, flush=True)
    try:
        os.makedirs(os.path.dirname(DEBUG_LOG), exist_ok=True)
        with open(DEBUG_LOG, "a", encoding="utf-8") as fh:
            fh.write(time.strftime("%H:%M:%S ") + line + "\n")
        # keep the log bounded — truncate when it grows past ~1 MB
        if os.path.getsize(DEBUG_LOG) > 1_000_000:
            with open(DEBUG_LOG, "r", encoding="utf-8") as fh:
                tail = fh.read()[-500_000:]
            with open(DEBUG_LOG, "w", encoding="utf-8") as fh:
                fh.write(tail)
    except Exception:
        pass


def emit(obj: dict) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def pactl_default(kind: str) -> str:
    """kind: 'source' | 'sink' — best-effort pactl discovery, '' on failure."""
    try:
        out = subprocess.run(
            ["pactl", f"get-default-{kind}"], capture_output=True, text=True, timeout=5
        )
        if out.returncode == 0:
            return out.stdout.strip()
    except Exception:
        pass
    return ""


def resolve_devices(args: argparse.Namespace) -> dict:
    """Resolve final device names for parec. Empty string = capture off."""
    if sys.platform == 'win32':
        return {'mic': args.mic_device if args.mic_device != 'off' else '',
                'sys': args.sys_device if args.sys_device != 'off' else ''}
    mic = args.mic_device
    if mic == "auto":
        mic = pactl_default("source")
    sysdev = args.sys_device
    if sysdev == "auto":
        sink = pactl_default("sink")
        sysdev = f"{sink}.monitor" if sink else ""
    return {"mic": mic, "sys": sysdev}


class Segmenter:
    """Turns a stream of VAD window decisions into closed speech segments."""

    def __init__(self, source: str, outq: "queue.Queue", clock0: float):
        self.source = source
        self.outq = outq
        self.clock0 = clock0
        self.in_speech = False
        self.silence_s = 0.0
        self.speech_s = 0.0
        self.seg_start = 0.0
        self.buf: list[np.ndarray] = []
        self.pre_buf: list[np.ndarray] = []  # ring of pre-speech padding windows
        self.pre_n = int(PAD_S * RATE / WINDOW)
        self.t = 0.0  # stream time in seconds

    def feed(self, window: np.ndarray, is_speech: bool) -> None:
        dt = WINDOW / RATE
        if is_speech:
            if not self.in_speech:
                self.in_speech = True
                self.seg_start = max(0.0, self.t - len(self.pre_buf) * dt)
                self.buf = list(self.pre_buf)
            self.buf.append(window)
            self.speech_s += dt
            self.silence_s = 0.0
            if len(self.buf) * dt >= MAX_SEGMENT_S:
                # continuous speech (e.g. radio) never hits the silence branch —
                # force-close so segments keep flowing and latency stays bounded
                self._close()
        else:
            if self.in_speech:
                self.buf.append(window)  # keep natural intra-segment pauses
                self.silence_s += dt
                if self.silence_s >= MIN_SILENCE_S or len(self.buf) * dt >= MAX_SEGMENT_S:
                    self._close()
            else:
                self.pre_buf.append(window)
                if len(self.pre_buf) > self.pre_n:
                    self.pre_buf.pop(0)
        self.t += dt

    def _close(self) -> None:
        if self.speech_s >= MIN_SPEECH_S and self.buf:
            samples = np.concatenate(self.buf)
            job = {
                "source": self.source,
                "t0": self.seg_start,
                "t1": self.t,
                "samples": samples,
            }
            try:
                self.outq.put_nowait(job)
            except queue.Full:
                log_err(f"decode queue full ({self.source}); dropping segment")
        self.in_speech = False
        self.silence_s = 0.0
        self.speech_s = 0.0
        self.buf = []
        # stale pre-speech padding must not leak into the next segment —
        # after a force-close mid-speech it would corrupt both timing and audio
        self.pre_buf = []

    def flush(self) -> None:
        if self.in_speech:
            self._close()


def fix_broken_mic_mux() -> None:
    # Best-effort ALSA capture-source heal for HDA codecs with several internal
    # mic inputs. Some laptops (Ryzen + ALC287 class) expose multiple 'Internal Mic'
    # inputs where the first is an unconnected floating input delivering railed
    # noise, while the real mic array sits on another input. WirePlumber restores
    # the broken default mux on every device activation, so we re-apply the healthy
    # selection after our capture stream has started.
    try:
        for card in range(8):
            ctrls = subprocess.run(
                ["amixer", "-c", str(card), "controls"], capture_output=True, text=True, timeout=5
            )
            if ctrls.returncode != 0:
                continue
            numid = None
            for line in ctrls.stdout.splitlines():
                if "name='Capture Source'" in line:
                    numid = line.split(",")[0].replace("numid=", "").strip()
                    break
            if not numid:
                continue
            cur = subprocess.run(
                ["amixer", "-c", str(card), "cget", "numid=" + numid],
                capture_output=True, text=True, timeout=5
            )
            items = re.findall(r"Item #(\d+) '([^']+)'", cur.stdout)
            good = [int(i) for i, name in items if name == "Internal Mic 1"]
            if not good:
                continue  # nothing to fix on this card
            m = re.search(r": values=(\d+)", cur.stdout)
            if m and int(m.group(1)) != good[0]:
                subprocess.run(
                    ["amixer", "-c", str(card), "cset", "numid=" + numid, str(good[0])],
                    capture_output=True, timeout=5,
                )
                log_err("mic mux fix: card %d capture source -> Internal Mic 1 (was %s)" % (card, m.group(1)))
            return
    except Exception as exc:
        log_err(f"mic mux fix failed (nonfatal): {exc}")


def mic_mux_heal_loop(stop: threading.Event, mic_device: str) -> None:
    # wireplumber re-applies its own mixer state when the device activates — which
    # is when OUR parec attaches. two kinds of state fight us: the codec capture
    # mux (broken floating input selected as default) and the pipewire-level
    # source mute. re-apply both fixes repeatedly over the first minute of
    # capture to win the activation race deterministically; afterwards the
    # watchdog warns instead of fighting the user's deliberate choices.
    # wireplumber rewrites the codec mux CONTINUOUSLY from its cached state (it
    # does not know the control changed), so the heal must keep fighting for the
    # whole capture — cheap: two small subprocesses every few seconds.
    # the unmute is intentional-user-choice sensitive, so it is applied only in
    # the startup window; afterwards the watchdog warns instead of fighting.
    start = time.monotonic()
    while not stop.is_set():
        fix_broken_mic_mux()
        if mic_device and time.monotonic() - start < 60:
            try:
                subprocess.run(
                    ["pactl", "set-source-mute", mic_device, "0"],
                    capture_output=True, timeout=5,
                )
            except Exception:
                pass
        time.sleep(4)


def capture_thread(
    source: str,
    device: str,
    vad,
    outq: "queue.Queue",
    clock0: float,
    stop: threading.Event,
    health: "dict | None" = None,
) -> None:
    """Spawn parec for one device, run VAD segmentation, push closed segments."""
    cmd = [
        "parec",
        f"--device={device}",
        "--format=s16le",
        f"--rate={RATE}",
        "--channels=1",
        "--latency-msec=40",
        "--file-format=raw",
    ]
    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0
        )
    except FileNotFoundError:
        emit({"type": "source", "source": source, "state": "down", "device": device,
              "error": "parec not found"})
        return
    assert proc.stdout is not None
    emit({"type": "source", "source": source, "state": "up", "device": device})
    seg = Segmenter(source, outq, clock0)
    seg.t = time.monotonic() - clock0
    fd = proc.stdout.fileno()
    carry = b""
    last_audio = time.monotonic()
    try:
        while not stop.is_set():
            if not select.select([fd], [], [], 0.5)[0]:
                if time.monotonic() - last_audio > 10:
                    log_err(f"capture stalled ({source})")
                    break
                continue
            try:
                chunk = os.read(fd, BYTES_PER_WINDOW * 8)
            except OSError:
                break
            if not chunk:
                break
            last_audio = time.monotonic()
            carry += chunk
            while len(carry) >= BYTES_PER_WINDOW:
                frame, carry = carry[:BYTES_PER_WINDOW], carry[BYTES_PER_WINDOW:]
                samples = (
                    np.frombuffer(frame, dtype=np.int16).astype(np.float32) / 32768.0
                )
                if health is not None:
                    peak = float(np.abs(samples).max()) if len(samples) else 0.0
                    # sliding window (~64 s at 32 ms per window) — startup
                    # transients age out instead of poisoning lifetime ratios
                    health.append((1 if peak >= 0.98 else 0,
                                   1 if peak == 0.0 else 0,
                                   float(samples.mean())))
                try:
                    speech = vad.is_speech(samples.tolist())
                except Exception as exc:  # vad failure must not kill capture
                    log_err(f"vad error ({source}): {exc}")
                    speech = False
                seg.feed(samples, speech)
    finally:
        seg.flush()
        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            proc.kill()
        emit({"type": "source", "source": source, "state": "down", "device": device})


def capture_loop(source, device, vad, outq, clock0, stop, health=None) -> None:
    while not stop.is_set():
        try:
            if sys.platform == 'win32':
                from windows_capture import capture_windows
                capture_windows(source, device, vad, outq, clock0, stop, health, Segmenter, emit)
            else:
                capture_thread(source, device, vad, outq, clock0, stop, health)
        except Exception as exc:
            log_err(f"capture error ({source}): {exc}")
            emit({"type": "source", "source": source, "state": "down", "device": device})
        if stop.wait(1):
            return
        vad.reset()


def asr_thread(recognizer, inq: "queue.Queue", stop: threading.Event, progress=None) -> None:
    """Single decode worker — the recognizer is not reentrant."""
    while not stop.is_set():
        try:
            job = inq.get(timeout=0.25)
        except queue.Empty:
            continue
        if job is None:
            return
        started = time.monotonic()
        if progress is not None:
            progress['started'] = started
        try:
            stream = recognizer.create_stream()
            stream.accept_waveform(RATE, job["samples"])
            recognizer.decode_stream(stream)
            text = stream.result.text.strip()
        except Exception as exc:
            log_err(f"decode error: {exc}")
            continue
        finally:
            if progress is not None:
                progress['started'] = None
        if not text:
            continue
        emit(
            {
                "type": "segment",
                "source": job["source"],
                "t0": round(job["t0"], 2),
                "t1": round(job["t1"], 2),
                "text": text,
                "wall": datetime.now(timezone.utc).isoformat(),
                "dur_decode": round(time.monotonic() - started, 2),
            }
        )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--vad-model", required=True)
    ap.add_argument("--mic-device", default="auto", help='pulse source name, "auto" or "off"')
    ap.add_argument("--sys-device", default="auto", help='pulse monitor source, "auto" or "off"')
    ap.add_argument("--threads", type=int, default=2)
    ap.add_argument("--legacy-mic-repair", action="store_true",
                    help="Opt in to legacy ALSA routing and unmute writes; may conflict with PipeWire")
    args = ap.parse_args()

    import sherpa_onnx  # deferred — slow import, after arg validation

    emit({"type": "status", "state": "loading"})
    d = args.model_dir
    try:
        recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=f"{d}/encoder.int8.onnx",
            decoder=f"{d}/decoder.int8.onnx",
            joiner=f"{d}/joiner.int8.onnx",
            tokens=f"{d}/tokens.txt",
            num_threads=args.threads,
            model_type="nemo_transducer",
        )
    except Exception as exc:
        emit({"type": "status", "state": "error", "error": f"recognizer: {exc}"})
        return 1

    vad_cfg = sherpa_onnx.VadModelConfig()
    vad_cfg.silero_vad.model = args.vad_model
    vad_cfg.silero_vad.threshold = 0.5
    vad_cfg.silero_vad.min_speech_duration = MIN_SPEECH_S
    vad_cfg.silero_vad.min_silence_duration = MIN_SILENCE_S
    vad_cfg.sample_rate = RATE
    vad_cfg.num_threads = 1
    if not vad_cfg.validate():
        emit({"type": "status", "state": "error", "error": "invalid vad config"})
        return 1

    # one VadModel per channel — they are stateful
    vads = {}
    devices = resolve_devices(args)
    active = {src: dev for src, dev in devices.items() if dev and getattr(args, f"{src}_device") != "off"}
    for src in ("mic", "sys"):
        if src not in active:
            emit({"type": "source", "source": src, "state": "off", "device": ""})
    if not active:
        emit({"type": "status", "state": "error", "error": "both sources disabled/unresolved"})
        return 1

    inq: queue.Queue = queue.Queue(maxsize=32)
    stop = threading.Event()
    clock0 = time.monotonic()
    # repair the capture path BEFORE opening any stream: pipewire latches the
    # codec routing when the device resumes, so racing the fix from a parallel
    # thread is nondeterministic — the very race that made manual tests pass
    # while real-world capture stayed broken
    if args.legacy_mic_repair and "mic" in active:
        fix_broken_mic_mux()
        try:
            subprocess.run(
                ["pactl", "set-source-mute", active["mic"], "0"],
                capture_output=True, timeout=5,
            )
        except Exception:
            pass
        time.sleep(0.4)  # let pipewire settle the control writes before attach

    health = {src: deque(maxlen=2000) for src in active}
    threads = []
    for src, dev in active.items():
        vads[src] = sherpa_onnx.VadModel.create(vad_cfg)
        t = threading.Thread(
            target=capture_loop, args=(src, dev, vads[src], inq, clock0, stop, health[src]), daemon=True
        )
        t.start()
        threads.append(t)

    # mic hardware self-heal (wireplumber resets the codec capture mux to a broken
    # input on activation — flip it back to the real mic, best-effort)
    if args.legacy_mic_repair and "mic" in active:
        threading.Thread(
            target=mic_mux_heal_loop, args=(stop, active["mic"]), daemon=True
        ).start()

    def health_watchdog() -> None:
        # detect the two failure modes that silently destroyed past sessions:
        # constant rail/saturation (floating unconnected input) and pure zeros
        # (muted source). zeros are only meaningful for the mic — a monitor
        # source legitimately delivers digital silence when nothing is playing.
        # ratios come from a sliding ~64 s window so startup transients age out.
        time.sleep(20)  # let capture + the mux heal settle first
        warned = set()
        strikes = {}
        ticks = 0
        while not stop.is_set():
            ticks += 1
            for src, h in health.items():
                snap = list(h)
                n = len(snap)
                if n < 900:  # need at least ~29 s of audio in the window
                    continue
                rail_frac = sum(w[0] for w in snap) / n
                zero_frac = sum(w[1] for w in snap) / n
                dc = abs(sum(w[2] for w in snap) / n)
                if ticks % 3 == 0:  # debug snapshot every ~15 s into the file log
                    log_err(f"health {src}: windows={n} rail={rail_frac:.2f} "
                            f"zero={zero_frac:.2f} dc={dc:.4f}")
                railed_bad = rail_frac > 0.5 and dc > 0.03
                zero_bad = src == "mic" and zero_frac > 0.95
                bad = railed_bad or zero_bad
                if not bad:
                    strikes[src] = 0
                    if src in warned:
                        # input recovered — clear so a later relapse warns again
                        warned.discard(src)
                        emit({"type": "source", "source": src, "state": "up", "warn": ""})
                    continue
                strikes[src] = (strikes.get(src, 0) + 1) if bad else 0
                if strikes[src] < 3 or src in warned:
                    continue
                warned.add(src)
                detail = f"rail={rail_frac:.0%} zero={zero_frac:.0%} dc={dc:.3f}"
                if zero_bad and not railed_bad:
                    emit({"type": "source", "source": src, "state": "up",
                          "warn": f"vstup je ztlumený nebo mrtvý — samé nuly ({detail})"})
                else:
                    emit({"type": "source", "source": src, "state": "up",
                          "warn": f"vstup vrací saturovaný šum — pravděpodobně špatný capture zdroj ({detail})"})
            time.sleep(5)

    threading.Thread(target=health_watchdog, daemon=True).start()
    progress = {'started': None}
    worker = threading.Thread(target=asr_thread, args=(recognizer, inq, stop, progress), daemon=True)
    worker.start()

    emit({"type": "status", "state": "ready"})

    def shutdown(*_a):
        stop.set()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    # stdin EOF (electron main closed/crashed) also terminates us
    def watch_stdin():
        try:
            sys.stdin.read()
        except Exception:
            pass
        stop.set()

    threading.Thread(target=watch_stdin, daemon=True).start()

    while not stop.is_set():
        time.sleep(0.5)
        if stop.is_set():
            break
        started = progress['started']
        if not worker.is_alive() or (started is not None and time.monotonic() - started > 90):
            emit({"type": "status", "state": "error", "error": "speech decoder stalled; restarting"})
            stop.set()
            return 2
        # if every capture thread died unexpectedly, exit so the parent can restart us
        if not stop.is_set() and all(not t.is_alive() for t in threads):
            emit({"type": "status", "state": "error", "error": "all capture sources down"})
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
