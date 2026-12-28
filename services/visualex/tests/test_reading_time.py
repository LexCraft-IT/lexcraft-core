"""Every expression that reads a citation takes a time that follows the text's length.

Nobody has to remember which words are slow to read: each expression is taken apart, the words its own repeats accept are
repeated more and more, and the time is measured. A new expression in these modules is tried with no change here. At a
search's length only a time that grows much faster than the text is told; the long documents have a test of their own.
"""
import ast
import importlib
import inspect
import pkgutil
import random
import re
import signal
import time
from pathlib import Path

import pytest

import visualex_api
import visualex_api.services.citex as citex
import visualex_api.tools as tools
from visualex_api.tools import citation_linker

P = re._parser
C = re._constants
REPEATS = (C.MAX_REPEAT, C.MIN_REPEAT)
#: The characters a text is grown to: a search's limit. One that doubles the time at every word shows it long before; what is
#: only a little slow here is measured on a long text below, through the function that reads one.
LONGEST = 500
#: Seconds. An expression that never takes this long on LONGEST characters keeps nobody waiting, and is not measured further.
#: A slow runner takes four times what a developer's machine does: one that doubles at every word goes past this on both.
MEASURABLE = 0.05
#: A text twice as long may take twice the time; the rest is room for a loaded machine. Quadratic is 4.
TWICE = 3.2


#: What no part of an expression may accept, so that the whole text is gone over: one is tried after another.
ENDS = ("~", "<", "\n~", "1", "&", ";", " ~", "\u00e9")
#: Seconds one text may take to grow, all its lengths together: past this it is slow, whatever it was measuring.
LIMIT = 2


class TooLong(BaseException):
    """The time is over: raised inside the expression that takes it."""


def _in_time(run):
    """What `run` gives, or infinity when it takes more than LIMIT."""
    def over(*_):
        raise TooLong
    before = signal.signal(signal.SIGALRM, over)
    signal.setitimer(signal.ITIMER_REAL, LIMIT)
    try:
        return run()
    except TooLong:
        return float("inf")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, before)


def _names():
    for package in (tools, citex):
        for module in pkgutil.iter_modules(package.__path__, package.__name__ + "."):
            yield module.name
    yield "visualex_api.services.decisions.citation"


def _expressions():
    """The compiled expressions of each module, and those written inside a call to `re`."""
    seen = {}
    everything = "\n".join(path.read_text(encoding="utf-8") for path in Path(visualex_api.__file__).parent.rglob("*.py"))
    for name in _names():
        module = importlib.import_module(name)
        short = name.removeprefix("visualex_api.")
        for attribute, value in vars(module).items():
            values = value if isinstance(value, (list, tuple)) else value.values() if isinstance(value, dict) else [value]
            for one in values:
                for part in one if isinstance(one, tuple) else (one,):
                    if isinstance(part, re.Pattern) and isinstance(part.pattern, str):
                        # One used from a given place alone is tried from there, not from every place of the text.
                        there = re.search(rf"\b{attribute}\.(?:match|fullmatch)\b", everything) and not re.search(
                            rf"\b{attribute}(?:\.(?!match\b|fullmatch\b|pattern\b)|[,)\]])", everything)
                        seen.setdefault((part.pattern, part.flags), (f"{short}.{attribute}", bool(there)))
        for node in ast.walk(ast.parse(inspect.getsource(module))):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name)
                    and node.func.value.id == "re" and node.args and isinstance(node.args[0], ast.Constant)
                    and isinstance(node.args[0].value, str)):
                flags = re.IGNORECASE if any(word in ast.unparse(node) for word in ("re.I)", "re.I,", "IGNORECASE")) else 0
                one = re.compile(node.args[0].value, flags)
                seen.setdefault((one.pattern, one.flags), (f"{short}:{node.lineno}", node.func.attr in ("match", "fullmatch")))
    return [pytest.param(re.compile(pattern, flags), there, id=where) for (pattern, flags), (where, there) in seen.items()]


