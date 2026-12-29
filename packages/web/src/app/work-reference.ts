import type {
	ArchivedSegment,
	TaskWorkInput,
	TaskWorkSource,
} from "../api-types.ts";
import { invalid, only, revision, taskUuid } from "./task-http.ts";

function fields(value: unknown): Record<string, unknown> {
	if (typeof value !== "object" || !value || Array.isArray(value))
		throw invalid();
	return value as Record<string, unknown>;
}

function nonempty(value: unknown) {
	if (
		typeof value !== "string" ||
		!value.trim() ||
		!value.isWellFormed() ||
		value.includes("\0")
	)
		throw invalid();
	return value;
}

function locator(input: unknown): TaskWorkSource {
	const object = fields(input);
	const { kind } = object;
	if (kind === "task") {
		only(object, "kind", "taskId", "conversationId");
		return {
			kind,
			taskId: taskUuid(object.taskId),
			conversationId: taskUuid(object.conversationId),
		};
	}
	if (kind !== "room" && kind !== "archive") throw invalid();
	only(object, "kind", "room", "generation", "segment");
	const room = nonempty(object.room);
	const generation = nonempty(object.generation);
	if (!/^[a-f0-9]{64}$/.test(generation)) throw invalid();
	const source = {
		kind,
		room,
		generation,
		segment: revision(object.segment),
	} satisfies TaskWorkSource;
	if (Buffer.byteLength(JSON.stringify(source)) > 8192) throw invalid();
	return source;
}

/** The one segment that a request names in its path and query. */
export function segmentReference(
	request: Request,
	room: string,
): ArchivedSegment {
	const params = new URL(request.url).searchParams;
	for (const key of params.keys())
		if (
			!["generation", "segment"].includes(key) ||
			params.getAll(key).length !== 1
		)
			throw invalid();
	const segment = params.get("segment") ?? "";
	if (!/^[1-9][0-9]*$/.test(segment)) throw invalid();
	const link = locator({
		kind: "room",
		room,
		generation: params.get("generation"),
		segment: Number(segment),
	});
	if (link.kind === "task") throw invalid();
	return { room, generation: link.generation, segment: link.segment };
}

/** The ledger also accepts locators from other surfaces. Never relay an opaque string. */
export function storedSource(encoded: string): TaskWorkSource | undefined {
	try {
		return locator(JSON.parse(encoded));
	} catch {
		return undefined;
	}
}

export function workInput(value: unknown): TaskWorkInput {
	const work = fields(value);
	only(work, "source", "selection");
	if (work.source === undefined && work.selection === undefined) return {};
	const source = locator(work.source);
	if (work.selection === undefined) return { source };
	const selection = fields(work.selection);
	only(selection, "message", "text");
	const text = nonempty(selection.text);
	return source.kind === "task"
		? { source, selection: { message: taskUuid(selection.message), text } }
		: { source, selection: { message: revision(selection.message), text } };
}
