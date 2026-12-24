# Neumont-BCI-project

Working game title: **Brain Balance**.

AI & Data Club's ten-week showcase project: a virtual ball-and-beam neurofeedback game.

**Meeting pitch:** Wear a BCI headset, calibrate your signal, and try to keep a ball in the center of a virtual wooden beam. EEG changes the game's balancing assistance. Our club builds the interface, game simulation, signal pipeline, and an optional machine-learning comparison.

## Start here

**SSVEP Circle:** choose **SSVEP Circle** in the experience chooser for one
flashing circle (1–30 Hz, any color) and a live readout of the brain's
frequency: a spectrum chart, the strongest peak and the response (SNR) at the
flash frequency. It works on any display refresh rate, runs until you stop it,
and keeps going through packet loss. Record it with the site-wide **Research**
recording, which logs every flash start, stop and change with per-sample EEG
flags. Restart the backend after updating.
See the [SSVEP Circle guide](docs/workspace/dashboard/experiments/ssvep-circle.md).

Settings saves the appearance (System, Light or Dark) and channel names, locations and colors in this browser. Display labels do not change the physical wiring or scoring selection.

The header book opens **Reference** for brain anatomy, electrode placement and signal processing. The flask returns to **Experiment** and its four steps.

**Visualizer:** open the graph icon for live EEG and signal-quality charts,
recorded-session inspection, spectra, game/event tracks and a table explorer.
Build worksheets and dashboards across up to eight recordings or revisit the browser's Cairn/Garden round history.
See the [Visualizer guide](docs/workspace/dashboard/visualizer.md). Restart an already-running Python
backend after updating to load the analytics endpoints.

**Research / Dev Mode (implemented October 21; verified with Simulated EEG only):** a header switch shows a persistent recording bar. One recording captures a pseudonymous participant across connection, calibration, Cairn and Garden:

- full-rate EEG, every 2-second signal window with per-channel metrics, and every input frame the games used;
- ~20 Hz game state and all game events (stones, fireflies, gusts, flicker, falls, plants, milestones, settle-in, breathing/audio settings, pauses), with markers;
- storage as CSV, SQLite or Both in a chosen local folder.

**Stop & save** then **Download ZIP** gives one portable CSV ZIP for sharing in Teams. **Review** lists every recording and has a Cairn fall inspector and a Garden inspector. See the [operating guide](docs/workspace/dashboard/devtools/operating.md), [verification notes](docs/archive/sessions/2026-10-21/dev-mode.md) and [specification](docs/workspace/dashboard/devtools/README.md).

**Cairn (new):** a focus game in a photo-scrapbook style. A hand stacks real stones on a plank balanced on a pointed rock; steady signal keeps the tower still, distraction makes it sway and fall, and every stone is a point. Every fifth stone makes the cairn touchier; fireflies and gusts of wind come more often as it grows, and the fireflies can blink at 15 Hz as an opt-in SSVEP stimulus. Calm and Go modes, best scores per mode and source, and a no-headset test path using recorded OpenBCI sessions. See [the Cairn guide](docs/workspace/dashboard/games/cairn/README.md).

**Glowing Garden (first version implemented):** a second game where a central plant glows with your signal and grows with sustained above-baseline input. Both games share one connection, one session and one baseline through a new game chooser. See the [specification](docs/workspace/dashboard/games/garden/spec.md), [implementation handoff](docs/archive/plans/garden/claude-handoff.md) and [verification notes](docs/archive/sessions/2026-10-14/garden.md).

**Experiments (prototype, implemented October 14):** *Bilateral Visual Stimulation* (alternating left/right cues with raw-EEG observation and recording) and *SSVEP Cards* (three cards at 10/12/15 Hz with a real CCA decoder that selects or abstains). Both appear in the shared chooser, bypass the alpha baseline, and save full-rate EEG, events, frame logs and predictions locally. Verified only with Simulated EEG so far; see the [experiment verification notes](docs/archive/sessions/2026-10-14/experiments/verification.md) for what is and is not verified, and next-class operating steps.

**Replay and hardware checks:** follow the [recorded EEG → calibration → game walkthrough](docs/workspace/dashboard/games/cairn/howtoplaycairn.md). No headset is needed for replay.

**Documentation:** start at the [docs index](docs/README.md).

