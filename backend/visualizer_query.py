"""Worksheet queries: pick fields, filter, group and aggregate recorded tables.

Every table the recordings hold is exposed as columns. A worksheet unions one table across
the selected runs, applies calculated fields and filters, then groups by its dimensions.
All arithmetic runs on full-resolution stored rows; only the returned marks are bounded.
Read-only: nothing here writes to a recording.
"""
from __future__ import annotations

import json
import math
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Literal, Optional, Union

import numpy as np
from pydantic import BaseModel, Field

from backend import visualizer_formula as formula
from backend.bands import window_metrics
from backend.continuity import CounterTracker, timestamp_problem
from backend.recordings import EEG, RATE, TIMESTAMP, load_recording
from backend.research import flags, schema
from backend.research.store import Reader, read_json

MAX_ROWS = 12_000_000        # source rows in one query, across runs
MAX_GROUPS = 20_000          # grouped marks returned
CACHE_BYTES = 900_000_000
PERCENTILES = {'median': .5, 'p05': .05, 'p25': .25, 'p75': .75, 'p95': .95}
Aggregation = Literal['sum', 'avg', 'median', 'count', 'countd', 'min', 'max', 'stdev', 'var',
                      'p05', 'p25', 'p75', 'p95', 'calc']

TABLE_LABELS = dict(runs='Runs', eeg='EEG samples', eeg_long='EEG by channel', band_power='Band power by channel',
                    signal_windows='Signal windows', channel_metrics='Channel quality', input_frames='Game input scores',
                    game_state='Game state', events='Events', rounds='Rounds and plants', calibrations='Calibrations',
                    acquisitions='Acquisitions', batches='Sample batches', clock_sync='Clock sync',
                    eeg_flags='EEG samples with game flags', metrics='Experiment windows', predictions='SSVEP predictions',
                    frames='Display frames')
RUN_FIELDS = [('@run', 'Run', 'The recording this row came from'), ('@kind', 'Data type', 'Raw EEG, research or experiment'),
              ('@participant', 'Participant', 'Operator-entered pseudonym'), ('@condition', 'Condition', 'Recording condition'),
              ('@source', 'Run source', 'Input source of the recording'), ('@games', 'Games', 'Games or experiment in the recording'),
              ('@date', 'Recording date', 'Date the recording started')]
# Numbers that identify or order rows. Everything else numeric starts as a measure.
ID_FIELDS = {'channel', 'sequence', 'packet_counter', 'sample_index', 'sample_start', 'sample_end', 'sample_estimate',
             'first_sample_index', 'start_sample', 'end_sample', 'frame', 'segment_frame', 'id', 'block', 'producer_seq',
             'state_seq', 'sync_seq', 'input_sequence', 'marker', 'trial', 'window', 'window_start', 'window_end'}
WALL_FIELDS = dict(signal_windows='computed_wall_s', input_frames='emitted_wall_s', batches='receipt_wall_s',
                   calibrations='ended_wall_s', acquisitions='started_wall_s', game_state='est_server_wall_s')


class RunRef(BaseModel):
    kind: Literal['raw', 'research', 'experiment']
    id: str


class Calculation(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    formula: str = Field(max_length=formula.MAX_LENGTH)


class Dimension(BaseModel):
    field: str
    bin: Optional[Union[Literal['auto', 'histogram'], float]] = None


class Measure(BaseModel):
    field: str
    agg: Aggregation = 'avg'


class Filter(BaseModel):
    field: str
    type: Literal['values', 'range', 'text', 'null', 'top']
    values: list[Union[float, str, None]] = Field(default=[], max_length=5000)
    exclude: bool = False
    min: Optional[float] = None
    max: Optional[float] = None
    below_max: bool = False           # half-open range, used when a bin is kept
    keep_null: bool = False
    match: Literal['contains', 'starts', 'ends', 'equals'] = 'contains'
    text: str = Field(default='', max_length=200)
    agg: Optional[Aggregation] = None  # set: the range applies to the aggregated value of each mark
    n: int = Field(default=10, ge=1, le=1000)
    by: str = '@rows'
    by_agg: Aggregation = 'sum'
    bottom: bool = False


class FieldsRequest(BaseModel):
    runs: list[RunRef] = Field(max_length=8)
    gate: float = Field(default=500, ge=100, le=5000)


class TableRequest(FieldsRequest):
    table: str
    calculations: list[Calculation] = Field(default=[], max_length=50)
    filters: list[Filter] = Field(default=[], max_length=50)


class QueryRequest(TableRequest):
    dimensions: list[Dimension] = Field(default=[], max_length=12)
    measures: list[Measure] = Field(default=[], max_length=24)
    aggregate: bool = True


class RowsRequest(TableRequest):
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=100, ge=1, le=50_000)
    sort: Optional[str] = None
    descending: bool = False


class ValuesRequest(TableRequest):
    field: str
    search: str = Field(default='', max_length=200)


# ---------------------------------------------------------------- columns

class Text:
    """Dictionary-encoded text; code -1 is null and `values` is sorted."""
    def __init__(self, codes, values):
        self.codes, self.values = codes, values

    @classmethod
    def encode(cls, items):
        items = [None if v is None else str(v) for v in items]
        values = sorted({v for v in items if v is not None})
        lookup = {v: i for i, v in enumerate(values)}
        lookup[None] = -1
        return cls(np.fromiter((lookup[v] for v in items), dtype=np.int32, count=len(items)), values)

    @classmethod
    def constant(cls, value, n):
        return cls(np.full(n, -1 if value in (None, '') else 0, dtype=np.int32), [] if value in (None, '') else [str(value)])

    def __len__(self):
        return len(self.codes)

    def take(self, rows):
        return Text(self.codes[rows], self.values)

    def objects(self):
        return np.array([*self.values, None], dtype=object)[self.codes]

    @property
    def nbytes(self):
        return self.codes.nbytes + sum(map(len, self.values))


