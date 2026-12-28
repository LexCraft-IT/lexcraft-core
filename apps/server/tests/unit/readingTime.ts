import { createContext, Script } from 'node:vm';

/**
 * Finds the words that make a regular expression take a time out of proportion to the text's length. Nobody has to
 * remember which words do it: the expression is taken apart, the words its own repeats accept are repeated more and more,
 * and the time is measured. Twin of `services/visualex/tests/test_reading_time.py`, and of the web's helper of this name.
 */
/** What no part of an expression may accept, so that the whole text is gone over: one is tried after another. */
const ENDS = ['~', '<', '\n~', '1', '&', ';', ' ~', 'é'];
/** One text may take this long to grow, all its lengths together: past this it is slow, whatever it was measuring. */
const LIMIT_MS = 2_000;

const asked: { run?: () => number | null } = createContext({});
const ASK = new Script('run()');

/** What `run` gives, or infinity when it takes more than the limit: Node stops it even inside an expression. */
function inTime(run: () => number | null): number | null {
  try {
    asked.run = run;
    return ASK.runInContext(asked, { timeout: LIMIT_MS }) as number | null;
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return Infinity;
    throw error;
  }
}

type Node =
  | { kind: 'chars'; pick: string[] }
  | { kind: 'group'; branches: Node[][]; looks: boolean }
  | { kind: 'repeat'; low: number; high: number; body: Node };

const CLASSES: Record<string, string[]> = { d: ['1'], D: ['a', ' '], w: ['a', '1'], W: [' ', ','], s: [' '], S: ['a', '1'] };
const PLAIN = ['a', '1', ' ', ',', '<', '.', 'x'];

/** The expression's parts, as far as making words needs them. */
export function parts(source: string): Node[][] {
  let at = 0;
  const escape = (inSet: boolean): string[] | null => {
    const c = source[at++];
    if (CLASSES[c]) return CLASSES[c];
    if (c === 'b' && inSet) return ['\b'];
    if (c === 'b' || c === 'B') return null;
    if (c === 'n') return ['\n'];
    if (c === 't') return ['\t'];
    if (c === 'r') return ['\r'];
    if (c === 'p' || c === 'P') {
      const name = source.slice(at + 1, source.indexOf('}', at));
      at = source.indexOf('}', at) + 1;
      return c === 'P' ? [' ', ','] : /^(L|Lu|Ll|Letter|Alphabetic)/.test(name) ? ['a', 'A'] : /^N/.test(name) ? ['1'] : [',', '\u0301'];
    }
    if (c === 'u' && source[at] === '{') {
      const code = source.slice(at + 1, source.indexOf('}', at));
      at = source.indexOf('}', at) + 1;
      return [String.fromCodePoint(parseInt(code, 16))];
    }
    if (c === 'u' || c === 'x') {
      const size = c === 'u' ? 4 : 2;
      at += size;
      return [String.fromCharCode(parseInt(source.slice(at - size, at), 16))];
    }
    if (c === 'k') {
      at = source.indexOf('>', at) + 1;
      return null;
    }
    return /[1-9]/.test(c) ? null : [c];
  };
  const set = (): string[] => {
    const refuses = source[at] === '^';
    if (refuses) at++;
    const held: string[] = [];
    while (source[at] !== ']') {
      const one = source[at] === '\\' ? (at++, escape(true) ?? []) : [source[at++]];
      if (source[at] === '-' && source[at + 1] !== ']' && one.length === 1) {
        at++;
        const last = (source[at] === '\\' ? (at++, escape(true) ?? []) : [source[at++]])[0] ?? one[0];
        const from = one[0].charCodeAt(0);
        held.push(one[0], last, String.fromCharCode(Math.floor((from + last.charCodeAt(0)) / 2)));
        refusedRanges.push([from, last.charCodeAt(0)]);
      } else held.push(...one);
    }
    at++;
    if (!refuses) return held.length ? held : ['a'];
    const free = PLAIN.filter((c) => !held.includes(c) && !refusedRanges.some(([a, b]) => c.charCodeAt(0) >= a && c.charCodeAt(0) <= b));
    return free.length ? free : ['é'];
  };
  let refusedRanges: Array<[number, number]> = [];
  const branches = (): Node[][] => {
    const all: Node[][] = [[]];
    while (at < source.length && source[at] !== ')') {
      const c = source[at++];
      let node: Node | null = null;
      if (c === '|') {
        all.push([]);
        continue;
      }
      if (c === '(') {
        let looks = false;
        if (source[at] === '?') {
          const lead = /^\?(?::|<?[=!]|<[^>]+>|[a-z-]+:)/.exec(source.slice(at, at + 80))![0];
          looks = /[=!]$/.test(lead);
          at += lead.length;
        }
        node = { kind: 'group', branches: branches(), looks };
        at++;
      } else if (c === '[') {
        refusedRanges = [];
        node = { kind: 'chars', pick: set() };
      } else if (c === '\\') {
        const pick = escape(false);
        node = pick && { kind: 'chars', pick };
      } else if (c === '.') node = { kind: 'chars', pick: ['a', '1', ' '] };
      else if (c !== '^' && c !== '$') node = { kind: 'chars', pick: [c] };
      const times = /^(?:([*+?])|\{(\d+)(,?)(\d*)\})\??/.exec(source.slice(at, at + 20));
      if (times) {
        at += times[0].length;
        const low = times[1] ? (times[1] === '+' ? 1 : 0) : Number(times[2]);
        const high = times[1] ? (times[1] === '?' ? 1 : Infinity) : !times[3] ? low : times[4] ? Number(times[4]) : Infinity;
        if (node) node = { kind: 'repeat', low, high, body: node };
      }
      if (node) all[all.length - 1].push(node);
    }
    return all;
  };
  return branches();
}

