# Visualizer

Open **Visualizer** with the graph icon in the header. Loading or refreshing the site starts at **Experiment → Connect**.
It is available without a connected headset or Research / Dev Mode. If the Python
backend was already running when this feature was installed, restart it to load
the new `/api/visualizer` endpoints.

**Past experiments** opens by default. The Data card starts with the first available
recording. Use **+** to add another run, **×** to remove one, or **Library** to
search, import, and select up to eight runs.

A worksheet opens in the **Worksheet builder**, described below. Choose another
**Visual** for the prepared views. Line charts, run statistics and
channel inclusion can use all selected runs or a single filtered run. Signal
analysis, games and events, and recorded tables inspect one recording at a time.
Game history uses browser data even when the recording library is empty.

Use **+ Add sheet** at the bottom to create another view. Sheets share the
selection and keep independent settings while the Visualizer is open, including
when you switch to Live stream. Worksheets, calculated fields, filters and the run selection
are saved in this browser; no EEG is stored there. **Undo** and **Redo** (Ctrl+Z, Ctrl+Y)
cover worksheet edits.

## Worksheet builder

Build a chart by picking fields, in the style of Tableau.

1. Choose a **Table**. Every stored table is listed with every column, including typed
   details inside event and round JSON. **EEG by channel**, **Band power by channel** and
   **Runs** are computed from the same recordings. Selected runs are combined, with Run,
   Participant, Condition, Source, Date and Elapsed time available as fields.
2. Click a field to place it, drag it, or press **+** on a shelf. **Columns** and **Rows** set
   the axes. Extra categories there split the chart into panes; extra measures get their own
   axis. **Color**, **Size**, **Label**, **Detail** and **Tooltip** are under Marks.
3. Open a field on a shelf to change its summary (sum, average, median, percentiles and more),
   bins, order, table calculation, or whether it splits or measures.
4. Add any number of **Filters**: picked values, ranges, text, missing values, top or bottom N,
   or a range on the summarized result. All filters must pass. Top N runs after the other row
   filters. **Apply to every worksheet** shares one.

**Show me** arranges common charts. Click a mark or legend entry to keep or exclude it, and drag
across a numeric axis to filter to that range. **Summary** lists each mark's values, **Rows** lists
the matching source rows, and **Export** saves a PNG or CSV. **Analysis and axes** has reference
and trend lines, log scale, stacking and unaggregated marks. **Dashboard** shows every worksheet
together; picking a mark there filters all of them.

**Calculated fields** use bracketed names, for example `[alpha] / [beta]` for each row or
`SUM([alpha]) / SUM([beta])` for each mark. The editor lists the functions and checks formulas
as you type.

Reading the results:

- Aggregates use all matching full-resolution rows and skip missing values. Averages combine
  whatever is not split out, so put Run or Channel on a shelf before comparing them.
- Only sums and counts stack. Box plots show the 5th, 25th, 50th, 75th and 95th percentiles.
- At most 20,000 marks and 60 panes are drawn, and unaggregated charts show an even sample of
  5,000 rows. The page says when a limit applies. One query can read 12 million rows.
- Band power uses 2-second windows, rejects 500 µV peak-to-peak and flat channels, and applies
  the continuity rules used for live scoring.

## Open past sessions

Open **Library** in Past experiments to find **Open past recordings**.

**Browse files** opens the desktop picker on the computer running Python. It requires Tk.
Choose one or more BrainFlow-RAW CSVs, research or experiment ZIP exports, or a
session's metadata.json, eeg.csv or recording.sqlite alongside its companion files.
ZIP exports use temporary storage and may contain up to 2 GB of uncompressed session data.

**Connect folder** finds unpacked sessions and BrainFlow recordings in subfolders.
Use **Refresh recordings** to rescan after adding runs. Links are shared by tabs using
the same local backend and expire when it stops. **Disconnect** removes the link
and any temporary ZIP copy while keeping originals intact.

Use **Games & events** to find a moment, then **Signal analysis** to inspect the
same interval. **Recorded tables** includes per-sample EEG flags derived from
research events. Comparisons also offer recorded bilateral band metrics and SSVEP correlations.

## Views

- **Live stream:** a five-minute rolling feature, mapped-target and usable-score
  graph; included channels; eight EEG traces; current calibration, delivery and
  recording health; recent research events. Signal charts can be frozen while
  acquisition continues. Live history is kept in memory while the app is open
  and resets on a new acquisition. Navigating away from Play pauses games under
  the app's existing navigation rules; EEG acquisition and research capture continue.
- **Library** lists searchable raw BrainFlow files from both `BCI_RECORDINGS_DIR`
  (or the usual OpenBCI folder) and the project's `data/recordings`, research
  recordings from every registered destination, and saved experiments from
  `BCI_EXPERIMENTS_DIR`. Duplicate raw paths appear once. Active research capture
  must be stopped and saved before inspection; use Live while it is recording.
