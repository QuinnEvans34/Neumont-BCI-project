# SSVEP Circle

## Session modes (0.3.0)

Enable **Two circles** to show left/right circles, each with its own frequency,
color, color sweep, session timing, measured flash rate and EEG readout. Defaults
are 10 Hz and 15 Hz. Leave it off for the original single-circle view.

Each circle has an **Automatic start / stop** toggle and four settings:

| Setting | Meaning | Default |
| --- | --- | --- |
| Off time (s) | Blank rest after each on interval | 10 |
| Starting on time (s) | First flashing interval | 5 |
| Time added per cycle (s) | Added to each subsequent on interval | 5 |
| Cycles | Number of on + off pairs | 10 |

The defaults run **5 on, 10 off, 10 on, 10 off, 15 on, 10 off, ...,
50 on, 10 off**, then finish (375 seconds). One cycle includes its off interval,
including the last rest. Off and complete circles are blank. A circle that
finishes leaves the other running according to its own settings. With automatic
mode off, that circle flashes continuously until stopped. Start begins both
circles together at cycle 1; **Stop** or **Esc** stops both, even during rest.

Off and added time accept 0–3600 seconds, starting on time accepts 0.1–3600
seconds, and cycles accept 1–1000. Times use 0.1-second steps. Status shows each
circle's phase, cycle and remaining seconds. Stop before editing timing or
circle count. Frequency and color stay adjustable while running.

Enable **Color changing mode** per circle, choose **Range start** and **Range
end**, and set **Seconds per color sweep** (0.1–3600). Smaller values are faster.
Colors interpolate linearly in RGB from start to end and back. One direction
takes the configured time; a round trip takes twice as long. Each on interval
restarts the sweep. Disabled means the fixed **Circle color** is used.

Settings persist in this browser; previous single-circle frequency/color settings
migrate automatically. In Simulated EEG with two circles, **Simulated gaze
target** selects which circle generates the simulated response; it switches off
when that circle rests or completes.

Scheduling follows elapsed time, including hidden tabs. Returning resumes at the
current phase or shows completion. Missing display frames do not extend intervals.

Research flash events now include `circle_index` (1 left/single, 2 right),
`session_cycle`, `auto_session`, and `color_cycle` with `enabled`, `from`, `to`,
`sweep_s`, `start_ms`, and interpolation `linear_srgb_ping_pong`. This reconstructs
animated colors without emitting per-frame events. Each circle's events close
independently on rest (`auto_off`), edits, Stop, Esc, hiding or leaving the page.
The original `circle_flash_*` EEG flags mean Circle 1; new `circle2_flash_on`,
`circle2_flash_hz`, `circle2_flash_id` track Circle 2. Derived exports gain these
columns; stored recording tables stay schema 3. Legacy events with no circle
index mean Circle 1.

Open **Choose → SSVEP Circle → Open setup**. One or two circles flash on and off at
frequencies you choose, and the panels underneath show the brain's frequency
live. It needs no alpha baseline or display check, and it
does not classify what anyone is looking at.

## Use it

1. Connect **Live Cyton**, a recording, or **Simulated EEG** on Connect for the
   brain readout. The circle itself works without any input.
2. Choose a color and a frequency from **1–30 Hz** (0.5 Hz steps). Both stay
   adjustable while flashing and are remembered in this browser.
3. Tick the flashing-stimulus notice, then click **Start flashing**.
4. Continuous mode runs until you click **Stop** or press **Esc**. Automatic
   sessions finish after their configured cycles.

Packet loss, a stalled headset, a disconnected backend,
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

Each frequency or color-setting change ends that circle's stretch and starts the next at the
same frame. Color animation is described by the sweep parameters. The square-wave formula lets you rebuild the circle's on/off state
for any time from `start_ms`. In the export, `eeg_flags.csv` adds
`circle_flash_on`, `circle_flash_hz` and `circle_flash_id` to every EEG sample,
so you can split the EEG into flashing and non-flashing stretches by frequency.

If the recording is owned by another window, this page says so and its
flashes are not logged.

Old per-trial circle recordings under `data/experiments/` stay on disk and
can still be exported from **Visualizer** (graph icon).

## Verification (December 2, 2026)

For 0.3.0: type-check, production build and all 113 frontend tests pass. New
tests cover growing-duration sessions, exact boundaries, final rest, delayed
frames, zero rest, fractional times, continuous mode, independent phases, color
interpolation/reversal and settings migration. All 15 focused backend tests
pass, including independent concurrent circle flags, stale end events and
two-circle metadata/flag exports from CSV, SQLite and combined storage.
The browser automation host was unavailable, so browser visuals and interaction
remain unverified. Physical-headset and optical timing checks were not performed.

Earlier 0.2.0 validation:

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