/** The same choices at every run. */
function chooser(seed: string): (n: number) => number {
  let state = 7;
  for (const c of seed) state = (state * 31 + c.charCodeAt(0)) % 2147483647 || 7;
  return (n) => (state = (state * 48271) % 2147483647) % n;
}

function words(nodes: Node[], pick: (n: number) => number): string {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'chars') out += node.pick[pick(node.pick.length)];
    else if (node.kind === 'group') out += node.looks ? '' : words(node.branches[pick(node.branches.length)], pick);
    else for (let n = node.low + pick(Math.min(node.high, node.low + 1) - node.low + 1); n > 0; n--) out += words([node.body], pick);
  }
  return out;
}

function* repeats(branches: Node[][], before: Node[] = []): Generator<{ ahead: Node[]; body: Node }> {
  for (const branch of branches) {
    for (const [i, node] of branch.entries()) {
      const ahead = [...before, ...branch.slice(0, i)];
      if (node.kind === 'group') yield* repeats(node.branches, ahead);
      if (node.kind === 'repeat') {
        if (node.high >= 10) yield { ahead, body: node.body };
        yield* repeats([[node.body]], ahead);
      }
    }
  }
}

/**
 * An expression that never takes this long on the longest text keeps nobody waiting, and is not measured further. A slow runner takes
 * four times what a developer's machine does: one that doubles at every word goes past this on both.
 */
const MEASURABLE_MS = 50;
/** A text twice as long may take twice the time; the rest is room for a loaded machine. Quadratic is 4. */
export const TWICE = 3.2;

function took(expression: RegExp, text: string): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    expression.lastIndex = 0;
    const start = performance.now();
    if (expression.global) text.replace(expression, '');
    else expression.exec(text);
    best = Math.min(best, performance.now() - start);
    if (best < MEASURABLE_MS || best > 5 * MEASURABLE_MS) break;
  }
  return best;
}

/**
 * How many times longer a text twice as long takes, or null when the longest is read too fast to tell. The text grows a
 * little at a time, so one that doubles the time at every word is met while it is still short.
 */
export function growth(expression: RegExp, start: string, unit: string, end: string, longest: number): number | null {
  let count = 1;
  let base: { count: number; ms: number } | null = null;
  while (unit.length * count <= longest * (base ? 2 : 1)) {
    const ms = took(expression, `${start}${unit.repeat(count)}${end}`);
    if (!base && ms >= MEASURABLE_MS) base = { count, ms };
    else if (base && (count >= 2 * base.count || ms > 2 * TWICE * base.ms)) return ms / base.ms / Math.max(1, count / base.count / 2);
    count += Math.max(1, Math.floor(count / 8));
    if (base) count = Math.min(count, Math.max(2 * base.count, base.count + 1));
  }
  return null;
}

export interface SlowWords { start: string; unit: string; end: string; times: number }

/** The first words that make the expression's time more than follow the length; null when none do. */
export function slowWords(expression: RegExp, { tries = 60, longest = 500 } = {}): SlowWords | null {
  // A sticky or a line's mark changes where it is tried, not how: read from the text's start as it is.
  const pick = chooser(expression.source);
  const met = new Set<string>();
  for (const { ahead, body } of repeats(parts(expression.source))) {
    for (let turn = 0; turn < tries; turn++) {
      const start = turn % 4 ? words(ahead, pick) : '';
      let unit = '';
      for (let i = 0; i <= turn % 3; i++) unit += words([body], pick);
      const end = ENDS[turn % ENDS.length];
      const key = `${start}\0${unit}\0${end}`;
      if (!unit || met.has(key)) continue;
      met.add(key);
      const measure = () => inTime(() => growth(expression, start, unit, end, longest));
      // The longest text first: nearly every expression reads it at once, and there is nothing more to ask.
      const longestMs = inTime(() => took(expression, `${start}${unit.repeat(Math.ceil(longest / unit.length))}${end}`));
      if (longestMs !== null && longestMs < MEASURABLE_MS) continue;
      const times = longestMs === Infinity ? longestMs : measure();
      // Measured again: a machine that stops for a moment is not the expression's fault.
      if (times && times > TWICE && (measure() ?? 0) > TWICE) return { start, unit, end, times: Math.round(Math.min(times, 999) * 10) / 10 };
    }
  }
  return null;
}