**Cairn wind controls (0.2.0):** beside the firefly toggle, turn wind off completely or keep wind movement/visuals while preventing gusts from lowering tumble thresholds. Both default off. Settings and changes are included in research recordings (CSV/SQLite/ZIP, schema 3). Restart the backend after updating. See [wind controls](docs/workspace/dashboard/games/cairn/README.md#wind-controls).

- [Workspace: architecture, app guides, dependencies and releases](docs/workspace/README.md)
- [Project: MVP, roadmap, pitch, hardware and research](docs/project/README.md)
- [Archive: original blueprint, task briefs, handoffs and verification records](docs/archive/README.md)
- [Contributing](CONTRIBUTING.md)

## Run the frontend without a headset

Prerequisite: Node.js 20.19+ or a supported newer LTS.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Follow Connect → Calibrate → Choose → Play (experiments can skip Calibrate). Run the backend below, then choose a recorded session or an explicitly labeled simulation to develop without hardware: **Simulation** produces a game score only; **Simulated EEG** produces raw 8-channel samples for experiments and recordings (pipeline testing, never evidence about a person).

## Run the EEG backend

Prerequisite: Python 3.10+; recommended 3.11 or 3.12.

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Run the frontend in a second terminal. On **Connect**, choose a recording and click **Start playback & inspect**, or select the Cyton dongle port and click **Connect & inspect**. Close the OpenBCI GUI board session before connecting directly.

For an optional impedance check before connecting, select the live Cyton port, open **Calibrate > Impedance testing** and click a channel. See the [setup and limitations](docs/workspace/dashboard/devtools/operating.md).

On **Calibrate**, inspect the waveform, recording playhead, delivery rate and channel gates. If channels fail on amplitude, the **Filtered noise limit** slider sets the filtered two-second peak-to-peak ceiling (100–5000 µV, default 150) used for baseline windows and play. Select the actual back/side channel cards under **Calibrate electrodes** before live calibration; verify channel wiring rather than assuming positions. Changing channels or the limit clears the baseline. Scoring uses a BrainFlow 60 Hz notch and 1–40 Hz band-pass; raw waveforms and recordings stay unfiltered. Per-channel raw 60 Hz hum is shown as a contact clue, not impedance. Click **Begin baseline** to collect 30 accepted, non-overlapping two-second windows. Then click **Choose a game** and pick **Glowing Garden**, **Cairn** or **Balance Beam** (or open an experiment without calibration): acquisition keeps running with the same session, file position and baseline, and switching games never reconnects or recalibrates. Simulation bypasses EEG calibration and is explicitly labeled.

**Glowing Garden.** The plant's glow, leaf opening, sun and fireflies follow the published score immediately (with extra visual smoothing). Scores above the 50% baseline score earn lasting growth through Sprout → Growing → Blooming; at the default pace that takes about 90 s at score 1 or 180 s at 0.75. Lower scores dim the light but never remove earned leaves. Pause, Change game, a hidden tab, stale or rejected input all freeze the garden until you click Resume; a new session or a recalibration (including one started by another viewer) resets both games.

- *Settle-in:* each new plant opens with a 34-second guided arrival (posture, relaxed jaw and still eyes, then two guided breaths). Nothing grows during it; **Begin now** skips it, and it can be switched off.
- *Breathing guide:* one shared breath clock (4 s in, 6 s out) drives the garden's sway, an optional ring of light around the plant with "Breathe in / Breathe out" cues, and the ambient wind sound. The guide is optional and is not part of the score.
- *Ambient sound* (off by default): a synthesized chord whose warmth and volume swell with the glow, airy high notes above baseline, breath-paced wind, and chimes as lights appear and stages are reached. Silent whenever the garden is paused. No audio files.
- *Facilitator panel* (bottom of the garden page): growth pace (full-signal seconds to bloom, 30–600 s, presets), live stats for the current plant, a suggested pace computed from logged EEG sessions for a target bloom time, per-plant notes, and a session log with CSV download. Preferences and the log stay in this browser only; no EEG is stored.

Art review without waiting for input: with `npm run dev`, open http://127.0.0.1:5173/?garden-preview (sliders), `?garden-preview&demo` (time-lapse) or `?garden-preview&demo&sound`. The preview exists only in development builds.

**Experiments.** Open **Bilateral Visual Stimulation** or **SSVEP Cards** from Choose; opening never starts stimulation. Each page has setup (participant pseudonym, electrode map, settings), a notice, an explicit Start, a persistent Stop and Escape-to-stop. SSVEP also needs a 5-second display check (steady 60 or 120 Hz) and at least two O/PO channels; it runs threshold setup → freeze → evaluation and reports correct, incorrect, abstained, invalid and neutral-false-activation counts separately. Recordings are written to `data/experiments/<uuid>/` (ignored by Git; override with `BCI_EXPERIMENTS_DIR`) and can be exported as a zip. Optical timing is unverified (no photodiode).

**Cairn.** Pick **Calm** (the hand only moves while the tower is still: a stone every 3 s when you stay focused) or **Go** (a stone every 6 s, ready or not; one that lands on a swaying tower topples it), then **Start stacking**. Signal above baseline stiffens and steadies the tower; time below baseline builds gusts until it falls. Every five stones the tilt that topples it shrinks, and fireflies and gusts (which briefly lower that tilt) grow commoner and stronger; a typical player averages about 15 stones in Calm. The fall ends the round and the stone count is the score; bests are kept per mode and per input source. **Fireflies blink at 15 Hz (SSVEP)** is off by default; turn it on only for players who have agreed to flashing light, and download the flicker log to line it up with EEG. Rules, tuning and the art pipeline are in [docs/workspace/dashboard/games/cairn/README.md](docs/workspace/dashboard/games/cairn/README.md).

*Test Cairn with recorded EEG, no headset:* convert OpenBCI GUI's sample session (`python -m backend.openbci_convert ~/Documents/OpenBCI_GUI/Sample_Data/OpenBCI_GUI-v6-meditation.txt`), start the backend with `BCI_RECORDINGS_DIR=data/recordings`, and choose that recording on Connect. Or, with only `npm run dev`, open http://127.0.0.1:5173/?cairn-preview to play recorded game input (from `python -m backend.score_trace`) through the game at up to 8× speed.

**Research / Dev Mode.** Turn on the header switch, click **Start…**, enter and confirm a participant pseudonym, choose CSV/SQLite/Both and a destination folder, and click **Start recording** (before or after connecting). Play as usual, add markers (Alt+M), then **Stop & save** and **Download ZIP**. The backend writes to `data/research/<uuid>/` (ignored by Git; override with `BCI_RESEARCH_DIR`); the ZIP is a separate browser download. Full steps, the storage/download distinction and an analysis example: [docs/workspace/dashboard/devtools/operating.md](docs/workspace/dashboard/devtools/operating.md).

**Balance Beam.**

The game has no countdown or automatic win. Falling ends the round; rejected/missing input and recording EOF pause it without a loss. Resume explicitly after a signal interruption. Rounds ease in over five seconds, and assistance changes smoothly.

The backend starts disconnected. Fresh samples are required to verify delivery; an open SDK session does not establish electrode contact. A live session without samples times out after five seconds.
Recordings default to `~/Documents/OpenBCI_GUI/Recordings`. Set `BCI_RECORDINGS_DIR` to another folder before starting the backend if needed. Raw recordings stay outside Git. Replay stops at the end; reconnect to restart. See [replay and debugging instructions](docs/workspace/dashboard/games/cairn/howtoplaycairn.md).

Windows: create the environment with `py -m venv .venv`, then activate `.venv\Scripts\Activate.ps1` in PowerShell.

## Checks

```sh
npm test
npm run build
python -m unittest discover -s backend -p 'test_*.py'
```

Production assets are written to `apps/web/dist`. Development is local: this project does not need cloud hosting to demonstrate the headset. Font loading is optional and falls back to system fonts offline.

## Current status

Implemented: Cairn (photo cut-out stacking game with calm/go modes, levels, firefly and gust events, opt-in 15 Hz SSVEP flicker with a stimulus log, recorded-session test bench and OpenBCI sample conversion), responsive React shell, Phaser renderer, fixed-step rolling simulation with falling and round-ending losses, endless rounds with elapsed and time-in-center scores, Python WebSocket stream, Cyton BrainFlow replay and direct-live adapters, relative-alpha feature, explicit robust 60-second baseline, guided session UI, recording overview/playhead, recent waveform and feature charts, measured sample delivery rate, per-channel rejection reasons, native replay sample verification, input validation and stale-input pause.

Still to verify: physical Cyton connection, intentional EEG control, and feature/channel choices on club participants. Planned: stronger artifact assessment, session recording, formal input-mode switching, and model evaluation. The current quality gate is an experimental amplitude/flatness check; the synthetic baseline is bypassed and labeled.

Repository: https://github.com/QuinnEvans34/Neumont-BCI-project (initially private). A local Git repo already exists. Dependencies are linked and attributed in the research document; no upstream template source or sample assets were copied. The club should choose its own source-code license before public release.
