import type { TurnResult } from "./conversation.ts";
import type { TurnRequest } from "./ports.ts";

type Invoke = (input: TurnRequest) => Promise<TurnResult>;

// A separately installed CLI may predate isolated item sessions. Never send
// item text through an unrecognized runtime's generic runTurn. Bind the actual
// implementation, not a flag that survives copying or replacing its methods.
const key = Symbol.for("pi-roundtable.todo-runtime.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, Invoke> } =
	globalThis;
const runtimes = realm[key] ?? new WeakMap<object, Invoke>();
if (!realm[key]) Object.defineProperty(realm, key, { value: runtimes });

export function bindTodoRuntime(runtime: { runTurn: Invoke }) {
	runtimes.set(runtime, runtime.runTurn.bind(runtime));
}

export function todoRuntime(runtime: object) {
	return runtimes.get(runtime);
}
