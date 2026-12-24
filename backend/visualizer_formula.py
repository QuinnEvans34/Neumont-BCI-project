"""Calculated-field formulas for the worksheet builder.

A small parser and vectorised evaluator; formulas never reach Python's eval.
    [Relative alpha] * 100
    IF [accepted] THEN [relative_alpha] ELSE NULL END
    SUM([garden_above_s]) / COUNT([window_id])

Null rules: arithmetic with a null is null, comparisons with a null are null, and
IF treats a null condition as false.
"""
from __future__ import annotations

import re

import numpy as np

MAX_LENGTH = 2000
MAX_DEPTH = 60
AGGREGATES = {'SUM': 'sum', 'AVG': 'avg', 'MEDIAN': 'median', 'COUNT': 'count', 'COUNTD': 'countd',
              'STDEV': 'stdev', 'VAR': 'var'}  # MIN and MAX aggregate with one argument
_TOKEN = re.compile(r"""\s*(?:
    (?P<num>\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)
  | (?P<field>\[[^\]]+\])
  | (?P<str>"[^"]*"|'[^']*')
  | (?P<name>[A-Za-z_]+)
  | (?P<op><=|>=|<>|!=|==|[-+*/%^()=<>,])
)""", re.X)
_COMPARE = {'=', '==', '!=', '<>', '<', '>', '<=', '>='}


def _tokens(text):
    out, pos = [], 0
    text = text.rstrip()
    while pos < len(text):
        m = _TOKEN.match(text, pos)
        if not m:
            raise ValueError(f'Unexpected character "{text[pos:].strip()[0]}" in formula')
        value = m.group(m.lastgroup)
        kind = m.lastgroup
        if kind == 'name':
            value = value.upper()
        elif kind in ('field', 'str'):
            value = value[1:-1]
        out.append((kind, value))
        pos = m.end()
    return out + [('end', '')]


class _Parser:
    def __init__(self, text):
        if len(text) > MAX_LENGTH:
            raise ValueError(f'Formulas can be up to {MAX_LENGTH} characters')
        self.tokens, self.i, self.depth = _tokens(text), 0, 0

    def take(self, *values, kind=None):
        k, v = self.tokens[self.i]
        if v in values and k in (('op', 'name') if kind is None else (kind,)):
            self.i += 1
            return v
        return None

    def need(self, value):
        if not self.take(value):
            found = self.tokens[self.i][1] or 'the end'
            raise ValueError(f'Expected {value} but found {found}')

    def parse(self):
        node = self.either()
        if self.tokens[self.i][0] != 'end':
            raise ValueError(f'Unexpected "{self.tokens[self.i][1]}" in formula')
        return node

    def chain(self, below, ops):
        node = below()
        while op := self.take(*ops):
            node = ('op', op, node, below())
        return node

    def either(self):
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise ValueError('Formula is nested too deeply')
        node = self.chain(self.both, ('OR',))
        self.depth -= 1
        return node

    def both(self):
        return self.chain(self.negate, ('AND',))

    def negate(self):
        flips = 0
        while self.take('NOT'):
            flips += 1
        node = self.compare()
        return ('not', node) if flips % 2 else node

    def compare(self):
        node = self.add()
        if op := self.take(*_COMPARE):
            node = ('op', op, node, self.add())
        return node

    def add(self):
        return self.chain(self.multiply, ('+', '-'))

    def multiply(self):
        return self.chain(self.sign, ('*', '/', '%'))

    def sign(self):
        flips = 0
        while op := self.take('-', '+'):
            flips += op == '-'
        node = self.power()
        return ('neg', node) if flips % 2 else node

    def power(self):
        node = self.atom()
        if self.take('^'):
            negative = self.take('-')
            exponent = self.atom()
            node = ('op', '^', node, ('neg', exponent) if negative else exponent)
        return node

    def atom(self):
        kind, v = self.tokens[self.i]
        self.i += 1
        if kind == 'num':
            return ('num', float(v))
        if kind == 'str':
            return ('text', v)
        if kind == 'field':
            return ('field', v)
        if v == '(' and kind == 'op':
            node = self.either()
            self.need(')')
            return node
        if kind == 'name':
            if v in ('TRUE', 'FALSE'):
                return ('bool', v == 'TRUE')
            if v == 'NULL':
                return ('num', float('nan'))
            if v == 'IF':
                branches = []
                while True:
                    test = self.either()
                    self.need('THEN')
                    branches.append((test, self.either()))
                    if not self.take('ELSEIF'):
                        break
                other = self.either() if self.take('ELSE') else ('num', float('nan'))
                self.need('END')
                return ('if', branches, other)
            if not self.take('('):
                raise ValueError(f'Put field names in square brackets, for example [{v.lower()}]')
            args = []
            if not self.take(')'):
                args.append(self.either())
                while self.take(','):
                    args.append(self.either())
                self.need(')')
            if v in AGGREGATES or v in ('MIN', 'MAX') and len(args) == 1:
                if len(args) != 1:
                    raise ValueError(f'{v} takes one argument')
                return ('agg', AGGREGATES.get(v, v.lower()), args[0])
            if v not in FUNCTIONS:
                raise ValueError(f'Unknown function {v}')
            low, high, _ = FUNCTIONS[v]
            if not low <= len(args) <= high:
                raise ValueError(f'{v} takes {low if low == high else f"{low} to {high}"} argument{"s" if high > 1 else ""}')
            return ('call', v, args)
        raise ValueError('Formula is incomplete' if kind == 'end' else f'Unexpected "{v}" in formula')


