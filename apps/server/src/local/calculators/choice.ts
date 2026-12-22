import fs from 'node:fs';
import { CALCULATOR_GROUPS, CALCULATOR_PROFILES } from './catalog';

/** The key of `_lexcraft_meta` that keeps the lawyer's choice (spec 2026-12-21-app-calculators-design §3). */
export const CALCULATORS_KEY = 'mcp-calculators';

/** What the build says of the bundled mcp-legal-it (`legal-it/catalog.json`, lexcraft-app's `legal_it_catalog.py`). */
interface Bundled {
  version: string;
  tools: Map<string, { tables: string[]; writes: boolean; superseded: boolean }>;
  tables: Map<string, { updated: string | null; until: string | null; grace: number }>;
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: unknown): string | null => (typeof value === 'string' && DAY.test(value) ? value : null);

/** The bundled catalogue; null when this build carries no calculators, or an unreadable one. */
export function readBundled(file: string): Bundled | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown; tools?: unknown; tables?: unknown };
    if (typeof raw.version !== 'string' || !Array.isArray(raw.tools) || typeof raw.tables !== 'object' || raw.tables === null) return null;
    const tools: Bundled['tools'] = new Map();
    for (const tool of raw.tools as Array<{ name?: unknown; tables?: unknown; writes?: unknown; superseded?: unknown }>) {
      if (typeof tool?.name !== 'string' || !NAME.test(tool.name) || !Array.isArray(tool.tables)) return null;
      tools.set(tool.name, { tables: tool.tables.filter((table): table is string => typeof table === 'string'), writes: tool.writes === true, superseded: tool.superseded === true });
    }
    const tables: Bundled['tables'] = new Map(Object.entries(raw.tables as Record<string, { updated?: unknown; until?: unknown; grace?: unknown }>)
      .map(([name, dates]) => [name, { updated: day(dates?.updated), until: day(dates?.until), grace: typeof dates?.grace === 'number' && dates.grace > 0 ? dates.grace : 0 }]));
    return { version: raw.version, tools, tables };
  } catch {
    return null;
  }
}

/** The lawyer's choice, as the page sends it and the file keeps it. `groups`: those on as a whole. */
export interface Choice {
  profiles: string[];
  groups: string[];
  tools: string[];
}

export interface CalculatorView {
  name: string;
  title: string;
  line: string;
  on: boolean;
  writesFile: boolean;
  superseded: boolean;
  /** The oldest date among its tables: `until` when a table runs out, `updated` when it was last checked. */
  until: string | null;
  updated: string | null;
  /** A table past its last day, by more than its source's usual delay (ISTAT publishes in arrears). */
  expired: boolean;
}

export interface CalculatorsOptions {
  bundled: Bundled;
  read: () => Promise<string | null>;
  save: (value: string) => Promise<void>;
  now?: () => Date;
}

const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const earliest = (dates: Array<string | null>): string | null => dates.filter((date): date is string => date !== null).sort()[0] ?? null;
const strings = (value: unknown): string[] | null =>
  (Array.isArray(value) && value.length <= 500 && value.every((item) => typeof item === 'string') ? [...new Set(value as string[])] : null);

/**
 * Which calculators the lawyer's AI may use. No kept choice: all of them (G-837). What is on is always an intersection of
 * the allow-list (`catalog.ts`), the bundled version's own local tools and the kept choice, worked out at each reading: a
 * tool gone from either is dropped, a new one comes on with its group only when the group was on as a whole.
 */
export class Calculators {
  private readonly groups: ReadonlyArray<{ id: string; title: string; tools: ReadonlyArray<{ name: string; title: string; line: string }> }>;

  constructor(private readonly options: CalculatorsOptions) {
    this.groups = CALCULATOR_GROUPS
      .map(({ id, title, tools }) => ({ id, title, tools: tools.filter((tool) => options.bundled.tools.has(tool.name)) }))
      .filter(({ tools }) => tools.length > 0);
  }

  private async kept(): Promise<Choice | null> {
    const value = await this.options.read();
    if (value === null) return null;
    // A choice that cannot be read turns nothing on: never more than the lawyer wanted.
    const nothing: Choice = { profiles: [], groups: [], tools: [] };
    try {
      const raw = JSON.parse(value) as Record<string, unknown> | null;
      const [profiles, groups, tools] = [strings(raw?.profiles), strings(raw?.groups), strings(raw?.tools)];
      return profiles && groups && tools ? { profiles, groups, tools } : nothing;
    } catch {
      return nothing;
    }
  }

  private onIn(choice: Choice | null): Set<string> {
    const on = new Set<string>();
    for (const { id, tools } of this.groups) {
      for (const { name } of tools) if (!choice || choice.groups.includes(id) || choice.tools.includes(name)) on.add(name);
    }
    return on;
  }

  /** The tools on, in the page's order. */
  async on(): Promise<string[]> {
    return [...this.onIn(await this.kept())];
  }

  async view() {
    const choice = await this.kept();
    const on = this.onIn(choice);
    const { bundled } = this.options;
    const now = this.options.now?.() ?? new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return {
      version: bundled.version,
      profiles: CALCULATOR_PROFILES.map(({ id, title, groups }) => ({ id, title, groups: [...groups] })),
      chosenProfiles: choice ? choice.profiles.filter((id) => CALCULATOR_PROFILES.some((profile) => profile.id === id)) : ['tutti'],
      groups: this.groups.map(({ id, title, tools }) => ({
        id,
        title,
        tools: tools.map(({ name, title: toolTitle, line }): CalculatorView => {
          const { tables, writes, superseded } = bundled.tools.get(name)!;
          const dates = tables.map((table) => bundled.tables.get(table) ?? { updated: null, until: null, grace: 0 });
          const until = earliest(dates.map((date) => date.until));
          return { name, title: toolTitle, line, on: on.has(name), writesFile: writes, superseded, until, updated: earliest(dates.map((date) => date.updated)), expired: dates.some((date) => date.until !== null && addDays(date.until, date.grace) < today) };
        }),
      })),
    };
  }

  /** Keeps a choice: false when a name is not one this version has, or a group said to be whole is not. */
  async choose(body: unknown): Promise<boolean> {
    const raw = body as Record<string, unknown> | null | undefined;
    const [profiles, groups, tools] = [strings(raw?.profiles), strings(raw?.groups), strings(raw?.tools)];
    if (!profiles || !groups || !tools) return false;
    if (!profiles.every((id) => CALCULATOR_PROFILES.some((profile) => profile.id === id))) return false;
    const known = new Set(this.groups.flatMap((group) => group.tools.map((tool) => tool.name)));
    if (!tools.every((name) => known.has(name))) return false;
    // What the page showed off must not come on because the group's name says otherwise.
    const whole = groups.every((id) => this.groups.find((group) => group.id === id)?.tools.every((tool) => tools.includes(tool.name)));
    if (!whole) return false;
    await this.options.save(JSON.stringify({ profiles, groups, tools } satisfies Choice));
    return true;
  }
}
