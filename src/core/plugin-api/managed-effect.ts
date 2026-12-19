import { isDeepStrictEqual } from "node:util";
import { PluginError } from "../kernel/errors.ts";
import type { ToolTurn } from "./define.ts";

type Effect = NonNullable<ToolTurn["managed"]>;

// The actual validated input is private to this invocation. Never key a grant
// by a model-provided id, a card id, or the serialized arguments.
const pending = new WeakMap<
	object,
	{ name: string; id: string; proof: Effect } | null
>();

export function takeEffect(input: object, name: string, id: string) {
	const entry = pending.get(input);
	if (entry === undefined) return;
	if (!entry || entry.name !== name || entry.id !== id)
		throw new PluginError("Invalid managed tool invocation");
	pending.set(input, null);
	return entry.proof;
}

/** Only the runtime can issue this proof. Claims and admission happen outside
 * it; verification rechecks policy, never opens another transaction or prompt. */
export async function withinEffect<T>(
	input: object,
	name: string,
	id: string,
	{ target, provider }: Pick<Effect, "target" | "provider">,
	current: () => boolean,
	verify: () => Promise<boolean>,
	run: () => Promise<T>,
): Promise<T> {
	if (pending.has(input)) throw new PluginError("Reused managed tool input");
	const original = structuredClone(input);
	let live = true;
	const valid = () => {
		try {
			return live && isDeepStrictEqual(original, input) && current();
		} catch {
			return false;
		}
	};
	const proof = Object.freeze({
		target,
		provider,
		current: valid,
		async verify() {
			try {
				return valid() && (await verify()) && valid();
			} catch {
				return false;
			}
		},
	});
	pending.set(input, { name, id, proof });
	try {
		return await run();
	} finally {
		live = false;
		pending.set(input, null);
	}
}
