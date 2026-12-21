import { recordActivity, type ActivityData } from '../activity';
import { workDb } from '../db';
import type { Op, Plan, Outcome } from './plan';
import type { ReadId } from './rows';

/**
 * The typed events of the workbook (`src/work/activity.ts`): an export, a preview, an import, each recorded once, however it
 * ends. Counts, closed names and the fields' own names only: never a value of the file, its name or where it is.
 */

type ExcelEvent = 'excel_exported' | 'excel_import_previewed' | 'excel_imported';

/**
 * Records `data` in the user's register, outside any transaction of the operation; never throws and never changes its outcome.
 * The register is looked up, not made (`inWork` would): recording a refusal must not write a register or a member, which
 * would also make another user's held preview stale.
 */
export async function recordExcel<T extends ExcelEvent>(userId: string, type: T, data: ActivityData<T>): Promise<void> {
  const register = await workDb.workRegister.findFirst({ where: { userId, kind: 'main' }, select: { id: true } }).catch(() => null);
  if (register) await recordActivity(workDb, register.id, type, data);
}

/** The rows of each sheet by what the plan makes of them, for the sheets the file has. */
export function sheetCounts(plan: Plan): Partial<Record<ReadId, Record<Outcome, number>>> {
  return Object.fromEntries(plan.reports.map((report) => [report.id, { ...report.counts }]));
}

/**
 * How many rows change each field of something the register has, by the model's own name of the field (`event.status`). The
 * names are the layout's: `diffRow` takes them from its columns, never from the file.
 */
export function fieldsChanged(ops: readonly Op[]): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (kind: Op['kind'], field: string) => {
    out[`${kind}.${field}`] = (out[`${kind}.${field}`] ?? 0) + 1;
  };
  for (const op of ops) {
    if (!('mode' in op) || op.mode !== 'update') continue;
    if (op.kind === 'holiday') add(op.kind, 'label');
    else if (op.kind === 'list') {
      if (op.position !== undefined) add(op.kind, 'position');
      if (op.area !== undefined) add(op.kind, 'area');
    } else if ('input' in op) {
      for (const field of Object.keys(op.input)) add(op.kind, field);
      if (op.kind === 'event' && op.status !== undefined) add(op.kind, 'status');
    }
  }
  return out;
}
