-- The CHECK constraints of the tables the desktop app's local mode writes, for SQLite (G-612, spec §2).
-- Hand-written twins of the Postgres ones, which live in prisma/migrations: same names, same rules, in SQLite's
-- dialect (length for char_length, trim for btrim, enum values as text). SQLite's length() stops at a NUL, which
-- Postgres never stores in text: the length checks refuse a NUL outright. scripts/localSql.ts puts each inside
-- its table's CREATE TABLE; tests/local/checks.test.ts fails when a Postgres CHECK on these tables has no twin.
-- One "-- table: <name>" line per table, then one constraint per line.
-- The last section, "local-only (work_)", has no Postgres twin: those tables exist only here (spec
-- docs/superpowers/specs/2026-11-28-work-three-levels-design.md §3), so tests/local/checks.test.ts leaves them out
-- of the twin comparison and the live-file test covers them.

-- table: tasks
CONSTRAINT "tasks_priority_check" CHECK ("priority" >= 1 AND "priority" <= 4)
CONSTRAINT "tasks_planned_time_check" CHECK ("planned_time" IS NULL OR "planned_date" IS NOT NULL)
CONSTRAINT "tasks_due_time_check" CHECK ("due_time" IS NULL OR "due_date" IS NOT NULL)
CONSTRAINT "tasks_duration_minutes_check" CHECK ("duration_minutes" IS NULL OR "duration_minutes" > 0)
CONSTRAINT "tasks_recurrence_day_check" CHECK ("recurrence_day" IS NULL OR ("recurrence_day" >= 1 AND "recurrence_day" <= 31))
CONSTRAINT "tasks_parent_not_self_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")

-- table: annotations
CONSTRAINT "annotations_context_check" CHECK (("context_before" IS NULL) = ("text_hash" IS NULL) AND ("context_after" IS NULL) = ("text_hash" IS NULL) AND ("text_hash" IS NULL OR length("text_hash") = 64))

-- table: highlights
CONSTRAINT "highlights_context_check" CHECK (("context_before" IS NULL) = ("text_hash" IS NULL) AND ("context_after" IS NULL) = ("text_hash" IS NULL) AND ("text_hash" IS NULL OR length("text_hash") = 64))
CONSTRAINT "highlights_assistant_mark_check" CHECK ("created_by_client_id" IS NULL OR ("dossier_item_id" IS NOT NULL AND "assistant_text" IS NOT NULL AND "assistant_start_offset" IS NOT NULL))
CONSTRAINT "highlights_assistant_note_check" CHECK (("assistant_note" IS NULL OR "created_by_client_id" IS NOT NULL) AND (("note_state" IS NULL) = ("assistant_note" IS NULL)))
CONSTRAINT "highlights_gloss_colour_check" CHECK (("kind" = 'gloss') = ("color" IS NULL))
CONSTRAINT "highlights_gloss_note_check" CHECK ("kind" <> 'gloss' OR ("created_by_client_id" IS NOT NULL AND "note_state" IS NOT NULL AND "note" IS NOT NULL AND length(trim("note")) > 0))
CONSTRAINT "highlights_review_comment_check" CHECK ("review_comment" IS NULL OR (length("review_comment") <= 500 AND instr("review_comment", char(0)) = 0))

-- table: dossier_items
CONSTRAINT "dossier_items_assistant_note_check" CHECK ((("note_state" IS NULL) = ("assistant_note" IS NULL)) AND ("note_state" IS NULL OR ("item_type" = 'note' AND "created_by_client_id" IS NOT NULL)))
CONSTRAINT "dossier_items_review_comment_check" CHECK ("review_comment" IS NULL OR (length("review_comment") <= 500 AND instr("review_comment", char(0)) = 0))

-- table: search_history
CONSTRAINT "search_history_one_kind" CHECK (("act_type" IS NULL) <> ("decision_key" IS NULL))

-- table: assistant_note_versions
CONSTRAINT "assistant_note_versions_target_check" CHECK (("highlight_id" IS NULL) <> ("dossier_item_id" IS NULL))

