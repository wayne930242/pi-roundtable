import { bad, MAX_BODY_BYTES } from "../app/api-http.ts";
import { revision } from "../app/task-http.ts";
import { readLimited } from "../request-body.ts";
import { type Place, POCKET_ORDERS, type PocketOrder } from "./order.ts";
import type { PocketLookInput, PocketNote, PocketTaskInput } from "./types.ts";

const TITLE_BYTES = 512;
const NOTE_BYTES = 64 * 1024;

export type Fields = Partial<
	Pick<PocketNote, "title" | "body" | "color" | "pinned">
>;
export type Save =
	| { kind: "create"; fields: Fields }
	| { kind: "edit"; version: number; fields: Fields }
	| { kind: "take"; version: number; suggestion: string }
	| { kind: "archive" | "restore" };

export function uuid(id: unknown) {
	if (
		typeof id !== "string" ||
		!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
	)
		throw bad("Expected a UUID.");
	return id.toLowerCase();
}

function text(value: unknown, field: string, limit: number) {
	if (
		typeof value !== "string" ||
		!value.isWellFormed() ||
		value.includes("\0")
	)
		throw bad(`${field} must be valid text without null characters.`);
	if (Buffer.byteLength(value) > limit)
		throw bad(`${field} exceeds ${limit} UTF-8 bytes.`);
	return value;
}

export async function input(request: Request, ...keys: string[]) {
	// A JSON escape may take six bytes for one byte of stored text.
	const raw = await readLimited(request, 400 * 1024);
	if (!raw) throw bad("The JSON request exceeds 400 KiB.");
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
	} catch {
		throw bad("Expected UTF-8 JSON.");
	}
	if (
		!body ||
		typeof body !== "object" ||
		Array.isArray(body) ||
		Object.keys(body).some((key) => !keys.includes(key))
	)
		throw bad("Invalid pocket fields.");
	return body as Record<string, unknown>;
}

export const bodyField = (value: unknown) => ({
	body: text(value, "body", NOTE_BYTES),
});

export async function lookInput(request: Request): Promise<PocketLookInput> {
	const { version, open, page } = await input(
		request,
		"version",
		"open",
		"page",
	);
	if (typeof open !== "boolean") throw bad("open must be a boolean.");
	return {
		version: revision(version),
		open,
		...(page !== undefined && { page: uuid(page) }),
	};
}

/** What `body` says of a note's own fields, each checked; one it leaves out stays out. */
export function fieldsOf(body: Record<string, unknown>): Fields {
	const fields: Fields = {};
	if (body.title !== undefined)
		fields.title = text(body.title, "title", TITLE_BYTES);
	if (body.body !== undefined) Object.assign(fields, bodyField(body.body));
	if (body.pinned !== undefined) {
		if (typeof body.pinned !== "boolean")
			throw bad("pinned must be a boolean.");
		fields.pinned = body.pinned;
	}
	const color = body.color;
	if (color !== undefined) {
		if (
			color !== "vellum" &&
			color !== "sage" &&
			color !== "sky" &&
			color !== "rose" &&
			color !== "stone"
		)
			throw bad("Invalid paper color.");
		fields.color = color;
	}
	return fields;
}

export async function saveInput(request: Request): Promise<Save> {
	const patch = request.method === "PATCH";
	const body = await input(
		request,
		"title",
		"body",
		"color",
		"pinned",
		...(patch ? ["version"] : []),
	);
	const fields = fieldsOf(body);
	if (!patch) return { kind: "create", fields };
	if (!Object.keys(fields).length) throw bad("Give a field to save.");
	return { kind: "edit", version: revision(body.version), fields };
}

export function taskBrief(title: string, description: string) {
	// encodeInto stops before a partial UTF-8 sequence and reports UTF-16 code units read.
	const { read } = new TextEncoder().encodeInto(
		title,
		new Uint8Array(TITLE_BYTES),
	);
	return {
		title: title.slice(0, read),
		body: text(description, "description", NOTE_BYTES),
	};
}

export async function taskInput(request: Request): Promise<PocketTaskInput> {
	const body = await input(
		request,
		"requestId",
		"title",
		"assignee",
		"description",
	);
	const title = text(body.title, "title", TITLE_BYTES);
	if (!title.trim()) throw bad("Give the task a title.");
	const assignee =
		body.assignee === null ? null : text(body.assignee, "assignee", 256);
	return {
		requestId: uuid(body.requestId),
		title,
		assignee,
		...(body.description !== undefined && {
			description: text(body.description, "description", MAX_BODY_BYTES),
		}),
	};
}

/** Every order but the default one names itself in its cursors, for one means nothing in another. */
const cursorMark = (order: PocketOrder) =>
	order === "edited" ? "" : `${order}.`;

export const cursorOf = (order: PocketOrder, { pinned, key, id }: Place) =>
	`${cursorMark(order)}${Number(pinned)}.${order === "title" ? Buffer.from(key).toString("base64url") : key}.${id}`;

function stampKey(stamp: string) {
	return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(stamp) &&
		Number.isFinite(Date.parse(stamp)) &&
		new Date(stamp).toISOString() === `${stamp.slice(0, 23)}Z` &&
		!stamp.startsWith("0000")
		? stamp
		: undefined;
}
function wordsKey(coded: string) {
	const key = Buffer.from(coded, "base64url").toString();
	return Buffer.from(key).toString("base64url") === coded && !key.includes("\0")
		? key
		: undefined;
}
function cursor(raw: string, order: PocketOrder): Place {
	const mark = cursorMark(order);
	const match = raw.startsWith(mark)
		? /^([01])\.(.*)\.([^.]+)$/.exec(raw.slice(mark.length))
		: null;
	const key = (order === "title" ? wordsKey : stampKey)(match?.[2] ?? "");
	if (!match || key === undefined) throw bad("Invalid pocket cursor.");
	return { pinned: match[1] === "1", key, id: uuid(match[3]) };
}

/** Which notes a page of a wall holds. */
export interface PageInput {
	archived?: boolean;
	ids?: string[] | undefined;
	task?: string | undefined;
	q?: string;
	limit?: number;
	order?: string;
	cursor?: string | undefined;
}

export function pageOf(input: PageInput) {
	const { archived = false, limit = 30, order: wanted = "edited" } = input;
	const { ids, task, q = "", cursor: after } = input;
	if (!Number.isInteger(limit) || limit < 1 || limit > 100)
		throw bad("Use a limit from 1 to 100.");
	if (ids && ids.length > 100) throw bad("Name at most 100 notes.");
	const order = POCKET_ORDERS.find((one) => one === wanted);
	if (!order) throw bad("Use order=edited, created or title.");
	return {
		archived,
		ids: ids?.map(uuid),
		task: task === undefined ? undefined : uuid(task),
		q: text(q, "q", 1024),
		limit,
		order,
		after: after ? cursor(after, order) : undefined,
	};
}
export type PageAsked = ReturnType<typeof pageOf>;

export function query(url: string): PageAsked {
	const params = new URL(url).searchParams;
	const archived = params.get("archived") ?? "0";
	const limit = params.get("limit") ?? "30";
	if (!/^(?:[1-9]\d?|100)$/.test(limit) || !/^[01]$/.test(archived))
		throw bad("Use archived=0 or 1 and a limit from 1 to 100.");
	return pageOf({
		archived: archived === "1",
		ids: params.get("ids")?.split(","),
		task: params.get("task") ?? undefined,
		q: params.get("q") ?? "",
		limit: Number(limit),
		order: params.get("order") ?? "edited",
		cursor: params.get("cursor") ?? undefined,
	});
}
