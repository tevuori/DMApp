import argparse
from collections import deque
from pathlib import Path
import queue
import sys
import threading
import time
import types
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'assistant'))
import stt_sidecar as stt
from windows_capture import capture_windows


class WindowsCaptureTest(unittest.TestCase):
    def test_auto_and_disabled_sources_do_not_use_pulse(self):
        with patch.object(sys, 'platform', 'win32'), patch.object(stt, 'pactl_default', side_effect=AssertionError):
            self.assertEqual(stt.resolve_devices(argparse.Namespace(mic_device='auto', sys_device='off')), {'mic': 'auto', 'sys': ''})

    def test_microphone_and_loopback_feed_mono_vad(self):
        for source in ('mic', 'sys'):
            with self.subTest(source=source):
                stop = threading.Event()
                frames = []
                events = []
                health = deque()
                class Recorder:
                    def __enter__(self):
                        return self
                    def __exit__(self, *args):
                        pass
                    def record(self, numframes):
                        stop.set()
                        return np.ones((numframes, 2), dtype=np.float32) * 0.5
                mic = types.SimpleNamespace(id='endpoint', name='Test', recorder=lambda **kw: Recorder())
                class Segmenter:
                    def __init__(self, *args):
                        pass
                    def feed(self, samples, speech):
                        frames.append((samples, speech))
                    def flush(self):
                        pass
                from unittest.mock import Mock
                get_mic = Mock(return_value=mic)
                soundcard = types.SimpleNamespace(default_speaker=lambda: mic, default_microphone=lambda: mic, get_microphone=get_mic)
                vad = types.SimpleNamespace(is_speech=lambda samples: True)
                with patch.dict(sys.modules, {'soundcard': soundcard}):
                    capture_windows(source, 'auto', vad, queue.Queue(), time.monotonic(), stop, health, Segmenter, events.append)
                get_mic.assert_called_once_with('endpoint', include_loopback=source == 'sys')
                self.assertEqual(frames[0][0].shape, (512,))
                self.assertTrue(frames[0][1])
                self.assertEqual(len(health), 1)
                self.assertEqual([e['state'] for e in events], ['up', 'down'])


if __name__ == '__main__':
    unittest.main()
