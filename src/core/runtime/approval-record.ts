import { isDeepStrictEqual } from "node:util";
import { type Static, type TSchema, Type } from "typebox";
import Value from "typebox/value";
import { type Phase, transitions } from "./approval-flow.ts";
import { CONFIRMATION_TTL_MS, canonicalJson } from "./extensions/held-calls.ts";

const closed = { additionalProperties: false };
const name = Type.String({ pattern: "\\S" });
const uuid = Type.String({
	pattern:
		"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});
const instant = Type.Integer({ minimum: 1, maximum: 8_640_000_000_000_000 });
const key = Type.Object(
	{ ref: uuid, generation: uuid, controlId: uuid },
	closed,
);
const versioned = Type.Object({ id: name, generation: name }, closed);
const envelope = Type.Object(
	{
		origin: Type.Object(
			{
				channel: name,
				turn: name,
				presenter: name,
				requester: name,
				speaker: name,
			},
			closed,
		),
		scope: versioned,
		target: versioned,
		// null means explicitly unnamed. No default for unknown policy or audience.
		audience: Type.Object(
			{
				policy: name,
				speakerOnly: Type.Boolean(),
				approverIds: Type.Union([Type.Null(), Type.Array(name)]),
			},
			closed,
		),
		heldAt: instant,
		expiresAt: instant,
		payload: Type.Object({}, { minProperties: 1 }),
	},
	closed,
);
const actor = Type.Object({ principalId: name, identity: name }, closed);
const request = { requestId: uuid, actor };
const choice = Type.Union([Type.Literal("approve"), Type.Literal("decline")]);
const decision = Type.Object({ ...request, choice }, closed);
const stop = Type.Object(request, closed);
const stopped = Type.Object({ ...request, at: instant }, closed);
const decided = Type.Union([
	Type.Object(
		{
			...request,
			at: instant,
			choice: Type.Literal("approve"),
			invocationId: uuid,
		},
		closed,
	),
	Type.Object(
		{ ...request, at: instant, choice: Type.Literal("decline") },
		closed,
	),
]);

export type OperationKey = Static<typeof key>;
export type Decision = Static<typeof decision>;
export type StopRequest = Static<typeof stop>;
export type Binding<P extends object> = Omit<
	Static<typeof envelope>,
	"payload"
> & { payload: P };

/** The source owns the exact, non-secret JSON schema for execution context,
 * provenance, policy and prepared arguments. Never a handle or a callback. */
export interface OperationSource<P extends object> {
	name: string;
	version: number;
	accepts(payload: unknown): payload is P;
}

export interface Operation<P extends object> {
	key: OperationKey;
	binding: Binding<P>;
	phase: Phase;
	decision: Static<typeof decided> | null;
	stop: Static<typeof stopped> | null;
	dispatched: boolean;
}

export class InvalidOperation extends Error {
	constructor() {
		super("Invalid approval operation");
	}
}

/** Detach before the first await and reject JSON's silent losses (including
 * a callback, undefined, NaN, sparse arrays or an object's custom encoding). */
function checked<S extends TSchema>(schema: S, value: unknown): Static<S> {
	try {
		const parsed: unknown = JSON.parse(canonicalJson(value));
		if (isDeepStrictEqual(parsed, value) && Value.Check(schema, parsed))
			return parsed;
	} catch {
		// Never include a value or parser diagnostic in an outward error.
	}
	throw new InvalidOperation();
}

export function checkedBinding<P extends object>(
	source: OperationSource<P>,
	value: unknown,
): Binding<P> {
	const binding = checked(envelope, value);
	if (
		binding.expiresAt <= binding.heldAt ||
		binding.expiresAt - binding.heldAt > CONFIRMATION_TTL_MS
	)
		throw new InvalidOperation();
	const payload = binding.payload;
	if (!source.accepts(payload)) throw new InvalidOperation();
	return { ...binding, payload };
}

export const keyOf = (value: OperationKey) => checked(key, value);
export const decisionOf = (value: Decision) => checked(decision, value);
export const stopOf = (value: StopRequest) => checked(stop, value);
export const validRequestId = (value: unknown) => Value.Check(uuid, value);

export interface OperationRow {
	ref: string;
	generation: string;
	control_id: string;
	scope_id: string;
	expires_at: Date;
	binding: string;
	phase: Phase;
	decision: unknown;
	stop: unknown;
	dispatched: boolean;
}

/** The DB constrains receipt combinations. Validate the versioned source
 * envelope again on every read, including rechecks after a process restart. */
export function operation<P extends object>(
	source: OperationSource<P>,
	row: OperationRow,
): Operation<P> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.binding);
	} catch {
		throw new InvalidOperation();
	}
	const binding = checkedBinding(source, parsed);
	if (
		!Object.hasOwn(transitions, row.phase) ||
		canonicalJson(binding) !== row.binding ||
		binding.scope.id !== row.scope_id ||
		binding.expiresAt !== row.expires_at.getTime()
	)
		throw new InvalidOperation();
	return {
		key: keyOf({
			ref: row.ref,
			generation: row.generation,
			controlId: row.control_id,
		}),
		binding,
		phase: row.phase,
		decision: row.decision === null ? null : checked(decided, row.decision),
		stop: row.stop === null ? null : checked(stopped, row.stop),
		dispatched: row.dispatched,
	};
}