def parse(text):
    if not text.strip():
        raise ValueError('Write a formula first')
    return _Parser(text).parse()


def walk(node):
    """Yield every node, so callers can find field references and aggregates."""
    if isinstance(node, tuple):
        if node and isinstance(node[0], str):
            yield node
        for part in node:
            yield from walk(part)
    elif isinstance(node, list):
        for part in node:
            yield from walk(part)


# ---------------------------------------------------------------- evaluation
# Values are (kind, array): num and bool use float64 with NaN for null, text uses object with None.

def _is_null(v):
    return np.array([x is None for x in v[1]], dtype=bool) if v[0] == 'text' else np.isnan(v[1])


def _number(v, what):
    if v[0] == 'text':
        raise ValueError(f'{what} needs numbers, not text')
    return v[1]


def _text(v):
    if v[0] == 'text':
        return v[1]
    def show(x):
        if x != x:
            return None
        if v[0] == 'bool':
            return 'True' if x else 'False'
        return str(int(x)) if x == int(x) and abs(x) < 1e15 else repr(float(x))
    return _objects(show(x) for x in np.where(np.isinf(v[1]), np.nan, v[1]))


def _objects(items):
    items = list(items)
    out = np.empty(len(items), dtype=object)
    out[:] = items
    return out


def _numeric(fn):
    return lambda *args: ('num', fn(*[_number(a, 'This function') for a in args]))


def _on_text(fn, kind='text'):
    def run(first, *rest):
        source = _text(first)
        others = [_text(r) if r[0] == 'text' else r[1] for r in rest]
        blank = None if kind == 'text' else np.nan
        items = [blank if s is None or any(o is None or o != o for o in row) else fn(s, *row)
                 for s, *row in zip(source, *others)]
        return kind, _objects(items) if kind == 'text' else np.array(items, dtype=float)
    return run


def _round(x, digits=None):
    scale = 10.0 ** (np.clip(digits, -12, 12) if digits is not None else 0)
    return np.round(x * scale) / scale


def _coalesce(first, second):
    if first[0] == 'text' or second[0] == 'text':
        a, b = _text(first), _text(second)
        return 'text', _objects(y if x is None else x for x, y in zip(a, b))
    return first[0], np.where(np.isnan(first[1]), second[1], first[1])


def _parse_number(v):
    if v[0] != 'text':
        return 'num', v[1]
    def one(x):
        try:
            return float(x)
        except (TypeError, ValueError):
            return np.nan
    return 'num', np.array([one(x) for x in v[1]], dtype=float)


FUNCTIONS = {
    'ABS': (1, 1, _numeric(np.abs)), 'SQRT': (1, 1, _numeric(np.sqrt)), 'EXP': (1, 1, _numeric(np.exp)),
    'LN': (1, 1, _numeric(np.log)), 'LOG': (1, 1, _numeric(np.log10)), 'SIGN': (1, 1, _numeric(np.sign)),
    'FLOOR': (1, 1, _numeric(np.floor)), 'CEILING': (1, 1, _numeric(np.ceil)), 'ROUND': (1, 2, _numeric(_round)),
    'POWER': (2, 2, _numeric(np.power)), 'MIN': (2, 2, _numeric(np.minimum)), 'MAX': (2, 2, _numeric(np.maximum)),
    'ISNULL': (1, 1, lambda v: ('bool', _is_null(v).astype(float))),
    'IFNULL': (2, 2, _coalesce), 'ZN': (1, 1, lambda v: ('num', np.nan_to_num(_number(v, 'ZN'), nan=0.0, posinf=np.inf, neginf=-np.inf))),
    'STR': (1, 1, lambda v: ('text', _text(v))), 'FLOAT': (1, 1, _parse_number),
    'INT': (1, 1, lambda v: ('num', np.trunc(_parse_number(v)[1]))),
    'LEN': (1, 1, _on_text(len, 'num')), 'UPPER': (1, 1, _on_text(str.upper)), 'LOWER': (1, 1, _on_text(str.lower)),
    'LEFT': (2, 2, _on_text(lambda s, n: s[:max(0, int(n))])), 'RIGHT': (2, 2, _on_text(lambda s, n: s[-int(n):] if n >= 1 else '')),
    'CONTAINS': (2, 2, _on_text(lambda s, t: float(str(t).lower() in s.lower()), 'bool')),
    'STARTSWITH': (2, 2, _on_text(lambda s, t: float(s.lower().startswith(str(t).lower())), 'bool')),
}


