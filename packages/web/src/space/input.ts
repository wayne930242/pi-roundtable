import { bodyOf, HttpError, MAX_BODY_BYTES } from "../app/api-http.ts";
import type { ScheduleAct, SpacePress } from "./api-types.ts";
import { badRequest, SpaceError } from "./refusal.ts";
import type { Id } from "./types.ts";
import type { Given } from "./values.ts";

/** What a request asks of a record, its form checked and nothing else. */
export type RecordAct = { requestId: string } & (
	| { do: "add"; kind: Id; at: string | undefined; vals: Given }
	| {
			do: "change";
			record: string;
			version: number;
			at: string | undefined;
			vals: Given;
	  }
	| { do: "remove" | "restore"; record: string; version: number }
);

const UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isUuid = (value: unknown): value is string =>
	typeof value === "string" && UUID.test(value);

async function bodyIn(request: Request): Promise<Record<string, unknown>> {
	try {
		return await bodyOf(request, MAX_BODY_BYTES);
	} catch (error) {
		if (!(error instanceof HttpError)) throw error;
		throw error.status === 413 ? new SpaceError("too_long") : badRequest();
	}
}
/** The body as an object with these keys and no others. */
export async function read(request: Request, ...keys: string[]) {
	const body = await bodyIn(request);
	if (Object.keys(body).some((key) => !keys.includes(key))) throw badRequest();
	return body;
}

export function requestId(value: unknown): string {
	if (!isUuid(value)) throw badRequest();
	return value;
}
export function versionOf(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
		throw badRequest();
	return value;
}

const TIME =
	/^(?:19|2[01])\d\d-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/;
/** A time from 1900 to 2199. One to come is taken: a kind has no other date to plan with. */
function timeOf(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	const at =
		typeof value === "string" && TIME.test(value) ? new Date(value) : undefined;
	if (!at || Number.isNaN(at.getTime())) throw badRequest();
	return at.toISOString();
}
function valsOf(value: unknown): Given {
	if (
		typeof value !== "object" ||
		value === null ||
		Array.isArray(value) ||
		Object.values(value).some((one) => typeof one === "object" && one !== null)
	)
		throw badRequest();
	return value as Given;
}

export const addInput = async (request: Request): Promise<RecordAct> =>
	addOf(await read(request, "requestId", "kind", "at", "vals"));

/** A new record, as a page or a knight's tool sends it. */
export function addOf(body: Readonly<Record<string, unknown>>): RecordAct {
	if (typeof body.kind !== "string") throw badRequest();
	return {
		do: "add",
		requestId: requestId(body.requestId),
		kind: body.kind,
		at: timeOf(body.at),
		vals: valsOf(body.vals),
	};
}

export async function changeInput(
	request: Request,
	record: string,
): Promise<RecordAct> {
	const body = await read(request, "requestId", "version", "at", "vals");
	const at = timeOf(body.at);
	const vals = body.vals === undefined ? {} : valsOf(body.vals);
	if (at === undefined && !Object.keys(vals).length) throw badRequest();
	return {
		do: "change",
		requestId: requestId(body.requestId),
		record,
		version: versionOf(body.version),
		at,
		vals,
	};
}

export async function touchInput(
	request: Request,
	act: "remove" | "restore",
	record: string,
): Promise<RecordAct> {
	const body = await read(request, "requestId", "version");
	return {
		do: act,
		requestId: requestId(body.requestId),
		record,
		version: versionOf(body.version),
	};
}

const ACTS: readonly unknown[] = [
	"pause",
	"resume",
	"run",
] satisfies ScheduleAct[];
const isAct = (value: unknown): value is ScheduleAct => ACTS.includes(value);

/** A press as far as the page has a say in it: whatever else it sends is not even looked at. */
export async function pressInput(request: Request): Promise<SpacePress> {
	const { requestId: id, version, el, act } = await bodyIn(request);
	if (typeof el !== "string" || (act !== undefined && !isAct(act)))
		throw badRequest();
	return {
		requestId: requestId(id),
		version: versionOf(version),
		el,
		...(act !== undefined && { act }),
	};
}

/** What `GET data` asks for: some queries, one of them perhaps over another number of days, or all. */
export interface DataAsked {
	queries?: Id[];
	days?: number;
}
export function dataInput(url: string): DataAsked {
	// pi-lens-ignore: unchecked-throwing-call -- the server builds request.url, always an absolute URL
	const params = new URL(url).searchParams;
	if ([...params.keys()].some((key) => key !== "q" && key !== "days"))
		throw badRequest();
	const [q, days] = [params.get("q"), params.get("days")];
	const queries = q?.split(",");
	if (queries?.some((id) => !id)) throw badRequest();
	if (days !== null && (queries?.length !== 1 || !/^[1-9]\d{0,2}$/.test(days)))
		throw badRequest();
	return {
		...(queries && { queries: [...new Set(queries)] }),
		...(days !== null && { days: Number(days) }),
	};
}

/** Whether the archived Spaces were asked for. */
export function archivedInput(url: string): boolean {
	// pi-lens-ignore: unchecked-throwing-call -- the server builds request.url, always an absolute URL
	const params = new URL(url).searchParams;
	const asked = params.get("archived") ?? "0";
	if ([...params.keys()].some((key) => key !== "archived")) throw badRequest();
	if (asked !== "0" && asked !== "1") throw badRequest();
	return asked === "1";
}