def concat(parts):
    if not any(isinstance(p, Text) for p in parts):
        return np.concatenate(parts) if len(parts) > 1 else parts[0]
    # A column can be text in one run and numeric in another; keep both as text.
    parts = [p if isinstance(p, Text) else Text.encode(formula._text(('num', p))) for p in parts]
    values = sorted(set().union(*(p.values for p in parts)))
    lookup = {v: i for i, v in enumerate(values)}
    return Text(np.concatenate([np.array([*(lookup[v] for v in p.values), -1], dtype=np.int32)[p.codes] for p in parts]), values)


def column(values):
    """Typed column from Python values. Mixed or non-numeric content becomes text."""
    values = list(values)
    if all(v is None or isinstance(v, (bool, int, float)) for v in values):
        out = np.array([np.nan if v is None else v for v in values], dtype=float)
        out[~np.isfinite(out)] = np.nan
        return out
    return Text.encode(json.dumps(v) if isinstance(v, (dict, list)) else v for v in values)


def flatten(row, prefix=''):
    """One flat row from nested recorded JSON: {a: {b: 1}, c: [2, 3]} -> a.b, c.1, c.2."""
    out = {}
    for key, v in row.items():
        name = f'{prefix}{key}'
        if isinstance(v, dict):
            out.update(flatten(v, name + '.'))
        elif isinstance(v, list) and len(v) <= 16 and not any(isinstance(x, (dict, list)) for x in v):
            out.update({f'{name}.{i + 1}': x for i, x in enumerate(v)})
        else:
            out[name] = v
    return out


class Table:
    """One table of one run. Columns are read on first use and kept in memory."""
    def __init__(self, count, fields, read, elapsed=None):
        self.count, self.fields, self.read, self.elapsed = count, fields, read, elapsed
        self.columns = {}

    @classmethod
    def from_rows(cls, rows, described=None, elapsed=None):
        rows = [flatten(r) for r in rows]
        names = list(dict.fromkeys([*(described or {}), *(k for r in rows for k in r)]))
        bools = {n for n in names if any(isinstance(r.get(n), bool) for r in rows)}
        data = {n: column(r.get(n) for r in rows) for n in names}
        fields = []
        for n in names:
            info = dict((described or {}).get(n) or {})
            kind = 'text' if isinstance(data[n], Text) else 'bool' if n in bools or info.get('type') == 'bool' else 'num'
            if not len(rows) and info.get('type'):
                kind = info['type']
            fields.append(dict(name=n, unit=info.get('unit', ''), description=info.get('description', ''), type=kind))
        return cls(len(rows), fields, data.__getitem__, elapsed)

    def get(self, name):
        if name not in self.columns:
            value = self.elapsed(self) if name == '@elapsed' and self.elapsed else self.read(name)
            self.columns[name] = value
        return self.columns[name]

    @property
    def nbytes(self):
        return sum(c.nbytes for c in self.columns.values())


def label(name):
    text = name.replace('_', ' ').replace('.', ' › ').strip()
    for a, b in (('eeg', 'EEG'), ('uv2', '(µV²)'), ('uv', '(µV)'), ('rms', 'RMS'), ('hz', '(Hz)'), ('id', 'ID'), ('rtt', 'RTT'), ('ptp', 'peak-to-peak')):
        text = ' '.join(b if w == a else w for w in text.split(' '))
    return text[:1].upper() + text[1:]


def described(table):
    kinds = dict(TEXT='text', JSON='text', BOOL='bool', INTEGER='num', REAL='num')
    definitions = schema.DERIVED if table in schema.DERIVED else schema.TABLES
    return {c[0]: dict(unit=c[2], description=c[3], type=kinds[c[1]]) for c in definitions[table]}


def channel_fields():
    return [dict(name=f'ch{i}_uv', unit='µV', description=f'EEG channel {i}', type='num') for i in range(1, 9)]


BAND_FIELDS = {
    'window': dict(description='2 s window number, from the first sample', type='num'), 'channel': dict(description='EEG channel 1–8', type='num'),
    'electrode': dict(description='Operator electrode label', type='text'),
    'theta': dict(unit='µV²', description='Power 4–<8 Hz', type='num'), 'alpha': dict(unit='µV²', description='Power 8–<12 Hz', type='num'),
    'beta': dict(unit='µV²', description='Power 12–30 Hz', type='num'), 'rms': dict(unit='µV', description='Mean-removed RMS', type='num'),
    'dominant_hz': dict(unit='Hz', description='Largest spectral bin, 1–45 Hz', type='num'),
    'valid': dict(description='Window passed the flat, amplitude (500 µV p-p) and continuity checks', type='bool'),
    'reason': dict(description='Why the window was rejected', type='text')}


def window_problems(index, timestamps, counters, rate, acquisition=None):
    """Why each 2 s window is discontinuous, or None, by the rules live scoring uses.

    batches.discontinuity_samples is not used: it also marks harmless USB bursts,
    which would reject every window of a live recording.
    """
    n, out = int(rate * 2), []
    acquisition = np.zeros(len(index)) if acquisition is None else acquisition
    tracker, seen = CounterTracker(), 0
    for start in range(0, len(index) - n + 1, n):
        end = start + n
        if start and acquisition[start] != acquisition[start - 1]:
            tracker, seen = CounterTracker(), start
        if np.any(np.diff(acquisition[start:end])):
            tracker, seen = CounterTracker(), end  # the next window starts a fresh counter
            out.append('Acquisition changed')
            continue
        if counters is not None and np.isfinite(counters[seen:end]).all():
            tracker.feed(seen, counters[seen:end])
        seen = end
        problem = 'Recorded samples missing' if np.any(np.diff(index[start:end]) != 1) else tracker.problem(start, end)
        out.append(problem or timestamp_problem(timestamps[start:end], rate))
        tracker.prune(start)
    return out


