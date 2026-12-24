import type {
	SpaceRecord,
	SpaceRefusal,
	SpaceRefusalCode,
	ValueFault,
} from "../../src/api-types.ts";
import type { Id, Literal } from "../../src/space/types.ts";
import { ApiFailure } from "../lib/api.ts";
import { answered, type PocketServer } from "../lib/pocket-server.ts";

/** One request that changes a record. Sent again it is the very same, so it is done once. */
export interface Ask {
	method: "POST" | "PATCH" | "DELETE";
	path: string;
	body: { requestId: string };
}

export type Refused = {
	is: "refused";
	/** `gone`: the Space or the record is not there, or not this person's. `signed_out`: the sign-in refused it. */
	code: Exclude<SpaceRefusalCode, "unavailable"> | "gone" | "signed_out";
	fields?: Record<Id, ValueFault>;
	/** With `stale`: the record as it is now. */
	current?: SpaceRecord;
};
export type Outcome =
	| { is: "saved"; record: SpaceRecord; rev: number }
	| Refused
	/** No answer came, or none that tells whether it was done. */
	| { is: "lost" };

export async function send(server: PocketServer, ask: Ask): Promise<Outcome> {
	try {
		const { record, rev } = await server.ask<{
			record: SpaceRecord;
			rev: number;
		}>(ask.path, ask);
		return { is: "saved", record, rev };
	} catch (failure) {
		return refusalOf(failure) ?? { is: "lost" };
	}
}

function refusalOf(failure: unknown): Refused | undefined {
	if (!(failure instanceof ApiFailure) || !answered(failure)) return undefined;
	if (failure.status === 401 || failure.status === 403)
		return { is: "refused", code: "signed_out" };
	if (failure.status === 404) return { is: "refused", code: "gone" };
	const body = (failure.body ?? {}) as Partial<
		SpaceRefusal & { current: SpaceRecord }
	>;
	// The server fell over: whether it had written by then is not known.
	if (!body.code || body.code === "unavailable") return undefined;
	return {
		is: "refused",
		code: body.code,
		...(body.fields && { fields: body.fields }),
		...(body.current && { current: body.current }),
	};
}

export const newId = (): string => crypto.randomUUID();

type Seen = Pick<SpaceRecord, "id" | "version">;
const recordPath = (space: string, { id }: Seen) =>
	`spaces/${space}/records/${id}`;

export const removal = (space: string, record: Seen): Ask => ({
	method: "DELETE",
	path: recordPath(space, record),
	body: { requestId: newId(), version: record.version } as Ask["body"],
});
export const putBack = (space: string, record: Seen): Ask => ({
	method: "POST",
	path: `${recordPath(space, record)}/restore`,
	body: { requestId: newId(), version: record.version } as Ask["body"],
});
export const change = (
	space: string,
	record: Seen,
	vals: Record<Id, Literal | null>,
): Ask => ({
	method: "PATCH",
	path: recordPath(space, record),
	body: { requestId: newId(), version: record.version, vals } as Ask["body"],
});
