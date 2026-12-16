import importlib.util
import io
import json
from pathlib import Path
import queue
import os
import subprocess
import sys
import threading
import time
import unittest
from unittest.mock import MagicMock, patch
from types import SimpleNamespace

import numpy as np

spec = importlib.util.spec_from_file_location('sidecar', Path(__file__).resolve().parents[1] / 'assistant/stt_sidecar.py')
stt = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(stt)


class SidecarTests(unittest.TestCase):
    def test_normal_start_does_not_change_system_microphone(self):
        sherpa = SimpleNamespace(OfflineRecognizer=MagicMock(), VadModelConfig=MagicMock(), VadModel=MagicMock())
        stop = threading.Event()
        targets = []
        class Thread:
            def __init__(self, target, args=(), daemon=False):
                targets.append(target.__name__)
            def start(self):
                pass
            def is_alive(self):
                return True
        argv = ['stt_sidecar.py', '--model-dir', 'model', '--vad-model', 'vad', '--mic-device', 'mic-test', '--sys-device', 'off']
        with patch.dict(sys.modules, {'sherpa_onnx': sherpa}), \
                patch.object(sys, 'argv', argv), \
                patch.object(stt.threading, 'Thread', Thread), \
                patch.object(stt.threading, 'Event', return_value=stop), \
                patch.object(stt.time, 'sleep', side_effect=lambda _: stop.set()), patch.object(stt.signal, 'signal'), \
                patch.object(stt, 'emit'), patch.object(stt, 'fix_broken_mic_mux') as repair, \
                patch.object(stt.subprocess, 'run') as run:
            self.assertEqual(stt.main(), 0)
        repair.assert_not_called()
        run.assert_not_called()
        self.assertNotIn('mic_mux_heal_loop', targets)
        self.assertIn('capture_loop', targets)

    @unittest.skipUnless(os.environ.get('DMAPP_STT_LIVE') == '1', 'set DMAPP_STT_LIVE=1 for a 70 second read-only microphone capture check')
    def test_live_capture_preserves_system_volume_and_mute(self):
        models = Path(os.environ.get('DMAPP_STT_MODELS', Path.home() / '.config/dmapp/models'))
        device = subprocess.run(['pactl', 'get-default-source'], capture_output=True, text=True, check=True).stdout.strip()
        def controls():
            sources = json.loads(subprocess.run(['pactl', '--format=json', 'list', 'sources'], capture_output=True, text=True, check=True).stdout)
            source = next(s for s in sources if s['name'] == device)
            return source['mute'], {channel: volume['value'] for channel, volume in source['volume'].items()}
        initial = controls()
        proc = subprocess.Popen([
            sys.executable, str(Path(stt.__file__)), '--model-dir', str(models / 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'),
            '--vad-model', str(models / 'silero_vad.onnx'), '--mic-device', device, '--sys-device', 'off'
        ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 70
            while time.monotonic() < deadline:
                self.assertIsNone(proc.poll(), 'sidecar exited before the capture check completed')
                self.assertEqual(controls(), initial, 'system microphone volume or mute changed during capture')
                time.sleep(1)
        finally:
            proc.terminate()
            try:
                output, errors = proc.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                output, errors = proc.communicate()
        self.assertEqual(controls(), initial)
        events = [json.loads(line) for line in output.splitlines()]
        self.assertTrue(any(e.get('type') == 'status' and e.get('state') == 'ready' for e in events))
        self.assertNotIn('mic mux fix:', errors)
        self.assertEqual(proc.returncode, 0)

    @unittest.skipUnless(os.environ.get('DMAPP_STT_REAL') == '1', 'set DMAPP_STT_REAL=1 for local models and espeak-ng/ffmpeg')
    def test_real_vad_and_asr_continue_after_many_sentences(self):
        import sherpa_onnx
        models = Path(os.environ.get('DMAPP_STT_MODELS', Path.home() / '.config/dmapp/models'))
        model = models / 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'
        recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(model / 'encoder.int8.onnx'), decoder=str(model / 'decoder.int8.onnx'),
            joiner=str(model / 'joiner.int8.onnx'), tokens=str(model / 'tokens.txt'),
            num_threads=2, model_type='nemo_transducer')
        cfg = sherpa_onnx.VadModelConfig()
        cfg.silero_vad.model = str(models / 'silero_vad.onnx')
        cfg.sample_rate = stt.RATE
        cfg.num_threads = 1
        vad = sherpa_onnx.VadModel.create(cfg)
        wav = subprocess.run(['espeak-ng', '-v', 'cs', '--stdout', 'Naše družina vstoupila do starého hradu. Co vidíme za dveřmi?'], capture_output=True, check=True).stdout
        pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', str(stt.RATE), '-ac', '1', 'pipe:1'], input=wav, capture_output=True, check=True).stdout
        speech = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        audio = np.concatenate([speech, np.zeros(stt.RATE * 2, dtype=np.float32)])
        jobs = queue.Queue()
        segmenter = stt.Segmenter('mic', jobs, time.monotonic())
        for _ in range(12):
            for offset in range(0, len(audio) - stt.WINDOW, stt.WINDOW):
                frame = audio[offset:offset + stt.WINDOW]
                segmenter.feed(frame, vad.is_speech(frame.tolist()))
        segmenter.flush()
        jobs.put(None)
        output = io.StringIO()
        with patch('sys.stdout', output):
            stt.asr_thread(recognizer, jobs, threading.Event())
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertGreaterEqual(len(events), 12)
        self.assertGreater(events[-1]['t0'], 60)
        self.assertTrue(all(e['text'].strip() for e in events))

    def test_many_sentences_reach_ndjson(self):
        jobs = queue.Queue()
        segmenter = stt.Segmenter('mic', jobs, time.monotonic())
        for _ in range(80):
            for _ in range(20):
                segmenter.feed(np.ones(stt.WINDOW, dtype=np.float32), True)
            for _ in range(24):
                segmenter.feed(np.zeros(stt.WINDOW, dtype=np.float32), False)
        self.assertEqual(jobs.qsize(), 80)
        jobs.put(None)

        class Recognizer:
            def create_stream(self):
                class Stream:
                    def accept_waveform(self, rate, samples):
                        assert rate == stt.RATE and len(samples) > 0
                    class result:
                        text = 'Pokračujeme v dobrodružství.'
                return Stream()
            def decode_stream(self, stream):
                pass

        output = io.StringIO()
        with patch('sys.stdout', output):
            stt.asr_thread(Recognizer(), jobs, threading.Event())
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(len(events), 80)
        self.assertTrue(all(e['type'] == 'segment' for e in events))
        self.assertGreater(events[-1]['t0'], events[0]['t0'])

    def test_full_queue_does_not_freeze_capture(self):
        jobs = queue.Queue(maxsize=1)
        jobs.put('occupied')
        segmenter = stt.Segmenter('mic', jobs, 0)
        def feed():
            for _ in range(500):
                segmenter.feed(np.ones(stt.WINDOW), True)
        with patch.object(stt, 'log_err') as log:
            worker = threading.Thread(target=feed, daemon=True)
            worker.start()
            worker.join(timeout=2)
            self.assertFalse(worker.is_alive(), 'full queue blocked audio capture')
            self.assertTrue(log.called)
        self.assertEqual(jobs.qsize(), 1)

    def test_source_failure_reconnects_without_stopping_other_source(self):
        stop = threading.Event()
        calls = []
        class Vad:
            def reset(self):
                calls.append('reset')
        def capture(*args):
            calls.append('capture')
            if calls.count('capture') == 2:
                stop.set()
        with patch.object(stt, 'capture_thread', capture):
            stt.capture_loop('mic', 'device', Vad(), queue.Queue(), 0, stop)
        self.assertEqual(calls, ['capture', 'reset', 'capture'])

    def test_stalled_capture_times_out_without_stopping_other_sources(self):
        stop = threading.Event()
        proc = subprocess.Popen(['python3', '-c', 'import time; time.sleep(30)'], stdout=subprocess.PIPE)
        ticks = iter([0, 0])
        with patch.object(stt.subprocess, 'Popen', return_value=proc), \
                patch.object(stt.select, 'select', return_value=([], [], [])), \
                patch.object(stt.time, 'monotonic', side_effect=lambda: next(ticks, 11)), \
                patch.object(stt, 'log_err'), patch.object(stt, 'emit') as emit:
            stt.capture_thread('mic', 'device', None, queue.Queue(), 0, stop)
        self.assertFalse(stop.is_set())
        self.assertIsNotNone(proc.returncode)
        self.assertEqual(emit.call_args.args[0]['state'], 'down')
        proc.stdout.close()

    def test_capture_eof_does_not_set_global_stop(self):
        import subprocess
        stop = threading.Event()
        proc = subprocess.Popen(['python3', '-c', 'pass'], stdout=subprocess.PIPE)
        class Vad:
            def is_speech(self, samples):
                return False
        with patch.object(stt.subprocess, 'Popen', return_value=proc), patch.object(stt, 'emit'):
            stt.capture_thread('sys', 'device', Vad(), queue.Queue(), time.monotonic(), stop)
        self.assertFalse(stop.is_set())
        proc.stdout.close()


if __name__ == '__main__':
    unittest.main()
