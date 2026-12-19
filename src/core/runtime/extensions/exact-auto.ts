import { isDeepStrictEqual } from "node:util";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { InvalidOperation } from "../approval-record.ts";
import type { PersonalReservations } from "../managed-reservations.ts";
import type { ConfirmationGate } from "./confirmation-gate.ts";
import { exactExecution } from "./exact-conditions.ts";
import type { ExactEvidence, ExactSource } from "./exact-held.ts";
import { heldCall } from "./hold-lookups.ts";

type Execute = ToolDefinition["execute"];
type Policy = ExactEvidence["policy"];

/** Pi carries one validated argument object from beforeToolCall through all later
 * hooks to execute. An automatic approval belongs to that object, not an id the
 * model can reuse. No decision made here is persisted or usable by a replay. */
type Guard = (
	run: () => ReturnType<Execute>,
	id: string,
	signal?: AbortSignal,
) => ReturnType<Execute>;
export class OriginalCalls {
	#active?: {
		tools: readonly string[];
		pending: WeakMap<
			object,
			{ tool: string; id: string; input: Record<string, unknown>; guard: Guard }
		>;
	};
	begin(tools: readonly string[]) {
		if (this.#active) throw new InvalidOperation();
		this.#active = { tools, pending: new WeakMap() };
		return () => {
			this.#active = undefined;
		};
	}
	wrap(
		name: string,
		execute: Execute,
		reservations?: PersonalReservations,
	): Execute {
		return async (id, args, signal, ...rest) => {
			const active = this.#active;
			const run = () => execute(id, args, signal, ...rest);
			if (!active?.tools.includes(name)) {
				// An earlier legacy hook may have waited behind another runtime's issuance.
				// Never insert an await between an exact grant's final checks and execution.
				if (reservations && !reservations.exact(id)) {
					if (!(await reservations.permitsExecution(name, args, id)))
						throw new Error("This call did not run. Do not retry it.");
					if (signal?.aborted) throw new InvalidOperation();
				}
				return run();
			}
			if (typeof args !== "object" || !args) throw new InvalidOperation();
			const call = active.pending.get(args);
			active.pending.delete(args);
			if (!call || call.tool !== name || call.id !== id)
				throw new InvalidOperation();
			const valid = () =>
				this.#active === active &&
				!signal?.aborted &&
				isDeepStrictEqual(args, call.input);
			if (!valid()) throw new InvalidOperation();
			return call.guard(
				() => {
					if (!valid()) throw new InvalidOperation();
					return run();
				},
				id,
				signal,
			);
		};
	}
	prepare(
		tool: string,
		id: string,
		input: Record<string, unknown>,
		guard: Guard,
	) {
		const active = this.#active;
		if (!active?.tools.includes(tool) || active.pending.has(input))
			throw new InvalidOperation();
		active.pending.set(input, {
			tool,
			id,
			input: structuredClone(input),
			guard,
		});
	}
}

export function prepareAuto(
	gate: ConfirmationGate,
	source: ExactSource,
	input: Record<string, unknown>,
	{ call, input: original, policy }: ExactEvidence,
	binding: { target: string; provider: string },
	current: () => boolean,
	matches: (fresh: Policy) => boolean,
	inspect: () => Promise<Policy | undefined>,
) {
	const approve = gate.automatic;
	const check = source.auto;
	if (!approve || !check || !source.original) return false;
	const held = heldCall(call.name, original, policy, policy.minTier);
	const card = { speakerOnly: !!policy.speakerOnly };
	const candidate = approve(held, { ...card, preview: true });
	if (!candidate) return false;
	source.original.prepare(
		call.name,
		call.id,
		input,
		async (run, id, signal) => {
			const valid = () =>
				id === call.id &&
				gate.automatic === approve &&
				!signal?.aborted &&
				!policy.supersede?.aborted &&
				isDeepStrictEqual(input, original) &&
				current();
			// Only a negative proof before entry can certify that this call did not run.
			const refused = Symbol();
			try {
				if (!valid()) throw new InvalidOperation();
				const allowed = await check(structuredClone(original));
				const requireProof = () => {
					if (!allowed?.()) throw refused;
				};
				requireProof();
				if (!valid()) throw new InvalidOperation();
				const fresh = await inspect();
				if (
					!fresh ||
					fresh.supersede?.aborted ||
					!matches(fresh) ||
					(source.available && !(await source.available(original)))
				)
					throw new InvalidOperation();
				requireProof();
				if (!valid()) throw new InvalidOperation();
				const by = approve(held, card);
				if (!by || !isDeepStrictEqual(by, candidate))
					throw new InvalidOperation();
				requireProof();
				if (!valid()) throw new InvalidOperation();
				const verify = async () => {
					const final = await inspect();
					return (
						!!final &&
						!final.supersede?.aborted &&
						matches(final) &&
						isDeepStrictEqual(
							approve(held, { ...card, preview: true }),
							candidate,
						) &&
						valid() &&
						allowed?.() === true
					);
				};
				return exactExecution(
					input,
					call,
					binding,
					fresh.conditions,
					() =>
						valid() &&
						!fresh.supersede?.aborted &&
						allowed?.() === true &&
						isDeepStrictEqual(
							approve(held, { ...card, preview: true }),
							candidate,
						),
					verify,
					() => gate.withinGrant(id, { by }, run),
				);
			} catch (error) {
				if (error === refused)
					throw new Error("This call did not run. Do not retry it.");
				throw new InvalidOperation();
			}
		},
	);
	return true;
}
