# Empty power spectrum for live research recordings

Found and fixed 2026-12-23 on `codex/ssvep-circle-session-modes` (version `0.3.0`, uncommitted at the time of writing).

## Symptom

In the Visualizer, Signal analysis showed no power spectrum for research recordings made with a live headset, at any analysis gate. The other plots worked, and scoring had accepted almost every window (99.7% in recording `6486fe56`).

## Cause

A Cyton's samples reach the computer in USB bursts, so host timestamps bunch up and then pause, up to about 0.45 s, with nothing missing. During capture, every timestamp step over 0.1 s is written to `batches.discontinuity_samples`, along with every out-of-sequence packet counter. The spectrum rejected any 2-second window containing one of those flags. In the live recordings nearly every batch had one, so every window was rejected.

Scoring was unaffected because it uses `backend/continuity.py`, which allows bursts and rejects only real loss.

## Fix

- `Visualizer.analysis` in `backend/visualizer.py` now judges each window with `window_problems` in `backend/visualizer_query.py`. It rejects missing sample indices, acquisition changes, backwards timestamps, windows spanning over 0.75 s too long, more than 4 lost samples, counter restarts and more than 25 corrupted counters. The worksheet builder's band power table uses the same function.
- `window_from_folder` in `backend/research/store.py` also returns each sample's source timestamp and packet counter, which that check needs.
- The data dictionary now says that the discontinuity columns include normal bursts.

Stored recordings are unchanged and need no conversion. Restart the backend to see the spectra.

## Verification

Accepted channel-windows in the spectrum, out of a possible 480 for a 120-second interval:

| Recording | Interval | Before | After, 500 µV gate | After, 5,000 µV gate |
| --- | --- | --- | --- | --- |
| `6486fe56` | 0–120 s | 0 | 395 | 480 |
| `6486fe56` | 60–180 s | 0 | 368 | 470 |
| `4705bbd2` | 0–120 s | 0 | 382 | 475 |
| `4705bbd2` | 60–180 s | 0 | 387 | 480 |
| `85fd78ae` | 0–120 s | 0 | 360 | 461 |
| `85fd78ae` | 60–180 s | 0 | 353 | 472 |

`test_research_spectrum_accepts_usb_bursts_and_rejects_lost_samples` in `backend/test_visualizer.py` records a burst-delivered signal and expects every window, then repeats it with 40 lost samples and expects only the affected window to be rejected.

## Open: live experiments use the same flags

This is not fixed. The capture path in `backend/main.py` passes the same flags to `backend/experiments.py`, which marks any window containing one as discontinuous. In the saved live experiments, all 85 recorded metric windows across eight recordings are marked discontinuous. The ninth recording has none.

Those recordings are SSVEP Circle sessions, but bilateral metrics and SSVEP Cards decoding read the same flags, so live runs of either could reject their windows too. A code comment says experiments keep strict packet-counter checks on purpose; it does not mention the 0.1 s timestamp rule. Changing this alters what live experiments accept, so it needs a decision and a headset check.