def band_table(wave, times, problems, electrodes, rate):
    """Band power recomputed offline from stored EEG in non-overlapping 2 s windows."""
    n, rows, when = int(rate * 2), [], []
    for k, start in enumerate(range(0, len(wave) - n + 1, n)):
        broken = problems[k]
        for c, m in enumerate(window_metrics(wave[start:start + n].T, rate)):
            row = dict(window=k + 1, channel=c + 1, electrode=electrodes[c] if c < len(electrodes) and electrodes[c] else None,
                       valid=m['valid'] and not broken, reason=broken or m['reason'])
            if row['valid']:
                row.update({f: m[f] for f in ('theta', 'alpha', 'beta', 'rms', 'dominant_hz')})
            rows.append(row)
            when.append(times[start + n - 1])
    return Table.from_rows(rows, BAND_FIELDS, lambda _: np.array(when, dtype=float))


def long_eeg(wide, electrodes):
    """One row per sample and channel, so channels can be compared, coloured or faceted."""
    n = wide.count
    fields = [dict(name='channel', unit='', description='EEG channel 1–8', type='num'),
              dict(name='electrode', unit='', description='Operator electrode label', type='text'),
              dict(name='sample_index', unit='sample', description='Sample position in its acquisition', type='num'),
              dict(name='voltage_uv', unit='µV', description='Recorded voltage, as delivered (unfiltered, with offset)', type='num'),
              dict(name='centered_uv', unit='µV', description='Voltage minus that channel’s run mean', type='num')]

    def read(name):
        if name == 'channel':
            return np.repeat(np.arange(1., 9.), n)
        if name == 'electrode':
            return concat([Text.constant(electrodes[c] if c < len(electrodes) else None, n) for c in range(8)])
        if name == 'sample_index':
            return np.tile(wide.get('sample_index'), 8)
        waves = [wide.get(f'ch{c}_uv') for c in range(1, 9)]
        if name == 'centered_uv':
            waves = [w - np.nanmean(w) if np.isfinite(w).any() else w for w in waves]
        return np.concatenate(waves)
    return Table(n * 8, fields, read, lambda _: np.tile(wide.get('@elapsed'), 8))


def seconds(value):
    from backend.visualizer import epoch
    return epoch(value)


# ---------------------------------------------------------------- recordings as tables

class RawRun:
    names = ['eeg', 'eeg_long', 'band_power', 'signal_windows', 'channel_metrics']

    def __init__(self, path, gate):
        self.path, self.gate = path, gate
        self.stamp = path.stat().st_mtime_ns
        self.key = ('raw', str(path), self.stamp)

    def cache_key(self, table):
        return self.key + ((self.gate,) if table in ('signal_windows', 'channel_metrics') else ()) + (table,)

    def load(self, table, other):
        if table == 'eeg':
            data = load_recording(str(self.path), self.stamp)
            names = ['packet_counter', *(f'ch{i}_uv' for i in range(1, 9)), 'accel_x', 'accel_y', 'accel_z',
                     *(f'board_aux_{i}' for i in range(12, 19)), 'analog_1', 'analog_2', 'analog_3', 'source_timestamp_s', 'marker']
            fields = [dict(name='sample_index', unit='sample', description='Sample position', type='num')] + [
                dict(name=n, unit='µV' if n.startswith('ch') else 's' if n.endswith('_s') else '',
                     description=f'Original Cyton BrainFlow row {i}', type='num') for i, n in enumerate(names)]
            # Copies keep the cache independent of load_recording's own two-file cache.
            return Table(len(data), fields, lambda n: np.arange(len(data), dtype=float) if n == 'sample_index'
                         else data[:, names.index(n)].copy(), lambda _: np.arange(len(data)) / RATE)
        if table == 'eeg_long':
            return long_eeg(other('eeg'), [])
        if table == 'band_power':
            data = load_recording(str(self.path), self.stamp)
            problems = window_problems(np.arange(len(data)), data[:, TIMESTAMP], None, RATE)
            return band_table(data[:, EEG], np.arange(1, len(data) + 1) / RATE, problems, [], RATE)
        from backend.visualizer import raw_windows
        windows, metrics = raw_windows(str(self.path), self.stamp, self.gate)
        rows = windows if table == 'signal_windows' else metrics
        info = {k: v for k, v in described(table).items() if k in rows[0]} if rows else {}
        times = np.array([r['t'] for r in rows], dtype=float)
        return Table.from_rows([{k: v for k, v in r.items() if k != 't'} for r in rows], info, lambda _: times)


