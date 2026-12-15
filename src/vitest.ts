import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { TestCase, TestModule, TestSuite } from "vitest/node";

import type { Adapter, AdapterContext, Capability, Example, Location, Rule } from "./core/model.ts";
import { fileAdapter, parse, spexTags, type Doc } from "./core/source.ts";

interface Node {
  name: string;
  doc: Doc | undefined;
  todo: boolean;
  skipped: boolean;
  location: Location;
  /** Undefined for a test. */
  children: Node[] | undefined;
}

const limitsSuite = /^limits$/iu;

/**
 * Each top-level suite is a capability. A suite inside it is a rule whose tests
 * are its examples; a test inside it is a rule with no examples.
 */
export function capabilities(file: string): Adapter<Capability[]> {
  return fileAdapter(file, async (root, context) => {
    const result: Capability[] = [];
    for (const node of await tree(root, file)) {
      if (!node.children) {
        context?.report({
          code: "vitest/unexpected-test",
          message: `Test "${node.name}" must be inside a capability.`,
          location: node.location,
        });
      } else if (!limitsSuite.test(node.name)) {
        const capability = {
          name: node.name,
          ...spexTags(node.doc, context, node.location, "capability"),
          ...description(node.doc),
          rules: rules(node.children, context),
        };
        locate(context, node, capability);
        result.push(capability);
      }
    }
    return result;
  });
}

/** Each top-level suite or test is a limit, shaped like a rule. */
export function limits(file: string): Adapter<Rule[]> {
  return fileAdapter(file, async (root, context) => {
    const top = await tree(root, file);
    return rules(top.find((node) => limitsSuite.test(node.name))?.children ?? top, context);
  });
}

const batches = new Map<string, { files: Set<string>; trees: Promise<Map<string, Node[]>> }>();

// Starting Vitest is the slow part, so files asked for in the same tick are collected together.
function tree(root: string, file: string): Promise<Node[]> {
  const absolute = path.resolve(root, file);
  let batch = batches.get(root);
  if (!batch) {
    const files = new Set<string>();
    const trees = Promise.resolve().then(() => {
      batches.delete(root);
      return collect(root, [...files]);
    });
    batch = { files, trees };
    batches.set(root, batch);
  }
  batch.files.add(absolute);
  return batch.trees.then((trees) => {
    const result = trees.get(absolute);
    if (!result)
      throw Object.assign(new Error("Vitest did not collect this file."), { path: absolute });
    return result;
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
  function node(task: TestCase | TestSuite): Node {
    const statement = task.location && source.statementAt(task.location.line, task.location.column);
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
      children: task.type === "suite" ? task.children.array().map(node) : undefined,
    };
  }
  return module.children.array().map(node);
}

function locate(context: AdapterContext | undefined, node: Node, item: object) {
  context?.locate(item, node.location);
  if (node.skipped) {
    context?.report({
      code: "vitest/skipped",
      message: `"${node.name}" is skipped. Use todo for pending behavior.`,
      location: node.location,
    });
  }
}

function rules(children: Node[], context?: AdapterContext): Rule[] {
  return children.map((node) => {
    const rule: Rule = {
      name: node.name,
      ...spexTags(node.doc, context, node.location, "rule"),
      ...description(node.doc),
      ...(node.todo && { todo: true }),
      examples: [],
    };
    locate(context, node, rule);
    for (const child of node.children ?? []) {
      if (child.children) {
        context?.report({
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
  });
}

function description(doc: Doc | undefined): { description?: string } {
  return doc?.description ? { description: doc.description } : {};
}
