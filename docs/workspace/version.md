# Current workspace version

Version: 0.4.0

## Overview

- **Experiment** opens at Connect. The header also opens Reference, with illustrated guides to brain anatomy, headset placement and signal processing. Settings remembers appearance and channel labels, locations and colors in this browser.
- **Calibrate** applies scoring channel changes as soon as you select a channel card. Before acquisition, you can test one Cyton channel at a time in an isolated board session. These impedance estimates are experimental. See the [setup and limitations](dashboard/devtools/operating.md).
- **Visualizer** opens past recordings from files, folders and ZIP exports. Compare up to eight runs, build worksheets with filters and calculated fields, combine charts on a dashboard and export PNG or CSV results. See the [Visualizer guide](dashboard/visualizer.md).
- **Signal analysis** and worksheet band power tolerate normal USB delivery bursts in recorded research data. Existing recordings need no conversion. Live experiment checks remain unchanged.

## Release record

Prepared December 23, 2026 on `codex/visualizer-calibration-0.4.0`. This feature update builds on [0.3.0](../archive/versions/0.3.0/README.md), which introduced automatic SSVEP sessions, color sweeps and dual circles. The branch includes [0.2.0](../archive/versions/0.2.0/README.md) from main. See the [validation record](../archive/sessions/2026-12-23/release.md) and [release rules](../archive/logs/releases.md).

Restart the Python backend and Vite dev server after updating, then refresh the browser.
