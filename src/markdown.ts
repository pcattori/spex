import { readFileSync } from "node:fs";
import path from "node:path";

import type { Adapter, Capability, Rule, Spec, Term } from "./core/model.ts";
import { paragraphs } from "./core/source.ts";

/** Reads a hand-written glossary in the spec skill's format. */
export function terms(file: string): Adapter<Term[]> {
  return (root) => readGlossary(lines(path.resolve(root, file)));
}

/**
 * Reads hand-written behavior in the spec skill's format. Indented prose under
 * a rule can't be told apart from its examples, so it's all read as the rule's
 * description.
 */
export function capabilities(file: string): Adapter<Capability[]> {
  return (root) => readBehavior(lines(path.resolve(root, file)));
}

/** Reads hand-written limits in the spec skill's format. */
export function limits(file: string): Adapter<Rule[]> {
  return (root) => readRules(lines(path.resolve(root, file)));
}

function lines(file: string): string[] {
  return readFileSync(file, "utf8").split("\n");
}

function readGlossary(text: string[]): Term[] {
  return text
    .join("\n")
    .split(/\n\s*\n/u)
    .flatMap((block) => {
      const match = /^\*\*(.+?)\*\*:\s*([\s\S]*)$/u.exec(block.trim());
      if (!match) {
        return [];
      }
      const [, name = "", rest = ""] = match;
      const [definition = "", avoid] = rest.split(/^_Avoid_:\s*/mu);
      return [
        {
          name,
          definition: paragraphs([definition]) ?? "",
          ...(avoid ? { avoid: paragraphs([avoid]) ?? avoid } : {}),
        },
      ];
    });
}

function readBehavior(text: string[]): Capability[] {
  const result: Capability[] = [];
  let start = 0;
  text.forEach((line, index) => {
    if (line.startsWith("## ") || index === text.length - 1) {
      const last = result.at(-1);
      if (last) {
        last.rules = readRules(text.slice(start, index + 1));
      }
      if (line.startsWith("## ")) {
        result.push({ name: line.slice(3).trim(), rules: [] });
        start = index + 1;
      }
    }
  });
  return result;
}

function readRules(text: string[]): Rule[] {
  const rules: Rule[] = [];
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
    rules.push({
      name: title.replace(/\*\*.*$/u, "").replace(/\.$/u, ""),
      ...(description ? { description } : {}),
      examples: [],
      ...(until ? { until } : {}),
    });
    title = undefined;
    body = [];
  }
  for (const line of text) {
    if (line.startsWith("- **")) {
      finish();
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
    out.push(`  ${sentence(example.name)}${example.todo ? " _Not built yet._" : ""}`, "");
  }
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
