import { randomUUID } from 'node:crypto';
import type { WorkTx } from '../service/common';
import { CATALOGUE_VALIDATED_BY } from '../catalogueSeed';
import { cleanName, nameKey } from '../names';
import { chunks, logImport, type ImportChange, type UpgradeContext, type UpgradeCounts } from './common';

/**
 * The step `members_from_names` (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §4, G-666):
 * the names a firm wrote as text become members of the firm, at once.
 *
 * 1. The organisation, named after the account until the lawyer renames it. In the desktop app the account's name is
 *    not a person's but the constant every local profile is made with: it names nobody and is never shown, and the
 *    organisation and a self member made without a name to go by get plain words instead («Studio», «Titolare»).
 * 2. The distinct names of the «persons» list, the practices' responsible and collaborator, the events' responsible,
 *    the diary's authors and the rules' validators, the catalogue's own mark left out («LexCraft (G-633)» is not a
 *    person). Rows in the trash count: a practice that comes back must come back with who answers for it. Names are
 *    trimmed, and names equal ignoring case are one; nothing else is joined, so no merge happens without the lawyer.
 * 3. The self member, who holds the account: the only name when there is exactly one (a lawyer alone is that name);
 *    among several, the one equal to the account's; else a member named after the account, marked `claimPending` when
 *    there were names to choose from, so the page can ask once which of them the user is. Every other name is a
 *    collaborator. A member that is there already under a name is that name's member: none is made twice.
 * 4. The member ids on practices, events, diary entries and the firm's rules; the «persons» list goes to the trash.
 * 5. One change-log row per field written, source `import`.
 *
 * The written names stay where they were: this step writes beside them, and once it is switched on nothing writes or
 * reads them again (spec §1).
 */

/**
 * The name of the account in the desktop app (`LOCAL_PROFILE.username` of `src/local/profile.ts`, which
 * `tests/work/upgradeMembers.test.ts` holds equal to this): a constant, the same on every computer, that names nobody.
 */
export const LOCAL_ACCOUNT_NAME = 'profilo-locale';
/** What the organisation and the self member are called when the account has no name of a person to give them. */
export const UNNAMED_ORGANISATION = 'Studio';
export const UNNAMED_SELF = 'Titolare';

