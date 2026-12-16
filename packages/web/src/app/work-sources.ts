import type { TransactionSQL } from "bun";
import type {
	ArchivedHistoryView,
	ArchivedMessagesView,
	ArchivedSegment,
	WorkMessagesView,
	WorkSchedule,
	WorkSource,
	WorkSourcesView,
} from "../api-types.ts";
import { START_OVER_TEXT } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { RoomReads } from "../host/reads.ts";
import { withExpiredFiles } from "../host/room-views.ts";
import { json } from "../http.ts";
import { shown } from "../layout-order.ts";
import { notFound } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { segmentParameters } from "./archived-history.ts";
import type { FileDir } from "./files.ts";
import { RoomLayout } from "./layout.ts";
import type { RoomLog } from "./room-log.ts";
import type { Rooms } from "./rooms.ts";
import { SegmentLog } from "./segment-log.ts";
import type { AppSurface } from "./surface.ts";
import { invalid } from "./task-http.ts";
import { type WorkRoom, workAccess } from "./work-access.ts";
import { resumeWork } from "./work-resume.ts";

interface Position {
	room: string;
	divider: string | null;
	parent_segment: string | null;
}

/** Check the actual last divider, not the last nonempty segment. A child belongs to the
 * conversation at its explicit origin when it was created, never to a later namesake. */
async function positions(
	tx: TransactionSQL,
	scope: ReadonlyMap<string, WorkRoom>,
	keys: string[],
) {
	const selected = keys.map((room) => {
		const source = scope.get(room);
		if (!source) throw notFound();
		const parent =
			source.origin && source.origin !== room
				? scope.get(source.origin)
				: undefined;
		return {
			room,
			born: source.opened ?? source.born,
			parent: parent?.room,
			parent_born: parent?.born,
		};
	});
	const rows: Position[] = await tx`
		SELECT s.room,
			(SELECT max(id) FROM web_room_messages WHERE room=s.room AND kind='system'
				AND text=${START_OVER_TEXT}) AS divider,
			(SELECT min(m.id) FROM web_room_messages m WHERE m.room=s.parent
				AND m.created_at >= s.parent_born AND m.created_at < s.born
				AND NOT (m.kind='system' AND m.text=${START_OVER_TEXT})
				AND m.id > COALESCE((SELECT max(id) FROM web_room_messages WHERE room=s.parent
					AND kind='system' AND text=${START_OVER_TEXT} AND created_at<=s.born),0)) AS parent_segment
		FROM jsonb_to_recordset(${JSON.stringify(selected)}::text::jsonb)
			AS s(room text, born timestamptz, parent text, parent_born timestamptz)`;
	return new Map(rows.map((row) => [row.room, row]));
}

/** The same owner-only schedule store as the schedules pane. Do not send its prompt,
 * script, precheck tools, creator or last output to the work index. */
async function reports(host: OwnerAppOptions, keys: ReadonlySet<string>) {
	const result = new Map<string, WorkSchedule[]>();
	if (!host.schedules || !keys.size) return result;
	for (const {
		id,
		title,
		nextRun,
		recurrence,
		channel,
	} of await host.schedules.all()) {
		if (!keys.has(channel)) continue;
		const list = result.get(channel) ?? [];
		list.push({ id, title, nextRun: nextRun.toISOString(), recurrence });
		result.set(channel, list);
	}
	for (const list of result.values())
		list.sort((a, b) => a.nextRun.localeCompare(b.nextRun) || a.id - b.id);
	return result;
}

/** Reading a source is independent of submitting a guarded turn. Neither imports ledger records. */
export class WorkSources {
	readonly #log: SegmentLog;
	readonly #reads: RoomReads;
	readonly #layout: RoomLayout;
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly rooms: Rooms,
		log: RoomLog,
		private readonly files: FileDir,
		private readonly surface: Pick<
			AppSurface,
			"delivery" | "canResume" | "resumed"
		>,
	) {
		this.#log = new SegmentLog(host.database, log);
		this.#reads = new RoomReads(host.database);
		this.#layout = new RoomLayout(host.database);
	}

	resume(request: Request, admission: Authenticated, room: string) {
		return resumeWork(
			this.host,
			this.rooms,
			this.surface,
			request,
			admission,
			room,
		);
	}

	async read(
		request: Request,
		admission: Authenticated,
		room?: string,
	): Promise<Response> {
		const access = workAccess(this.host, this.rooms, request, admission);
		try {
			const input = segmentParameters(request, room, invalid);
			const scope = await access.scope();
			let result: ArchivedHistoryView | ArchivedMessagesView;
			if ("room" in input) {
				const source = scope.get(input.room);
				if (!source) throw notFound();
				result = await this.#log.page(source, input);
			} else result = await this.#log.search(scope, input, admission);
			const keys = [
				...new Set(
					"entries" in result
						? result.entries.map((one) => one.room)
						: [result.room],
				),
			];
			const placeable = this.rooms.placeable();
			const [layout, unread, schedules] = await Promise.all([
				this.#layout
					.view()
					.then((view) =>
						shown(view, (key) => scope.has(key) && placeable.has(key)),
					),
				// No baseline: unlike opening the room list, this must not initialize read cursors.
				this.#reads.unread(admission.visitor.principal.id, keys),
				reports(
					this.host,
					new Set(keys.filter((key) => scope.get(key)?.kind !== "thread")),
				),
			]);
			let state = new Map<string, Position>();
			const fresh = await access.scope(async (tx) => {
				state = await positions(tx, scope, keys);
			});
			// A removed source could also have influenced pagination (including the more flag).
			for (const original of scope.values()) {
				const current = fresh.get(original.room);
				if (
					current?.generation !== original.generation ||
					current.origin !== original.origin ||
					current.displayName !== original.displayName
				)
					throw notFound();
			}
			function describe({
				room,
				generation,
				segment,
			}: ArchivedSegment): WorkSource {
				const found = fresh.get(room);
				const position = state.get(room);
				if (!found || !position) throw notFound();
				const { kind, name, displayName, helper, closed, dismissed, origin } =
					found;
				const current = Number(position.divider) < segment;
				const readOnly = !current || kind === "thread";
				const pin = layout.pins.indexOf(room);
				const folder = layout.folders.find((one) => one.rooms.includes(room));
				const parent = origin ? fresh.get(origin) : undefined;
				const parentSegment = Number(position.parent_segment);
				return {
					room,
					generation,
					segment,
					kind,
					name,
					displayName,
					helper,
					current,
					readOnly,
					...(closed && { closed }),
					...(dismissed && { dismissed }),
					...(parent &&
						parentSegment > 0 &&
						Number.isSafeInteger(parentSegment) && {
							parent: {
								room: parent.room,
								generation: parent.generation,
								segment: parentSegment,
							},
						}),
					...(pin >= 0 && { pin }),
					...(folder && { folder: { id: folder.id, name: folder.name } }),
					...(layout.hidden.includes(room) && { hidden: true }),
					unread: current ? (unread.get(room) ?? 0) : 0,
					schedules: readOnly ? [] : (schedules.get(room) ?? []),
				};
			}
			const view: WorkSourcesView | WorkMessagesView =
				"entries" in result
					? {
							more: result.more,
							...(result.cursor && { cursor: result.cursor }),
							entries: result.entries.map((entry) => ({
								...entry,
								...describe(entry),
							})),
						}
					: {
							...result,
							...describe(result),
							messages: withExpiredFiles(
								result.messages.map((message) =>
									this.surface.delivery.shown(message),
								),
								this.files,
							),
						};
			access.veto();
			return json(view);
		} finally {
			access.close();
		}
	}
}
