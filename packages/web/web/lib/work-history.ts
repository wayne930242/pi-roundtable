import {
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type {
	WorkResumeInput,
	WorkResumeReceipt,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { type TaskGrant, useRead } from "./task-board-reads.ts";
import { useWorkRevision } from "./work-pages.ts";
import {
	setAvailability,
	type TaskDraft,
	useWorkVisit,
} from "./work-return.ts";
import {
	checkedPage,
	type SegmentLink,
	type SegmentPage,
	sameSegment,
	segmentKey,
	segmentPath,
	segmentRead,
	writable,
} from "./work-segment.ts";

/** The caller keys this component by the entire route (including the hit). Only
 * an independently authorized GET can supply messages or enable a composer. */
export function useWorkHistory(grant: TaskGrant, link: SegmentLink) {
	const board = useWorkVisit()?.memory.board;
	if (!board) throw new ApiFailure(t("Task unavailable."));
	const key = segmentKey(link);
	// A delayed branch refusal can belong to the previous mount of this same source.
	const token = useSyncExternalStore(board.changed.subscribe, () =>
		board.revocations.get(key),
	);
	const { cause, refresh } = useWorkRevision(link.room);
	const root = useRef<HTMLDivElement>(null);
	const saved = useRef(board.segments.get(key));
	const range = useRef(
		saved.current?.hit === link.message ? saved.current : undefined,
	);
	const jump = useRef(false);
	const [window, setWindow] = useState<{
		grant: TaskGrant;
		token: symbol | undefined;
		page: SegmentPage;
	}>();
	const [denied, setDenied] = useState(false);
	const [moving, setMoving] = useState(false);
	const [failed, setFailed] = useState(false);
	const pending = useRef<AbortController>(undefined);
	const [target] = useState(link);
	const epoch = useRef(0);
	const forget = useCallback(() => {
		epoch.current++;
		pending.current?.abort();
		pending.current = undefined;
		setMoving(false);
		range.current = undefined;
		setAvailability(board, key, false);
		setWindow(undefined);
		setDenied(true);
	}, [board, key]);
	const get = useCallback(
		async (signal: AbortSignal, cursor?: Parameters<typeof segmentRead>[1]) => {
			try {
				const next = await grant.access<SegmentPage>(
					segmentRead(target, cursor),
					signal,
				);
				return checkedPage(target, next, cursor);
			} catch (error) {
				if (
					!signal.aborted &&
					grant.active() &&
					error instanceof ApiFailure &&
					[401, 403, 404].includes(error.status ?? 0)
				)
					forget();
				throw error;
			}
		},
		[grant, target, forget],
	);
	const load = useCallback(
		async (signal: AbortSignal) => {
			const started = epoch.current;
			const access = board.revocations.get(key);
			const position = range.current;
			const latest = jump.current;
			const result = await get(
				signal,
				latest || position?.latest
					? { latest: true }
					: position
						? { message: position.last }
						: undefined,
			);
			// After Files the previous page may have spanned several reads. Restore
			// those exact boundaries before applying its saved pixel offset.
			if (position && !latest) {
				while (
					started === epoch.current &&
					result.more &&
					result.messages[0] &&
					result.messages[0].id > position.first
				) {
					const before = result.messages[0].id;
					const earlier = await get(signal, { before });
					if (
						!earlier.messages.length ||
						(earlier.messages.at(-1)?.id ?? Infinity) >= before
					)
						throw new ApiFailure(t("Task unavailable."));
					const prefix = earlier.messages.filter((m) => m.id >= position.first);
					result.messages.unshift(...prefix);
					result.more = earlier.more || prefix.length < earlier.messages.length;
					if (prefix.length < earlier.messages.length) break;
				}
			}
			return { result, started, access };
		},
		[get, board, key],
	);
	const receive = useCallback(
		(page: SegmentPage) => {
			pending.current?.abort();
			pending.current = undefined;
			setMoving(false);
			setFailed(false);
			setDenied(false);
			setAvailability(board, key, true);
			const box = root.current;
			if (
				range.current?.latest &&
				box &&
				box.clientHeight > 0 &&
				box.scrollHeight - box.clientHeight - box.scrollTop <= 2 &&
				!page.newer
			)
				jump.current = true;
			setWindow({ grant, page, token: board.revocations.get(key) });
		},
		[grant, board, key],
	);
	const accept = useCallback(
		({ result, started, access }: Awaited<ReturnType<typeof load>>) => {
			if (started === epoch.current && board.revocations.get(key) === access)
				receive(result);
		},
		[board, key, receive],
	);
	const error = useRead(grant, cause, load, accept);
	const page =
		window?.grant === grant &&
		window.token === token &&
		!error &&
		grant.connected
			? window.page
			: undefined;
	const offset = useRef<number>(undefined);
	const mounted = useRef(false);
	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			pending.current?.abort();
		};
	}, []);
	useLayoutEffect(() => {
		const box = root.current;
		const first = page?.messages[0];
		const last = page?.messages.at(-1);
		if (!page || !box || !first || !last) return;
		const position = {
			top: 0,
			first: first.id,
			last: last.id,
			hit: link.message,
			latest:
				!page.newer &&
				(!link.message || jump.current || !!range.current?.latest),
		};
		if (offset.current !== undefined)
			box.scrollTop = box.scrollHeight - offset.current;
		else if (jump.current || !range.current) box.scrollTop = box.scrollHeight;
		else box.scrollTop = range.current.top;
		offset.current = undefined;
		jump.current = false;
		range.current = position;
		board.segments.set(key, position);
		return () => {
			position.top = box.scrollTop;
		};
	}, [page, key, link.message, board]);
	async function extend(direction: "before" | "after") {
		const before = direction === "before";
		const id = page?.messages.at(before ? 0 : -1)?.id;
		if (!page || !id || pending.current || !grant.active()) return;
		const controller = new AbortController();
		pending.current = controller;
		setMoving(true);
		try {
			const part = await get(
				controller.signal,
				before ? { before: id } : { after: id },
			);
			if (
				controller.signal.aborted ||
				!grant.active() ||
				board?.revocations.get(key) !== token
			)
				return;
			if (
				!part.messages.length ||
				part.messages.some((m) => (before ? m.id >= id : m.id <= id))
			)
				throw new ApiFailure(t("Task unavailable."));
			const box = root.current;
			if (before && box) offset.current = box.scrollHeight - box.scrollTop;
			if (before) {
				part.messages.push(...page.messages);
				part.newer = page.newer;
			} else {
				part.messages.unshift(...page.messages);
				part.more = page.more;
			}
			receive(part);
		} catch {
			if (!controller.signal.aborted) setFailed(true);
		} finally {
			if (pending.current === controller) {
				pending.current = undefined;
				setMoving(false);
			}
		}
	}
	const { drafts, changed } = board;
	const draft = useSyncExternalStore(changed.subscribe, () => drafts.get(key));
	const put = (value?: TaskDraft) => {
		if (value?.text) drafts.set(key, value);
		else drafts.delete(key);
		changed.emit();
	};
	const edit = (text: string) => {
		if (drafts.get(key)?.status !== "sending") put({ text, status: "editing" });
	};
	async function send() {
		const held = drafts.get(key);
		if (
			!page ||
			!writable(page) ||
			target.kind !== "room" ||
			!grant.active() ||
			!held?.text.trim() ||
			held.status === "sending"
		)
			return;
		const sending: TaskDraft = { text: held.text, status: "sending" };
		put(sending);
		let accepted = false;
		try {
			const { generation, segment } = target;
			const receipt = await grant.access<WorkResumeReceipt>(
				`${segmentPath(target)}/resume`,
				undefined,
				{ generation, segment, text: held.text } satisfies WorkResumeInput,
			);
			accepted =
				sameSegment(target, receipt) &&
				Number.isSafeInteger(receipt.message) &&
				receipt.message >= segment;
		} catch {
			// A refusal can follow a committed (cancelled) row. Never replay a POST.
		} finally {
			if (drafts.get(key) === sending)
				put(accepted ? undefined : { ...sending, status: "failed" });
			if (mounted.current && grant.active()) {
				jump.current = true;
				refresh();
			}
		}
	}
	return {
		root,
		page,
		moving,
		extend,
		denied: denied || board.unavailable.has(key),
		forget,
		error: error || failed,
		refresh,
		draft,
		edit,
		send,
	};
}
