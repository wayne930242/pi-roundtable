import { isLedgerTool } from "./task-tool-names.ts";

/**
 * The names `defineTool` marked private. A call that ends before its tool can say whose data it
 * holds leaves only its name. A plugin may bring its own copy of the package; both share this set.
 */
const key = Symbol.for("pi-roundtable.private-tools.v1");
const realm: typeof globalThis & { [key]?: Set<string> } = globalThis;
const marked: Set<string> = realm[key] ?? new Set();
if (!realm[key]) Object.defineProperty(realm, key, { value: marked });

export function markPrivateTool(name: string): void {
	marked.add(name);
}

/** Whether a plugin defined the tool with `private: true`. */
export function isMarkedPrivate(name: string): boolean {
	return marked.has(name);
}

/**
 * Whether the tool's arguments and results are one person's: a tool a plugin defined with
 * `private: true`, or one of the task ledger's.
 */
export function isPrivateTool(name: string): boolean {
	return isMarkedPrivate(name) || isLedgerTool(name);
}

/**
 * What a private tool's call and result record of whose data they hold, so they stay hidden
 * from everyone else after the plugin is gone and its names are marked no longer.
 */
export interface PrivateSeal {
	/** The principal who may read them; absent for no one. */
	privateTo?: string;
	/** The host's own turns, such as a Webhook post's, may read them too. */
	host?: true;
	sealed: true;
}

// pi-lens-ignore: no-unknown-parameters — a session's stored JSON; this is where it is read
export function readSeal(value: unknown): PrivateSeal | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { sealed, privateTo, host } = value as Record<string, unknown>;
	if (sealed !== true) return undefined;
	return {
		...(typeof privateTo === "string" ? { privateTo } : {}),
		...(host === true ? { host } : {}),
		sealed: true,
	};
}

/** The seal a tool call carries in the answer that made it, when one was put on it. */
export function callSeal(call: object): PrivateSeal | undefined {
	return "seal" in call ? readSeal(call.seal) : undefined;
}

/** Whether the message makes a sealed call, or is the sealed result of one. */
export function holdsSeal(message: {
	role: string;
	content?: unknown;
	details?: unknown;
}): boolean {
	if (message.role === "toolResult")
		return readSeal(message.details) !== undefined;
	return (
		message.role === "assistant" &&
		Array.isArray(message.content) &&
		message.content.some(
			(part: unknown) =>
				typeof part === "object" &&
				part !== null &&
				callSeal(part) !== undefined,
		)
	);
}

/** The seal of what holds the data of both: only who may read each may read it. */
export function joinedSeal(a: PrivateSeal, b: PrivateSeal): PrivateSeal {
	return {
		...(a.privateTo !== undefined && a.privateTo === b.privateTo
			? { privateTo: a.privateTo }
			: {}),
		...(a.host && b.host ? { host: true } : {}),
		sealed: true,
	};
}