class ResearchRun:
    names = [t for t in schema.ORDER if t not in ('eeg',)] + ['eeg', 'eeg_flags', 'eeg_long', 'band_power']

    def __init__(self, folder):
        self.folder = folder
        meta = folder / 'metadata.json'
        self.key = ('research', str(folder), meta.stat().st_mtime_ns)
        self.meta = read_json(meta) or {}
        self.origin = seconds(self.meta.get('started_at'))
        self.reader = Reader(folder)
        self.electrodes = self.meta.get('electrodes') or []

    def cache_key(self, table):
        return self.key + (table,)

    def eeg_time(self, eeg):
        """Seconds from recording start, from batch receipt: exact for order, approximate for onset."""
        ends = {(a, b): (wall - self.origin, end) for a, b, wall, end in
                self.reader.columns_of('batches', ['acquisition_id', 'batch_id', 'receipt_wall_s', 'sample_end'])}
        rates = {a: r or RATE for a, r in self.reader.columns_of('acquisitions', ['acquisition_id', 'sample_rate_hz'])}
        acquisition, batch, index = eeg.get('acquisition_id'), eeg.get('batch_id'), eeg.get('sample_index')
        out = np.full(eeg.count, np.nan)
        if not eeg.count:
            return out
        # Rows of a batch are contiguous, so work batch by batch instead of row by row.
        change = np.flatnonzero((np.diff(batch) != 0) | (np.diff(acquisition.codes) != 0)) + 1
        for a, b in zip(np.r_[0, change], np.r_[change, eeg.count]):
            name = acquisition.values[acquisition.codes[a]] if acquisition.codes[a] >= 0 else None
            wall, end = ends.get((name, batch[a]), (np.nan, 0))
            out[a:b] = wall - (end - 1 - index[a:b]) / rates.get(name, RATE)
        return out

    def load(self, table, other):
        if table == 'eeg_long':
            return long_eeg(other('eeg'), self.electrodes)
        if table == 'band_power':
            eeg = other('eeg')
            wave = np.stack([eeg.get(f'ch{i}_uv') for i in range(1, 9)], axis=1)
            problems = window_problems(eeg.get('sample_index'), eeg.get('source_timestamp_s'), eeg.get('packet_counter'), RATE, eeg.get('acquisition_id').codes)
            return band_table(wave, eeg.get('@elapsed'), problems, self.electrodes, RATE)
        if table == 'eeg_flags':
            eeg = other('eeg')
            names, info = schema.columns(table), described(table)
            built = list(zip(*flags.rows(self.reader))) or [()] * len(names)
            data = {n: column(v) for n, v in zip(names, built)}
            fields = [dict(name=n, **info[n]) for n in names] + channel_fields()
            # eeg_flags is defined as one row per EEG row in the same order, so voltages line up.
            return Table(eeg.count, fields, lambda n: data[n] if n in data else eeg.get(n), lambda _: eeg.get('@elapsed'))
        if table == 'eeg':
            count = sum(1 for _ in self.reader.columns_of('eeg', ['sample_index']))
            info = described(table)
            return Table(count, [dict(name=n, **i) for n, i in info.items()],
                         lambda n: self.typed(info[n]['type'], (r[0] for r in self.reader.columns_of('eeg', [n]))), self.eeg_time)
        names, info = schema.columns(table), described(table)
        rows = [dict(zip(names, r)) for r in self.reader.columns_of(table, names)]
        times = None
        if table == 'channel_metrics':
            walls = dict(self.reader.columns_of('signal_windows', ['window_id', 'computed_wall_s']))
            times = [walls.get(r['window_id']) for r in rows]
        elif table == 'events':
            times = [r['est_server_wall_s'] or r['server_wall_s'] for r in rows]
        elif table in ('rounds', 'clock_sync'):
            key = 'started_browser_ms' if table == 'rounds' else 't_browser_ms'
            times = [r[key] / 1000 if r[key] else None for r in rows]
        elif table in WALL_FIELDS:
            times = [r[WALL_FIELDS[table]] for r in rows]
        when = np.array([np.nan if t is None else t - self.origin for t in times], dtype=float)
        for r in rows:  # typed JSON details become their own columns
            for key in ('payload_json', 'summary_json'):
                if r.get(key):
                    try:
                        details = json.loads(r[key])
                    except ValueError:
                        continue
                    if isinstance(details, dict):
                        r[key[:-5]] = details
        return Table.from_rows(rows, info, lambda _: when)

    @staticmethod
    def typed(kind, values):
        return Text.encode(values) if kind == 'text' else column(values)


class ExperimentRun:
    names = ['metrics', 'channel_metrics', 'predictions', 'events', 'frames', 'eeg', 'eeg_long', 'band_power']

    def __init__(self, folder, rows):
        self.folder, self.rows = folder, rows
        meta = folder / 'metadata.json'
        self.key = ('experiment', str(folder), meta.stat().st_mtime_ns)
        self.meta = read_json(meta) or {}
        self.rate = self.meta.get('sample_rate_hz') or RATE
        self.electrodes = self.meta.get('electrodes') or []

    def cache_key(self, table):
        return self.key + (table,)

    def load(self, table, other):
        if table == 'eeg':
            loaded = Table.from_rows(self.rows(self.folder, 'eeg'),
                                     {'sample_index': dict(unit='sample', description='Acquisition sample index', type='num'),
                                      'timestamp_s': dict(unit='s', description='Source timestamp', type='num'),
                                      'packet_counter': dict(description='Cyton sample counter', type='num'),
                                      **{f['name']: f for f in channel_fields()}})
            loaded.elapsed = lambda t: (t.get('sample_index') - (t.get('sample_index')[0] if t.count else 0)) / self.rate
            return loaded
        if table == 'eeg_long':
            return long_eeg(other('eeg'), self.electrodes)
        eeg = other('eeg')
        first = eeg.get('sample_index')[0] if eeg.count else 0
        if table == 'band_power':
            wave = np.stack([eeg.get(f'ch{i}_uv') for i in range(1, 9)], axis=1)
            problems = window_problems(eeg.get('sample_index'), eeg.get('timestamp_s'), eeg.get('packet_counter'), self.rate)
            return band_table(wave, eeg.get('@elapsed'), problems, self.electrodes, self.rate)
        rows, times = [], []
        at = lambda index: np.nan if index is None else (index - first) / self.rate
        if table == 'events':
            for r in self.rows(self.folder, table):
                rows.append(r)
                times.append(at((r.get('alignment') or {}).get('sample_index')))
        elif table == 'frames':
            # Browser clock to EEG time, from the events that recorded both.
            offsets, columns = [], {}
            for e in self.rows(self.folder, 'events'):
                index = (e.get('alignment') or {}).get('sample_index')
                if index is not None and e.get('t_browser_ms'):
                    offsets.append(at(index) - e['t_browser_ms'] / 1000)
                if e.get('segment_id') and e.get('frame_columns'):
                    columns[e['segment_id']] = e['frame_columns']
            offset = float(np.median(offsets)) if offsets else np.nan
            for batch in self.rows(self.folder, table):
                shared = {k: v for k, v in batch.items() if k != 'frames'}
                names = columns.get(batch.get('segment_id') or batch.get('trial_id')) or []
                for f in batch.get('frames') or []:
                    if not isinstance(f, list) or len(f) < 2:
                        continue
                    row = {names[i] if i < len(names) else ('frame', 't_browser_ms')[i] if i < 2 else f'state_{i - 1}': v for i, v in enumerate(f)}
                    rows.append({**shared, **row})
                    times.append(f[1] / 1000 + offset)
        else:
            frequencies = (self.meta.get('settings', {}).get('ssvep') or {}).get('frequencies_hz') or []
            for r in self.rows(self.folder, 'metrics' if table == 'channel_metrics' else table):
                r = dict(r)
                window = r.pop('window', None) or [None, None]
                r = dict(window_start=window[0], window_end=window[1], **r)
                channels = r.pop('channels', None) or []
                if table == 'channel_metrics':
                    for c, m in enumerate(channels):
                        rows.append(dict(window_start=window[0], window_end=window[1], channel=c + 1, discontinuous=r.get('discontinuous'), **m))
                        times.append(at(window[1]))
                    continue
                for i, v in enumerate(r.pop('correlations', None) or []):
                    r[f'correlation_{frequencies[i]:g}_hz' if i < len(frequencies) else f'correlation_{i + 1}'] = v
                rows.append(r)
                times.append(at(window[1]))
        return Table.from_rows(rows, elapsed=lambda _: np.array(times, dtype=float))


