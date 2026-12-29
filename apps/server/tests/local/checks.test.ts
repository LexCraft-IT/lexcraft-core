import { describe, it, expect, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { LOCAL_CHECKS } from '../../scripts/local-schema';
import { parseChecks } from '../../scripts/localSql';
import { prisma } from '../helpers';
import { newLocalFile, openLocalFile } from './sqlite';

/**
 * The CHECK constraints of the tables the local mode writes (spec §2): every one Postgres enforces on those
 * tables has a twin in prisma/local/checks.sql, by name, and the local file refuses a row that breaks it.
 */
const checks = parseChecks(readFileSync(LOCAL_CHECKS, 'utf8'));
const tables = [...new Set(checks.map((c) => c.table))];
// The tables of the local fragment (Work in three levels) exist only in the local file: no Postgres twin to find.
const localOnly = (table: string): boolean => table.startsWith('work_');

describe('the local tables keep the CHECK constraints of Postgres', () => {
  it('every CHECK live on these tables after the Postgres migrations has a twin in checks.sql', async () => {
    const online = tables.filter((table) => !localOnly(table));
    const live = await prisma.$queryRaw<{ name: string }[]>`
      SELECT con.conname::text AS name FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
      WHERE con.contype = 'c' AND c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${online})`;
    expect(checks.filter((c) => !localOnly(c.table)).map((c) => c.name).sort()).toEqual(live.map((r) => r.name).sort());
  });
});

// A row that satisfies every constraint of its table, then one change per constraint that breaks it alone.
const VALID: Record<string, Record<string, unknown>> = {
  tasks: {},
  highlights: { kind: 'mark', color: 'yellow' },
  dossier_items: { item_type: 'norm' },
  search_history: { act_type: 'codice civile', decision_key: null },
  assistant_note_versions: { highlight_id: 'h-1', dossier_item_id: null },
  // The local-only tables: the columns a CHECK reads and that have no default get a valid value.
  work_registers: { kind: 'main' },
  work_practices: {},
  work_proceedings: {},
  work_events: { type: 'hearing', date: '2026-12-02' },
  work_rules: { direction: 'forward', unit: 'days' },
  work_holidays: { date: '2026-12-25' },
  work_list_items: { list: 'courts' },
  work_diary_entries: { date: '2026-12-02' },
  work_changes: { source: 'app' },
  work_task_templates: { event_type: 'hearing' },
  // Subjects and the firm's members (spec 2026-12-03-work-soggetti-members-design §2-3).
  work_subjects: { kind: 'person' },
  work_subject_aliases: {},
  work_parties: { role: 'client', side: 'ours' },
  work_organisations: {},
  work_members: {},
  work_groups: {},
  // Time, expenses and fee documents (spec 2026-12-07-work-time-fees-design §2, §4, §5).
  work_entries: { kind: 'time', minutes: 60 },
  work_fee_documents: { kind: 'proforma', status: 'draft' },
  work_quotes: { status: 'to_do', seq: 1, date: '2027-03-10', due_on: '2027-04-10' },
  work_insolvencies: { claim_status: 'filed' },
  work_collections: { amount_cents: 100 },
  // The AI applications' connections and their events (spec 2026-12-08-desktop-local-mcp-design §5, §8).
  work_mcp_connections: { client: 'claude-desktop', token_hash: 'a'.repeat(64) },
  work_mcp_events: { kind: 'delete', outcome: 'confirm_accepted' },
  work_documents: { name: 'Atto di citazione.pdf' },
  work_document_versions: { number: 1, size: 1000 },
  work_document_drafts: { base_number: 1, size: 1000 },
  work_document_templates: { name: 'Diffida' },
  work_document_template_versions: { number: 1 },
  work_letterheads: { size: 12 },
};
// One row per constraint that breaks it alone (the names must cover checks.sql), and below the boundaries.
const BREAKS: Record<string, Record<string, unknown>> = {
  tasks_priority_check: { priority: 5 },
  tasks_planned_time_check: { planned_time: '10:00', planned_date: null },
  tasks_due_time_check: { due_time: '10:00', due_date: null },
  tasks_duration_minutes_check: { duration_minutes: 0 },
  tasks_recurrence_day_check: { recurrence_day: 32 },
  tasks_parent_not_self_check: { id: 'same', parent_id: 'same' },
  annotations_context_check: { context_before: 'prima', context_after: null, text_hash: 'a'.repeat(64) },
  highlights_context_check: { context_before: 'prima', context_after: 'dopo', text_hash: null },
  highlights_assistant_mark_check: { created_by_client_id: 'client-1', dossier_item_id: null },
  highlights_assistant_note_check: { assistant_note: 'nota', created_by_client_id: null },
  highlights_gloss_colour_check: { kind: 'mark', color: null },
  highlights_gloss_note_check: { kind: 'gloss', color: null, created_by_client_id: null },
  highlights_review_comment_check: { review_comment: 'x'.repeat(501) },
  dossier_items_assistant_note_check: { note_state: 'proposed', assistant_note: null },
  dossier_items_review_comment_check: { review_comment: 'x'.repeat(501) },
  search_history_one_kind: { act_type: null, decision_key: null },
  assistant_note_versions_target_check: { highlight_id: null, dossier_item_id: null },
  work_registers_kind_check: { kind: 'trunk' },
  work_registers_state_check: { state: 'deleted' },
  work_registers_parent_not_self_check: { id: 'same', parent_id: 'same', kind: 'branch' },
  work_registers_main_no_parent_check: { kind: 'main', parent_id: 'r-1' },
  work_practices_status_check: { status: 'archived' },
  work_practices_quote_status_check: { quote_status: 'paid' },
  work_practices_quote_amount_check: { quote_amount_cents: -1 },
  work_practices_visibility_check: { visibility: 'public' },
  work_practices_group_visibility_check: { visibility: 'group', group_id: null },
  work_practices_billing_mode_check: { billing_mode: 'monthly' },
  work_proceedings_status_check: { status: 'pending' },
  work_proceedings_summer_suspension_check: { summer_suspension: 'maybe' },
  work_proceedings_amounts_check: { costs_collected_cents: -1 },
  work_events_type_check: { type: 'meeting' },
  work_events_status_check: { status: 'lost' },
  work_events_mode_check: { mode: 'hybrid' },
  work_events_channel_check: { channel: 'fax' },
  work_events_day_format_check: { date: '2026-02-30' },
  work_events_time_format_check: { time: '24:00' },
  work_events_date_origin_check: { origin_event_id: 'e-1', rule_code: 'R' },
  work_events_origin_rule_check: { date: null, origin_event_id: 'e-1', rule_code: null },
  work_events_not_own_origin_check: { id: 'same', date: null, origin_event_id: 'same', rule_code: 'R' },
  work_events_override_check: { manual_override: '2026-12-03' },
  work_events_time_with_date_check: { time: '10:00', date: null },
  work_events_notice_days_check: { notice_days: -1 },
  work_events_amounts_check: { paid_amount_cents: -1 },
  work_rules_direction_check: { direction: 'sideways' },
  work_rules_unit_check: { unit: 'weeks' },
  work_rules_holiday_policy_check: { holiday_policy: 'ignore' },
  work_rules_origin_check: { origin: 'unknown' },
  work_rules_quantity_check: { quantity: -1 },
  work_holidays_day_format_check: { date: '2026-13-01' },
  work_list_items_list_check: { list: 'colours' },
  work_diary_entries_day_format_check: { date: '2026-02-30' },
  work_diary_entries_kind_check: { kind: 'chat' },
  work_changes_source_check: { source: 'dream' },
  work_task_templates_one_target_check: { event_type: null, rule_code: null },
  work_task_templates_event_type_check: { event_type: 'meeting' },
  work_task_templates_days_before_check: { days_before: -1 },
  work_subjects_kind_check: { kind: 'company' },
  work_subjects_name_check: { name: '   ' },
  work_subjects_tax_code_check: { tax_code: 'RSSMRA80A01H501' },
  work_subjects_vat_number_check: { vat_number: '0123456789' },
  work_subjects_not_merged_into_self_check: { id: 'same', merged_into_id: 'same' },
  work_subject_aliases_name_check: { name: '' },
  work_parties_role_check: { role: 'witness' },
  work_parties_side_check: { side: 'both' },
  work_organisations_name_check: { name: ' ' },
  work_organisations_tax_regime_check: { tax_regime: 'simplified' },
  work_organisations_billing_mode_check: { billing_mode: 'monthly' },
  work_organisations_percentages_check: { vat_bp: 10001 },
  work_members_role_check: { role: 'partner' },
  work_members_state_check: { state: 'retired' },
  work_members_name_check: { name: '' },
  work_entries_kind_check: { kind: 'travel' },
  work_entries_time_check: { minutes: 0 },
  work_entries_expense_check: { kind: 'expense', minutes: null, amount_cents: 0 },
  work_entries_rate_check: { rate_cents: -1 },
  work_entries_fee_check: { kind: 'fee', minutes: null, amount_cents: 100, rate_cents: 100 },
  work_entries_expense_kind_check: { expense_kind: 'exempt' },
  work_fee_documents_kind_check: { kind: 'quote' },
  work_fee_documents_percentages_check: { cpa_bp: -1 },
  work_fee_documents_tax_regime_check: { tax_regime: 'simplified' },
  work_fee_documents_totals_check: { net_cents: -1 },
  work_fee_documents_status_check: { status: 'paid' },
  work_fee_documents_amount_check: { amount_cents: -1 },
  work_fee_documents_proforma_check: { proforma_id: 'a-proforma-of-a-proforma' },
  work_fee_documents_due_on_check: { due_on: '2027-02-30' },
  work_quotes_status_check: { status: 'not_needed' },
  work_quotes_amount_check: { amount_cents: -1 },
  work_quotes_seq_check: { seq: 0 },
  work_quotes_day_format_check: { date: '15/04/2027' },
  work_insolvencies_claim_status_check: { claim_status: 'won' },
  work_collections_amount_check: { amount_cents: 0 },
  work_mcp_connections_client_check: { client: 'chatgpt' },
  work_mcp_connections_token_hash_check: { token_hash: 'a'.repeat(63) },
  work_mcp_connections_access_check: { access: 'admin' },
  work_mcp_events_kind_check: { kind: 'purge' },
  work_mcp_events_outcome_check: { outcome: 'deleted' },
  work_documents_name_check: { name: '' },
  work_documents_folder_check: { folder: 'x'.repeat(201) },
  work_document_versions_number_check: { number: 0 },
  work_document_versions_size_check: { number: 11, size: 104857601 },
  work_document_versions_preview_check: { number: 12, preview: 'svg' },
  work_document_versions_pixels_check: { number: 13, pixels: 0 },
  work_document_versions_source_check: { number: 16, source: 'dream' },
  work_document_versions_signature_check: { number: 17, signature: 'pgp' },
  work_documents_made_by_check: { made_by: 'hand' },
  work_documents_act_type_check: { act_type: 'sentenza' },
  work_document_drafts_size_check: { size: 104857601 },
  work_document_drafts_base_number_check: { base_number: 0 },
  work_document_templates_name_check: { name: 'x'.repeat(121) },
  work_document_templates_folder_check: { folder: 'x'.repeat(201) },
  work_document_template_versions_number_check: { number: 0 },
  work_letterheads_logo_check: { logo: Buffer.from([1]) },
  work_letterheads_size_check: { size: 15 },
  work_groups_name_check: { name: '\t' },
};

/** Every NOT NULL column without a default gets a value of its declared type (foreign keys are off here). */
function baseRow(db: Database.Database, table: string): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const col of db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[]) {
    if (!(col.notnull || col.pk) || col.dflt_value !== null) continue;
    const type = col.type.toUpperCase();
    row[col.name] = col.pk || col.name === 'code' ? randomUUID()
      : type === 'INTEGER' || type === 'BIGINT' ? 1
      : type === 'BOOLEAN' ? 0
      : type === 'REAL' || type === 'DECIMAL' ? 1.5
      : type === 'DATETIME' ? new Date().toISOString().replace('Z', '+00:00')
      : type === 'JSONB' ? '{}'
      : type === 'BLOB' ? Buffer.from([0])
      : 'x';
  }
  return row;
}

