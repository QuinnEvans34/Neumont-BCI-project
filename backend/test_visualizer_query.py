"""Worksheet engine: aggregation, filters, formulas and tables checked against plain arithmetic."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from pydantic import ValidationError

from backend import visualizer_formula as formula
from backend.experiments import ExperimentManager
from backend.main import CHANNELS, RATE
from backend.test_experiments import Feed, bilateral_config, wait
from backend.test_research import Rig, block
from backend.visualizer import Visualizer
from backend.visualizer_query import window_problems
from backend.visualizer_query import Engine, FieldsRequest, QueryRequest, RowsRequest, TableRequest, Text, ValuesRequest, aggregate


def calculate(text, **columns):
    n = len(next(iter(columns.values()))) if columns else 1
    def field(name):
        v = columns[name]
        return ('text', np.array(v, dtype=object)) if any(isinstance(x, str) for x in v) else ('num', np.array([np.nan if x is None else x for x in v], dtype=float))
    kind, out = formula.evaluate(formula.parse(text), n, field)
    return [None if v is None or v != v else v for v in out.tolist()]


class FormulaTests(unittest.TestCase):
    def test_precedence_nulls_and_logic(self):
        self.assertEqual(calculate('2 + 3 * 4 ^ 2 / 8 - -1'), [9])
        self.assertEqual(calculate('-2 ^ 2'), [-4])
        self.assertEqual(calculate('[a] / [b]', a=[1, 4, None], b=[0, 2, 1]), [None, 2, None])
        self.assertEqual(calculate('IF [a] > 1 AND NOT [a] = 3 THEN "mid" ELSEIF ISNULL([a]) THEN "none" ELSE "other" END', a=[1, 2, 3, None]),
                         ['other', 'mid', 'other', 'none'])
        self.assertEqual(calculate('IF [a] > 1 THEN "x" ELSE NULL END', a=[1, 2]), [None, 'x'])
        self.assertEqual(calculate('ZN([a]) + IFNULL([a], 5)', a=[None, 1]), [5, 2])

    def test_text_functions(self):
        self.assertEqual(calculate('CONTAINS([s], "UST")', s=['gust', 'bug', None]), [1, 0, None])
        self.assertEqual(calculate('UPPER(LEFT([s], 2)) + "-" + STR(3)', s=['gust']), ['GU-3'])

    def test_bad_formulas_explain_themselves(self):
        for text in ('', '1 +', 'alpha + 1', 'FOO(1)', '(1', 'IF 1 THEN 2', '__import__("os")', 'SUM(1, 2)', '1 2'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                formula.parse(text)
        self.assertRaises(ValueError, calculate, '[a] + 1', a=['x'])
        self.assertRaises(ValueError, formula.parse, '(' * 500 + '1' + ')' * 500)


class AggregateTests(unittest.TestCase):
    def test_every_aggregate_matches_numpy_and_skips_nulls(self):
        rng = np.random.default_rng(4)
        data, groups = rng.normal(size=600), rng.integers(0, 5, 600)
        data[::7] = np.nan
        want = dict(sum=np.sum, avg=np.mean, median=np.median, min=np.min, max=np.max, count=len, stdev=lambda v: np.std(v, ddof=1),
                    var=lambda v: np.var(v, ddof=1), p05=lambda v: np.percentile(v, 5), p25=lambda v: np.percentile(v, 25), p95=lambda v: np.percentile(v, 95))
        for name, fn in want.items():
            with self.subTest(name=name):
                np.testing.assert_allclose(aggregate(name, data, groups, 6)[:5], [fn(data[(groups == g) & np.isfinite(data)]) for g in range(5)])
        self.assertTrue(np.isnan(aggregate('sum', data, groups, 6)[5]))  # no rows is null, not zero
        self.assertEqual(aggregate('countd', np.array([1., 1, 2, np.nan]), np.array([0, 0, 0, 1]), 2).tolist(), [2, 0])

    def test_text_is_counted_but_never_averaged(self):
        text = Text.encode(['b', 'a', None, 'b'])
        self.assertEqual(aggregate('countd', text, np.zeros(4, dtype=int), 1).tolist(), [2])
        self.assertEqual(aggregate('min', text, np.zeros(4, dtype=int), 1).objects().tolist(), ['a'])
        self.assertRaises(ValueError, aggregate, 'avg', text, np.zeros(4, dtype=int), 1)


class EngineTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.rig = Rig(tmp.name)
        raw = self.rig.tmp / 'raw'
        raw.mkdir()
        self.data = {}
        for name, scale in (('a', 1), ('b', 3)):
            data = block(0, RATE * 8, freq=10).T.copy()
            data[:, CHANNELS] *= scale
            if name == 'a':
                data[RATE * 4:RATE * 6, CHANNELS] = 0
            np.savetxt(raw / f'BrainFlow-RAW-{name}.csv', data)
            self.data[name] = data
        self.viewer = Visualizer(self.rig.store, {'project': raw}, ExperimentManager(RATE, 8, root=self.rig.tmp / 'experiments'))
        self.engine = Engine(self.viewer)
        self.runs = [dict(kind='raw', id=r['id']) for r in self.viewer.runs()]

    def query(self, table, **kw):
        return self.engine.query(QueryRequest(runs=kw.pop('runs', self.runs), table=table, **kw))

    def test_group_by_run_and_channel_uses_every_sample(self):
        r = self.query('eeg_long', dimensions=[dict(field='@run'), dict(field='channel')], measures=[dict(field='voltage_uv', agg='max'), dict(field='@rows', agg='sum')])
        self.assertEqual(r['marks'], 16)
        expected = [self.data[n][:, CHANNELS[c]].max() for n in 'ab' for c in range(8)]
        np.testing.assert_allclose(r['measures'][0], expected)
        self.assertEqual(r['measures'][1], [RATE * 8] * 16)
        self.assertEqual(r['source_rows'], RATE * 8 * 16)

    def test_filters_combine_and_top_n_runs_last(self):
        base = dict(dimensions=[dict(field='channel')], measures=[dict(field='@rows', agg='sum')])
        r = self.query('eeg_long', filters=[dict(field='channel', type='values', values=[2, 5]), dict(field='@elapsed', type='range', min=1, max=2, below_max=True),
                                            dict(field='@run', type='text', match='ends', text='-A')], **base)
        self.assertEqual((r['dimensions'][0]['values'], r['measures'][0]), ([2, 5], [RATE, RATE]))
        r = self.query('eeg_long', filters=[dict(field='channel', type='values', values=[1], exclude=True)], **base)
        self.assertEqual(r['dimensions'][0]['values'], [2, 3, 4, 5, 6, 7, 8])
        r = self.query('eeg_long', filters=[dict(field='channel', type='values', values=[8], exclude=True), dict(field='channel', type='top', n=2, by='channel', by_agg='max')], **base)
        self.assertEqual(r['dimensions'][0]['values'], [6, 7])
        r = self.query('eeg_long', filters=[dict(field='voltage_uv', type='range', agg='max', min=1e9)], **base)
        self.assertEqual(r['marks'], 0)

    def test_raw_windows_match_the_run_summary_and_follow_the_gate(self):
        r = self.query('signal_windows', runs=self.runs[:1], measures=[dict(field='accepted', agg='avg'), dict(field='relative_alpha', agg='avg')])
        summary = self.viewer.analysis('raw', self.runs[0]['id'], 0, 2, 500)['summary']
        self.assertAlmostEqual(r['measures'][0][0] * 100, summary['accepted_pct'])
        self.assertAlmostEqual(r['measures'][1][0], summary['mean_alpha'])
        nulls = self.query('signal_windows', runs=self.runs[:1], filters=[dict(field='relative_alpha', type='null')], measures=[dict(field='@rows', agg='sum')])
        self.assertEqual(nulls['measures'][0], [1])

    def test_bins_cover_every_row(self):
        r = self.query('eeg', dimensions=[dict(field='@elapsed', bin='auto')], measures=[dict(field='@rows', agg='sum')])
        self.assertLess(r['marks'], 401)
        self.assertEqual(sum(r['measures'][0]), RATE * 16)
        r = self.query('eeg', dimensions=[dict(field='@elapsed', bin=2)], measures=[dict(field='@rows', agg='sum')])
        self.assertEqual(r['dimensions'][0]['values'], [0, 2, 4, 6])
        with self.assertRaises(ValueError):
            self.query('eeg', dimensions=[dict(field='@elapsed', bin=-1)])

    def test_calculations_by_row_by_mark_and_through_each_other(self):
        calcs = [dict(name='Half', formula='IF [channel] <= 4 THEN "front" ELSE "back" END'), dict(name='Double', formula='[Voltage (µV)] * 2'),
                 dict(name='Ratio', formula='SUM([Double]) / SUM([voltage_uv])'), dict(name='Percent', formula='[Ratio] * 100')]
        r = self.query('eeg_long', calculations=calcs, dimensions=[dict(field='Half')], measures=[dict(field='Percent', agg='calc')])
        self.assertEqual(r['dimensions'][0]['values'], ['back', 'front'])
        np.testing.assert_allclose(r['measures'][0], [200, 200])
        loop = [dict(name='A', formula='[B]'), dict(name='B', formula='[A]'), dict(name='C', formula='[missing]'), dict(name='D', formula='AVG([channel])')]
        checked = self.engine.check(TableRequest(runs=self.runs, table='eeg_long', calculations=loop))
        self.assertTrue(all(c['error'] for c in checked[:3]))
        self.assertEqual((checked[3]['error'], checked[3]['aggregate']), (None, True))
        with self.assertRaises(ValueError):
            self.query('eeg_long', calculations=[dict(name='channel', formula='1')], measures=[dict(field='@rows', agg='sum')])

    def test_values_and_rows_page_sort_and_search(self):
        v = self.engine.values(ValuesRequest(runs=self.runs, table='eeg_long', field='@run', search='b'))
        self.assertEqual(sum(x['count'] for x in self.engine.values(ValuesRequest(runs=self.runs, table='eeg_long', field='@run'))['values']), RATE * 8 * 16)
        self.assertGreaterEqual(v['matched'], 1)
        page = self.engine.rows(RowsRequest(runs=self.runs[:1], table='eeg', sort='sample_index', descending=True, offset=10, limit=5))
        at = [f['name'] for f in page['fields']].index('sample_index')
        self.assertEqual(page['columns'][at], [RATE * 8 - 11 - i for i in range(5)])
        self.assertEqual(page['total'], RATE * 8)

    def test_unaggregated_marks_are_an_even_sample_and_say_so(self):
        r = self.query('eeg_long', measures=[dict(field='voltage_uv')], aggregate=False)
        self.assertTrue(r['sampled'])
        self.assertEqual((r['marks'], r['total_marks']), (5000, RATE * 8 * 16))

    def test_research_and_experiment_tables_join_raw_runs_without_changing_them(self):
        with patch('time.time', return_value=1_700_000_000.0):
            self.rig.connect_live()
            rec = self.rig.start()
            self.rig.feed(4)
            self.assertRaises(PermissionError, self.engine.fields, FieldsRequest(runs=[dict(kind='research', id=rec.id)]))
            self.rig.s.research.items(rec.id, rec.token, [dict(seq=1, kind='event', event_id='M1', type='marker', reason='hello', t_browser_ms=1_700_000_002_500)])
        with patch('time.time', return_value=1_700_000_004.0):
            folder = self.rig.finish(rec)
        before = {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()}
        exp = self.viewer.experiments.start('bilateral', bilateral_config(), 'session', 'simulated_eeg', True)
        Feed().push(self.viewer.experiments, 5)
        self.viewer.experiments.stop(exp.id, exp.token)
        wait(exp)
        runs = [self.runs[1], dict(kind='research', id=rec.id), dict(kind='experiment', id=exp.id)]
        tables = {t['name']: t for t in self.engine.fields(FieldsRequest(runs=runs))['tables']}
        self.assertEqual(tables['eeg']['rows'], RATE * (8 + 4 + 5))
        self.assertEqual(tables['eeg_flags']['rows'], RATE * 4)
        for name, table in tables.items():
            with self.subTest(table=name):  # every listed column of every table can be read
                page = self.engine.rows(RowsRequest(runs=runs, table=name, limit=3))
                self.assertEqual(page['total'], table['rows'])
                self.assertEqual({f['name'] for f in table['fields']} - {'@rows'}, {f['name'] for f in page['fields']})
        r = self.query('band_power', runs=runs, dimensions=[dict(field='@kind')], measures=[dict(field='alpha', agg='avg'), dict(field='@elapsed', agg='max')])
        self.assertEqual(r['dimensions'][0]['values'], ['Experiment', 'Raw EEG', 'Research'])
        self.assertTrue(all(v is not None for v in r['measures'][0]))
        r = self.query('events', runs=runs, dimensions=[dict(field='@elapsed'), dict(field='reason')], filters=[dict(field='type', type='values', values=['marker'])])
        self.assertEqual((r['dimensions'][0]['values'], r['dimensions'][1]['values']), ([2.5], ['hello']))
        self.assertEqual(before, {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()})

    def test_band_windows_accept_usb_bursts_and_reject_real_loss(self):
        n = RATE * 6
        index = np.arange(n)
        bursts = np.floor(index / 100) * 100 / RATE  # samples delivered in clumps, none missing
        counters = (index % 256).astype(float)
        self.assertEqual(window_problems(index, bursts, counters, RATE), [None] * 3)
        lost = counters.copy()
        lost[RATE * 3:] = (index[RATE * 3:] + 40) % 256
        self.assertEqual([bool(p) for p in window_problems(index, bursts, lost, RATE)], [False, True, False])
        gap = index + np.where(index >= RATE * 5, 9, 0)
        self.assertEqual([bool(p) for p in window_problems(gap, bursts, None, RATE)], [False, False, True])

    def test_bad_requests_are_refused(self):
        self.assertRaises(ValueError, self.query, '../metadata', measures=[dict(field='@rows', agg='sum')])
        self.assertRaises(ValueError, self.query, 'eeg', measures=[dict(field='nope')])
        self.assertRaises(KeyError, self.query, 'eeg', runs=[dict(kind='raw', id='project:../../x.csv')], measures=[dict(field='@rows', agg='sum')])
        self.assertRaises(ValidationError, self.query, 'eeg', measures=[dict(field='ch1_uv', agg='exec')])


if __name__ == '__main__':
    unittest.main()