export async function membersFromNames(tx: WorkTx, { userId, registerId, at }: UpgradeContext & { at: Date }): Promise<UpgradeCounts> {
  const changes: ImportChange[] = [];
  const firm = (entity: string, field: string, after: string | null): void => void changes.push({ registerId, entity, code: '', field, before: null, after });

  const account = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
  const written = cleanName(account.username);
  /** The account's name when it is one a person chose; null for the local profile's constant. */
  const accountName = written !== null && nameKey(written) !== nameKey(LOCAL_ACCOUNT_NAME) ? written : null;

  // 1. The organisation: one per file, so one that is already there is the one.
  let organisation = await tx.workOrganisation.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
  const organisations = organisation ? 0 : 1;
  if (!organisation) {
    organisation = await tx.workOrganisation.create({ data: { name: accountName ?? UNNAMED_ORGANISATION }, select: { id: true } });
    firm('organisation', 'name', accountName ?? UNNAMED_ORGANISATION);
  }

  // 2. The written names, in a fixed order: the list first, whose spelling the firm chose, then the rows by age.
  const persons = await tx.workListItem.findMany({ where: { list: 'persons', deletedAt: null }, orderBy: [{ position: 'asc' }, { value: 'asc' }, { id: 'asc' }], select: { value: true } });
  const practices = await tx.workPractice.findMany({
    where: { OR: [{ responsible: { not: null } }, { collaborator: { not: null } }] },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }, { id: 'asc' }],
    select: { id: true, registerId: true, code: true, responsible: true, collaborator: true, responsibleMemberId: true, collaboratorMemberId: true },
  });
  const events = await tx.workEvent.findMany({
    where: { responsible: { not: null } },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }, { id: 'asc' }],
    select: { id: true, registerId: true, code: true, responsible: true, responsibleMemberId: true },
  });
  const entries = await tx.workDiaryEntry.findMany({
    where: { author: { not: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, registerId: true, practiceId: true, author: true, authorMemberId: true },
  });
  // A diary entry is logged under its practice's code: read on its own and joined here, never through the relation
  // (see CHUNK in ./common).
  const practiceCode = new Map(entries.length === 0 ? [] : (await tx.workPractice.findMany({ select: { id: true, code: true } })).map((practice) => [practice.id, practice.code] as const));
  const catalogueMark = nameKey(CATALOGUE_VALIDATED_BY);
  const rules = (await tx.workRule.findMany({
    where: { validatedBy: { not: null } },
    orderBy: [{ code: 'asc' }],
    select: { id: true, code: true, validatedBy: true, validatedByMemberId: true },
  })).filter((rule) => nameKey(rule.validatedBy ?? '') !== catalogueMark);

  /** Key → the name as first written. */
  const names = new Map<string, string>();
  const collect = (raw: string | null): void => {
    const name = cleanName(raw);
    if (name && !names.has(nameKey(name))) names.set(nameKey(name), name);
  };
  for (const person of persons) collect(person.value);
  for (const practice of practices) { collect(practice.responsible); collect(practice.collaborator); }
  for (const event of events) collect(event.responsible);
  for (const entry of entries) collect(entry.author);
  for (const rule of rules) collect(rule.validatedBy);

  // 3. The members: the self member first, then every other name. The step runs before any route can make a member,
  // but a member that is there already is the member of its name: no name gets two.
  const memberOf = new Map<string, string>();
  const present = await tx.workMember.findMany({
    where: { organisationId: organisation.id, deletedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, userId: true },
  });
  for (const member of present) if (!memberOf.has(nameKey(member.name))) memberOf.set(nameKey(member.name), member.id);
  let members = 0;
  let position = await tx.workMember.count({ where: { organisationId: organisation.id } });
  const make = async (name: string, self: { claimPending: boolean } | null): Promise<void> => {
    const id = randomUUID();
    const role = self ? 'owner' : 'collaborator';
    await tx.workMember.create({
      data: { id, organisationId: (organisation as { id: string }).id, name, role, state: 'active', userId: self ? userId : null, claimPending: self?.claimPending ?? false, position },
    });
    position += 1;
    members += 1;
    memberOf.set(nameKey(name), id);
    firm('member', 'name', name);
    firm('member', 'role', role);
    if (self) firm('member', 'userId', userId);
  };
  const keys = [...names.keys()];
  const selfKey = keys.length === 1 ? keys[0] : accountName !== null && names.has(nameKey(accountName)) ? nameKey(accountName) : null;
  // An account has one member (a unique index): if it has one already, that is the self member and none is made.
  const holder = await tx.workMember.findUnique({ where: { userId }, select: { id: true } });
  if (!holder) {
    const selfName = selfKey === null ? accountName ?? UNNAMED_SELF : (names.get(selfKey) as string);
    const claimPending = selfKey === null && keys.length > 1;
    const known = present.find((member) => member.id === memberOf.get(nameKey(selfName)) && member.userId === null);
    if (!known) await make(selfName, { claimPending });
    else {
      // A member of that name is there, without an account: it is given this one.
      await tx.workMember.update({ where: { id: known.id }, data: { userId, role: 'owner', claimPending, version: { increment: 1 } } });
      firm('member', 'role', 'owner');
      firm('member', 'userId', userId);
    }
  }
  for (const [key, name] of names) if (!memberOf.has(key)) await make(name, null);

  // 4. The ids, beside the names. A row that already names a member keeps it.
  const idOf = (raw: string | null): string | null => {
    const name = cleanName(raw);
    return name ? memberOf.get(nameKey(name)) ?? null : null;
  };
  /** Rows gathered by what they are given, so each statement writes many rows and each row is written once. */
  const gather = <V>(): { add: (key: string, value: V, id: string) => void; groups: Map<string, { value: V; ids: string[] }> } => {
    const groups = new Map<string, { value: V; ids: string[] }>();
    return { groups, add: (key, value, id) => void (groups.get(key) ?? groups.set(key, { value, ids: [] }).get(key) as { value: V; ids: string[] }).ids.push(id) };
  };

  const practiceGroups = gather<{ responsibleMemberId: string | null; collaboratorMemberId: string | null }>();
  for (const practice of practices) {
    const responsibleMemberId = practice.responsibleMemberId ?? idOf(practice.responsible);
    const collaboratorMemberId = practice.collaboratorMemberId ?? idOf(practice.collaborator);
    if (responsibleMemberId === practice.responsibleMemberId && collaboratorMemberId === practice.collaboratorMemberId) continue;
    practiceGroups.add(`${responsibleMemberId}|${collaboratorMemberId}`, { responsibleMemberId, collaboratorMemberId }, practice.id);
    const row = { registerId: practice.registerId, entity: 'practice', code: practice.code, before: null };
    if (responsibleMemberId !== practice.responsibleMemberId) changes.push({ ...row, field: 'responsibleMemberId', after: responsibleMemberId });
    if (collaboratorMemberId !== practice.collaboratorMemberId) changes.push({ ...row, field: 'collaboratorMemberId', after: collaboratorMemberId });
  }
  let practiceRows = 0;
  for (const { value, ids } of practiceGroups.groups.values()) {
    for (const part of chunks(ids)) practiceRows += (await tx.workPractice.updateMany({ where: { id: { in: part } }, data: { ...value, version: { increment: 1 } } })).count;
  }

  const eventGroups = gather<string>();
  for (const event of events) {
    const memberId = event.responsibleMemberId ?? idOf(event.responsible);
    if (memberId === null || memberId === event.responsibleMemberId) continue;
    eventGroups.add(memberId, memberId, event.id);
    changes.push({ registerId: event.registerId, entity: 'event', code: event.code, field: 'responsibleMemberId', before: null, after: memberId });
  }
  let eventRows = 0;
  for (const { value, ids } of eventGroups.groups.values()) {
    for (const part of chunks(ids)) eventRows += (await tx.workEvent.updateMany({ where: { id: { in: part } }, data: { responsibleMemberId: value, version: { increment: 1 } } })).count;
  }

  const entryGroups = gather<string>();
  for (const entry of entries) {
    const memberId = entry.authorMemberId ?? idOf(entry.author);
    if (memberId === null || memberId === entry.authorMemberId) continue;
    entryGroups.add(memberId, memberId, entry.id);
    changes.push({ registerId: entry.registerId, entity: 'diary', code: practiceCode.get(entry.practiceId) ?? '', field: 'authorMemberId', before: null, after: memberId });
  }
  let entryRows = 0;
  for (const { value, ids } of entryGroups.groups.values()) {
    for (const part of chunks(ids)) entryRows += (await tx.workDiaryEntry.updateMany({ where: { id: { in: part } }, data: { authorMemberId: value, version: { increment: 1 } } })).count;
  }

  // A rule is the firm's, whatever the register: its change is logged in the profile's main one, as the routes do.
  const ruleGroups = gather<string>();
  for (const rule of rules) {
    const memberId = rule.validatedByMemberId ?? idOf(rule.validatedBy);
    if (memberId === null || memberId === rule.validatedByMemberId) continue;
    ruleGroups.add(memberId, memberId, rule.id);
    changes.push({ registerId, entity: 'rule', code: rule.code, field: 'validatedByMemberId', before: null, after: memberId });
  }
  let ruleRows = 0;
  for (const { value, ids } of ruleGroups.groups.values()) {
    for (const part of chunks(ids)) ruleRows += (await tx.workRule.updateMany({ where: { id: { in: part } }, data: { validatedByMemberId: value, version: { increment: 1 } } })).count;
  }

  // The members are the list now: what is left of it goes to the trash.
  const listItems = (await tx.workListItem.updateMany({ where: { list: 'persons', deletedAt: null }, data: { deletedAt: at, version: { increment: 1 } } })).count;
  for (let n = 0; n < listItems; n += 1) changes.push({ registerId, entity: 'list', code: 'persons', field: 'deletedAt', before: null, after: at.toISOString() });

  // 5. The log.
  await logImport(tx, at, changes);
  return { organisations, members, practices: practiceRows, events: eventRows, diary: entryRows, rules: ruleRows, listItems };
}