-- local-only (work_): Work in three levels. A civil day is YYYY-MM-DD and must be a real day (`date()` gives back the
-- same text), a time is HH:MM from 00:00 to 23:59, the fixed state lists are text (spec §2, §10 «Schema»).

-- table: work_registers
CONSTRAINT "work_registers_kind_check" CHECK ("kind" IN ('main', 'branch', 'excel'))
CONSTRAINT "work_registers_state_check" CHECK ("state" IN ('active', 'merged', 'archived'))
CONSTRAINT "work_registers_parent_not_self_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
CONSTRAINT "work_registers_main_no_parent_check" CHECK ("kind" <> 'main' OR "parent_id" IS NULL)

-- table: work_practices
CONSTRAINT "work_practices_status_check" CHECK ("status" IN ('active', 'in_decision', 'waiting', 'suspended', 'closed'))
CONSTRAINT "work_practices_quote_status_check" CHECK ("quote_status" IS NULL OR "quote_status" IN ('to_do', 'sent', 'accepted', 'rejected', 'not_needed'))
CONSTRAINT "work_practices_quote_amount_check" CHECK ("quote_amount_cents" IS NULL OR "quote_amount_cents" >= 0)
CONSTRAINT "work_practices_visibility_check" CHECK ("visibility" IN ('firm', 'group', 'own'))
CONSTRAINT "work_practices_group_visibility_check" CHECK (("visibility" = 'group') = ("group_id" IS NOT NULL))
CONSTRAINT "work_practices_billing_mode_check" CHECK ("billing_mode" IS NULL OR "billing_mode" IN ('hourly', 'flat', 'per_act'))

-- table: work_proceedings
CONSTRAINT "work_proceedings_status_check" CHECK ("status" IN ('open', 'closed'))
CONSTRAINT "work_proceedings_summer_suspension_check" CHECK ("summer_suspension" IS NULL OR "summer_suspension" IN ('yes', 'no'))
CONSTRAINT "work_proceedings_amounts_check" CHECK (("value_cents" IS NULL OR "value_cents" >= 0) AND ("costs_awarded_cents" IS NULL OR "costs_awarded_cents" >= 0) AND ("costs_collected_cents" IS NULL OR "costs_collected_cents" >= 0))

-- table: work_events
CONSTRAINT "work_events_type_check" CHECK ("type" IN ('hearing', 'deadline', 'check'))
CONSTRAINT "work_events_status_check" CHECK ("status" IN ('to_do', 'draft', 'done', 'filed', 'accepted', 'held', 'postponed', 'not_due'))
CONSTRAINT "work_events_mode_check" CHECK ("mode" IS NULL OR "mode" IN ('in_person', 'written', 'remote'))
CONSTRAINT "work_events_channel_check" CHECK ("channel" IS NULL OR "channel" IN ('telematic', 'pec', 'unep', 'other'))
CONSTRAINT "work_events_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")) AND ("computed_date" IS NULL OR ("computed_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("computed_date") IS "computed_date")) AND ("manual_override" IS NULL OR ("manual_override" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("manual_override") IS "manual_override")) AND ("done_date" IS NULL OR ("done_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("done_date") IS "done_date")) AND ("recheck_on" IS NULL OR ("recheck_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("recheck_on") IS "recheck_on")) AND ("receipts_archived_on" IS NULL OR ("receipts_archived_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("receipts_archived_on") IS "receipts_archived_on")))
CONSTRAINT "work_events_time_format_check" CHECK (("time" IS NULL OR "time" GLOB '[01][0-9]:[0-5][0-9]' OR "time" GLOB '2[0-3]:[0-5][0-9]') AND ("received_at_time" IS NULL OR "received_at_time" GLOB '[01][0-9]:[0-5][0-9]' OR "received_at_time" GLOB '2[0-3]:[0-5][0-9]'))
CONSTRAINT "work_events_date_origin_check" CHECK (NOT ("date" IS NOT NULL AND "origin_event_id" IS NOT NULL))
CONSTRAINT "work_events_origin_rule_check" CHECK (("origin_event_id" IS NULL) = ("rule_code" IS NULL))
CONSTRAINT "work_events_not_own_origin_check" CHECK ("origin_event_id" IS NULL OR "origin_event_id" <> "id")
CONSTRAINT "work_events_override_check" CHECK ("manual_override" IS NULL OR "origin_event_id" IS NOT NULL)
CONSTRAINT "work_events_time_with_date_check" CHECK ("time" IS NULL OR "date" IS NOT NULL)
CONSTRAINT "work_events_notice_days_check" CHECK ("notice_days" IS NULL OR "notice_days" >= 0)
CONSTRAINT "work_events_amounts_check" CHECK (("expected_amount_cents" IS NULL OR "expected_amount_cents" >= 0) AND ("paid_amount_cents" IS NULL OR "paid_amount_cents" >= 0))

