import * as Schema from "effect/Schema";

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
  capabilities: Schema.Array(Capability).pipe(
    Schema.mutable,
    Schema.optionalKey,
    Schema.mutableKey,
  ),
  limits: Schema.Array(Rule).pipe(Schema.mutable, Schema.optionalKey, Schema.mutableKey),
});

export type Spec = typeof Spec.Type;
export type Term = typeof Term.Type;
export type Example = typeof Example.Type;
export type Rule = typeof Rule.Type;
export type Capability = typeof Capability.Type;

/** Where each section of a package's spec comes from. */
export const Config = Schema.Struct({
  terms: adapter<Term[]>(),
  capabilities: adapter<Capability[]>(),
  limits: adapter<Rule[]>(),
});

export type Config = typeof Config.Type;

function adapter<T>() {
  return Schema.declare((value): value is Adapter<T> => typeof value === "function", {
    expected: "an adapter function",
  }).pipe(Schema.optionalKey, Schema.mutableKey);
}

/** Reads one section of a spec from the package at `root`. */
export interface Adapter<T> {
  (root: string, context?: AdapterContext): T | Promise<T>;
  readonly files?: readonly string[];
}

export interface AdapterContext {
  report: (diagnostic: Diagnostic) => void;
  locate: (item: object, location: Location) => void;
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
