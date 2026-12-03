// dashboard/groups.ts
// Groups and sets of the members of a field, as ordinary calculated fields (so they can go on an axis, a legend or a slicer and be edited afterwards):
//   a group  — East and West become "Coast", and the other members stay as they are or become "Other"
//   a set    — each row is "In" the set or "Out" of it
// The members are picked from the values the field has; the formula is written here.

export type Member = string | number | null;

export interface MemberGroup {
  name: string;
  members: Member[];
}

const text = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/** One member as a test of the field: [region]="East", [year]=2020, ISBLANK([region]). */
function matches(field: string, member: Member): string {
  if (member === null || member === "") return `ISBLANK([${field}])`;
  return typeof member === "number" ? `[${field}]=${member}` : `[${field}]=${text(member)}`;
}

function anyOf(field: string, members: readonly Member[]): string {
  const tests = members.map((m) => matches(field, m));
  return tests.length === 1 ? tests[0] : `OR(${tests.join(",")})`;
}

/** The formula of a field whose values are the group each member belongs to: IF(OR([region]="East",[region]="West"),"Coast",[region]). A member in no group keeps its own
 *  value, or becomes `other` when one is given. A member named in two groups belongs to the first. */
export function groupExpression(field: string, groups: readonly MemberGroup[], other?: string): string {
  const used = groups.filter((g) => g.members.length > 0 && g.name.trim() !== "");
  if (used.length === 0) throw new Error("A group needs a name and at least one member.");
  let expression = other ? text(other) : `[${field}]`;
  for (let i = used.length - 1; i >= 0; i--) expression = `IF(${anyOf(field, used[i].members)},${text(used[i].name)},${expression})`;
  return expression;
}

/** The formula of a set: "In" for the rows whose value is one of the members, "Out" for the rest. */
export function setExpression(field: string, members: readonly Member[], labels: { inside: string; outside: string } = { inside: "In", outside: "Out" }): string {
  if (members.length === 0) throw new Error("A set needs at least one member.");
  return `IF(${anyOf(field, members)},${text(labels.inside)},${text(labels.outside)})`;
}

/** The values a field takes in some rows, as members a person can pick: the most common first, empty cells as null, at most `limit` of them. */
export function distinctMembers(rows: readonly Record<string, unknown>[], field: string, limit = 200): { member: Member; count: number }[] {
  const counts = new Map<string, { member: Member; count: number }>();
  for (const row of rows) {
    const v = row[field];
    const member: Member = v === null || v === undefined || v === "" ? null : typeof v === "number" ? v : String(v);
    const key = member === null ? "\u0000" : `${typeof member}:${member}`;
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { member, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}