-- table: work_rules
CONSTRAINT "work_rules_direction_check" CHECK ("direction" IN ('forward', 'backward'))
CONSTRAINT "work_rules_unit_check" CHECK ("unit" IN ('days', 'months', 'years'))
CONSTRAINT "work_rules_holiday_policy_check" CHECK ("holiday_policy" IN ('extend', 'anticipate'))
CONSTRAINT "work_rules_origin_check" CHECK ("origin" IN ('lexcraft', 'example', 'firm', 'imported'))
CONSTRAINT "work_rules_quantity_check" CHECK ("quantity" >= 0)

-- table: work_holidays
CONSTRAINT "work_holidays_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")))

-- table: work_list_items
CONSTRAINT "work_list_items_list_check" CHECK ("list" IN ('persons', 'courts', 'proceeding_types', 'rites', 'client_roles', 'hearing_modes'))

-- table: work_diary_entries
CONSTRAINT "work_diary_entries_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")))
CONSTRAINT "work_diary_entries_kind_check" CHECK ("kind" IN ('note', 'outcome', 'rule_validation', 'reconciliation'))

-- table: work_changes
CONSTRAINT "work_changes_source_check" CHECK ("source" IN ('app', 'workbook', 'import', 'merge', 'mcp', 'folder'))

-- table: work_task_templates
CONSTRAINT "work_task_templates_one_target_check" CHECK (("event_type" IS NULL) <> ("rule_code" IS NULL))
CONSTRAINT "work_task_templates_event_type_check" CHECK ("event_type" IS NULL OR "event_type" IN ('hearing', 'deadline', 'check'))
CONSTRAINT "work_task_templates_days_before_check" CHECK ("days_before" >= 0)

