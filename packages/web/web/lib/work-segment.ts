import type {
	ArchivedMessagesView,
	ArchivedSegment,
	TaskWorkSource,
	WorkMessagesView,
	WorkSourceEntry,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";

export type SegmentLink = Extract<TaskWorkSource, ArchivedSegment> & {
	message?: number;
};
export type SegmentPage = WorkMessagesView | ArchivedMessagesView;

export function sameSegment(a: ArchivedSegment, b: ArchivedSegment) {
	return (
		a.room === b.room &&
		a.generation === b.generation &&
		a.segment === b.segment
	);
}

// A search hit is a reading anchor, never part of a draft or relationship's identity.
export function segmentKey(
	{ kind, room, generation, segment }: SegmentLink,
	message?: number,
) {
	return `segment:${JSON.stringify([kind, room, generation, segment, ...(message ? [message] : [])])}`;
}

export function segmentLink(key?: string): SegmentLink | undefined {
	if (!key?.startsWith("segment:")) return;
	try {
		const parts: unknown = JSON.parse(key.slice(8));
		if (!Array.isArray(parts) || (parts.length !== 4 && parts.length !== 5))
			return;
		const [kind, room, generation, segment, message] = parts;
		if (
			(kind !== "room" && kind !== "archive") ||
			typeof room !== "string" ||
			!room ||
			room === "." ||
			room === ".." ||
			typeof generation !== "string" ||
			!/^[a-f0-9]{64}$/.test(generation) ||
			!Number.isSafeInteger(segment) ||
			segment < 1 ||
			(parts.length === 5 &&
				(!Number.isSafeInteger(message) || message < segment))
		)
			return;
		return { kind, room, generation, segment, ...(message && { message }) };
	} catch {
		return;
	}
}

export const segmentPath = ({ kind, room }: SegmentLink) =>
	`${kind === "archive" ? "archive/history" : "tasks/sources"}/${encodeURIComponent(room)}`;
export function segmentRead(
	link: SegmentLink,
	cursor?:
		| { before: number }
		| { after: number }
		| { message: number }
		| { latest: true },
) {
	const query = new URLSearchParams({
		generation: link.generation,
		segment: String(link.segment),
		limit: "50",
	});
	if (cursor) {
		if ("before" in cursor) query.set("before", String(cursor.before));
		else if ("after" in cursor) query.set("after", String(cursor.after));
		else if ("message" in cursor) query.set("message", String(cursor.message));
	} else if (link.message) query.set("message", String(link.message));
	return `${segmentPath(link)}?${query}`;
}

export function checkedPage(
	link: SegmentLink,
	page: SegmentPage,
	cursor?: Parameters<typeof segmentRead>[1],
) {
	const anchor = cursor
		? "message" in cursor
			? cursor.message
			: undefined
		: link.message;
	const active = "current" in page;
	if (
		!sameSegment(link, page) ||
		(link.kind === "room") !== active ||
		!Array.isArray(page.messages) ||
		(anchor !== undefined && page.messages.at(-1)?.id !== anchor) ||
		page.messages.some(
			(m, i) =>
				m.room !== link.room ||
				!Number.isSafeInteger(m.id) ||
				m.id < link.segment ||
				(i > 0 && m.id <= (page.messages[i - 1]?.id ?? Infinity)),
		)
	)
		throw new ApiFailure(t("Task unavailable."), undefined, 404);
	return page;
}

export function writable(page: SegmentPage): page is WorkMessagesView {
	return (
		"current" in page &&
		page.current === true &&
		page.readOnly === false &&
		!page.closed &&
		!page.dismissed &&
		(page.kind === "agent" || page.kind === "group")
	);
}
export function schedulesOf(page: SegmentPage | WorkSourceEntry) {
	return "current" in page &&
		page.current &&
		!page.readOnly &&
		page.kind !== "thread"
		? page.schedules
		: [];
}
