# December 23, 2026 club update

We made it easier to check the headset before recording and compare EEG sessions afterward. The Visualizer now combines up to eight runs in shareable charts. We also restored missing power spectra in saved headset recordings. All 264 automated tests passed.

## Changes in 0.4.0

- Experiment, Visualizer and Reference now have separate header controls. The illustrated reference covers brain regions, headset placement and signal processing. System, light and dark themes and individual channel names, colors and locations persist in the browser.
- Calibration combines channel quality and scoring selection on the electrode cards. Changes apply immediately and clear the previous baseline. The optional Cyton impedance check runs one channel at a time before acquisition. See the [operating guide](../../../workspace/dashboard/devtools/operating.md).
- The recording library opens BrainFlow files, session folders and research or experiment ZIP exports. The [worksheet builder](../../../workspace/dashboard/visualizer.md) supports calculated fields, grouped summaries, filters, linked dashboards, undo and redo, saved layouts and PNG or CSV export.
- Recorded signal analysis and worksheet band power now use source timestamps and packet counters to distinguish USB bursts from sample loss. The data dictionary explains the flags. Three previously blank recordings each produced usable spectra in both intervals examined. See the [measurements and remaining live experiment issue](research-spectrum-usb-bursts.md).
- Regression tests cover impedance, session imports, queries, formulas, charts, worksheet persistence, exports and signal continuity. Windows tests now close SQLite and recording handles and preserve CSV newlines.

## Verification and release order

123 frontend tests and 141 backend tests passed. TypeScript and the Vite production build passed. Vite warned about the main JavaScript bundle size. On Windows the ampersand in the checkout path broke the npm build wrapper. The equivalent commands were:

```powershell
npm.cmd test
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build apps/web
.\.venv\Scripts\python.exe -m unittest discover -s backend -p 'test_*.py'
```

Hardware validation remains open for the impedance estimates and live experiment continuity checks. The spectrum fix applies to recorded research data.

The base commit `da32c55` contains the pending 0.3.0 SSVEP changes. The release checker requires one increment from main, currently 0.2.0. Merge 0.3.0 first, then incorporate updated main and rerun `npm run version:check-main` before submitting 0.4.0.
