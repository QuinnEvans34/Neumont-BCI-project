# Current workspace version

Version: 0.3.0

## Overview

SSVEP Circle now supports automatic sessions, color sweeps and two independent circles.

- Automatic start / stop has off time, starting on time, time added per cycle and cycle count. One cycle is an on interval plus an off interval, including the final rest. Disabled means continuous flashing until Stop or Esc.
- Each circle has its own frequency, fixed color, optional color range and seconds per color sweep, and optional session schedule. Circle count and timing are locked while running; frequency and color remain adjustable.
- Two circles share a display clock, with independent phase, completion, measured rates and EEG frequency readouts. One circle can finish while the other continues.
- Research events identify the circle, session cycle and color sweep parameters. Derived EEG exports retain the original Circle 1 flags and add independent `circle2_flash_*` flags. Stored recording tables remain schema 3; legacy events without a circle index are Circle 1.
- Existing single-circle browser settings migrate automatically. The simulator lets researchers choose which circle is the gaze target.

## Release record

Prepared December 2, 2026 on `codex/ssvep-circle-session-modes`, based on fetched `origin/main`. Version `0.3.0` supersedes [0.2.0](../../versions/0.2.0/README.md) with a compatible feature increment under the [release rules](../../logs/releases.md). Changes remain on the feature branch for review.

See the [SSVEP Circle guide](../../../workspace/dashboard/experiments/ssvep-circle.md) for controls and recording details.
