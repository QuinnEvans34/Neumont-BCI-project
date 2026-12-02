"""Descriptive per-channel window metrics for observation experiments.

No interpretation: these are summaries of the recorded signal (mean-removed
RMS and spectral band powers), not relaxation, activation or treatment scores.
"""
import numpy as np

BANDS = {'theta': (4.0, 8.0), 'alpha': (8.0, 12.0), 'beta': (12.0, 30.0)}  # [low, high); beta includes 30
WINDOW_SECONDS = 2.0
UPDATE_SECONDS = 0.5
FLAT_STD_UV = 0.5
MAX_PTP_UV = 500.0
METHOD = ('2 s windows every 0.5 s; per channel: mean removed, no filter; RMS in µV; '
          'band power in µV² from a Hann-windowed one-sided periodogram (PSD × Δf summed); '
          'theta 4–<8, alpha 8–<12, beta 12–30 Hz; dominant frequency is the largest PSD bin in 1–45 Hz. '
          'Flat (≤0.5 µV SD), ≥500 µV p-p, '
          'non-finite or packet-discontinuous windows are rejected.')


def window_metrics(window, rate):
    """window: (channels, samples) µV. Returns one dict per channel."""
    x = np.asarray(window, dtype=float)
    out = []
    n = x.shape[1]
    w = np.hanning(n)
    f = np.fft.rfftfreq(n, 1 / rate)
    df = f[1] - f[0]
    for row in x:
        if not np.isfinite(row).all():
            out.append(dict(valid=False, reason='Non-finite samples'))
            continue
        r = row - row.mean()
        std = float(np.std(r))
        if std <= FLAT_STD_UV:
            out.append(dict(valid=False, reason='Flat signal'))
            continue
        if np.ptp(row) >= MAX_PTP_UV:
            out.append(dict(valid=False, reason='Amplitude ≥500 µV p-p'))
            continue
        psd = np.abs(np.fft.rfft(r * w)) ** 2 / (rate * np.sum(w ** 2))
        psd[1:-1] *= 2
        m = dict(valid=True, reason=None, rms=std)
        for name, (lo, hi) in BANDS.items():
            band = (f >= lo) & ((f <= hi) if name == 'beta' else (f < hi))
            m[name] = float(psd[band].sum() * df)
        search = np.flatnonzero((f >= 1) & (f <= 45))
        m['dominant_hz'] = float(f[search[np.argmax(psd[search])]])
        out.append(m)
    return out


# ---------------------------------------------------------------- live display spectrum
LIVE_SECONDS = 2.0
LIVE_RANGE_HZ = (1.0, 45.0)
LIVE_METHOD = ('Latest 2 s of full-rate EEG per channel: linear detrend, Hann window, one-sided amplitude '
               'spectrum in µV (a steady sine of amplitude A reads ≈A at its bin), 0.5 Hz bins from 1–45 Hz. '
               'Display only: packet gaps and large artifacts are flagged, not rejected.')


def live_spectrum(window, rate):
    """Amplitude spectra for a live display. window: (channels, samples) µV.

    Never rejects a window for artifacts or gaps (the caller flags those); only
    channels with no usable data (non-finite or flat) are marked invalid.
    """
    x = np.asarray(window, dtype=float)
    n = x.shape[1]
    f = np.fft.rfftfreq(n, 1 / rate)
    keep = (f >= LIVE_RANGE_HZ[0]) & (f <= LIVE_RANGE_HZ[1])
    w = np.hanning(n)
    t = np.arange(n)
    channels = []
    for row in x:
        if not np.isfinite(row).all():
            channels.append(dict(valid=False, reason='Non-finite samples', amplitude_uv=None, ptp_uv=None))
            continue
        r = row - np.polyval(np.polyfit(t, row, 1), t)
        if float(np.std(r)) <= FLAT_STD_UV:
            channels.append(dict(valid=False, reason='Flat signal', amplitude_uv=None, ptp_uv=None))
            continue
        amp = 2 * np.abs(np.fft.rfft(r * w)) / w.sum()
        ptp = float(np.ptp(r))
        channels.append(dict(valid=True, reason='Large artifact (≥500 µV p-p)' if ptp >= MAX_PTP_UV else None,
                             amplitude_uv=[round(float(v), 4) for v in amp[keep]], ptp_uv=round(ptp, 1)))
    return dict(freqs_hz=[round(float(v), 3) for v in f[keep]], channels=channels)
