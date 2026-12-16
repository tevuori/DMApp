import argparse
import json
import math
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True

import numpy as np
import sherpa_onnx
import stt_sidecar as stt


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--duration', type=int, default=180)
    args = parser.parse_args()
    device = stt.pactl_default('source')
    if not device:
        raise RuntimeError('No default microphone')
    models = Path.home() / '.config/dmapp/models'
    model = models / 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'
    recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(model / 'encoder.int8.onnx'), decoder=str(model / 'decoder.int8.onnx'),
        joiner=str(model / 'joiner.int8.onnx'), tokens=str(model / 'tokens.txt'),
        num_threads=2, model_type='nemo_transducer')
    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = str(models / 'silero_vad.onnx')
    cfg.silero_vad.min_speech_duration = stt.MIN_SPEECH_S
    cfg.silero_vad.min_silence_duration = stt.MIN_SILENCE_S
    cfg.sample_rate = stt.RATE
    cfg.num_threads = 1
    vad = sherpa_onnx.VadModel.create(cfg)
    lock = threading.Lock()
    output_lock = threading.Lock()
    stats = []
    def emit(event):
        with output_lock:
            print(json.dumps(event, ensure_ascii=False), flush=True)
    stt.emit = emit
    stt.log_err = lambda message: emit({'type': 'diagnostic', 'message': message})
    class Meter:
        def is_speech(self, samples):
            speech = vad.is_speech(samples)
            frame = np.asarray(samples)
            with lock:
                stats.append((float(np.mean(frame * frame)), float(np.abs(frame).max()), speech))
            return speech
        def reset(self):
            vad.reset()
    jobs = queue.Queue(maxsize=32)
    stop = threading.Event()
    clock0 = time.monotonic()
    capture = threading.Thread(target=stt.capture_loop, args=('mic', device, Meter(), jobs, clock0, stop), daemon=True)
    decoder = threading.Thread(target=stt.asr_thread, args=(recognizer, jobs, stop), daemon=True)
    capture.start()
    decoder.start()
    emit({'type': 'ready', 'device': device, 'duration': args.duration, 'writes_system_controls': False})
    previous_controls = None
    try:
        while time.monotonic() - clock0 < args.duration:
            time.sleep(2)
            with lock:
                frames, stats[:] = list(stats), []
            if frames:
                energy = sum(f[0] for f in frames) / len(frames)
                peak = max(f[1] for f in frames)
                emit({'type': 'levels', 'elapsed': round(time.monotonic() - clock0),
                      'rms_dbfs': round(10 * math.log10(max(energy, 1e-12)), 1),
                      'peak_dbfs': round(20 * math.log10(max(peak, 1e-6)), 1),
                      'speech_percent': round(100 * sum(f[2] for f in frames) / len(frames)),
                      'zero_percent': round(100 * sum(f[1] == 0 for f in frames) / len(frames)),
                      'decode_queue': jobs.qsize()})
            else:
                emit({'type': 'no_audio', 'elapsed': round(time.monotonic() - clock0)})
            result = subprocess.run(['pactl', '--format=json', 'list', 'sources'], capture_output=True, text=True, timeout=3)
            if result.returncode == 0:
                source = next((s for s in json.loads(result.stdout) if s['name'] == device), None)
                if source:
                    controls = {'mute': source['mute'], 'volume': source['volume'], 'active_port': source.get('active_port')}
                    if controls != previous_controls:
                        emit({'type': 'controls', **controls})
                        previous_controls = controls
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        capture.join(timeout=3)
        decoder.join(timeout=5)
        emit({'type': 'finished'})


if __name__ == '__main__':
    main()