-- local-only (work_): subjects and the firm's members (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md
-- §2-3). The fixed lists are text. A name names somebody: the pseudonymiser replaces the exact names, and one that is
-- empty, or a dash, would match everywhere. The code keeps only a name with a letter or a digit (src/work/names.ts);
-- no CHECK can say that of every alphabet, so these are what is left when the code is not there: no NUL; not blank,
-- the blanks being the tab, the line ends (LF, VT, FF, CR, NEL, U+2028, U+2029), the space, the no-break, zero-width
-- and ideographic spaces and the byte order mark (SQLite's trim() takes off only spaces by itself); and not ASCII
-- punctuation alone (the GLOB asks for one character outside ' '-'/', ':'-'@', '['-'`', '{'-'~'). A tax code is 16
-- capital letters and digits or 11 digits, a VAT number 11 digits: the shape only, never whether it exists. GLOB reads
-- a text up to a NUL, so each shape refuses a NUL outright.

-- table: work_subjects
CONSTRAINT "work_subjects_kind_check" CHECK ("kind" IN ('person', 'organisation'))
CONSTRAINT "work_subjects_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')
CONSTRAINT "work_subjects_tax_code_check" CHECK ("tax_code" IS NULL OR (instr("tax_code", char(0)) = 0 AND ("tax_code" GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]' OR "tax_code" GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')))
CONSTRAINT "work_subjects_vat_number_check" CHECK ("vat_number" IS NULL OR (instr("vat_number", char(0)) = 0 AND "vat_number" GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'))
CONSTRAINT "work_subjects_not_merged_into_self_check" CHECK ("merged_into_id" IS NULL OR "merged_into_id" <> "id")

-- table: work_subject_aliases
CONSTRAINT "work_subject_aliases_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')

-- table: work_parties
CONSTRAINT "work_parties_role_check" CHECK ("role" IN ('client', 'counterparty', 'counterparty_lawyer', 'co_counsel', 'domiciliary', 'judge', 'expert', 'third_party', 'trustee', 'other'))
CONSTRAINT "work_parties_side_check" CHECK ("side" IN ('ours', 'theirs', 'neutral'))

-- table: work_organisations
CONSTRAINT "work_organisations_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')
CONSTRAINT "work_organisations_tax_regime_check" CHECK ("tax_regime" IN ('ordinary', 'flat_rate'))
CONSTRAINT "work_organisations_billing_mode_check" CHECK ("billing_mode" IN ('hourly', 'flat', 'per_act'))
CONSTRAINT "work_organisations_percentages_check" CHECK ("general_expenses_bp" BETWEEN 0 AND 10000 AND "cpa_bp" BETWEEN 0 AND 10000 AND "vat_bp" BETWEEN 0 AND 10000 AND "withholding_bp" BETWEEN 0 AND 10000)

-- table: work_members
CONSTRAINT "work_members_role_check" CHECK ("role" IN ('owner', 'associate', 'collaborator', 'trainee', 'staff'))
CONSTRAINT "work_members_state_check" CHECK ("state" IN ('active', 'invited', 'left'))
CONSTRAINT "work_members_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')

-- table: work_groups
CONSTRAINT "work_groups_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')

-- table: work_entries
CONSTRAINT "work_entries_kind_check" CHECK ("kind" IN ('time', 'expense', 'fee'))
CONSTRAINT "work_entries_fee_check" CHECK ("kind" <> 'fee' OR ("amount_cents" IS NOT NULL AND "amount_cents" > 0 AND "minutes" IS NULL AND "rate_cents" IS NULL))
CONSTRAINT "work_entries_expense_kind_check" CHECK ("expense_kind" IS NULL OR ("kind" = 'expense' AND "expense_kind" IN ('exempt', 'taxable')))
CONSTRAINT "work_entries_time_check" CHECK ("kind" <> 'time' OR ("minutes" IS NOT NULL AND "minutes" >= 1 AND "minutes" <= 1440 AND "amount_cents" IS NULL))
CONSTRAINT "work_entries_expense_check" CHECK ("kind" <> 'expense' OR ("amount_cents" IS NOT NULL AND "amount_cents" > 0 AND "minutes" IS NULL AND "rate_cents" IS NULL))
CONSTRAINT "work_entries_rate_check" CHECK ("rate_cents" IS NULL OR "rate_cents" >= 0)

-- table: work_fee_documents
CONSTRAINT "work_fee_documents_kind_check" CHECK ("kind" IN ('proforma', 'invoice'))
CONSTRAINT "work_fee_documents_percentages_check" CHECK (("general_expenses_bp" IS NULL OR "general_expenses_bp" BETWEEN 0 AND 10000) AND ("cpa_bp" IS NULL OR "cpa_bp" BETWEEN 0 AND 10000) AND ("vat_bp" IS NULL OR "vat_bp" BETWEEN 0 AND 10000) AND ("withholding_bp" IS NULL OR "withholding_bp" BETWEEN 0 AND 10000))
CONSTRAINT "work_fee_documents_tax_regime_check" CHECK ("tax_regime" IS NULL OR "tax_regime" IN ('ordinary', 'flat_rate'))
CONSTRAINT "work_fee_documents_totals_check" CHECK (("total_cents" IS NULL OR "total_cents" >= 0) AND ("net_cents" IS NULL OR "net_cents" >= 0) AND "settled_cents" >= 0)
CONSTRAINT "work_fee_documents_status_check" CHECK ("status" IN ('draft', 'issued', 'cancelled'))
CONSTRAINT "work_fee_documents_due_on_check" CHECK ("due_on" IS NULL OR ("due_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("due_on") IS "due_on"))
CONSTRAINT "work_fee_documents_amount_check" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0)
CONSTRAINT "work_fee_documents_proforma_check" CHECK ("proforma_id" IS NULL OR ("kind" = 'invoice' AND "proforma_id" <> "id"))

-- table: work_quotes
CONSTRAINT "work_quotes_status_check" CHECK ("status" IN ('to_do', 'sent', 'accepted', 'rejected'))
CONSTRAINT "work_quotes_amount_check" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0)
CONSTRAINT "work_quotes_seq_check" CHECK ("seq" >= 1)
CONSTRAINT "work_quotes_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")) AND ("due_on" IS NULL OR ("due_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("due_on") IS "due_on")))

-- table: work_insolvencies
CONSTRAINT "work_insolvencies_claim_status_check" CHECK ("claim_status" IS NULL OR "claim_status" IN ('to_file', 'filed', 'late_to_file', 'late_filed', 'admitted', 'partly_admitted', 'excluded', 'closed'))

-- table: work_collections
CONSTRAINT "work_collections_amount_check" CHECK ("amount_cents" > 0)

-- table: work_mcp_connections
CONSTRAINT "work_mcp_connections_client_check" CHECK ("client" IN ('claude-desktop', 'claude-code', 'cursor', 'vscode', 'windsurf', 'codex', 'gemini', 'lm-studio', 'other'))
CONSTRAINT "work_mcp_connections_token_hash_check" CHECK (length("token_hash") = 64)
CONSTRAINT "work_mcp_connections_access_check" CHECK ("access" IN ('full', 'read'))

-- table: work_mcp_events
CONSTRAINT "work_mcp_events_kind_check" CHECK ("kind" IN ('read', 'write', 'delete', 'confirm'))
CONSTRAINT "work_mcp_events_outcome_check" CHECK ("outcome" IN ('ok', 'refused', 'failed', 'rate_limited', 'confirm_asked', 'confirm_accepted', 'confirm_declined', 'confirm_expired', 'confirm_refused'))

-- table: work_documents
CONSTRAINT "work_documents_name_check" CHECK (length("name") BETWEEN 1 AND 255 AND instr("name", char(0)) = 0)
CONSTRAINT "work_documents_folder_check" CHECK (length("folder") <= 200 AND instr("folder", char(0)) = 0)
CONSTRAINT "work_documents_made_by_check" CHECK ("made_by" IS NULL OR "made_by" IN ('annotations', 'pdf'))
CONSTRAINT "work_documents_act_type_check" CHECK ("act_type" IS NULL OR "act_type" IN ('atto-introduttivo', 'memoria', 'note-127-ter'))

-- table: work_document_versions
CONSTRAINT "work_document_versions_number_check" CHECK ("number" >= 1)
CONSTRAINT "work_document_versions_size_check" CHECK ("size" >= 1 AND "size" <= 104857600)
CONSTRAINT "work_document_versions_preview_check" CHECK ("preview" IS NULL OR "preview" IN ('pdf', 'image', 'docx'))
CONSTRAINT "work_document_versions_pixels_check" CHECK ("pixels" IS NULL OR "pixels" >= 1)
CONSTRAINT "work_document_versions_source_check" CHECK ("source" IS NULL OR "source" IN ('editor-close', 'editor-manual', 'editor-recovered', 'copy', 'signature'))
CONSTRAINT "work_document_versions_signature_check" CHECK ("signature" IS NULL OR "signature" IN ('pades', 'cades', 'xades'))

-- table: work_document_drafts
CONSTRAINT "work_document_drafts_size_check" CHECK ("size" >= 1 AND "size" <= 104857600)
CONSTRAINT "work_document_drafts_base_number_check" CHECK ("base_number" >= 1)

-- table: work_document_templates
CONSTRAINT "work_document_templates_name_check" CHECK (length("name") BETWEEN 1 AND 120 AND instr("name", char(0)) = 0)
CONSTRAINT "work_document_templates_folder_check" CHECK (length("folder") <= 200 AND instr("folder", char(0)) = 0)

-- table: work_document_template_versions
CONSTRAINT "work_document_template_versions_number_check" CHECK ("number" >= 1)

-- table: work_letterheads
CONSTRAINT "work_letterheads_logo_check" CHECK (("logo" IS NULL) = ("logo_type" IS NULL) AND ("logo" IS NULL OR length("logo") <= 1048576))
CONSTRAINT "work_letterheads_size_check" CHECK ("size" BETWEEN 10 AND 14)
