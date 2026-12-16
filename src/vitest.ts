import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { TestCase, TestModule, TestSuite } from "vitest/node";

import type {
  PluginContext,
  Example,
  Location,
  Rule,
  Section,
  Plugin,
  Spec,
} from "./core/model.ts";
import {
  declarationType,
  matches,
  parse,
  spexTags,
  type Doc,
  type FileOptions,
  type Span,
} from "./core/source.ts";

interface Node {
  name: string;
  doc: Doc | undefined;
  todo: boolean;
  skipped: boolean;
  location: Location;
  /** Undefined for a test. */
  children: Node[] | undefined;
  /** Groups the rows of one `.each` call, which are its children. */
  each?: true;
}

export default function vitest(options: FileOptions): Plugin {
  return {
    sections: ["rules", "capabilities", "outOfScope"],
    async read(root, context, selected) {
      const files = matches(root, options);
      const modules = await collect(root, files);
      const spec: Spec = {};
      for (const file of files) {
        const nodes = modules.get(file);
        if (!nodes)
          throw Object.assign(new Error("Vitest did not collect this file."), { path: file });
        for (const node of nodes) readDeclaration(node, spec, context, selected);
      }
      return spec;
    },
  };
}

function readDeclaration(
  node: Node,
  spec: Spec,
  context: PluginContext,
  selected: readonly Section[],
) {
  const type = declarationType(node.doc, context, node.location);
  if (!type || !node.doc) {
    // Rows share their call's TSDoc, already read above.
    if (node.each) return;
    for (const child of node.children ?? []) readDeclaration(child, spec, context, selected);
    return;
  }
  if (type === "term") {
    context.report({
      code: "spex/unexpected-tag",
      message: "Unexpected @spex term on a Vitest task.",
      location: node.location,
    });
    return;
  }
  let name = node.name;
  if (type === "capability") {
    if (!selected.includes("capabilities")) return;
    if (!node.children || node.each) {
      context.report({
        code: "vitest/unexpected-test",
        message: "A capability must be a suite.",
        location: node.location,
      });
      return;
    }
    const capability = {
      name: node.name,
      ...spexTags(node.doc, context, node.location, type),
      ...description(node.doc),
      rules: node.children.flatMap((child) => rule(child, context) ?? []),
    };
    locate(context, node, capability);
    (spec.capabilities ??= []).push(capability);
  } else {
    const section = type === "rule" ? "rules" : "outOfScope";
    if (!selected.includes(section)) return;
    const item = rule(node, context, type);
    if (!item) return;
    (spec[section] ??= []).push(item);
    name = item.name;
  }
  context.declare?.(node.location.file, {
    type,
    name,
    line: node.location.line,
    hash: node.doc.hash(),
  });
}

/**
 * Collects test files without running any test, as trees of suites and tests
 * with the TSDoc written above each.
 */
async function collect(root: string, files: string[]): Promise<Map<string, Node[]>> {
  // The project's own Vitest, so its test files register with the runner that collects them.
  const vitest: typeof import("vitest/node") = await import(
    pathToFileURL(createRequire(path.join(root, "package.json")).resolve("vitest/node")).href
  );
  const collector = await vitest.createVitest({
    root,
    watch: false,
    reporters: [],
    includeTaskLocation: true,
  });
  try {
    const { testModules, unhandledErrors } = await collector.collect(files, { staticParse: false });
    if (unhandledErrors.length) throw new Error(unhandledErrors.map(String).join("; "));
    return new Map(testModules.map((module) => [module.moduleId, nodes(module)]));
  } finally {
    await collector.close();
  }
}

function nodes(module: TestModule): Node[] {
  const errors = module.errors();
  if (errors.length > 0) {
    throw Object.assign(new Error(errors.map((error) => error.message).join("; ")), {
      path: module.moduleId,
    });
  }
  const source = parse(module.moduleId);
  // Groups consecutive tests from the same `.each` call, which share its statement.
  function children(tasks: (TestCase | TestSuite)[]): Node[] {
    const nodes: Node[] = [];
    let call: Span | undefined;
    for (const task of tasks) {
      const statement =
        task.location && source.statementAt(task.location.line, task.location.column);
      const item = node(task, statement);
      const group = nodes.at(-1);
      if (task.type === "test" && task.options.each) {
        if (group?.each && statement && call === statement) group.children?.push(item);
        else nodes.push({ ...item, todo: false, skipped: false, children: [item], each: true });
        call = statement;
      } else {
        nodes.push(item);
        call = undefined;
      }
    }
    return nodes;
  }
  function node(task: TestCase | TestSuite, statement: Span | undefined): Node {
    return {
      name: task.name,
      doc: statement === undefined ? undefined : source.docAt(statement),
      todo: task.options.mode === "todo",
      skipped: task.options.mode === "skip",
      location: {
        file: module.moduleId,
        line: task.location?.line ?? 1,
        column: task.location?.column ?? 1,
      },
      children: task.type === "suite" ? children(task.children.array()) : undefined,
    };
  }
  return children(module.children.array());
}

function locate(context: PluginContext, node: Node, item: object) {
  context.locate(item, node.location);
  if (node.skipped && !node.children?.length) {
    context.report({
      code: "vitest/skipped",
      message: `"${node.name}" is skipped. Use todo for pending behavior.`,
      location: node.location,
    });
  }
}

function rule(
  node: Node,
  context: PluginContext,
  kind: "capability rule" | "rule" | "outOfScope" = "capability rule",
): Rule | undefined {
  const tags = spexTags(node.doc, context, node.location, kind, node.each);
  if (node.each && !tags.name) {
    context.report({
      code: "vitest/unnamed-each",
      message: "Name this .each rule with @spexName.",
      location: node.location,
    });
    return undefined;
  }
  const rule: Rule = {
    name: node.name,
    ...tags,
    ...description(node.doc),
    ...(node.todo && { todo: true }),
    examples: [],
  };
  locate(context, node, rule);
  // An `.each` rule's rows share its TSDoc, so they carry no tags of their own.
  const examples = node.each
    ? (node.children ?? []).map((row) => ({ ...row, doc: undefined }))
    : (node.children ?? []).flatMap((child) => (child.each ? (child.children ?? []) : [child]));
  for (const child of examples) {
    if (child.children) {
      context.report({
        code: "vitest/unexpected-suite",
        message: `Expected an example, found suite "${child.name}".`,
        location: child.location,
      });
      continue;
    }
    const example: Example = {
      name: child.name,
      ...spexTags(child.doc, context, child.location, "example"),
      ...(child.todo && { todo: true }),
    };
    locate(context, child, example);
    rule.examples.push(example);
  }
  return rule;
}

function description(doc: Doc | undefined): { description?: string } {
  return doc?.description ? { description: doc.description } : {};
}