function insert(db: Database.Database, table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map((c) => row[c]));
}

describe('the local file refuses a row that breaks a CHECK', () => {
  const local = newLocalFile();
  const db = openLocalFile(local);
  afterAll(() => {
    db.close();
    local.remove();
  });

  it('covers every constraint of checks.sql here', () => {
    expect(Object.keys(BREAKS).sort()).toEqual(checks.map((c) => c.name).sort());
  });

  it.each(tables)('accepts a valid row in %s', (table) => {
    expect(() => insert(db, table, { ...baseRow(db, table), ...VALID[table] })).not.toThrow();
  });

  it.each(checks.map((c) => [c.name, c.table]))('refuses a row that breaks %s', (name, table) => {
    const row = { ...baseRow(db, table), ...VALID[table], ...BREAKS[name] };
    expect(() => insert(db, table, row)).toThrow(new RegExp(`CHECK constraint failed: ${name}`));
  });

  // The edges of each rule, both sides, so a twin that drops half a condition fails here too.
  const EDGES: Array<[string, string, Record<string, unknown>, string | null]> = [
    ['priority 0', 'tasks', { priority: 0 }, 'tasks_priority_check'],
    ['priority 1', 'tasks', { priority: 1 }, null],
    ['priority 4', 'tasks', { priority: 4 }, null],
    ['recurrence day 0', 'tasks', { recurrence_day: 0 }, 'tasks_recurrence_day_check'],
    ['recurrence day 1', 'tasks', { recurrence_day: 1 }, null],
    ['recurrence day 31', 'tasks', { recurrence_day: 31 }, null],
    ['duration 1', 'tasks', { duration_minutes: 1 }, null],
    ['a planned time with its date', 'tasks', { planned_time: '10:00', planned_date: '2026-11-26T00:00:00.000+00:00' }, null],
    ['a review comment of 500 characters', 'highlights', { review_comment: 'x'.repeat(500) }, null],
    ['a review comment with a NUL', 'highlights', { review_comment: 'a\u0000b' }, 'highlights_review_comment_check'],
    ['a mark with its context, empty at an edge', 'highlights', { context_before: '', context_after: 'dopo', text_hash: 'a'.repeat(64) }, null],
    ['a note with a fingerprint cut short', 'annotations', { context_before: '', context_after: '', text_hash: 'a'.repeat(63) }, 'annotations_context_check'],
    ['an assistant mark without its text', 'highlights', { created_by_client_id: 'client-1', dossier_item_id: 'item-1', assistant_text: null, assistant_start_offset: 3 }, 'highlights_assistant_mark_check'],
    ['an assistant mark without its offset', 'highlights', { created_by_client_id: 'client-1', dossier_item_id: 'item-1', assistant_text: 'passo', assistant_start_offset: null }, 'highlights_assistant_mark_check'],
    ['a whole assistant mark', 'highlights', { created_by_client_id: 'client-1', dossier_item_id: 'item-1', assistant_text: 'passo', assistant_start_offset: 3 }, null],
    ['an assistant note without its state', 'highlights', { created_by_client_id: 'client-1', dossier_item_id: 'item-1', assistant_text: 'passo', assistant_start_offset: 3, assistant_note: 'nota', note_state: null }, 'highlights_assistant_note_check'],
    ['a gloss with a blank note', 'highlights', { kind: 'gloss', color: null, created_by_client_id: 'client-1', dossier_item_id: 'item-1', assistant_text: 'passo', assistant_start_offset: 3, note_state: 'proposed', assistant_note: 'n', note: '   ' }, 'highlights_gloss_note_check'],
    ['a whole gloss', 'highlights', { kind: 'gloss', color: null, created_by_client_id: 'client-1', dossier_item_id: 'item-1', assistant_text: 'passo', assistant_start_offset: 3, note_state: 'proposed', assistant_note: 'n', note: 'glossa' }, null],
    ['an assistant note on a norm entry', 'dossier_items', { item_type: 'norm', note_state: 'proposed', assistant_note: 'n', created_by_client_id: 'client-1' }, 'dossier_items_assistant_note_check'],
    ['an assistant note on a note entry, from a client', 'dossier_items', { item_type: 'note', note_state: 'proposed', assistant_note: 'n', created_by_client_id: 'client-1' }, null],
    ['an assistant note on a note entry, from no client', 'dossier_items', { item_type: 'note', note_state: 'proposed', assistant_note: 'n', created_by_client_id: null }, 'dossier_items_assistant_note_check'],
    ['a search of both kinds', 'search_history', { act_type: 'codice civile', decision_key: 'cass-1' }, 'search_history_one_kind'],
    ['a version of both targets', 'assistant_note_versions', { highlight_id: 'h-1', dossier_item_id: 'item-1' }, 'assistant_note_versions_target_check'],
    // The local-only tables (spec §2.4, §10 «Schema»): the date of an event is written by hand or computed, never both (T199:
    // or neither, an event «senza data»).
    ['an event computed from another', 'work_events', { date: null, origin_event_id: 'e-1', rule_code: 'R' }, null],
    ['an event with a hand date and an origin', 'work_events', { origin_event_id: 'e-1', rule_code: 'R' }, 'work_events_date_origin_check'],
    ['an event with neither a date nor an origin', 'work_events', { date: null }, null],
    ['an undated event with a rule and no origin', 'work_events', { date: null, rule_code: 'R' }, 'work_events_origin_rule_check'],
    ['an undated event with a time', 'work_events', { date: null, time: '10:00' }, 'work_events_time_with_date_check'],
    ['an undated event with a manual override', 'work_events', { date: null, manual_override: '2026-12-03' }, 'work_events_override_check'],
    ['an undated event with a recheck day and a done day', 'work_events', { date: null, recheck_on: '2027-01-10', done_date: '2026-12-18' }, null],
    ['an override on a computed event', 'work_events', { date: null, origin_event_id: 'e-1', rule_code: 'R', manual_override: '2026-12-03' }, null],
    ['a rule without an origin', 'work_events', { rule_code: 'R' }, 'work_events_origin_rule_check'],
    ['a hand date with the last minute of the day', 'work_events', { time: '23:59' }, null],
    ['a time of 7:05 without its zero', 'work_events', { time: '7:05' }, 'work_events_time_format_check'],
    ['a PEC receipt time of 12:60', 'work_events', { received_at_time: '12:60' }, 'work_events_time_format_check'],
    ['a leap day', 'work_events', { date: '2028-02-29' }, null],
    ['29 February of a common year', 'work_events', { date: '2027-02-29' }, 'work_events_day_format_check'],
    ['a day with a time of day', 'work_events', { date: '2026-12-02T10:00' }, 'work_events_day_format_check'],
    ['a computed day that is not a day', 'work_events', { computed_date: '2026-00-10' }, 'work_events_day_format_check'],
    ['a branch with its parent', 'work_registers', { kind: 'branch', parent_id: 'r-1' }, null],
    ['a rule of quantity 0', 'work_rules', { quantity: 0 }, null],
    ['a summer suspension stated no', 'work_proceedings', { summer_suspension: 'no' }, null],
    ['a template for a rule', 'work_task_templates', { event_type: null, rule_code: 'R' }, null],
    ['a template for an event type and a rule', 'work_task_templates', { rule_code: 'R' }, 'work_task_templates_one_target_check'],
    // Subjects and members (spec 2026-12-03 §2.1-2.2, §3.2, §3.5). Invented codes: no real person's.
    ['a tax code of 16 letters and digits', 'work_subjects', { tax_code: 'RSSMRA80A01H501U' }, null],
    ['a tax code of 11 digits, a company\'s', 'work_subjects', { kind: 'organisation', tax_code: '01234567890' }, null],
    ['a person with a tax code of 11 digits', 'work_subjects', { tax_code: '01234567890' }, null],
    ['a company with a tax code of 16 characters, a sole trader\'s', 'work_subjects', { kind: 'organisation', tax_code: 'RSSMRA80A01H501U' }, null],
    ['a tax code in small letters', 'work_subjects', { tax_code: 'rssmra80a01h501u' }, 'work_subjects_tax_code_check'],
    ['a tax code of 17 characters', 'work_subjects', { tax_code: 'RSSMRA80A01H501UX' }, 'work_subjects_tax_code_check'],
    ['a tax code of 12 digits', 'work_subjects', { tax_code: '012345678901' }, 'work_subjects_tax_code_check'],
    ['a tax code with a space', 'work_subjects', { tax_code: 'RSSMRA80A01H501 ' }, 'work_subjects_tax_code_check'],
    ['a tax code with a NUL after its 16 characters', 'work_subjects', { tax_code: 'RSSMRA80A01H501U\u0000x' }, 'work_subjects_tax_code_check'],
    ['an empty tax code', 'work_subjects', { tax_code: '' }, 'work_subjects_tax_code_check'],
    ['a VAT number of 11 digits', 'work_subjects', { vat_number: '01234567890' }, null],
    ['a VAT number with a letter', 'work_subjects', { vat_number: '0123456789A' }, 'work_subjects_vat_number_check'],
    ['a VAT number with a NUL after its 11 digits', 'work_subjects', { vat_number: '01234567890\u0000x' }, 'work_subjects_vat_number_check'],
    ['a subject merged into another', 'work_subjects', { merged_into_id: 's-other' }, null],
    ['a name of one letter', 'work_subjects', { name: 'X' }, null],
    ['a name with spaces around it', 'work_subjects', { name: '  Mario Rossi ' }, null],
    ['a name of tabs and line ends', 'work_subjects', { name: '\t\r\n' }, 'work_subjects_name_check'],
    ['a name of a no-break space', 'work_subjects', { name: '\u00a0' }, 'work_subjects_name_check'],
    ['a name with a NUL in it', 'work_subjects', { name: 'Mario\u0000Rossi' }, 'work_subjects_name_check'],
    ['a name that starts with a NUL', 'work_members', { name: '\u0000Rossi' }, 'work_members_name_check'],
    ['an alias of a no-break space', 'work_subject_aliases', { name: ' \u00a0 ' }, 'work_subject_aliases_name_check'],
    // What cannot be seen is blank: each of these alone is no name.
    ['a name of a vertical tab and a form feed', 'work_subjects', { name: '\u000b\u000c' }, 'work_subjects_name_check'],
    ['a name of a next-line character', 'work_subjects', { name: '\u0085' }, 'work_subjects_name_check'],
    ['a name of a zero-width space', 'work_members', { name: '\u200b' }, 'work_members_name_check'],
    ['a name of a line separator and a paragraph separator', 'work_subjects', { name: '\u2028\u2029' }, 'work_subjects_name_check'],
    ['a name of an ideographic space', 'work_organisations', { name: '\u3000' }, 'work_organisations_name_check'],
    ['a name of a byte order mark', 'work_groups', { name: '\ufeff' }, 'work_groups_name_check'],
    // What a firm writes where it has no name: ASCII punctuation alone is no name either.
    ['a name that is a dash', 'work_subjects', { name: '-' }, 'work_subjects_name_check'],
    ['a name that is a dash between spaces', 'work_subjects', { name: ' - ' }, 'work_subjects_name_check'],
    ['a name that is a slash', 'work_members', { name: '/' }, 'work_members_name_check'],
    ['a name of dots, a question mark, brackets, a backtick and a tilde', 'work_subject_aliases', { name: '...?[]`~' }, 'work_subject_aliases_name_check'],
    ['a name of every ASCII punctuation mark', 'work_subjects', { name: '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~' }, 'work_subjects_name_check'],
    ['a name with a letter among dashes', 'work_subjects', { name: '-a-' }, null],
    ['a name of digits', 'work_subjects', { name: '12' }, null],
    ['a name with an apostrophe and an accent', 'work_subjects', { name: 'Niccolò D\'Àngelo' }, null],
    ['a name in another alphabet', 'work_subjects', { name: 'Иванов' }, null],
    ['a name in ideographs', 'work_members', { name: '王小明' }, null],
    // The limit of a CHECK, said aloud: it cannot tell a letter of every alphabet, so punctuation that is not ASCII
    // gets by here. The code refuses it (cleanName keeps only a name with a letter or a digit).
    ['a name that is a long dash, which only the code refuses', 'work_subjects', { name: '—' }, null],
    ['a company', 'work_subjects', { kind: 'organisation' }, null],
    ['a domiciliary on our side', 'work_parties', { role: 'domiciliary', side: 'ours' }, null],
    ['an expert marked as ours', 'work_parties', { role: 'expert', side: 'ours' }, null],
    ['a judge, neutral', 'work_parties', { role: 'judge', side: 'neutral' }, null],
    ['a role in capital letters', 'work_parties', { role: 'Client' }, 'work_parties_role_check'],
    ['an owner', 'work_members', { role: 'owner' }, null],
    ['a member of the staff who left', 'work_members', { role: 'staff', state: 'left' }, null],
    ['an invited trainee', 'work_members', { role: 'trainee', state: 'invited' }, null],
    // A dossier has one practice per register: each row that must be accepted names a dossier of its own.
    ['a practice visible to its group', 'work_practices', { dossier_id: 'd-group', visibility: 'group', group_id: 'g-1' }, null],
    ['a practice of the firm with a group', 'work_practices', { visibility: 'firm', group_id: 'g-1' }, 'work_practices_group_visibility_check'],
    ['a practice of its own people with a group', 'work_practices', { visibility: 'own', group_id: 'g-1' }, 'work_practices_group_visibility_check'],
    ['a practice of its own people', 'work_practices', { dossier_id: 'd-own', visibility: 'own' }, null],
    // Time and fees (spec 2026-12-07 §2.1, §4.1, §5.1): each side of an entry's shape, and what an invoice follows.
    ['time of one minute', 'work_entries', { minutes: 1 }, null],
    ['time of a whole day', 'work_entries', { minutes: 1440 }, null],
    ['time of a day and a minute', 'work_entries', { minutes: 1441 }, 'work_entries_time_check'],
    ['time with an amount', 'work_entries', { amount_cents: 100 }, 'work_entries_time_check'],
    ['time at a rate of zero', 'work_entries', { rate_cents: 0 }, null],
    ['an expense of one cent', 'work_entries', { kind: 'expense', minutes: null, amount_cents: 1 }, null],
    // The billable event (spec 2026-12-13 §2): a fixed fee's shape, and an expense's kind on an expense only.
    ['a fixed fee', 'work_entries', { kind: 'fee', minutes: null, amount_cents: 80000 }, null],
    ['a fixed fee with minutes', 'work_entries', { kind: 'fee', minutes: 30, amount_cents: 80000 }, 'work_entries_fee_check'],
    ['an advanced expense', 'work_entries', { kind: 'expense', minutes: null, amount_cents: 100, expense_kind: 'exempt' }, null],
    ['a taxable expense', 'work_entries', { kind: 'expense', minutes: null, amount_cents: 100, expense_kind: 'taxable' }, null],
    ['an expense of another kind', 'work_entries', { kind: 'expense', minutes: null, amount_cents: 100, expense_kind: 'stamp' }, 'work_entries_expense_kind_check'],
    ['an expense with minutes', 'work_entries', { kind: 'expense', minutes: 30, amount_cents: 100 }, 'work_entries_expense_check'],
    ['an expense with a rate', 'work_entries', { kind: 'expense', minutes: null, amount_cents: 100, rate_cents: 100 }, 'work_entries_expense_check'],
    ['an expense without its amount', 'work_entries', { kind: 'expense', minutes: null }, 'work_entries_expense_check'],
    // A practice numbers its documents once each: every row that must be accepted has a counter of its own.
    ['an invoice that follows a proforma', 'work_fee_documents', { kind: 'invoice', proforma_id: 'p-1', seq: 91 }, null],
    ['an invoice that follows itself', 'work_fee_documents', { id: 'd-self', kind: 'invoice', proforma_id: 'd-self' }, 'work_fee_documents_proforma_check'],
    ['a document of no amount at all', 'work_fee_documents', { seq: 90, amount_cents: 0 }, null],
    ['a collection of one cent', 'work_collections', { amount_cents: 1 }, null],
    ['a collection of less than nothing', 'work_collections', { amount_cents: -1 }, 'work_collections_amount_check'],
    // A practice's documents (spec 2026-12-07-work-documents-design §2): a name and a folder are labels, a file has a size.
    ['a document named in 255 characters', 'work_documents', { name: 'x'.repeat(255) }, null],
    ['a document named in 256 characters', 'work_documents', { name: 'x'.repeat(256) }, 'work_documents_name_check'],
    ['a document name with a NUL', 'work_documents', { name: 'atto\u0000.pdf' }, 'work_documents_name_check'],
    ['a document in «Da smistare»', 'work_documents', { folder: '' }, null],
    ['a folder with a NUL', 'work_documents', { folder: 'Prove\u0000' }, 'work_documents_folder_check'],
    ['a file of one byte', 'work_document_versions', { number: 2, size: 1 }, null],
    ['a file of 100 MB', 'work_document_versions', { number: 3, size: 104857600 }, null],
    ['a file of no bytes', 'work_document_versions', { number: 14, size: 0 }, 'work_document_versions_size_check'],
    ['a version with a PDF preview', 'work_document_versions', { number: 4, preview: 'pdf' }, null],
    ['an image of one pixel', 'work_document_versions', { number: 5, preview: 'image', pixels: 1 }, null],
    // The editor's (spec 2026-12-14-work-document-editor-design §1): how a version came to be, what a copy is made by, the kind of act.
    ['a version the editor made on closing', 'work_document_versions', { number: 6, source: 'editor-close' }, null],
    ['a version the editor made by hand', 'work_document_versions', { number: 7, source: 'editor-manual' }, null],
    ['a version recovered at launch', 'work_document_versions', { number: 8, source: 'editor-recovered' }, null],
    ['the copy of an original', 'work_document_versions', { number: 9, source: 'copy', base_number: 1 }, null],
    ['a signed version, in PAdES', 'work_document_versions', { number: 10, source: 'signature', signature: 'pades' }, null],
    ['a CAdES signature', 'work_document_versions', { number: 18, signature: 'cades' }, null],
    ['an XAdES signature', 'work_document_versions', { number: 19, signature: 'xades' }, null],
    ['a source in capital letters', 'work_document_versions', { number: 20, source: 'Copy' }, 'work_document_versions_source_check'],
    ['an annotated copy', 'work_documents', { made_by: 'annotations', copy_of_id: 'd-1', copy_of_number: 1 }, null],
    ['a document exported to PDF', 'work_documents', { made_by: 'pdf', copy_of_id: 'd-2', copy_of_number: 1 }, null],
    ['an introductory act', 'work_documents', { act_type: 'atto-introduttivo' }, null],
    ['a memorandum', 'work_documents', { act_type: 'memoria' }, null],
    ['written notes of art. 127-ter', 'work_documents', { act_type: 'note-127-ter' }, null],
    ['a kind of act in capital letters', 'work_documents', { act_type: 'Memoria' }, 'work_documents_act_type_check'],
    ['a draft of one byte', 'work_document_drafts', { document_id: 'dd-1', size: 1 }, null],
    ['a draft of 100 MB', 'work_document_drafts', { document_id: 'dd-2', size: 104857600 }, null],
    ['a draft of no bytes', 'work_document_drafts', { size: 0 }, 'work_document_drafts_size_check'],
    ['a draft based on no version', 'work_document_drafts', { base_number: 0 }, 'work_document_drafts_base_number_check'],
    ['a template named in 120 characters', 'work_document_templates', { name: 'x'.repeat(120) }, null],
    ['a template without a name', 'work_document_templates', { name: '' }, 'work_document_templates_name_check'],
    ['a logo with its type', 'work_letterheads', { logo: Buffer.from([1]), logo_type: 'image/png' }, null],
    ['a type without a logo', 'work_letterheads', { logo_type: 'image/png' }, 'work_letterheads_logo_check'],
    ['a logo past 1 MB', 'work_letterheads', { logo: Buffer.alloc(1048577), logo_type: 'image/png' }, 'work_letterheads_logo_check'],
    ['a body of ten points', 'work_letterheads', { size: 10 }, null],
    ['a body of nine points', 'work_letterheads', { size: 9 }, 'work_letterheads_size_check'],
  ];
  it.each(EDGES)('%s', (_label, table, change, refusedBy) => {
    const row = { ...baseRow(db, table), ...VALID[table], ...change };
    if (refusedBy) expect(() => insert(db, table, row)).toThrow(new RegExp(`CHECK constraint failed: ${refusedBy}`));
    else expect(() => insert(db, table, row)).not.toThrow();
  });
});
