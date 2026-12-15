import { readFileSync } from "node:fs";
import path from "node:path";

import type { Change, Item } from "./core/diff.ts";
import type { Adapter, AdapterContext, Capability, Rule, Spec, Term } from "./core/model.ts";
import { fileAdapter, paragraphs } from "./core/source.ts";

/** Reads a hand-written glossary in the spec skill's format. */
export function terms(file: string): Adapter<Term[]> {
  return fileAdapter(file, (root, context) => readGlossary(path.resolve(root, file), context));
}

/**
 * Reads hand-written behavior in the spec skill's format. Indented prose under
 * a rule can't be told apart from its examples, so it's all read as the rule's
 * description.
 */
export function capabilities(file: string): Adapter<Capability[]> {
  return fileAdapter(file, (root, context) => readBehavior(path.resolve(root, file), context));
}

/** Reads hand-written limits in the spec skill's format. */
export function limits(file: string): Adapter<Rule[]> {
  return fileAdapter(file, (root, context) => {
    const absolute = path.resolve(root, file);
    return readRules(lines(absolute), absolute, context);
  });
}

function lines(file: string): string[] {
  return readFileSync(file, "utf8").split("\n");
}

function readGlossary(file: string, context?: AdapterContext): Term[] {
  const result: Term[] = [];
  const text = lines(file);
  for (let start = 0; start < text.length; start++) {
    if (!text[start]?.trim()) continue;
    let end = start + 1;
    while (text[end]?.trim()) end++;
    const block = text.slice(start, end).join("\n");
    const line = start + 1;
    start = end - 1;
    const match = /^\*\*(.+?)\*\*:\s*([\s\S]*)$/u.exec(block.trim());
    if (!match) continue;
    const [, name = "", rest = ""] = match;
    const [definition = "", avoid] = rest.split(/^_Avoid_:\s*/mu);
    const term = {
      name,
      definition: paragraphs([definition]) ?? "",
      ...(avoid ? { avoid: paragraphs([avoid]) ?? avoid } : {}),
    };
    context?.locate(term, { file, line, column: 1 });
    result.push(term);
  }
  return result;
}

function readBehavior(file: string, context?: AdapterContext): Capability[] {
  const text = lines(file);
  const result: Capability[] = [];
  let start = 0;
  text.forEach((line, index) => {
    if (line.startsWith("## ") || index === text.length - 1) {
      const last = result.at(-1);
      if (last) {
        last.rules = readRules(text.slice(start, index + 1), file, context, start);
      }
      if (line.startsWith("## ")) {
        const capability = { name: line.slice(3).trim(), rules: [] };
        context?.locate(capability, { file, line: index + 1, column: 1 });
        result.push(capability);
        start = index + 1;
      }
    }
  });
  return result;
}

function readRules(text: string[], file: string, context?: AdapterContext, offset = 0): Rule[] {
  const rules: Rule[] = [];
  let start = 0;
  let title: string | undefined;
  let body: string[] = [];
  function finish(): void {
    if (title === undefined) {
      return;
    }
    const prose = body.join("\n").split(/\n\s*\n/u);
    const untilIndex = prose.findIndex((paragraph) => paragraph.trim().startsWith("_Until:_"));
    const until = paragraphs([prose[untilIndex]?.trim().slice("_Until:_".length) ?? ""]);
    const description = paragraphs(
      prose
        .filter((_, index) => index !== untilIndex)
        .join("\n\n")
        .split("\n"),
    );
    const rule = {
      name: title.replace(/\*\*.*$/u, "").replace(/\.$/u, ""),
      ...(description ? { description } : {}),
      examples: [],
      ...(until ? { until } : {}),
    };
    context?.locate(rule, { file, line: start, column: 1 });
    rules.push(rule);
    title = undefined;
    body = [];
  }
  for (const [index, line] of text.entries()) {
    if (line.startsWith("- **")) {
      finish();
      start = offset + index + 1;
      title = line.slice(4);
    } else if (title !== undefined && !title.includes("**")) {
      title = `${title} ${line.trim()}`;
    } else if (title !== undefined && (line.startsWith("  ") || line.trim() === "")) {
      body.push(line);
    }
  }
  finish();
  return rules;
}

/** Renders a spec in the spec skill's Markdown format. */
export function render(spec: Spec): string {
  const out: string[] = [];
  if (spec.terms) {
    out.push("# Glossary", "");
    for (const term of spec.terms) {
      out.push(`**${term.name}**: ${term.definition || "_Undefined._"}`);
      if (term.avoid) {
        out.push(`_Avoid_: ${term.avoid}`);
      }
      out.push("");
    }
  }
  if (spec.capabilities) {
    out.push("# Behavior", "");
    for (const capability of spec.capabilities) {
      out.push(`## ${capitalize(capability.name)}`, "");
      if (capability.description) {
        out.push(capability.description, "");
      }
      out.push(...capability.rules.flatMap(renderRule));
    }
  }
  if (spec.limits) {
    out.push("# Limits", "", ...spec.limits.flatMap(renderRule));
  }
  return out.join("\n");
}

function renderRule(rule: Rule): string[] {
  const out = [`- **${sentence(rule.name)}**${rule.todo ? " _Not built yet._" : ""}`, ""];
  for (const paragraph of rule.description?.split("\n\n") ?? []) {
    out.push(`  ${paragraph}`, "");
  }
  for (const example of rule.examples) {
    out.push(`  - ${example.name}${example.todo ? " _Not built yet._" : ""}`);
  }
  if (rule.examples.length) out.push("");
  if (rule.until) {
    out.push(`  _Until:_ ${rule.until}`, "");
  }
  return out;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function sentence(text: string): string {
  const capitalized = capitalize(text);
  return /[.!?]$/u.test(capitalized) ? capitalized : `${capitalized}.`;
}

export function renderDiff(changes: Change[]): string {
  if (!changes.length) return "No spec changes.";
  const lines = ["```diff"];
  function write(sign: string, text: string, indent = "") {
    for (const line of text.split("\n")) lines.push(`${sign} ${indent}${line}`);
  }
  function item(sign: string, value: Item, indent = "") {
    write(sign, value.name, indent);
    const nested = `${indent}  `;
    if ("definition" in value) write(sign, value.definition, nested);
    if ("avoid" in value) write(sign, `Avoid: ${value.avoid}`, nested);
    if ("description" in value) write(sign, value.description, nested);
    if ("todo" in value) write(sign, "Not built yet.", nested);
    if ("rules" in value) for (const rule of value.rules) item(sign, rule, nested);
    if ("examples" in value) for (const example of value.examples) item(sign, example, nested);
    if ("until" in value) write(sign, `Until: ${value.until}`, nested);
  }
  const groups = Map.groupBy(changes, (change) => {
    const context = change.kind === "modified" ? change.path : change.path.slice(0, -1);
    return context.join(" › ");
  });
  for (const [context, group] of groups) {
    if (lines.length > 1) lines.push("");
    lines.push(`@@ ${context.replaceAll("\n", " ")} @@`);
    for (const change of group) {
      if (change.kind === "added") item("+", change.after);
      else if (change.kind === "removed") item("-", change.before);
      else {
        for (const [key, value] of Object.entries(change.before)) write("-", `${key}: ${value}`);
        for (const [key, value] of Object.entries(change.after)) write("+", `${key}: ${value}`);
      }
    }
  }
  lines.push("```");
  return lines.join("\n");
}