# ---------------------------------------------------------------- the engine

class Frame:
    """The chosen table across the chosen runs, with run details and calculated fields."""
    def __init__(self, engine, request):
        self.parts = engine.parts(request)
        self.count = sum(t.count for _, t in self.parts)
        if self.count > MAX_ROWS:
            raise ValueError(f'These runs hold {self.count:,} rows in this table; the limit is {MAX_ROWS:,}. Remove a run or choose a smaller table.')
        self.fields = engine.union_fields(self.parts)
        self.kinds = {f['name']: f['type'] for f in self.fields}
        self.labels = {}
        for f in self.fields:
            self.labels.setdefault(f['label'].lower(), f['name'])
        self.calcs = {}
        for c in request.calculations:
            key = c.name.strip()
            if key.lower() in {n.lower() for n in (*self.kinds, *self.labels, *self.calcs)}:
                raise ValueError(f'A field named "{key}" already exists')
            self.calcs[key] = c.formula
        self.cache, self.trees = {}, {}

    def resolve(self, name):
        if name in self.kinds or name in self.calcs:
            return name
        found = self.labels.get(name.lower()) or next((n for n in (*self.kinds, *self.calcs) if n.lower() == name.lower()), None)
        if found is None:
            raise ValueError(f'"{name}" is not a field in this table')
        return found

    def tree(self, name):
        if name not in self.trees:
            self.trees[name] = formula.parse(self.calcs[name])
        return self.trees[name]

    def check(self, name, above=()):
        """Reject circular calculations before evaluating anything."""
        if name in above:
            raise ValueError(f'"{name}" refers to itself')
        if name in self.calcs:
            for n in formula.walk(self.tree(name)):
                if n[0] == 'field':
                    self.check(self.resolve(n[1]), (*above, name))

    def aggregates(self, name):
        """True when a calculation works on grouped rows, directly or through another one."""
        return name in self.calcs and any(n[0] == 'agg' or n[0] == 'field' and self.aggregates(self.resolve(n[1]))
                                          for n in formula.walk(self.tree(name)))

    def get(self, name):
        name = self.resolve(name)
        if name not in self.cache:
            if name in self.calcs:
                self.check(name)
                if self.aggregates(name):
                    raise ValueError(f'"{name}" is an aggregate calculation; use it as a measure')
                kind, data = formula.evaluate(self.tree(name), self.count, self.pair)
                self.kinds.setdefault('=' + name, kind)
                self.cache[name] = Text.encode(data) if kind == 'text' else data
            else:
                self.cache[name] = concat([self.part(run, table, name) for run, table in self.parts])
        return self.cache[name]

    def part(self, run, table, name):
        if name == '@rows':
            return np.ones(table.count)
        if name == '@elapsed':
            return table.get(name) if table.elapsed else np.full(table.count, np.nan)
        if name.startswith('@'):
            return Text.constant(run[name], table.count)
        if any(f['name'] == name for f in table.fields):
            return table.get(name)
        return Text.constant(None, table.count) if self.kinds[name] == 'text' else np.full(table.count, np.nan)

    def kind(self, name):
        name = self.resolve(name)
        if name in self.calcs:
            self.get(name)
            return self.kinds['=' + name]
        return self.kinds[name]

    def pair(self, name):
        data = self.get(name)
        return ('text', data.objects()) if isinstance(data, Text) else (self.kind(name), data)