def _one_of(items, pick):
    """A character of a set, as the parser wrote it."""
    if items and items[0][0] is C.NEGATE:
        refused = re.compile("[" + "".join(re.escape(chr(v)) if op is C.LITERAL else "" for op, v in items[1:]) + "]") if any(
            op is C.LITERAL for op, _ in items[1:]) else None
        return next((c for c in pick.sample("a1 ,<.x", 7) if not refused or not refused.match(c)), "a")
    op, value = pick.choice(items)
    if op is C.LITERAL:
        return chr(value)
    if op is C.RANGE:
        return chr(pick.randint(value[0], min(value[1], value[0] + 25)))
    return {C.CATEGORY_DIGIT: "1", C.CATEGORY_SPACE: " ", C.CATEGORY_WORD: pick.choice("a1")}.get(value, ",")


def _words(tree, pick):
    """Words the expression accepts, but for what it only looks at."""
    out = []
    for op, value in tree:
        if op is C.LITERAL:
            out.append(chr(value))
        elif op is C.NOT_LITERAL:
            out.append("a" if value != ord("a") else "b")
        elif op is C.ANY:
            out.append(pick.choice("a1 "))
        elif op is C.IN:
            out.append(_one_of(value, pick))
        elif op is C.BRANCH:
            out.append(_words(pick.choice(value[1]), pick))
        elif op is C.SUBPATTERN:
            out.append(_words(value[3], pick))
        elif op is C.ATOMIC_GROUP:
            out.append(_words(value, pick))
        elif op in REPEATS or op is C.POSSESSIVE_REPEAT:
            low, high, body = value
            out.append("".join(_words(body, pick) for _ in range(pick.randint(low, min(high, low + 1)))))
    return "".join(out)


def _repeats(tree, before=()):
    """Each long repeat: what stands before it, and its body."""
    for at, (op, value) in enumerate(tree):
        ahead = (*before, *list(tree)[:at])
        if op in REPEATS:
            if value[1] is C.MAXREPEAT or value[1] >= 10:
                yield ahead, value[2]
            yield from _repeats(value[2], ahead)
        elif op is C.SUBPATTERN:
            yield from _repeats(value[3], ahead)
        elif op is C.ATOMIC_GROUP:
            yield from _repeats(value, ahead)
        elif op is C.POSSESSIVE_REPEAT:
            yield from _repeats(value[2], ahead)
        elif op is C.BRANCH:
            for branch in value[1]:
                yield from _repeats(branch, ahead)
        elif op in (C.ASSERT, C.ASSERT_NOT):
            yield from _repeats(value[1], ahead)


def _took(read, text):
    best = 9.0
    for _ in range(3):
        start = time.process_time()
        read(text)
        best = min(best, time.process_time() - start)
        if best < MEASURABLE or best > 5 * MEASURABLE:
            break
    return best


