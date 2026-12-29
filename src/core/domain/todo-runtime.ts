import type { TurnResult } from "./conversation.ts";
import type { TurnRequest } from "./ports.ts";
import type { AgentTurnScope, SessionTool } from "./sessions.ts";

type Invoke = (input: TurnRequest) => Promise<TurnResult>;

// A separately installed CLI may predate isolated item sessions. Never send
// item text through an unrecognized runtime's generic runTurn. Bind the actual
// implementation, not a flag that survives copying or replacing its methods.
const key = Symbol.for("pi-roundtable.todo-runtime.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, Invoke> } =
	globalThis;
const runtimes = realm[key] ?? new WeakMap<object, Invoke>();
if (!realm[key]) Object.defineProperty(realm, key, { value: runtimes });

// v1 isolated turns existed before Pi could select and redact the ledger tool.
// Keep that binding for older plugins, but require both halves of the new
// contract across package copies. A tool name alone is not an attestation.
const toolKey = Symbol.for("pi-roundtable.todo-tool.v1");
interface TodoSupport {
	hosts: WeakSet<object>;
	tools: WeakSet<SessionTool>;
}
const shared: typeof globalThis & { [toolKey]?: TodoSupport } = globalThis;
export const todoSupport: TodoSupport = shared[toolKey] ?? {
	hosts: new WeakSet(),
	tools: new WeakSet(),
};
if (!shared[toolKey])
	Object.defineProperty(shared, toolKey, { value: todoSupport });

// An older CLI may isolate item turns yet not know to redact task_todo.
const bookKey = Symbol.for("pi-roundtable.coordinator-todo.v1");
interface CoordinatorSupport extends TodoSupport {
	// During Pi session preparation the runtime has no running turn to stop.
	itemSignals: WeakMap<AgentTurnScope, AbortSignal>;
}
const bookRealm: typeof globalThis & { [bookKey]?: CoordinatorSupport } =
	globalThis;
export const coordinatorSupport: CoordinatorSupport = bookRealm[bookKey] ?? {
	hosts: new WeakSet(),
	tools: new WeakSet(),
	itemSignals: new WeakMap(),
};
if (!bookRealm[bookKey])
	Object.defineProperty(bookRealm, bookKey, { value: coordinatorSupport });

// A runtime that predates checks isolates the turn and then offers it no tool. Never start one there.
const checkKey = Symbol.for("pi-roundtable.task-check.v1");
const checkRealm: typeof globalThis & { [checkKey]?: TodoSupport } = globalThis;
export const checkSupport: TodoSupport = checkRealm[checkKey] ?? {
	hosts: new WeakSet(),
	tools: new WeakSet(),
};
if (!checkRealm[checkKey])
	Object.defineProperty(checkRealm, checkKey, { value: checkSupport });

export function bindTodoRuntime(runtime: { runTurn: Invoke }) {
	runtimes.set(runtime, runtime.runTurn.bind(runtime));
	todoSupport.hosts.add(runtime);
	coordinatorSupport.hosts.add(runtime);
	checkSupport.hosts.add(runtime);
}

export function todoRuntime(runtime: object) {
	return runtimes.get(runtime);
}
