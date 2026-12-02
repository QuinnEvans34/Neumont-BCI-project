# SSVEP Circle

Open **Choose → SSVEP Circle → Open setup**. One circle flashes on and off at a
frequency you choose, and the panel underneath shows the brain's frequency
live. It needs no alpha baseline, no display check and no trial length, and it
does not classify what anyone is looking at.

## Use it

1. Connect **Live Cyton**, a recording, or **Simulated EEG** on Connect for the
   brain readout. The circle itself works without any input.
2. Choose a color and a frequency from **1–30 Hz** (0.5 Hz steps). Both stay
   adjustable while flashing and are remembered in this browser.
3. Tick the flashing-stimulus notice, then click **Start flashing**.
4. It runs until you click **Stop** or press **Esc**. There is no timer.

Nothing else stops it. Packet loss, a stalled headset, a disconnected backend,
resizing the window and slow frames all leave it flashing. The readout says
what is wrong instead. A hidden tab draws nothing; the circle carries on when
the tab is visible again.

**Any display works.** The square wave follows the clock: each frame shows the
on/off state for the moment it is drawn, so 60, 75, 144 Hz or variable-refresh
displays all give the requested rate on average. Frames limit how sharply each
edge lands. Frequencies above half the refresh rate cannot be shown cleanly and
the page warns about that. The **Display** readout measures the refresh rate
continuously, and **Measured flash rate** comes from the last ~3 s of onsets.
Optical timing is not verified without a photodiode.

## Brain frequency readout

The backend computes a spectrum of the latest 2 s of full-rate EEG for every
channel, all the time (no session needed), and sends it with telemetry
4 times a second. The page shows:

- **Spectrum chart** from 1–45 Hz with the flash frequency (solid line while
  flashing) and its 2× harmonic marked.
- **Strongest peak (3–45 Hz):** the largest bin, skipping slow drift.
- **At flash frequency:** amplitude in the flash bin and its **SNR**, the ratio
  to bins 1–3 Hz away. Bins right beside it are skipped because of window
  leakage. An SSVEP shows as SNR well above 1 while flashing and near 1 when
  not, so compare the two. The 2× harmonic SNR is shown too.
- **Channel:** defaults to the average of channels labelled O/PO in
  **Electrode labels**, or all channels if none are labelled. Any single
  channel can be picked. Averages include only channels with usable data.
- **Averaging:** off (one 2 s window), last 4 s (default) or last 10 s. Longer
  averaging is steadier but slower to respond.

Method: linear detrend, Hann window, one-sided amplitude spectrum in µV (a
steady sine of amplitude A reads ≈A), 0.5 Hz bins, unfiltered. Only flat or
non-finite channels are left out. Packet gaps and ≥500 µV artifacts are
flagged above the chart and never stop or blank it. If EEG stops arriving, the
last spectrum stays on screen, dimmed and labelled *paused*.

With **Simulated EEG**, a checkbox (on by default) makes the simulator add a
6 µV response at the flash frequency on CH6–CH8 while flashing. This tests the
pipeline only and is not evidence about a person. Replay cannot respond to
the circle at all.

## Recording

The circle no longer has its own recording. Use the site-wide **Research**
recording in the top bar (see the [operating guide](../devtools/operating.md)).
Start it before or during flashing in the same window. It captures full-rate
EEG and the circle's events:

| Event | Payload |
| --- | --- |
| `circle_flash_started` | `flash_id`, `hz`, `color`, `start_ms`, square-wave formula (`waveform`), measured display refresh, circle geometry, `partial_start` (already flashing when the recording began) |
| `circle_flash_ended` | `flash_id`, `hz`, `color`, `duration_ms`, `cycles`, `frames`, measured `observed_hz`; reason `stopped`, `escape`, `settings_changed`, `tab_hidden` or `left_page` |

Each frequency or color change ends one stretch and starts the next at the
same frame. The square-wave formula lets you rebuild the circle's on/off state
for any time from `start_ms`. In the export, `eeg_flags.csv` adds
`circle_flash_on`, `circle_flash_hz` and `circle_flash_id` to every EEG sample,
so you can split the EEG into flashing and non-flashing stretches by frequency.

If the recording is owned by another window, this page says so and its
flashes are not logged.

Old per-trial circle recordings under `data/experiments/` stay on disk and
can still be exported from **05 Visualizer**.

## Verification (December 2, 2026)

- Frontend: type-check, production build and all 109 tests passed. New tests
  cover clock-based flashing at 30–240 Hz refresh rates (including 59.94 and
  jittered frames), refresh estimation, peak and SNR maths, channel averaging,
  and the readout's live, paused, packet-gap, not-flashing and no-signal states.
- Backend: new tests cover known-sine spectra and amplitude, flat/non-finite
  versus artifact channels, spectrum in telemetry without any experiment or
  calibration, packet loss reported without stopping, and circle flash flags.
  The full suite ran 116 tests. Four errors are the same Windows-only Research
  and legacy-CSV failures already present before this change.
- Running backend with Simulated EEG at a 12 Hz simulated response: CH6–CH8
  read ≈5.8 µV at 12 Hz (SNR ≈2.7×; frontal channels ≈0.4×) with no experiment
  session or calibration. A Research recording with circle events exported
  `eeg_flags.csv` with correct 12 Hz → 15 Hz → off stretches.
- Not verified: in-browser visuals and interaction, a physical headset and
  optical timing.
