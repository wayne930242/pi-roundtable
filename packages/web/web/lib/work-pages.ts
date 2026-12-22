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
import { frameListeners, invalidatesTasks } from "./frame-taps.ts";
import { useLive } from "./live.ts";
import { translate as t } from "./messages.ts";
import { mergeBook } from "./task-board-model.ts";
import {
	type Listing,
	listing,
	type TaskGrant,
	useRead,
	type useTaskBook,
} from "./task-board-reads.ts";
import { useWorkVisit } from "./work-return.ts";

/** Stored messages can arrive without a task status frame. Never append socket
 * content: a start-over may already have moved the destination. */
export function useWorkRevision(room?: string) {
	const { version } = useLive();
	const [revision, update] = useState(0);
	const refresh = useCallback(() => update((n) => n + 1), []);
	useEffect(() => {
		function listen(frame: ServerFrame) {
			if (
				invalidatesTasks(frame) ||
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
	revocations: Listing<P>["revocations"];
	pages: P[];
	failed: boolean;
}
interface LoadedStream<P extends Page> extends Stream<P> {
	observations?: (() => void)[];
}
const queryPath = (path: string, query: string, cursor?: string) =>
	path +
	(query ? `&query=${encodeURIComponent(query)}` : "") +
	(cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");

function nextCursor(page: Page, seen: ReadonlySet<string | undefined>) {
	if (!page.more) return;
	if (!page.cursor || seen.has(page.cursor))
		throw new ApiFailure(t("Task unavailable."));
	return page.cursor;
}

/** Each API issues its own cursor. One click advances each incomplete stream once.
 * The ledger's refreshed head invalidates the window, while a discussion's
 * first page belongs to one particular detail receipt and pins the scope. */
export function usePages<P extends Page>(
	grant: TaskGrant,
	/** `whole` reads the list to its end, for a caller that shows all of it. */
	cause: { depth: Map<string, number>; head?: Listing<P>; whole?: true },
	path: string | undefined,
	query: string,
	receipt?: Listing<P>,
	begin?: (revocations: Listing<P>["revocations"]) => (page: P) => void,
) {
	const board = useWorkVisit()?.memory.board;
	const { depth, head, whole } = cause;
	// A complete head supersedes every older tail immediately.
	const pinned =
		receipt ?? (head?.value.more && head.value.cursor ? undefined : head);
	const scope = useMemo(
		() => ({ grant, path, query, pinned, depth }),
		[grant, path, query, pinned, depth],
	);
	const latest = useRef(head);
	useLayoutEffect(() => {
		latest.current = head;
	}, [head]);
	const [held, set] = useState<Stream<P> & { scope: typeof scope }>();
	// A pending click belongs to this scope only. Persist depth for Files
	// and reconnects only once the requested page actually arrives.
	const requested = useRef<number>(undefined);
	const rebuilding = useRef(false);
	const loading = useRef<AbortController>(undefined);
	const [busy, setBusy] = useState(false);
	const stop = useCallback(() => {
		loading.current?.abort();
		loading.current = undefined;
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: abort the prior scope's continuation before rendering a different query
	useLayoutEffect(() => {
		requested.current = undefined;
		rebuilding.current = false;
		setBusy(false);
		return stop;
	}, [stop, scope]);
	const read = useMemo(() => {
		if (!path) return;
		return async (signal: AbortSignal): Promise<LoadedStream<P>> => {
			// Retire the old cursor, not the click. A queued rebuild picks up
			// the latest head only after this entire window has settled.
			stop();
			rebuilding.current = true;
			const first = pinned ?? latest.current;
			// Continuations belong to the first request, not the time they arrive.
			const revocations = first ? first.revocations : board?.revocations;
			// Observe only accepted reads, never a reused first page or partial stream.
			const observations: (() => void)[] = [];
			const load = async (cursor?: string) => {
				const observe = begin?.(revocations);
				const page = await grant.access<P>(
					queryPath(path, query, cursor),
					signal,
				);
				if (observe) observations.push(() => observe(page));
				return page;
			};
			const pages: P[] = [];
			try {
				// Rebuild the visible window under the new snapshot. Only counts
				// survive Files, not old rows or another grant's opaque cursors.
				const start = first?.value ?? (await load());
				pages.push(start);
				const seen = new Set<string>();
				let cursor = nextCursor(start, seen);
				while (
					cursor &&
					(whole || pages.length < (requested.current ?? depth.get(path) ?? 1))
				) {
					seen.add(cursor);
					const page = await load(cursor);
					cursor = nextCursor(page, seen);
					pages.push(page);
				}
				return { pages, revocations, failed: false, observations };
			} catch (error) {
				// Only a missing first page can mean the host has no archive.
				// A later 404 can mean the cursor expired. Retry from a new head.
				return {
					pages: [],
					revocations,
					failed: !(
						pages.length === 0 &&
						error instanceof ApiFailure &&
						error.status === 404 &&
						path.startsWith("archive/")
					),
				};
			}
		};
	}, [grant, pinned, path, query, depth, whole, board, begin, stop]);
	const receive = useCallback(
		({ observations, ...result }: LoadedStream<P>) => {
			for (const observe of observations ?? []) observe();
			rebuilding.current = false;
			if (!result.failed && requested.current && scope.path) {
				if (result.pages.length >= requested.current)
					scope.depth.set(scope.path, requested.current);
				requested.current = undefined;
			}
			setBusy(false);
			set({ scope, ...result });
		},
		[scope],
	);
	useRead(grant, cause, read, receive);
	const first = pinned ?? head;
	const current = held?.scope === scope ? held : undefined;
	const pages = current?.pages ?? (first ? [first.value] : []);
	const last = pages.at(-1);
	const cursor = last?.more ? last.cursor : undefined;
	async function advance() {
		if (!path || !cursor || requested.current || !current) return;
		requested.current = pages.length + 1;
		setBusy(true);
		if (rebuilding.current) return;
		const controller = new AbortController();
		loading.current = controller;
		try {
			const observe = begin?.(current.revocations);
			const page = await grant.access<P>(
				queryPath(path, query, cursor),
				controller.signal,
			);
			nextCursor(page, new Set(pages.map((one) => one.cursor)));
			if (!controller.signal.aborted) {
				observe?.(page);
				depth.set(path, pages.length + 1);
				requested.current = undefined;
				set({ ...current, pages: [...pages, page], failed: false });
			}
		} catch {
			if (!controller.signal.aborted)
				set({ ...current, pages: [], failed: true });
		} finally {
			if (loading.current === controller) {
				loading.current = undefined;
				setBusy(false);
			}
		}
	}
	return {
		pages,
		revocations: current ? current.revocations : first?.revocations,
		more: !!cursor,
		busy: busy || (!!first && !current),
		advance,
		failed: current?.failed || (last?.more && !cursor),
		loading: !!path && !current && !first,
	};
}

export function useWorkPages(
	{
		grant,
		denied: refused,
		listed: first,
		origins,
	}: Pick<
		ReturnType<typeof useTaskBook>,
		"grant" | "denied" | "listed" | "origins"
	>,
	/** The list is not shown, so nothing is read for it. */
	unused = false,
) {
	const denied = refused || unused;
	const board = useWorkVisit()?.memory.board;
	const revocations = useSyncExternalStore(
		board?.changed.subscribe ?? noop,
		() => board?.revocations,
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
	// The task book refreshes the unfiltered first page. Its new snapshot
	// starts the continuations; the frame itself still has the old cursor.
	const unfiltered = useMemo(() => ({ depth, head: first }), [depth, first]);
	const ledger = usePages<TasksView>(
		grant,
		needle ? change : unfiltered,
		!denied && first ? listing : undefined,
		needle,
		undefined,
		origins.begin,
	);
	const sources = usePages<WorkSourcesView>(
		grant,
		change,
		denied ? undefined : "tasks/sources?limit=25",
		needle,
	);
	const receivers = usePages<WorkReceiversView>(
		grant,
		change,
		denied ? undefined : "tasks/receivers?limit=25",
		needle,
	);
	const archive = usePages<ArchivedHistoryView>(
		grant,
		change,
		!denied && past ? "archive/history?limit=25" : undefined,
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
		// A fresh list authorizes its own rows only. It cannot unlock a detail,
		// recover a draft or make an older preview safe to display again.
		visible(kind: "task" | "room" | "archive", key: string) {
			const stream =
				kind === "task" ? ledger : kind === "room" ? sources : archive;
			return stream.revocations?.get(key) === revocations?.get(key);
		},
		setQuery,
		past,
		togglePast: () => setPast(!past),
		tasks: [...tasks.values()].map(origins.project),
		sources: sources.pages.flatMap((page) => page.entries),
		receivers: receivers.pages.flatMap((page) => page.entries),
		archive: archive.pages.flatMap((page) => page.entries),
		busy: streams.some((s) => s.busy || s.loading),
		more: streams.some((s) => s.more),
		failed: streams.some((s) => s.failed),
		advance: () => {
			for (const stream of streams) void stream.advance();
		},
		refresh,
	};
}
const noop = () => () => {};
export type WorkPages = ReturnType<typeof useWorkPages>;
