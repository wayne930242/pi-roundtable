import { bad } from "../app/api-http.ts";
import { revision } from "../app/task-http.ts";
import { readLimited } from "../request-body.ts";
import type { PocketNote } from "./types.ts";

export type Fields = Partial<
	Pick<PocketNote, "title" | "body" | "color" | "pinned">
>;
export type Save =
	| { kind: "create"; fields: Fields }
	| { kind: "edit"; version: number; fields: Fields }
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
	const fields: Fields = {};
	if (body.title !== undefined) fields.title = text(body.title, "title", 512);
	if (body.body !== undefined) fields.body = text(body.body, "body", 65536);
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
	if (!patch) return { kind: "create", fields };
	if (!Object.keys(fields).length) throw bad("Give a field to save.");
	return { kind: "edit", version: revision(body.version), fields };
}

export async function taskInput(request: Request) {
	const body = await input(request, "requestId", "title", "assignee");
	const title = text(body.title, "title", 512);
	if (!title.trim()) throw bad("Give the task a title.");
	const assignee =
		body.assignee === null ? null : text(body.assignee, "assignee", 256);
	return { requestId: uuid(body.requestId), title, assignee };
}

function cursor(raw: string) {
	const match = /^([01])\.(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\.(.+)$/.exec(
		raw,
	);
	const stamp = match?.[2];
	if (
		!stamp ||
		!Number.isFinite(Date.parse(stamp)) ||
		new Date(stamp).toISOString() !== `${stamp.slice(0, 23)}Z` ||
		stamp.startsWith("0000")
	)
		throw bad("Invalid pocket cursor.");
	return { pinned: match?.[1] === "1", stamp, id: uuid(match?.[3]) };
}

export function query(url: string) {
	const params = new URL(url).searchParams;
	const archived = params.get("archived") ?? "0";
	const limit = params.get("limit") ?? "30";
	const after = params.get("cursor");
	if (!/^(?:[1-9]\d?|100)$/.test(limit) || !/^[01]$/.test(archived))
		throw bad("Use archived=0 or 1 and a limit from 1 to 100.");
	return {
		archived: archived === "1",
		q: text(params.get("q") ?? "", "q", 1024),
		limit: Number(limit),
		after: after ? cursor(after) : undefined,
	};
}
