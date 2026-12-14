import type { Capability, Example, Rule, Spec, Term } from "./model.ts";

export type Item = Term | Capability | Rule | Example;
type Fields = Partial<
  Pick<Term, "definition" | "avoid"> & Pick<Rule, "description" | "todo" | "until">
>;

export type Change = { path: string[] } & (
  | { kind: "added"; after: Item }
  | { kind: "removed"; before: Item }
  | { kind: "modified"; before: Fields; after: Fields }
);

function changedFields(item: Item & Fields, other: Item & Fields): Fields {
  const fields = ["definition", "avoid", "description", "todo", "until"] as const;
  return Object.fromEntries(
    fields
      .filter((key) => item[key] !== undefined && item[key] !== other[key])
      .map((key) => [key, item[key]]),
  );
}

export function diff(baseline: Spec, current: Spec): Change[] {
  const changes: Change[] = [];

  function compare(parent: string[], previous: Item[] = [], next: Item[] = []) {
    const right = new Map(next.map((item) => [item.name, item]));
    for (const before of previous) {
      const path = [...parent, before.name];
      const after = right.get(before.name);
      if (!after) {
        changes.push({ kind: "removed", path, before });
        continue;
      }
      right.delete(before.name);
      const removed = changedFields(before, after);
      const added = changedFields(after, before);
      if (Object.keys(removed).length || Object.keys(added).length) {
        changes.push({ kind: "modified", path, before: removed, after: added });
      }
      if ("rules" in before && "rules" in after)
        compare([...path, "rules"], before.rules, after.rules);
      if ("examples" in before && "examples" in after)
        compare([...path, "examples"], before.examples, after.examples);
    }
    for (const after of right.values()) {
      changes.push({ kind: "added", path: [...parent, after.name], after });
    }
  }

  compare(["terms"], baseline.terms, current.terms);
  compare(["capabilities"], baseline.capabilities, current.capabilities);
  compare(["limits"], baseline.limits, current.limits);
  return changes;
}
