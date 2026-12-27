import { bad, MAX_BODY_BYTES } from "../app/api-http.ts";
import { revision } from "../app/task-http.ts";
import { readLimited } from "../request-body.ts";
import { appended, edited, type PocketEdit } from "./edits.ts";
import { type Place, POCKET_ORDERS, type PocketOrder } from "./order.ts";
import type {
	PocketLookInput,
	PocketSettleInput,
	PocketTaskInput,
	PocketWords,
} from "./types.ts";

const TITLE_BYTES = 512;
const NOTE_BYTES = 64 * 1024;

export type Fields = Partial<PocketWords>;
/** A change made of the note as it is when its turn comes. `apply` throws to refuse it; with a `version` it is stale on any other. */
export interface Revise {
	kind: "revise";
	version?: number | undefined;
	apply(old: PocketWords): Fields;
}
export type Save =
	| { kind: "create"; fields: Fields }
	| { kind: "edit"; version: number; fields: Fields }
	| { kind: "take"; version: number; suggestion: string }
	| Revise
	| { kind: "archive" }
	| { kind: "restore" };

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

/** A knight's change of a note. */
export interface ReviseInput extends Fields {
	/** The version that was read: `title`, `body` and `edits` need it. */
	version?: number;
	edits?: readonly PocketEdit[];
	/** Paragraphs to add after the last one. */
	append?: string;
}

/**
 * A title or a body takes the place of the whole field, so it is stale on any version but the one
 * that was read. Edits take away only what they quote and an added paragraph takes nothing, so both
 * also apply to a newer version.
 */
export function reviseInput(asked: ReviseInput): Revise {
	const { version, append } = asked;
	const fields = fieldsOf({ ...asked });
	const edits = asked.edits?.length ? asked.edits : undefined;
	const whole = fields.title !== undefined || fields.body !== undefined;
	if (fields.body !== undefined && (edits || append))
		throw bad("Give a whole body, or edits and a paragraph to add.");
	if (!edits && !append && !Object.keys(fields).length)
		throw bad("Give a field to save.");
	if (version !== undefined) revision(version);
	else if (whole || edits)
		throw bad("Give the version of the note that was read.");
	for (const edit of edits ?? []) text(edit.new, "new", NOTE_BYTES);
	if (append) text(append, "append", NOTE_BYTES);
	return {
		kind: "revise",
		version: whole ? version : undefined,
		apply({ body: old }) {
			if (!edits && !append) return fields;
			const body = edits ? edited(old, edits) : old;
			return {
				...fields,
				...bodyField(append ? appended(body, append) : body),
			};
		},
	};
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

/** The `place` that stands for the acts without one: the page shows them in the coordinator's conversation. */
const NO_PLACE = "main";

export function actsQuery(url: string) {
	const params = new URL(url).searchParams;
	const place = params.get("place");
	const note = params.get("note");
	const limit = params.get("limit") ?? "30";
	const after = params.get("cursor");
	if (!place && !note) throw bad("Name a place or a note.");
	if (!/^(?:[1-9]\d?|100)$/.test(limit))
		throw bad("Use a limit from 1 to 100.");
	return {
		/** Null for the acts without a place, undefined for those of any. */
		place: place
			? place === NO_PLACE
				? null
				: text(place, "place", 1024)
			: undefined,
		note: note ? uuid(note) : undefined,
		limit: Number(limit),
		after: after ? stampCursor(after) : undefined,
	};
}
export type ActsAsked = ReturnType<typeof actsQuery>;

export function stampCursor(raw: string) {
	const [, stamp = "", id] = /^(.*)\.([^.]+)$/.exec(raw) ?? [];
	const at = stampKey(stamp);
	if (at === undefined) throw bad("Invalid pocket cursor.");
	return { at, id: uuid(id) };
}

export async function settleInput(
	request: Request,
): Promise<PocketSettleInput> {
	const { ids, as } = await input(request, "ids", "as");
	if (!Array.isArray(ids) || (as !== "kept" && as !== "undone" && as !== null))
		throw bad("Give the ids, and as=kept, undone or null.");
	return { ids: ids.map(uuid), as };
}
