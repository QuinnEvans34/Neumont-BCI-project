"""Live spectrum behind SSVEP Circle's brain-frequency readout.

The circle no longer starts an experiment session: it reads a spectrum that is
always in telemetry and logs its flashes into the site-wide research recording.
"""
import unittest
from unittest.mock import MagicMock, patch

import numpy as np

from backend import bands
from backend.main import CHANNELS, RATE, TIMESTAMP, Service, StartRequest

N = int(RATE * bands.LIVE_SECONDS)


def sines(hz_list, amp=10.0, n=N, start=0):
    t = (start + np.arange(n)) / RATE
    return np.array([amp * np.sin(2 * np.pi * hz * t) for hz in hz_list])


class LiveSpectrumTests(unittest.TestCase):
    def test_peaks_land_on_the_sine_frequency_with_its_amplitude(self):
        hz = [10, 15, 6, 1.5, 30, 12.5, 20, 40]
        s = bands.live_spectrum(sines(hz) + 0.3 * np.arange(N) / N * 100, RATE)  # plus a slow drift
        f = np.array(s['freqs_hz'])
        self.assertEqual((f[0], f[-1]), (1.0, 45.0))
        self.assertAlmostEqual(f[1] - f[0], 0.5)
        for target, c in zip(hz, s['channels']):
            amp = np.array(c['amplitude_uv'])
            self.assertTrue(c['valid'])
            self.assertEqual(f[np.argmax(amp)], target)
            self.assertAlmostEqual(amp.max(), 10, delta=0.6)

    def test_only_unusable_channels_are_invalid_artifacts_are_flagged(self):
        x = sines([10] * 8)
        x[0] = 0
        x[1, 5] = np.nan
        x[2, 100] += 900
        ch = bands.live_spectrum(x, RATE)['channels']
        self.assertEqual((ch[0]['valid'], ch[0]['reason']), (False, 'Flat signal'))
        self.assertEqual((ch[1]['valid'], ch[1]['reason']), (False, 'Non-finite samples'))
        self.assertTrue(ch[2]['valid'])
        self.assertIn('artifact', ch[2]['reason'])
        self.assertTrue(all(c['valid'] and c['reason'] is None for c in ch[3:]))


def batch(n, start, counter_start=None, hz=10):
    data = np.zeros((24, n))
    data[0] = (np.arange(n) + (start if counter_start is None else counter_start)) % 256
    data[CHANNELS] = sines([hz] * 8, n=n, start=start)
    data[TIMESTAMP] = 1000 + (start + np.arange(n)) / RATE
    return data


class ServiceSpectrumTests(unittest.TestCase):
    def live_service(self):
        s = Service()
        s.enabled = True
        s.source = 'live'
        s.session_id = 'S'
        s.board = MagicMock()
        return s

    def test_spectrum_is_in_telemetry_without_any_experiment_or_calibration(self):
        s = self.live_service()
        with patch('backend.main.time.monotonic', return_value=100):
            self.assertIsNone(s.status()['spectrum'])  # not enough samples yet
            s.ingest(batch(N, 0))
            spec = s.status()['spectrum']
        self.assertIsNone(s.status()['experiment'])
        self.assertFalse(s.status()['calibrated'])
        self.assertEqual((spec['sample_start'], spec['sample_end']), (0, N))
        self.assertIsNone(spec['gap'])
        f = spec['freqs_hz']
        self.assertEqual(f[int(np.argmax(spec['channels'][7]['amplitude_uv']))], 10)
        # Cached per sample count: the same object until new samples arrive.
        self.assertIs(s.live_spectrum(), spec)

    def test_packet_loss_is_reported_but_the_spectrum_keeps_updating(self):
        s = self.live_service()
        with patch('backend.main.time.monotonic', return_value=100):
            s.ingest(batch(N, 0))
            # Cyton counter skips 7 packets: lost samples.
            s.ingest(batch(125, N, counter_start=N + 7))
            spec = s.status()['spectrum']
        self.assertTrue(spec['gap'])
        self.assertEqual(spec['sample_end'], N + 125)
        self.assertTrue(all(c['valid'] for c in spec['channels']))
        self.assertIsNone(s.error)
        self.assertTrue(s.enabled)

    def test_score_only_simulation_has_no_spectrum(self):
        s = Service()
        s.enabled = True
        s.source = 'synthetic'
        self.assertIsNone(s.status()['spectrum'])

    def test_circle_is_no_longer_an_experiment_session(self):
        with self.assertRaises(Exception):
            StartRequest(kind='ssvep_circle', electrodes=[''] * 8, clock=dict(offset_ms=0, rtt_ms=1))


if __name__ == '__main__':
    unittest.main()