def growth(read, start, unit, end, longest=LONGEST):
    """How many times longer a text twice as long takes, or None when the longest is read too fast to tell. The text grows
    a little at a time, so one that doubles the time at every word is met while it is still short."""
    count, base = 1, None
    while len(unit) * count <= longest * (2 if base else 1):
        spent = _took(read, start + unit * count + end)
        if base is None and spent >= MEASURABLE:
            base = (count, spent)
        elif base and (count >= 2 * base[0] or spent > 2 * TWICE * base[1]):
            return spent / base[1] / max(1.0, count / base[0] / 2)
        count += max(1, count // 8)
        if base:
            count = min(count, max(2 * base[0], base[0] + 1))
    return None


def slow_words(expression, there=False, tries=60, longest=LONGEST):
    """The first words that make the expression's time more than follow the length."""
    pick = random.Random(expression.pattern)
    met = set()
    read = expression.match if there else expression.search
    for ahead, body in _repeats(P.parse(expression.pattern, expression.flags & ~re.DEBUG)):
        for turn in range(tries):
            start = _words(ahead, pick) if turn % 4 else ""
            unit = "".join(_words(body, pick) for _ in range(1 + turn % 3))
            end = ENDS[turn % len(ENDS)]
            if not unit or (start, unit, end) in met:
                continue
            met.add((start, unit, end))
            # The longest text first: nearly every expression reads it at once, and there is nothing more to ask.
            whole = _in_time(lambda: _took(read, start + unit * -(-longest // len(unit)) + end))
            if whole < MEASURABLE:
                continue
            times = whole if whole == float("inf") else _in_time(lambda: growth(read, start, unit, end, longest))
            # Measured again: a machine that stops for a moment is not the expression's fault.
            if times and times > TWICE and (_in_time(lambda: growth(read, start, unit, end, longest)) or 0) > TWICE:
                return start, unit, end, round(min(times, 999), 1)
    return None


def _units(module, tries=6):
    """Words the repeats of a module's own expressions accept."""
    for one in vars(module).values():
        if isinstance(one, re.Pattern):
            pick = random.Random(one.pattern)
            for ahead, body in _repeats(P.parse(one.pattern, one.flags & ~re.DEBUG)):
                for _ in range(tries):
                    yield _words(ahead, pick), "".join(_words(body, pick) for _ in range(pick.randint(1, 3)))


LINKED = sorted({(start, unit) for start, unit in _units(citation_linker) if unit})


def _reading(start, unit, size):
    text = start + unit * (size // len(unit)) + "~"
    began = time.process_time()
    citation_linker.extract_citations(text)
    return time.process_time() - began


@pytest.mark.parametrize("part", range(4))
def test_a_long_document_is_read_in_a_time_that_follows_its_length(part):
    for start, unit in LINKED[part::4]:
        short = _reading(start, unit, 10_000)
        # Four times the text: four times the time, sixteen when it is gone over again from every place.
        assert short < 0.05 or _reading(start, unit, 40_000) < 9 * min(short, _reading(start, unit, 10_000)), (start, unit)


def test_a_figure_as_long_as_a_document_is_read_at_once():
    for text in ("regolamento (UE) 2016/679, art. 5.1-" + "1" * 80_000, "art. 5.1" + "1" * 80_000 + " GDPR"):
        began = time.process_time()
        citation_linker.extract_citations(text)
        assert time.process_time() - began < 2


def _best(text):
    times = []
    for _ in range(3):
        began = time.process_time()
        citation_linker.extract_citations(text)
        times.append(time.process_time() - began)
    return min(times)


@pytest.mark.parametrize("before, after", [
    ("regolamento (UE) 2016/679, art. 5.1-", ""), ("art. ", " c.c."), ("artt. 1, ", ""),
    ("art. 5, comma ", " c.c."), ("art. 5, par. ", " GDPR"), ("art. ", " l.r. Toscana 65/2014"),
])
def test_a_figure_is_read_whole_wherever_it_stands(before, after):
    # Against the same figure alone, so that the machine's speed does not count.
    figure = "1" * 100_000
    assert _best(before + figure + after) < 12 * _best(figure)


def test_a_slow_one_is_known():
    # Put together here, so that no reader of the sources takes it for one in use.
    assert slow_words(re.compile("".join([r"(?:\d ?", "-? ?)", "*x"])), True)
    assert slow_words(re.compile("".join([r"(?:[^<]", "+)", "+$"])), True)
    assert slow_words(re.compile("".join([r"(?:(?:settembre|[a-z]+)", r"\s?)", "*;"])), True)
    assert slow_words(re.compile(r"(?:\d(?: ?-)? ?)*x"), True) is None


@pytest.mark.parametrize(("expression", "there"), _expressions())
def test_the_time_follows_the_length(expression, there):
    assert slow_words(expression, there) is None
