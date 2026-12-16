import * as Result from "effect/Result";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaParser from "effect/SchemaParser";
import * as Struct from "effect/Struct";

import {
  type Config,
  Spec,
  type PluginContext,
  type Diagnostic,
  type Location,
  type Rule,
  type Section,
} from "./model.ts";

const decode = SchemaParser.decodeUnknownResult(Spec, { errors: "all", onExcessProperty: "error" });
const format = SchemaIssue.makeFormatterStandardSchemaV1();

export type CheckedSpec = Result.Result<Spec, Diagnostic[]>;
type Locations = WeakMap<object, Location>;

function nearestLocation(input: unknown, path: PropertyKey[], locations?: Locations) {
  if (!locations) return;
  let current = input;
  let location = current && typeof current === "object" ? locations.get(current) : undefined;
  for (const key of path) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) break;
    current = Reflect.get(current, key);
    if (current && typeof current === "object") location = locations.get(current) ?? location;
  }
  return location;
}

export function validate(input: unknown, locations?: Locations): CheckedSpec {
  const decoded = decode(input);
  if (Result.isFailure(decoded)) {
    return Result.fail(
      format(decoded.failure).issues.map((issue) => {
        const path = (issue.path ?? []).map((segment) =>
          typeof segment === "object" ? segment.key : segment,
        );
        const location = nearestLocation(input, path, locations);
        return {
          code: "spex/invalid-spec",
          message: issue.message,
          path,
          ...(location && { location }),
        };
      }),
    );
  }
  const diagnostics = checkItems(input as Spec, locations);
  return diagnostics.length ? Result.fail(diagnostics) : Result.succeed(decoded.success);
}

function checkItems(spec: Spec, locations?: Locations): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  function report(item: object, code: string, message: string) {
    const location = locations?.get(item);
    diagnostics.push({ code, message, ...(location && { location }) });
  }
  function names(items: { name: string; key?: string }[], kind: string, parent = "") {
    const seen = new Set<string>();
    const keys = new Set<string>();
    for (const item of items) {
      const key = item.key ?? item.name;
      if (!item.name.trim()) {
        report(item, "spex/empty-name", `Empty ${kind} name${parent}.`);
      } else if (seen.has(item.name)) {
        report(item, "spex/duplicate-name", `Duplicate ${kind} "${item.name}"${parent}.`);
      } else if (!key.trim()) {
        report(item, "spex/empty-key", `Empty key for ${kind} "${item.name}"${parent}.`);
      } else if (keys.has(key)) {
        report(item, "spex/duplicate-key", `Duplicate ${kind} key "${key}"${parent}.`);
      }
      seen.add(item.name);
      keys.add(key);
    }
  }
  function rules(items: Rule[], kind: string, parent = "") {
    names(items, kind, parent);
    for (const rule of items) {
      if (kind !== "out-of-scope item" && rule.until !== undefined) {
        report(
          rule,
          "spex/unexpected-until",
          `Only out-of-scope items can have an until condition: "${rule.name}"${parent}.`,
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
  rules(spec.policies ?? [], "policy");
  names(spec.capabilities ?? [], "capability");
  for (const capability of spec.capabilities ?? []) {
    if (!capability.rules.length) {
      report(capability, "spex/empty-capability", `Capability "${capability.name}" has no rules.`);
    }
    rules(capability.rules, "rule", ` in "${capability.name}"`);
  }
  rules(spec.outOfScope ?? [], "out-of-scope item");
  return diagnostics;
}

export async function collect(
  config: Config,
  root: string,
  selected: readonly Section[] = Struct.keys(Spec.fields),
  declare?: PluginContext["declare"],
): Promise<CheckedSpec> {
  const locations: Locations = new WeakMap();
  const issues: Diagnostic[] = [];
  const context: PluginContext = {
    report: (diagnostic) => issues.push(diagnostic),
    locate: (item, location) => locations.set(item, location),
    ...(declare && { declare }),
  };
  const parts: Spec[] = [];
  for (const plugin of config.plugins) {
    const sections = selected.filter((section) => plugin.sections.includes(section));
    if (!sections.length) continue;
    try {
      const part = await plugin.read(root, context, sections);
      parts.push(Struct.pick(part, sections));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const file =
        error instanceof Error && "path" in error && typeof error.path === "string"
          ? error.path
          : undefined;
      issues.push({
        code: "spex/plugin-error",
        message: `${sections.join(", ")}: ${message}`,
        ...(file && { location: { file } }),
      });
    }
  }
  const spec: Record<string, unknown> = {};
  for (const section of selected) {
    const groups = parts
      .filter((part) => Object.hasOwn(part, section))
      .map((part) => part[section]);
    if (groups.length)
      spec[section] = groups.every(Array.isArray)
        ? groups.flat()
        : groups.find((group) => !Array.isArray(group));
  }
  const checked = validate(spec, locations);
  if (Result.isFailure(checked)) issues.unshift(...checked.failure);
  return issues.length ? Result.fail(issues) : checked;
}
