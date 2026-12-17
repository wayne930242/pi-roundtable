import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type {
	ArchivedHistoryView,
	ServerFrame,
	TasksView,
	WorkReceiversView,
	WorkSourcesView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { frameListeners } from "./frame-taps.ts";
import { useLive } from "./live.ts";
import { translate as t } from "./messages.ts";
import { mergeBook } from "./task-board-model.ts";
import { listing, type TaskGrant, useRead } from "./task-board-reads.ts";
import { useWorkVisit } from "./work-return.ts";
import { segmentKey } from "./work-segment.ts";

/** Stored messages can arrive without a task status frame. Never append socket
 * content: a start-over may already have moved the destination. */
export function useWorkRevision(room?: string) {
	const { version } = useLive();
	const [revision, update] = useState(0);
	const refresh = useCallback(() => update((n) => n + 1), []);
	useEffect(() => {
		function listen(frame: ServerFrame) {
			if (
				frame.type === "changed" ||
				frame.type === "room_changed" ||
				frame.type === "list_changed" ||
				frame.type === "task_status_changed" ||
				((frame.type === "message" ||
					frame.type === "accepted" ||
					frame.type === "edited") &&
					frame.message.id > 0 &&
					(!room || frame.room === room))
			)
				refresh();
		}
		frameListeners.add(listen);
		return () => {
			frameListeners.delete(listen);
		};
	}, [room, refresh]);
	return {
		cause: useMemo(() => ({ version, revision }), [version, revision]),
		refresh,
	};
}

interface Page {
	more?: boolean;
	cursor?: string;
}
interface Stream<P extends Page> {
	pages: P[];
	failed: boolean;
}
const queryPath = (path: string, query: string, cursor?: string) =>
	path +
	(query ? `&query=${encodeURIComponent(query)}` : "") +
	(cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");

/** Each API issues its own cursor. One click advances each incomplete stream once.
 * A new filter, login or refreshed first page ends all outstanding continuations. */
function usePages<P extends Page>(
	grant: TaskGrant,
	cause: { depth: Map<string, number> },
	path: string | undefined,
	query: string,
	first?: P,
) {
	const { depth } = cause;
	const scope = useMemo(
		() => ({ grant, path, query, first, depth }),
		[grant, path, query, first, depth],
	);
	const [held, set] = useState<Stream<P> & { scope: typeof scope }>();
	const loading = useRef<AbortController>(undefined);
	const [busy, setBusy] = useState(false);
	const stop = useCallback(() => {
		loading.current?.abort();
		loading.current = undefined;
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: abort the prior scope's continuation before rendering a different query
	useLayoutEffect(() => {
		setBusy(false);
		return stop;
	}, [stop, scope]);
	const read = useMemo(() => {
		if (!path) return;
		return async (signal: AbortSignal): Promise<Stream<P>> => {
			try {
				// Rebuild the visible window under the new snapshot. Only counts
				// survive Files, not old rows or another grant's opaque cursors.
				const pages = [
					first ?? (await grant.access<P>(queryPath(path, query), signal)),
				];
				const seen = new Set<string>();
				while (pages.length < (depth.get(path) ?? 1)) {
					const last = pages.at(-1);
					if (!last?.more) break;
					if (!last.cursor || seen.has(last.cursor))
						throw new ApiFailure(t("Task unavailable."));
					seen.add(last.cursor);
					pages.push(
						await grant.access<P>(queryPath(path, query, last.cursor), signal),
					);
				}
				return { pages, failed: false };
			} catch (error) {
				// Hosts without an archive grant do not expose the route.
				return {
					pages: [],
					failed: !(
						error instanceof ApiFailure &&
						error.status === 404 &&
						path.startsWith("archive/")
					),
				};
			}
		};
	}, [grant, first, path, query, depth]);
	const receive = useCallback(
		(result: Stream<P>) => {
			stop();
			setBusy(false);
			set({ scope, ...result });
		},
		[scope, stop],
	);
	useRead(grant, cause, read, receive);
	const current = held?.scope === scope ? held : undefined;
	const pages = current?.pages ?? (first ? [first] : []);
	const last = pages.at(-1);
	const cursor = last?.more ? last.cursor : undefined;
	async function advance() {
		if (!path || !cursor || loading.current || !current) return;
		const controller = new AbortController();
		loading.current = controller;
		setBusy(true);
		try {
			const page = await grant.access<P>(
				queryPath(path, query, cursor),
				controller.signal,
			);
			if (
				page.more &&
				(!page.cursor || pages.some((one) => one.cursor === page.cursor))
			)
				throw new ApiFailure(t("Task unavailable."));
			if (!controller.signal.aborted) {
				depth.set(path, pages.length + 1);
				set({ scope, pages: [...pages, page], failed: false });
			}
		} catch {
			if (!controller.signal.aborted) set({ scope, pages: [], failed: true });
		} finally {
			if (loading.current === controller) {
				loading.current = undefined;
				setBusy(false);
			}
		}
	}
	return {
		pages,
		more: !!cursor,
		busy,
		advance,
		failed: current?.failed || (last?.more && !cursor),
		loading: !!path && !current && !first,
	};
}

export function useWorkPages(
	grant: TaskGrant,
	first: TasksView | undefined,
	selected?: string,
) {
	const board = useWorkVisit()?.memory.board;
	// Listings live only in this mount. A denial masks old previews, not a
	// newly authorized list after leaving the board. Drafts stay deleted.
	const initialListing = useRef(first);
	useLayoutEffect(() => {
		if (!board || initialListing.current || !board.unavailable.size) return;
		board.unavailable = new Set();
		board.changed.emit();
	}, [board]);
	const unavailable = useSyncExternalStore(
		board?.changed.subscribe ?? noop,
		() => board?.unavailable,
	);
	const [query, setQuery] = useState(board?.query ?? "");
	const [past, setPast] = useState(board?.expanded ?? false);
	const { cause, refresh } = useWorkRevision();
	const needle = query.trim();
	// Changing inclusion restarts even the unfiltered room and receiver streams.
	const depth = useMemo(
		() =>
			board && board.query.trim() === needle && board.expanded === past
				? board.depth
				: new Map<string, number>(),
		[board, needle, past],
	);
	const change = useMemo(() => ({ cause, depth }), [cause, depth]);
	const ledger = usePages<TasksView>(
		grant,
		change,
		first ? listing : undefined,
		needle,
		needle ? undefined : first,
	);
	const sources = usePages<WorkSourcesView>(
		grant,
		change,
		"tasks/sources?limit=25",
		needle,
	);
	const receivers = usePages<WorkReceiversView>(
		grant,
		change,
		"tasks/receivers?limit=25",
		needle,
	);
	const archive = usePages<ArchivedHistoryView>(
		grant,
		change,
		past ? "archive/history?limit=25" : undefined,
		needle,
	);
	const streams = [ledger, sources, receivers, archive];
	useLayoutEffect(() => {
		if (board) Object.assign(board, { query, expanded: past, depth });
	}, [board, query, past, depth]);
	const tasks = new Map(
		ledger.pages.flatMap((page) =>
			mergeBook(undefined, page).tasks.map((task) => [task.id, task] as const),
		),
	);
	return {
		query,
		unavailable,
		setQuery,
		past,
		togglePast: () => setPast(!past),
		tasks: [...tasks.values()],
		sources: sources.pages.flatMap((page) => page.entries),
		receivers: receivers.pages.flatMap((page) => page.entries),
		archive: archive.pages.flatMap((page) => page.entries),
		busy: streams.some((s) => s.busy || s.loading),
		more: streams.some((s) => s.more),
		failed: streams.some((s) => s.failed),
		advance: () => {
			for (const stream of streams) void stream.advance();
		},
		refresh: useCallback(() => {
			// A return after a failed list must reauthorize a denied row rather
			// than permanently hiding it. Never unmask stale, retained previews.
			if (board && !selected && board.unavailable.size) {
				const retained = new Set([
					...sources.pages.flatMap((page) =>
						page.entries.map((entry) => segmentKey({ ...entry, kind: "room" })),
					),
					...archive.pages.flatMap((page) =>
						page.entries.map((entry) =>
							segmentKey({ ...entry, kind: "archive" }),
						),
					),
					...ledger.pages.flatMap((page) =>
						page.tasks.map((task) => `task:${task.id}`),
					),
				]);
				board.unavailable = new Set(
					[...board.unavailable].filter((key) => retained.has(key)),
				);
				board.changed.emit();
			}
			refresh();
		}, [refresh, board, selected, sources.pages, archive.pages, ledger.pages]),
	};
}
const noop = () => () => {};
export type WorkPages = ReturnType<typeof useWorkPages>;
