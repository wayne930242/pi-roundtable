import type {
	ApprovalDetail,
	ApprovalOrigin,
	ApprovalSnapshot,
	NativeApproval,
} from "../../src/api-types.ts";
import { hangsUnder } from "./room-surface.ts";
import type { CardState, RoomsState } from "./rooms-types.ts";

export type Approval = ApprovalSnapshot["cards"][number];
export function isOpen(
	card: ApprovalDetail,
): card is
	| Extract<Approval, { kind: "live" }>
	| (Extract<Approval, { kind: "managed" }> & { phase: "open" }) {
	return card.kind === "live" ? card.revision === 1 : card.phase === "open";
}
export const originalPrompt = (card: Approval) =>
	card.kind === "live" ? card.frame.id : card.prompt;
export const sourceRoom = (card: Approval) =>
	card.kind === "live"
		? card.room
		: card.origin.kind === "web"
			? card.origin.room
			: undefined;
export const byTime = (a: Approval, b: Approval) =>
	Date.parse(a.at) - Date.parse(b.at) || a.ref.localeCompare(b.ref);

/** Undefined means app v1 without the optional protocol. An empty index is not that fallback. */
export interface ApprovalIndex {
	status: "checking" | "ready" | "unavailable";
	native: ReadonlyMap<string, NativeApproval>;
	byRef: ReadonlyMap<string, ApprovalDetail>;
	byPrompt: ReadonlyMap<string, ApprovalDetail>;
	open: readonly Approval[];
	/** Only cards first seen waiting here. An old notification may open a receipt, not insert it. */
	inline: ReadonlyMap<string, number>;
	/** While inline has a position but no detail, suppress the matching native fallback too. */
	checkingPrompts?: ReadonlyMap<string, string>;
	pending: ReadonlySet<string>;
	/** An absent projection is inconclusive until the exact lookup settles. */
	misses?: ReadonlyMap<string, "missing" | "retrying" | "clock">;
	/** Server still reports open past the local deadline. Never a grant. */
	clock?: ReadonlySet<string>;
	/** A write needs a read-back, distinct from an outstanding decision or Stop. */
	verifying?: ReadonlySet<string>;
}
export function emptyIndex(status: ApprovalIndex["status"]): ApprovalIndex {
	return {
		status,
		native: new Map(),
		byRef: new Map(),
		byPrompt: new Map(),
		open: [],
		inline: new Map(),
		pending: new Set(),
	};
}

/** A native presentation is not permission. The server intersects speaker, named and owner rules. */
export function nativeAnswer(index: ApprovalIndex | undefined, prompt: string) {
	if (!index) return true;
	const hint = index.native.get(prompt);
	return (
		index.status === "ready" &&
		hint?.kind === "ordinary" &&
		hint.canDecide === true &&
		!index.pending.has(prompt)
	);
}

/** A close or an expiry invalidates one open occurrence, not unrelated waiting cards. */
export function removeOpen(
	index: ApprovalIndex,
	remove: (card: Approval) => boolean,
): ApprovalIndex {
	return removeRefs(
		index,
		new Set(index.open.filter(remove).map((card) => card.ref)),
	);
}

/** A refused read also withdraws receipts and their Stop controls. */
export function removeRefs(
	index: ApprovalIndex,
	refs: ReadonlySet<string>,
): ApprovalIndex {
	if (!refs.size) return index;
	return {
		...index,
		open: index.open.filter((card) => !refs.has(card.ref)),
		byRef: new Map([...index.byRef].filter(([ref]) => !refs.has(ref))),
		byPrompt: new Map(
			[...index.byPrompt].filter(([, card]) => !refs.has(card.ref)),
		),
		inline: new Map([...index.inline].filter(([ref]) => !refs.has(ref))),
	};
}

/** A fresh list, native close or deadline invalidates the operation immediately.
 * Retain only the timeline position and opaque slot binding until the batch settles. */
export function recheckOpen(
	index: ApprovalIndex,
	remove: (card: Approval) => boolean,
): ApprovalIndex {
	const next = removeOpen(index, remove);
	if (next === index) return index;
	const checkingPrompts = new Map(index.checkingPrompts);
	for (const [prompt, card] of index.byPrompt) {
		if (!next.byRef.has(card.ref)) checkingPrompts.set(prompt, card.ref);
	}
	return { ...next, inline: index.inline, checkingPrompts };
}

export type TaskScope = Pick<
	Extract<ApprovalOrigin, { kind: "task" }>,
	"owner" | "taskId" | "conversationId" | "assignmentVersion"
> & { team?: string };
export type WaitingScope =
	| { room: string; seat?: string; direct?: boolean }
	| TaskScope;
export type WaitingEntry =
	| { kind: "native"; id: string; card: CardState }
	| { kind: "approval"; id: string; approval: Approval; prompt?: string };

export function matchesTask(origin: ApprovalOrigin, scope: TaskScope) {
	return (
		origin.kind === "task" &&
		origin.owner === scope.owner &&
		origin.taskId === scope.taskId &&
		origin.conversationId === scope.conversationId &&
		origin.assignmentVersion === scope.assignmentVersion &&
		(scope.team === undefined || origin.team === scope.team)
	);
}
function inRoom(
	state: RoomsState,
	room: string | undefined,
	scope: Extract<WaitingScope, { room: string }>,
) {
	return (
		room !== undefined &&
		(scope.room === room ||
			(!scope.direct && hangsUnder(state, room, scope.room)))
	);
}
function inScope(state: RoomsState, card: Approval, scope: WaitingScope) {
	if (!("room" in scope))
		return (
			card.kind === "managed" &&
			scope.owner === state.principal?.id &&
			matchesTask(card.origin, scope)
		);
	if (scope.seat !== undefined)
		return (
			card.kind === "managed" &&
			card.origin.kind === "web" &&
			card.origin.room === scope.room &&
			card.origin.seat === scope.seat
		);
	return inRoom(state, sourceRoom(card), scope);
}

/** One entry per authorized operation, whether its room currently has a DOM slot or not. */
export function waitingIndex(
	state: RoomsState,
	scope?: WaitingScope,
): WaitingEntry[] {
	const { approvals } = state;
	if (approvals && (state.gate?.length || state.forbidden)) return [];
	const rows: WaitingEntry[] = [];
	for (const id of state.cardOrder) {
		const card = state.cards[id];
		if (
			!card ||
			card.outcome ||
			(scope &&
				(!("room" in scope) ||
					scope.seat !== undefined ||
					!inRoom(state, card.room, scope)))
		)
			continue;
		if (card.frame.kind === "approval" && approvals) {
			const hint = approvals.native.get(id);
			if (hint?.kind !== "ordinary" || hint.canDecide !== true) continue;
		}
		rows.push({ kind: "native", id, card });
	}
	if (!approvals) return rows;
	for (const approval of approvals.open) {
		if (approvals.verifying?.has(approval.ref)) continue;
		if (scope && !inScope(state, approval, scope)) continue;
		const prompt = originalPrompt(approval);
		rows.push({
			kind: "approval",
			id: approval.ref,
			approval,
			...(prompt && { prompt }),
		});
	}
	const time = (row: WaitingEntry) =>
		Date.parse(
			row.kind === "native" ? (row.card.frame.at ?? "") : row.approval.at,
		) || 0;
	return rows.sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
}
