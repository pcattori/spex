import path from "node:path";

import type { Adapter, Term } from "./core/model.ts";
import { parse } from "./core/source.ts";

/**
 * Reads every export of a domain module as a term. The name comes from the
 * identifier (`KeyAlgorithmSlot` is "Key Algorithm Slot") unless `@name` gives
 * one, the definition from its TSDoc, and `@avoid` lists competing names. A
 * schema and its inferred type share a name, so they're one term.
 */
export function terms(file: string): Adapter<Term[]> {
  return (root) => readTerms(path.resolve(root, file));
}

function readTerms(file: string): Term[] {
  const source = parse(file);
  const byIdentifier = new Map<string, Term>();
  for (const node of source.program.body) {
    if (node.type !== "ExportNamedDeclaration" || !node.declaration) {
      continue;
    }
    const { declaration } = node;
    const identifier =
      declaration.type === "VariableDeclaration"
        ? declaration.declarations[0]?.id
        : "id" in declaration
          ? declaration.id
          : undefined;
    if (identifier?.type !== "Identifier") {
      continue;
    }
    const doc = source.docAt(node.start);
    const known = byIdentifier.get(identifier.name);
    if (known?.definition || (known && !doc)) {
      continue;
    }
    const avoid = doc?.tags.get("avoid");
    byIdentifier.set(identifier.name, {
      name: doc?.tags.get("name") ?? words(identifier.name),
      definition: doc?.description ?? "",
      ...(avoid === undefined ? {} : { avoid }),
    });
  }
  return [...byIdentifier.values()];
}

function words(identifier: string): string {
  return identifier.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu)?.join(" ") ?? identifier;
}
