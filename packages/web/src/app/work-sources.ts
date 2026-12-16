import type {
	ArchivedHistoryView,
	ArchivedMessagesView,
	ArchivedSegment,
	WorkMessagesView,
	WorkSchedule,
	WorkSource,
	WorkSourcesView,
} from "../api-types.ts";
import {
	type Authenticated,
	WEB_CONSOLE_IDENTITY,
} from "../auth/authenticator.ts";
import { RoomReads } from "../host/reads.ts";
import { withExpiredFiles } from "../host/room-views.ts";
import { json } from "../http.ts";
import { shown } from "../layout-order.ts";
import { notFound } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { archiveAccess } from "./archive-access.ts";
import { segmentParameters } from "./archived-history.ts";
import type { FileDir } from "./files.ts";
import { RoomLayout } from "./layout.ts";
import type { RoomLog } from "./room-log.ts";
import type { Rooms } from "./rooms.ts";
import { SegmentLog } from "./segment-log.ts";
import type { AppSurface } from "./surface.ts";
import { invalid } from "./task-http.ts";
import { workAccess } from "./work-access.ts";
import { originsOf, workPositions } from "./work-origins.ts";
import { resumeWork } from "./work-resume.ts";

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
		let archive: ReturnType<typeof archiveAccess> | undefined;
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
			const policy = this.host.archivedHistory;
			const origins = originsOf(scope, keys);
			for (const key of scope.keys()) origins.delete(key);
			if (
				origins.size &&
				policy?.owner === admission.visitor.principal.id &&
				this.host.agents.archiveSources &&
				admission.actor &&
				admission.visitor.speakerId !== WEB_CONSOLE_IDENTITY
			)
				archive = archiveAccess(this.host, policy, request, admission);
			const extra = await archive?.scope(origins, false);
			const { active: fresh, position } = await workPositions(
				extra ? new Map([...scope, ...extra]) : scope,
				keys,
				access,
				archive,
				origins,
			);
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
				if (!found) throw notFound();
				const { divider, parent } = position(room);
				const { kind, name, displayName, helper, closed, dismissed } = found;
				const current = divider < segment;
				const readOnly = !current || kind === "thread";
				const pin = layout.pins.indexOf(room);
				const folder = layout.folders.find((one) => one.rooms.includes(room));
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
					...(parent && { parent }),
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
			archive?.veto();
			return json(view);
		} finally {
			archive?.close();
			access.close();
		}
	}
}