def aggregate(kind, data, groups, count):
    """One value per group; nulls are ignored, and a group with no values is null."""
    if isinstance(data, Text):
        present, codes = data.codes >= 0, data.codes
        if kind not in ('count', 'countd', 'min', 'max'):
            raise ValueError('Text fields can be counted; choose Count or Count distinct')
    else:
        present, codes = np.isfinite(data), data
    g, v = groups[present], codes[present]
    size = np.bincount(g, minlength=count).astype(float)
    if kind == 'count':
        return size
    if kind == 'countd':
        if not len(v):
            return np.zeros(count)
        _, inverse = np.unique(v, return_inverse=True)
        pairs = np.unique(g.astype(np.int64) * (int(inverse.max()) + 1) + inverse)
        return np.bincount(pairs // (int(inverse.max()) + 1), minlength=count).astype(float)
    with np.errstate(all='ignore'):
        if kind == 'sum':
            return np.where(size > 0, np.bincount(g, v, minlength=count), np.nan)
        average = np.bincount(g, v, minlength=count) / size
        if kind == 'avg':
            return average
        if kind in ('stdev', 'var'):
            variance = np.bincount(g, (v - average[g]) ** 2, minlength=count) / (size - 1)
            variance[size < 2] = np.nan
            return np.sqrt(variance) if kind == 'stdev' else variance
    out = np.full(count, np.nan)
    order = np.lexsort((v, g))
    v = v[order]
    filled = np.flatnonzero(size)
    first = (np.cumsum(size) - size).astype(np.int64)[filled]
    last = first + size[filled].astype(np.int64) - 1
    if kind in ('min', 'max'):
        out[filled] = v[first if kind == 'min' else last]
        if isinstance(data, Text):
            return Text(np.where(np.isfinite(out), out, -1).astype(np.int32), data.values)
        return out
    if kind not in PERCENTILES:
        raise ValueError(f'Unknown aggregation {kind}')
    position = first + (last - first) * PERCENTILES[kind]
    low = np.floor(position).astype(np.int64)
    high = np.minimum(low + 1, last)
    out[filled] = v[low] + (v[high] - v[low]) * (position - low)
    return out


def nice(step):
    if not step > 0 or not math.isfinite(step):
        return 1.0
    power = 10.0 ** math.floor(math.log10(step))
    return next(m * power for m in (1, 2, 2.5, 5, 10) if m * power >= step * (1 - 1e-9))


def natural(data):
    """Sortable form of one group column, nulls last."""
    if isinstance(data, Text):
        return np.where(data.codes < 0, len(data.values), data.codes)
    return np.where(np.isfinite(data), data, np.inf)


def output(data):
    if isinstance(data, Text):
        return data.objects().tolist()
    return [None if not math.isfinite(v) else v for v in np.asarray(data, dtype=float).tolist()]


class Engine:
    def __init__(self, viewer):
        self.viewer = viewer
        self.lock = threading.RLock()
        self.cache = OrderedDict()

    # ---- loading
    def open(self, ref, gate):
        if ref.kind == 'raw':
            return RawRun(self.viewer.raw_path(ref.id), gate)
        if ref.kind == 'research':
            return ResearchRun(self.viewer.research_folder(ref.id))
        return ExperimentRun(self.viewer.experiment_folder(ref.id), self.viewer.experiment_rows)

    def table(self, run, name):
        key = run.cache_key(name)
        if key not in self.cache:
            self.cache[key] = run.load(name, lambda other: self.table(run, other))
        self.cache.move_to_end(key)
        return self.cache[key]

    def trim(self):
        while len(self.cache) > 1 and sum(t.nbytes for t in self.cache.values()) > CACHE_BYTES:
            self.cache.popitem(last=False)

    def details(self, refs):
        """Requested runs with their display details, in the caller's order."""
        listed = {(r['kind'], r['id']): r for r in self.viewer.runs()}
        out, used = [], set()
        for ref in refs:
            row = listed.get((ref.kind, ref.id))
            if row is None:
                raise KeyError('Recording is no longer available')
            name, k = row['label'], 2
            while name in used:  # equal labels must stay separate runs
                name, k = f"{row['label']} ({k})", k + 1
            used.add(name)
            started = str(row.get('started_at') or '')
            out.append((ref, {'@run': name, '@kind': dict(raw='Raw EEG', research='Research', experiment='Experiment')[ref.kind],
                              '@participant': row.get('participant_id'), '@condition': row.get('condition'),
                              '@source': ', '.join(row.get('sources') or []), '@games': ', '.join(row.get('games') or []),
                              '@date': started[:10], 'key': f'{ref.kind}:{ref.id}'}))
        return out

    def run_table(self, ref, gate):
        s = self.viewer.analysis(ref.kind, ref.id, 0, 1, gate)['summary']
        info = dict(duration_s=dict(unit='s', description='Recorded duration'), samples=dict(description='EEG samples'),
                    windows=dict(description='Analyzed signal windows'), accepted_pct=dict(unit='%', description='Accepted windows'),
                    mean_alpha=dict(unit='ratio', description='Mean relative alpha of accepted windows'),
                    mean_score=dict(unit='0–1', description='Mean usable frame score'),
                    score_above_pct=dict(unit='%', description='Usable frames above the 0.5 baseline'),
                    rounds=dict(description='Rounds or plants'), events=dict(description='Recorded events'), losses=dict(description='Recorded losses'))
        return Table.from_rows([{k: s.get(k) for k in info}], {k: dict(v, type='num') for k, v in info.items()})

    def parts(self, request):
        out = []
        for ref, detail in self.details(request.runs):
            if request.table == 'runs':
                out.append((detail, self.run_table(ref, request.gate)))
                continue
            run = self.open(ref, request.gate)
            if request.table in run.names:
                out.append((detail, self.table(run, request.table)))
        if not out:
            raise ValueError('None of the selected runs has this table' if request.runs else 'Select a run first')
        return out

    def union_fields(self, parts):
        merged = OrderedDict()
        for _, t in parts:
            for f in t.fields:
                have = merged.get(f['name'])
                if have is None:
                    merged[f['name']] = dict(f)
                elif have['type'] != f['type']:
                    # An all-empty column says nothing about its type; otherwise fall back to text.
                    blank = lambda table, name: any(x['name'] == name for x in table.fields) and table.count == 0
                    have['type'] = f['type'] if all(blank(p, f['name']) for _, p in parts if p is not t) else \
                        'text' if 'text' in (have['type'], f['type']) else 'num'
        special = [dict(name=n, label=l, unit='', description=d, type='text', role='dimension', group='Run') for n, l, d in RUN_FIELDS]
        if any(t.elapsed for _, t in parts):
            special.append(dict(name='@elapsed', label='Elapsed time', unit='s', description='Seconds from the start of the recording. '
                                'Research EEG uses approximate batch receipt; events use software estimates.', type='num', role='dimension', group='Run'))
        special.append(dict(name='@rows', label='Number of rows', unit='rows', description='Counts stored rows', type='num', role='measure', group='Run'))
        for f in merged.values():
            name = f['name']
            identifies = name in ID_FIELDS or name.endswith('_id') or name.split('.')[-1] in ID_FIELDS
            special.append(dict(f, label=label(name), role='dimension' if f['type'] != 'num' or identifies else 'measure', group='Recorded'))
        return special

    # ---- requests
    def fields(self, request):
        with self.lock:
            tables = OrderedDict()
            for ref, detail in self.details(request.runs):
                run = self.open(ref, request.gate)
                for name in run.names:
                    tables.setdefault(name, []).append((detail, self.table(run, name) if name not in ('band_power', 'eeg_flags')
                                                        else self.described_only(run, name)))
            out = [dict(name='runs', label=TABLE_LABELS['runs'], rows=len(request.runs), runs=len(request.runs),
                        fields=self.union_fields([(None, self.run_shape())]))] if request.runs else []
            for name, parts in tables.items():
                out.append(dict(name=name, label=TABLE_LABELS.get(name, label(name)), rows=sum(t.count for _, t in parts),
                                runs=sum(t.count > 0 for _, t in parts), fields=self.union_fields(parts)))
            self.trim()
            order = list(TABLE_LABELS)
            return dict(tables=sorted((t for t in out if t['rows']), key=lambda t: order.index(t['name']) if t['name'] in order else 99))

    @staticmethod
    def run_shape():
        names = ('duration_s', 'samples', 'windows', 'accepted_pct', 'mean_alpha', 'mean_score', 'score_above_pct', 'rounds', 'events', 'losses')
        return Table(1, [dict(name=n, unit='s' if n == 'duration_s' else '%' if n.endswith('_pct') else '', description='Full-run summary', type='num')
                         for n in names], None)

    def described_only(self, run, name):
        """List computed tables without computing them."""
        eeg = self.table(run, 'eeg')
        if name == 'eeg_flags':
            return Table(eeg.count, [dict(name=n, **i) for n, i in described(name).items()] + channel_fields(), None, True)
        rate = getattr(run, 'rate', RATE)
        return Table(eeg.count // int(rate * 2) * 8, [dict(name=n, unit=i.get('unit', ''), description=i['description'], type=i['type'])
                                                     for n, i in BAND_FIELDS.items()], None, True)

    def keep(self, frame, filters):
        """Row filters first, then top-N, matching the order shown in the filter list."""
        mask = np.ones(frame.count, dtype=bool)
        for f in filters:
            if f.agg or f.type == 'top':
                continue
            data = frame.get(f.field)
            null = data.codes < 0 if isinstance(data, Text) else ~np.isfinite(data)
            if f.type == 'null':
                hit = null
            elif f.type == 'values':
                if isinstance(data, Text):
                    wanted = {None if v is None else v if isinstance(v, str) else f'{v:g}' for v in f.values}
                    hit = np.array([*(v in wanted for v in data.values), None in wanted], dtype=bool)[data.codes]
                else:
                    numbers = [float(v) for v in f.values if v is not None and not isinstance(v, str)]
                    hit = np.isin(data, numbers) | (null if None in f.values else False)
            elif f.type == 'text':
                if not f.text:
                    continue
                if not isinstance(data, Text):
                    raise ValueError('Text matching needs a text field')
                needle = f.text.lower()
                test = dict(contains=lambda v: needle in v, starts=lambda v: v.startswith(needle),
                            ends=lambda v: v.endswith(needle), equals=lambda v: v == needle)[f.match]
                hit = np.array([*(test(v.lower()) for v in data.values), False], dtype=bool)[data.codes]
            else:
                if isinstance(data, Text):
                    raise ValueError('A range filter needs a numeric field')
                hit = ~null
                if f.min is not None:
                    hit &= np.where(null, False, data >= f.min)
                if f.max is not None:
                    hit &= np.where(null, False, data < f.max if f.below_max else data <= f.max)
                if f.keep_null:
                    hit |= null
            mask &= ~hit if f.exclude else hit
        for f in filters:
            if f.type != 'top':
                continue
            data = frame.get(f.field)
            keys = natural(data)
            _, codes = np.unique(keys[mask], return_inverse=True)
            if not len(codes):
                continue
            size = int(codes.max()) + 1
            score = self.measure(frame, Measure(field=f.by, agg=f.by_agg), np.flatnonzero(mask), codes, size)
            if isinstance(score, Text):
                raise ValueError('Rank by a numeric measure')
            score = np.where(np.isfinite(score), score, np.inf if f.bottom else -np.inf)
            chosen = np.zeros(size, dtype=bool)
            chosen[np.argsort(score if f.bottom else -score, kind='stable')[:f.n]] = True
            rows = np.flatnonzero(mask)
            mask[rows[~chosen[codes] if not f.exclude else chosen[codes]]] = False
        return np.flatnonzero(mask)

    def measure(self, frame, m, rows, groups, count):
        name = frame.resolve(m.field)
        frame.check(name)
        if not frame.aggregates(name):
            if m.agg == 'calc':
                raise ValueError(f'Choose how to aggregate "{m.field}"')
            data = frame.get(name)
            return aggregate(m.agg, data.take(rows) if isinstance(data, Text) else data[rows], groups, count)

        def inner(kind, node):
            typ, values = formula.evaluate(node, frame.count, frame.pair)
            data = Text.encode(values).take(rows) if typ == 'text' else values[rows]
            result = aggregate(kind, data, groups, count)
            return ('text', result.objects()) if isinstance(result, Text) else ('num', result)

        def grouped(field):
            field = frame.resolve(field)
            if frame.aggregates(field):
                return formula.evaluate(frame.tree(field), count, grouped, inner)
            raise ValueError(f'Wrap [{field}] in an aggregate such as AVG([{field}])')
        kind, values = formula.evaluate(frame.tree(name), count, grouped, inner)
        return Text.encode(values) if kind == 'text' else values

    def query(self, request):
        with self.lock:
            frame = Frame(self, request)
            rows = self.keep(frame, request.filters)
            keys, bins, kinds = [], [], []
            for d in request.dimensions:
                data = frame.get(d.field)
                kinds.append(frame.kind(d.field))
                width = None
                if isinstance(data, Text):
                    data = data.take(rows)
                else:
                    data = data[rows]
                    if d.bin:
                        real = data[np.isfinite(data)]
                        if isinstance(d.bin, float):
                            if not d.bin > 0:
                                raise ValueError('Bin size must be greater than zero')
                            width = d.bin
                        elif len(real) and (d.bin == 'histogram' or len(np.unique(real)) > 400):
                            spread = float(real.max() - real.min())
                            width = nice(spread / (30 if d.bin == 'histogram' else 300))
                        if width:
                            data = np.round(np.floor(data / width + 1e-9) * width, 10)
                keys.append(data)
                bins.append(width)
            sampled = False
            if request.aggregate:
                groups, firsts = self.group(keys, len(rows))
                count = len(firsts) if request.dimensions else 1
                columns = [k.take(firsts) if isinstance(k, Text) else k[firsts] for k in keys]
                values = [self.measure(frame, m, rows, groups, count) for m in request.measures]
                keep = np.ones(count, dtype=bool)
                for f in request.filters:
                    if not f.agg:
                        continue
                    v = self.measure(frame, Measure(field=f.field, agg=f.agg), rows, groups, count)
                    if isinstance(v, Text):
                        raise ValueError('Filter an aggregate by a numeric value')
                    null = ~np.isfinite(v)
                    hit = ~null & (True if f.min is None else np.where(null, False, v >= f.min)) \
                        & (True if f.max is None else np.where(null, False, v <= f.max)) | (null if f.keep_null else False)
                    keep &= ~hit if f.exclude else hit
                if len(rows) == 0:
                    keep[:] = False
                order = np.flatnonzero(keep)
                if keys:
                    order = order[np.lexsort([natural(c)[order] for c in reversed(columns)])]
            else:
                if any(f.agg for f in request.filters):
                    raise ValueError('Turn on Aggregate measures to use a filter on an aggregated value')
                columns = keys
                values = []
                for m in request.measures:
                    data = frame.get(m.field)
                    values.append(data.take(rows) if isinstance(data, Text) else data[rows])
                order = np.arange(len(rows))
                if len(order) > MAX_GROUPS // 4:
                    order, sampled = np.linspace(0, len(rows) - 1, MAX_GROUPS // 4).astype(int), True
            total = len(order) if not sampled else len(rows)
            order = order[:MAX_GROUPS]
            pick = lambda c: output(c.take(order) if isinstance(c, Text) else c[order])
            self.trim()
            return dict(dimensions=[dict(values=pick(c), bin=b, type=k) for c, b, k in zip(columns, bins, kinds)],
                        measures=[pick(v) for v in values], marks=len(order), total_marks=total, sampled=sampled,
                        source_rows=frame.count, matched_rows=len(rows), runs=[r['@run'] for r, _ in frame.parts],
                        run_order=[r['@run'] for _, r in self.details(request.runs)])

    @staticmethod
    def group(keys, n):
        """Dense group number per row, plus one representative row per group."""
        groups = np.zeros(n, dtype=np.int64)
        if not n:
            return groups, np.zeros(0, dtype=np.int64)
        for key in keys:
            _, codes = np.unique(natural(key), return_inverse=True)
            # Renumbering after each key keeps the combined code far from overflow.
            _, groups = np.unique(groups * (int(codes.max()) + 1) + codes, return_inverse=True)
        _, firsts = np.unique(groups, return_index=True)
        return groups, firsts

    def rows(self, request):
        with self.lock:
            frame = Frame(self, request)
            rows = self.keep(frame, [f for f in request.filters if not f.agg])
            if request.sort:
                keys = natural(frame.get(request.sort))[rows].astype(float)
                blank = ~np.isfinite(keys) if not isinstance(frame.get(request.sort), Text) else frame.get(request.sort).codes[rows] < 0
                keys = np.where(blank, np.inf, -keys if request.descending else keys)
                rows = rows[np.argsort(keys, kind='stable')]
            page = rows[request.offset:request.offset + request.limit]
            fields = [f for f in frame.fields if f['name'] != '@rows'] + [
                dict(name=n, label=n, unit='', description=frame.calcs[n], type=None, group='Calculated')
                for n in frame.calcs if not frame.aggregates(n)]
            columns = []
            for f in fields:
                data = frame.get(f['name'])
                f['type'] = frame.kind(f['name'])
                columns.append(output(data.take(page) if isinstance(data, Text) else data[page]))
            self.trim()
            return dict(fields=fields, columns=columns, total=len(rows), offset=request.offset)

    def values(self, request):
        with self.lock:
            frame = Frame(self, request)
            data = frame.get(request.field)
            rows = self.keep(frame, request.filters)
            data = data.take(rows) if isinstance(data, Text) else data[rows]
            keys = natural(data)
            unique, firsts, counts = np.unique(keys, return_index=True, return_counts=True)
            names = output(data.take(firsts) if isinstance(data, Text) else data[firsts])
            needle = request.search.lower()
            matched = [(v, int(c)) for v, c in zip(names, counts) if not needle or needle in ('null' if v is None else
                       v if isinstance(v, str) else f'{v:g}').lower()]
            out = dict(type=frame.kind(request.field), distinct=len(unique), values=[dict(value=v, count=c) for v, c in matched[:500]],
                       matched=len(matched), nulls=int(sum(c for v, c in zip(names, counts) if v is None)), rows=len(rows))
            if not isinstance(data, Text):
                real = data[np.isfinite(data)]
                if len(real):
                    counts, edges = np.histogram(real, bins=24)
                    out.update(min=float(real.min()), max=float(real.max()), mean=float(real.mean()), median=float(np.median(real)),
                               histogram=counts.tolist())
            self.trim()
            return out

    def check(self, request):
        """Validate calculated fields; reports each one's type, or what is wrong with it."""
        with self.lock:
            out = []
            for i, c in enumerate(request.calculations):
                try:
                    frame = Frame(self, request.model_copy(update=dict(calculations=request.calculations)))
                    frame.check(c.name.strip())
                    grouped = frame.aggregates(c.name.strip())
                    if grouped:
                        self.measure(frame, Measure(field=c.name, agg='calc'), np.arange(frame.count), np.zeros(frame.count, dtype=np.int64), 1)
                    out.append(dict(name=c.name, type='num' if grouped else frame.kind(c.name), aggregate=grouped, error=None))
                except (ValueError, RecursionError) as exc:
                    out.append(dict(name=c.name, type='num', aggregate=False,
                                    error='Formula is nested too deeply' if isinstance(exc, RecursionError) else str(exc)))
            return out
