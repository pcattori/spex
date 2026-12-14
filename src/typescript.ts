import path from "node:path";

import type { Adapter, AdapterContext, Term } from "./core/model.ts";
import { parse } from "./core/source.ts";

/**
 * Reads every export of a domain module as a term. The name comes from the
 * identifier (`KeyAlgorithmSlot` is "Key Algorithm Slot") unless `@name` gives
 * one, the definition from its TSDoc, and `@avoid` lists competing names. A
 * schema and its inferred type share a name, so they're one term.
 */
export function terms(file: string): Adapter<Term[]> {
  return (root, context) => readTerms(path.resolve(root, file), context);
}

function readTerms(file: string, context?: AdapterContext): Term[] {
  const source = parse(file);
  const byIdentifier = new Map<string, Term>();
  const documented = new Set<string>();
  for (const node of source.program.body) {
    if (!node.type.startsWith("Export")) continue;
    const location = source.locationAt(node.start);
    const declaration = node.type === "ExportNamedDeclaration" && node.declaration;
    if (
      declaration &&
      declaration.type === "VariableDeclaration" &&
      declaration.declarations.length > 1
    ) {
      context?.report({
        code: "typescript/multiple-declarations",
        message: "Export each term separately so its documentation is unambiguous.",
        location,
      });
      continue;
    }
    const identifier =
      declaration && declaration.type === "VariableDeclaration" && declaration.kind === "const"
        ? declaration.declarations[0]?.id
        : declaration &&
            (declaration.type === "TSTypeAliasDeclaration" ||
              declaration.type === "TSInterfaceDeclaration")
          ? declaration.id
          : undefined;
    if (identifier?.type !== "Identifier") {
      context?.report({
        code: "typescript/unsupported-export",
        message: "Expected a named type, interface, or const schema export.",
        location,
      });
      continue;
    }
    const doc = source.docAt(node.start);
    if (doc && documented.has(identifier.name)) {
      context?.report({
        code: "typescript/ambiguous-documentation",
        message: `Document only one declaration of "${identifier.name}".`,
        location,
      });
    }
    if (doc) documented.add(identifier.name);
    if (byIdentifier.has(identifier.name) && !doc) continue;
    const avoid = doc?.tags.get("avoid");
    const term = {
      name: doc?.tags.get("name") ?? words(identifier.name),
      definition: doc?.description ?? "",
      ...(avoid === undefined ? {} : { avoid }),
    };
    context?.locate(term, location);
    byIdentifier.set(identifier.name, term);
  }
  return [...byIdentifier.values()];
}

function words(identifier: string): string {
  return identifier.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu)?.join(" ") ?? identifier;
}
