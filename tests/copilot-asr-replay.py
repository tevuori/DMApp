import argparse
import json
import os
import subprocess
import tempfile
import time
import wave
from pathlib import Path

import numpy as np
import sherpa_onnx

parser = argparse.ArgumentParser()
parser.add_argument('--repeat', type=int, default=5)
parser.add_argument('--wav', default='')
parser.add_argument('--threads', type=int, default=2)
parser.add_argument('--model-dir', default=str(Path.home() / '.config/dmapp/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'))
args = parser.parse_args()
started = time.monotonic()
d = args.model_dir
recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(encoder=f'{d}/encoder.int8.onnx', decoder=f'{d}/decoder.int8.onnx', joiner=f'{d}/joiner.int8.onnx', tokens=f'{d}/tokens.txt', num_threads=args.threads, model_type='nemo_transducer')
print(json.dumps({'type': 'ready', 'loadMs': (time.monotonic() - started) * 1000}), flush=True)
with tempfile.TemporaryDirectory(prefix='dmapp-asr-replay-') as root:
    wav = os.path.join(root, 'speech.wav')
    if args.wav:
        wav = args.wav
    else:
        subprocess.run(['espeak-ng', '-v', 'cs', '-s', '145', '-w', wav, 'Asistente, hostinský Mirek se bojí sklepa. Jak by mohl reagovat, když ho hráči pozvou dolů?'], check=True)
    with wave.open(wav, 'rb') as f:
        source_rate = f.getframerate()
        channels = f.getnchannels()
        samples = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768
        if channels > 1:
            samples = samples.reshape(-1, channels).mean(axis=1)
    samples = np.interp(np.arange(0, len(samples), source_rate / 16000), np.arange(len(samples)), samples).astype(np.float32)
    for i in range(args.repeat):
        started = time.monotonic()
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples)
        recognizer.decode_stream(stream)
        print(json.dumps({'type': 'sample', 'sample': i, 'audioSeconds': len(samples) / 16000, 'decodeMs': (time.monotonic() - started) * 1000, 'text': stream.result.text}, ensure_ascii=False), flush=True)
