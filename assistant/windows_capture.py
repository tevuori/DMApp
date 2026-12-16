import time

import numpy as np


def capture_windows(source, device, vad, outq, clock0, stop, health, segmenter, emit):
    import soundcard as sc

    if device == 'auto':
        endpoint = sc.default_speaker() if source == 'sys' else sc.default_microphone()
        if endpoint is None:
            raise RuntimeError(f'No default audio device for {source}')
        device = endpoint.id
    mic = sc.get_microphone(device, include_loopback=source == 'sys')
    seg = segmenter(source, outq, clock0)
    seg.t = time.monotonic() - clock0
    try:
        with mic.recorder(samplerate=16000, blocksize=512) as recorder:
            emit({'type': 'source', 'source': source, 'state': 'up', 'device': mic.name})
            while not stop.is_set():
                samples = recorder.record(numframes=512).mean(axis=1).astype(np.float32)
                if health is not None:
                    peak = float(np.abs(samples).max())
                    health.append((int(peak >= 0.98), int(peak == 0), float(samples.mean())))
                seg.feed(samples, vad.is_speech(samples.tolist()))
    finally:
        seg.flush()
        emit({'type': 'source', 'source': source, 'state': 'down', 'device': device})
