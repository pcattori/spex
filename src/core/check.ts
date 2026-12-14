import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import {
  type Config,
  Spec,
  type AdapterContext,
  type Diagnostic,
  type Location,
  type Rule,
} from "./model.ts";

const decode = Schema.decodeUnknownResult(Spec, { errors: "all", onExcessProperty: "error" });

export function validate(input: unknown, locations?: WeakMap<object, Location>): Diagnostic[] {
  const decoded = decode(input);
  if (decoded._tag === "Failure") {
    return [{ code: "spex/invalid-spec", message: decoded.failure.message }];
  }
  const spec = input as Spec;
  const diagnostics: Diagnostic[] = [];
  function report(item: object, code: string, message: string) {
    const location = locations?.get(item);
    diagnostics.push({ code, message, ...(location && { location }) });
  }
  function names(items: { name: string }[], kind: string, parent = "") {
    const seen = new Set<string>();
    for (const item of items) {
      if (!item.name.trim()) {
        report(item, "spex/empty-name", `Empty ${kind} name${parent}.`);
      } else if (seen.has(item.name)) {
        report(item, "spex/duplicate-name", `Duplicate ${kind} "${item.name}"${parent}.`);
      }
      seen.add(item.name);
    }
  }
  function rules(items: Rule[], parent = "") {
    names(items, parent ? "rule" : "limit", parent);
    for (const rule of items) {
      if (parent && rule.until !== undefined) {
        report(
          rule,
          "spex/unexpected-until",
          `Only limits can have an until condition: "${rule.name}"${parent}.`,
        );
      }
      names(rule.examples, "example", ` in "${rule.name}"${parent}`);
    }
  }
  names(spec.terms ?? [], "term");
  for (const term of spec.terms ?? []) {
    if (!term.definition.trim()) {
      report(term, "spex/missing-definition", `Missing definition for term "${term.name}".`);
    }
  }
  names(spec.capabilities ?? [], "capability");
  for (const capability of spec.capabilities ?? []) {
    if (!capability.rules.length) {
      report(capability, "spex/empty-capability", `Capability "${capability.name}" has no rules.`);
    }
    rules(capability.rules, ` in "${capability.name}"`);
  }
  rules(spec.limits ?? []);
  return diagnostics;
}

export async function collect(config: Config, root: string) {
  const locations = new WeakMap<object, Location>();
  const entries = await Promise.all(
    Struct.keys(config).map(async (section) => {
      const issues: Diagnostic[] = [];
      const context: AdapterContext = {
        report: (diagnostic) => issues.push(diagnostic),
        locate: (item, location) => locations.set(item, location),
      };
      try {
        const adapter = config[section];
        if (!adapter) throw new Error(`Missing ${section} adapter.`);
        const items = await adapter(root, context);
        issues.push(...validate({ [section]: items }, locations));
        return { section, items, issues };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        issues.push({ code: "spex/adapter-error", message: `${section}: ${message}` });
        return { section, items: [], issues };
      }
    }),
  );
  const diagnostics = entries.flatMap(({ issues }) => issues);
  const spec: Spec = Object.fromEntries(entries.map(({ section, items }) => [section, items]));
  return { spec, diagnostics };
}
