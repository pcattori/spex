import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

const prose = Schema.String.pipe(Schema.optionalKey, Schema.mutableKey);
const named = { name: Schema.mutableKey(Schema.String), key: prose };
const todo = Schema.Literal(true).pipe(Schema.optionalKey, Schema.mutableKey);

const Term = Schema.Struct({
  ...named,
  definition: Schema.mutableKey(Schema.String),
  avoid: prose,
});
const Example = Schema.Struct({ ...named, todo });
const Rule = Schema.Struct({
  ...named,
  description: prose,
  examples: Schema.Array(Example).pipe(Schema.mutable, Schema.mutableKey),
  todo,
  until: prose,
});
const Capability = Schema.Struct({
  ...named,
  description: prose,
  rules: Schema.Array(Rule).pipe(Schema.mutable, Schema.mutableKey),
});

export const Spec = Schema.Struct({
  terms: Schema.Array(Term).pipe(Schema.mutable, Schema.optionalKey, Schema.mutableKey),
  policies: Schema.Array(Rule).pipe(Schema.mutable, Schema.optionalKey, Schema.mutableKey),
  capabilities: Schema.Array(Capability).pipe(
    Schema.mutable,
    Schema.optionalKey,
    Schema.mutableKey,
  ),
  outOfScope: Schema.Array(Rule).pipe(Schema.mutable, Schema.optionalKey, Schema.mutableKey),
});

export type Spec = typeof Spec.Type;
export type Term = typeof Term.Type;
export type Example = typeof Example.Type;
export type Rule = typeof Rule.Type;
export type Capability = typeof Capability.Type;

export type Section = keyof Spec;
export interface Declaration {
  type: "term" | "capability" | "policy" | "outOfScope";
  name: string;
  line: number;
  hash: string;
}
export type Files = Record<string, Declaration[]>;

type Read = (
  root: string,
  context: PluginContext,
  selected: readonly Section[],
) => Spec | Promise<Spec>;

const Plugin = Schema.Struct({
  sections: Schema.Array(Schema.Literals(Struct.keys(Spec.fields))),
  read: Schema.declare((value): value is Read => typeof value === "function", {
    expected: "a plugin read function",
  }),
});
export type Plugin = typeof Plugin.Type;

export const Config = Schema.Struct({
  plugins: Schema.Array(Plugin),
});

export type Config = typeof Config.Type;

export interface PluginContext {
  report: (diagnostic: Diagnostic) => void;
  locate: (item: object, location: Location) => void;
  declare?: (file: string, declaration: Declaration) => void;
}

export interface Diagnostic {
  code: string;
  message: string;
  path?: readonly PropertyKey[];
  location?: Location | { file: string };
}

export interface Location {
  file: string;
  line: number;
  column: number;
}
