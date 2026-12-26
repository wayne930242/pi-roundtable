import type {
	SpaceRecord,
	SpaceRefusal,
	SpaceRefusalCode,
	ValueFault,
} from "../../src/api-types.ts";
import type { Id, Literal } from "../../src/space/types.ts";
import { answered } from "../lib/answered.ts";
import { ApiFailure } from "../lib/api-failure.ts";
import type { PocketServer } from "../lib/pocket-server.ts";

/** One request that changes a record. Sent again it is the very same, so it is done once. */
export interface Ask {
	method: "POST" | "PATCH" | "DELETE";
	path: string;
	/** `vals`: the values a change sends, and no other. */
	body: { requestId: string; vals?: Readonly<Record<Id, Literal | null>> };
}

export type Refused = {
	is: "refused";
	code: Exclude<SpaceRefusalCode, "unavailable">;
	fields?: Record<Id, ValueFault>;
	/** With `stale`: the record as it is now. */
	current?: SpaceRecord;
};
/** No answer came, or none that tells whether it was done. */
export type Lost = {
	is: "lost";
	/** The sign-in refused it. */
	signedOut?: true;
	/** The guest entry explicitly refused this attempt before saving it. */
	expired?: true;
};
export type Outcome =
	| { is: "saved"; record: SpaceRecord; rev: number }
	| Refused
	| Lost;

export async function send(
	server: Pick<PocketServer, "ask">,
	ask: Ask,
): Promise<Outcome> {
	try {
		const { record, rev } = await server.ask<{
			record: SpaceRecord;
			rev: number;
		}>(ask.path, ask);
		return { is: "saved", record, rev };
	} catch (failure) {
		return refusalOf(failure);
	}
}

export function refusalOf(failure: unknown): Refused | Lost {
	if (!(failure instanceof ApiFailure) || !answered(failure))
		return { is: "lost" };
	// The right is asked again after a write: by then the record can be there.
	if (
		failure.status === 401 &&
		(failure.body as { code?: string } | undefined)?.code === "expired"
	)
		return { is: "lost", signedOut: true, expired: true };
	if (failure.status === 401 || failure.status === 403)
		return { is: "lost", signedOut: true };
	if (failure.status === 404) return { is: "lost" };
	const body = (failure.body ?? {}) as Partial<
		SpaceRefusal & { current: SpaceRecord }
	>;
	// The server fell over: whether it had written by then is not known.
	if (!body.code || body.code === "unavailable") return { is: "lost" };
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
export const isPutBack = ({ path }: Ask): boolean => path.endsWith("/restore");
export const change = (
	space: string,
	record: Seen,
	vals: Record<Id, Literal | null>,
): Ask => ({
	method: "PATCH",
	path: recordPath(space, record),
	body: { requestId: newId(), version: record.version, vals } as Ask["body"],
});
