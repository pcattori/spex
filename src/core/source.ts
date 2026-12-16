import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseSync, Visitor, type Comment, type Program } from "oxc-parser";

import type { PluginContext, Location } from "./model.ts";

export interface FileOptions {
  include: readonly string[];
}

export function matches(root: string, { include }: FileOptions): string[] {
  if (!include.length) throw new Error("Expected at least one pattern in include.");
  const files = new Set<string>();
  for (const pattern of include) {
    const matches = globSync(pattern, { cwd: root, exclude: ["**/node_modules/**"] });
    if (!matches.length) throw new Error(`No files matched "${pattern}".`);
    for (const file of matches) files.add(path.resolve(root, file));
  }
  return [...files].sort();
}

/** A TSDoc comment's prose, as paragraphs, and its tags by name. */
export interface Doc {
  description?: string;
  tags: Map<string, string>;
}

export function declarationType(doc: Doc | undefined, context: PluginContext, location: Location) {
  const type = doc?.tags.get("spex");
  if (type === "term" || type === "policy" || type === "capability" || type === "outOfScope")
    return type;
  if (type !== undefined) {
    context.report({
      code: "spex/unknown-type",
      message: `Unknown @spex declaration type "${type}".`,
      location,
    });
  } else if (doc && [...doc.tags.keys()].some((tag) => tag.startsWith("spex"))) {
    context.report({
      code: "spex/missing-type",
      message: "Expected an @spex declaration before its metadata.",
      location,
    });
  }
  return undefined;
}

const tags = {
  spexKey: "key",
  spexName: "name",
  spexAvoid: "avoid",
  spexUntil: "until",
} as const;

export function spexTags(
  doc: Doc | undefined,
  context: PluginContext,
  location: Location,
  kind: "term" | "capability" | "policy" | "outOfScope" | "rule" | "example",
) {
  const fields: Partial<Record<(typeof tags)[keyof typeof tags], string>> = {};
  if (!doc) return fields;
  for (const [tag, value] of doc.tags) {
    if (!tag.startsWith("spex")) continue;
    if (tag === "spex") {
      if (kind === "rule" || kind === "example")
        context.report({
          code: "spex/unexpected-tag",
          message: `Unexpected @spex on ${kind}.`,
          location,
        });
      continue;
    }
    if (!Object.hasOwn(tags, tag)) {
      context.report({ code: "spex/unknown-tag", message: `Unknown tag @${tag}.`, location });
      continue;
    }
    const field = tags[tag as keyof typeof tags];
    const allowed = field === "until" ? kind === "outOfScope" : field === "key" || kind === "term";
    if (!allowed) {
      context.report({
        code: "spex/unexpected-tag",
        message: `Unexpected @${tag} on ${kind}.`,
        location,
      });
      continue;
    }
    fields[field] = value;
  }
  return fields;
}

/** A parsed TypeScript file whose nodes can be looked up with their TSDoc. */
export interface Source {
  program: Program;
  locationAt: (offset: number) => Location;
  /** The TSDoc directly above the node starting at `offset`. */
  docAt: (offset: number) => Doc | undefined;
  /** The start of the innermost statement around a 1-based line and column. */
  statementAt: (line: number, column: number) => number | undefined;
}

export function parse(file: string): Source {
  const text = readFileSync(file, "utf8");
  const { program, comments, errors } = parseSync(file, text);
  if (errors.length > 0) {
    throw Object.assign(new Error(errors.map((error) => error.message).join("; ")), { path: file });
  }
  const docs = comments.filter(
    (comment) => comment.type === "Block" && comment.value.startsWith("*"),
  );
  const statements: { start: number; end: number }[] = [];
  // Visited in source order, so each statement comes after the ones around it.
  new Visitor({
    ExpressionStatement({ start, end }) {
      statements.push({ start, end });
    },
  }).visit(program);
  const lineStarts = [0, ...Array.from(text.matchAll(/\n/gu), (match) => match.index + 1)];

  return {
    program,
    locationAt(offset) {
      const index = lineStarts.findLastIndex((start) => start <= offset);
      return { file, line: index + 1, column: offset - (lineStarts[index] ?? 0) + 1 };
    },
    docAt(offset) {
      const comment = docs.findLast((candidate) => candidate.end <= offset);
      return comment && text.slice(comment.end, offset).trim() === ""
        ? parseDoc(comment)
        : undefined;
    },
    statementAt(line, column) {
      const offset = (lineStarts[line - 1] ?? 0) + column - 1;
      return statements.findLast(({ start, end }) => start <= offset && offset < end)?.start;
    },
  };
}

function parseDoc(comment: Comment): Doc {
  const lines = comment.value
    .slice(1)
    .split("\n")
    .map((line) => line.replace(/^\s*(?:\*\s?)?/u, "").trimEnd());
  const tags = new Map<string, string>();
  const prose: string[] = [];
  let tag: string | undefined;
  for (const line of lines) {
    const match = /^@(\S+)\s*(.*)$/u.exec(line);
    if (match) {
      tag = match[1] ?? "";
      tags.set(
        tag,
        tag === "spex" && tags.has(tag) ? `${tags.get(tag)} and ${match[2]}` : (match[2] ?? ""),
      );
    } else if (tag === undefined) {
      prose.push(line);
    } else if (line !== "") {
      tags.set(tag, `${tags.get(tag)} ${line}`.trim());
    }
  }
  const description = paragraphs(prose);
  return description ? { description, tags } : { tags };
}

/** Joins wrapped lines, keeping blank lines as paragraph breaks. */
export function paragraphs(lines: string[]): string | undefined {
  const text = lines
    .join("\n")
    .split(/\n\s*\n/u)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" "),
    )
    .filter(Boolean)
    .join("\n\n");
  return text || undefined;
}