- **Line chart** lets you select up to eight recordings, overlay a recorded metric by
  elapsed seconds or normalized run progress, and narrow the time range.
  Separate visuals compare full-run statistics and
  channel inclusion. CSV exports cover full runs. Two-run comparisons also
  show signed differences. Raw EEG uses the same selected offline gate across runs.
- **Game history:** the existing browser-only Cairn round, Garden plant and Cairn
  flicker logs. Filter by source and Cairn mode, chart run summaries, and compare
  up to four rounds or plants. These summaries contain no raw EEG and are
  independent of full research recordings. Existing retention limits still apply.

## Recording inspection

Full-run summaries include duration, sample and window counts, accepted-window
percentage, relative alpha, usable score, channel inclusion and rejection reasons.
The selected interval is 10, 30, 60 or 120 seconds and does not change the scope of
the full-run statistics.

Signal analysis provides full-run and interval feature/score plots, eight centered
EEG traces with per-channel scales, normalized power spectral density, distributions
and channel summaries. Spectra use the original full-rate samples, never the
decimated display traces. They average up to 60 non-overlapping 2-second Hann
periodograms over accepted channels, in µV²/Hz. Nonfinite, flat, excessive-amplitude
and discontinuous windows are excluded. Research windows follow the live scoring continuity
rules, so normal USB bursts are kept ([bug record](../../archive/sessions/2026-12-23/research-spectrum-usb-bursts.md)). The separate PSD gate does not alter any
stored feature, calibration or capture setting.

Games & events provides recorded Cairn stone, sway, runtime-limit and effect
tracks; Garden growth, response, drive, pace and baseline-time tracks; event
counts and interval inspection; rounds and plants. Experiment signal views show
original bilateral theta/alpha/beta metrics and SSVEP CCA correlations where
available. Trial decisions, abstentions, display frames, thresholds and experiment
summaries are available through the table explorer and metadata.

Recorded tables exposes each persisted table in pages of 50 rows, including
calibration, acquisition, delivery, timing and exact input references. Raw Cyton
files expose all 24 BrainFlow fields plus sample position. Column tooltips explain
research fields and units. Finalized research tables can be downloaded as CSV;
full research/experiment ZIP downloads retain the existing export behavior.

## Interpretation and implementation

- Raw EEG files do not contain historical game scores, calibration or game events.
  Their relative-alpha features are recomputed in non-overlapping 2-second windows
  using the existing scoring calculation, with an explicitly selected offline gate.
- Research signal features preserve their original gates. Score averages and the
  above-baseline fraction count usable, calibrated input frames; they are not
  time-weighted exposure measures. Garden browser history uses its original
  time-weighted game statistics. Missing measurements remain blank.
- Sources and conditions remain visible. Simulation is generated test input;
  replay cannot establish a participant's response to current stimuli. Separate
  baselines, electrode maps, game modes and gate choices affect comparability.
- Replay research EEG uses approximate batch-receipt alignment. Experiment event
  overlays use their recorded sample estimates. Software timestamps do not prove
  optical onset, physiological cause, attention, stress or a health state.
- Full-run numerical statistics precede display reduction. Reduced tracks retain
  extrema and rejection gaps; waveform previews contain at most 1,600 rows per
  selected interval. The table explorer reads bounded pages. Reading analytics
  never starts capture, reconnects a source, stimulates, or modifies recordings.
- Worksheet queries: `backend/visualizer_query.py`; formulas: `backend/visualizer_formula.py`
  (parsed and evaluated on arrays, never passed to Python); UI: `apps/web/src/visualizer/explore`.
- Backend implementation: `backend/visualizer.py`; UI: `apps/web/src/visualizer`.
  The API lists runs, returns summary plus bounded EEG analysis, and pages table
  rows. Raw paths stay inside approved recording roots; research/experiment access
  reuses the existing destination and recording-ID checks.

## Verification

`python -m unittest backend.test_visualizer_query -v` checks worksheet aggregates against NumPy,
filters, bins, formulas, every listed column of every table, and that recordings are unchanged.
`tests/visualizer.test.ts` covers chart layout, table calculations and saved worksheets.

`python -m unittest backend.test_visualizer -v` covers full-run statistics versus
selected intervals, PSD normalization, discontinuity rejection, CSV/SQLite/Both
equivalence, read-only access, active-recording protection, score gaps, game tracks,
events, experiment metrics, pagination, path confinement and display reduction.

Desktop and 390 px mobile browser checks cover live input, saved inspection,
comparison, filters, table pagination, exports and game history. The production
build and existing frontend tests are also checked. The existing full Python suite
has Windows-specific symlink-privilege and open-file cleanup failures in research
tests; those tests and recording behavior are unchanged by this feature.