def _compare(op, a, b):
    if (a[0] == 'text') != (b[0] == 'text'):
        raise ValueError('Compare text with text, or numbers with numbers')
    null = _is_null(a) | _is_null(b)
    x, y = a[1], b[1]
    if a[0] == 'text':
        x = _objects('' if v is None else v for v in x)
        y = _objects('' if v is None else v for v in y)
    result = {'=': np.equal, '==': np.equal, '!=': np.not_equal, '<>': np.not_equal, '<': np.less,
              '>': np.greater, '<=': np.less_equal, '>=': np.greater_equal}[op](x, y)
    return 'bool', np.where(null, np.nan, result.astype(float))


def evaluate(node, length, field, aggregate=None):
    """Evaluate a parsed formula to (kind, array of `length`).

    field(name) returns a (kind, array). aggregate(function, node) is given when working
    on grouped rows and returns one value per group.
    """
    def run(n):
        op = n[0]
        if op == 'num':
            return 'num', np.full(length, n[1])
        if op == 'bool':
            return 'bool', np.full(length, float(n[1]))
        if op == 'text':
            return 'text', _objects([n[1]] * length)
        if op == 'field':
            return field(n[1])
        if op == 'agg':
            if aggregate is None:
                raise ValueError('An aggregate cannot be used inside another aggregate or a row-level formula')
            return aggregate(n[1], n[2])
        if op == 'neg':
            return 'num', -_number(run(n[1]), 'Negation')
        if op == 'not':
            return 'bool', 1 - _number(run(n[1]), 'NOT')
        if op == 'call':
            return FUNCTIONS[n[1]][2](*[run(a) for a in n[2]])
        if op == 'if':
            tests = [np.nan_to_num(_number(run(t), 'IF')) != 0 for t, _ in n[1]]
            values = [run(v) for _, v in n[1]] + [run(n[2])]
            # A bare NULL branch takes the type of the others.
            typed = [v[0] for v, source in zip(values, [v for _, v in n[1]] + [n[2]])
                     if not (source[0] == 'num' and source[1] != source[1])]
            kinds = set(typed)
            if 'text' in kinds:
                if len(kinds) > 1:
                    raise ValueError('Every IF branch must return the same kind of value')
                out = _objects([None] * length)
                values = [v if v[0] == 'text' else ('text', _objects([None] * length)) for v in values]
            else:
                out = np.full(length, np.nan)
            pending = np.ones(length, dtype=bool)
            for test, value in zip(tests + [np.ones(length, dtype=bool)], values):
                pick = pending & test
                out[pick] = value[1][pick]
                pending &= ~test
            return 'text' if 'text' in kinds else 'bool' if kinds == {'bool'} else 'num', out
        _, sign, left, right = n
        a, b = run(left), run(right)
        if sign in _COMPARE:
            return _compare(sign, a, b)
        if sign in ('AND', 'OR'):
            x, y = (np.nan_to_num(_number(v, sign)) != 0 for v in (a, b))
            return 'bool', (x & y if sign == 'AND' else x | y).astype(float)
        if sign == '+' and a[0] == b[0] == 'text':
            return 'text', _objects(None if x is None or y is None else x + y for x, y in zip(a[1], b[1]))
        x, y = _number(a, sign), _number(b, sign)
        return 'num', {'+': np.add, '-': np.subtract, '*': np.multiply, '/': np.divide,
                       '%': np.mod, '^': np.power}[sign](x, y)

    with np.errstate(all='ignore'):
        kind, values = run(node)
        if kind != 'text':
            values = np.where(np.isfinite(values), values, np.nan)
        return kind, values
