import { useContext, useLayoutEffect, useRef } from "react";
import { useSelector } from "../lib/app-store.ts";
import { validRef } from "../lib/approval-book.ts";
import type { WaitingEntry } from "../lib/approval-index.ts";
import {
	approvalSource,
	approvalStatus,
} from "../lib/approval-presentation.ts";
import { useApproval, useWaiting } from "../lib/approvals.ts";
import { useConfig } from "../lib/config.ts";
import { ago } from "../lib/format.ts";
import { useLive } from "../lib/live.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { PrimaryStatus } from "../lib/task-status.ts";
import {
	closeWaitingList,
	openWaiting,
	useWaitingSource,
	useWaitingView,
	type WaitingView,
} from "../lib/waiting.ts";
import { installWaitingStyle } from "../lib/waiting-style.ts";
import { ExactApprovalCard } from "./cards-approval.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";

function titleOf(row: WaitingEntry) {
	const frame = row.kind === "approval" ? row.approval.frame : row.card.frame;
	if (frame && frame.kind !== "approval") return frame.title;
	let label = frame?.approval?.action.trim() || frame?.title.trim();
	// Without a Web frame use only the action heading or a plain summary.
	// The rest of a managed message can include the tool and all its arguments.
	if (!label && row.kind === "approval" && row.approval.kind === "managed") {
		const [line, more] = row.approval.message.split(/[\r\n]/, 2);
		label =
			line?.trim().match(/^\*\*(.+)\*\*$/)?.[1] ||
			(more === undefined ? line?.trim() : undefined);
	}
	const text = (label || t("Awaiting approval")).replace(/\s+/g, " ");
	const points = Array.from(text);
	return points.length > 80 ? `${points.slice(0, 79).join("")}…` : text;
}

export function WaitingSheetHost() {
	const view = useWaitingView();
	const viewer = useSelector((state) => state.principal?.id);
	const changed = !!view && viewer !== view.owner;
	useLayoutEffect(() => {
		if (changed) closeWaitingList();
	}, [changed]);
	const tasks = useWaitingSource(view?.scope);
	return !changed && view ? (
		<PrimaryStatus.Provider value={tasks}>
			<WaitingSheet view={view} />
		</PrimaryStatus.Provider>
	) : null;
}

function WaitingSheet({ view }: { view: WaitingView }) {
	installWaitingStyle();
	const { timeZone } = useConfig();
	const { selection, scope } = view;
	const rows = useWaiting(scope);
	const detail = useApproval(selection?.ref, selection?.generation);
	const index = useSelector((state) =>
		state.forbidden || state.gate?.length ? undefined : state.approvals,
	);
	const ref = selection?.ref;
	const miss = ref && index?.misses?.get(ref);
	const status = miss === "retrying" ? "unavailable" : index?.status;
	const checking =
		ref &&
		validRef(ref) &&
		!miss &&
		(!index?.byRef.has(ref) ||
			index.verifying?.has(ref) ||
			(!!detail && selection.beforeRefresh?.deref() === detail));
	const card = status === "ready" && !checking && !miss ? detail : undefined;
	const wording = useSelector(
		(state) => {
			const slot = selection?.prompt;
			const frame =
				slot && card && state.approvals?.byPrompt.get(slot) === card
					? state.cards[slot]?.frame
					: undefined;
			return frame?.kind === "approval" ? frame.wording : undefined;
		},
		JSON.stringify([selection?.prompt, card?.ref]),
	);
	const empty = !selection && !rows.length;
	const body = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (empty) closeWaitingList();
	}, [empty]);
	// Switching replaces the operation and all controls but keeps one modal and one Back step.
	useLayoutEffect(() => {
		const sheet = body.current?.closest("dialog");
		if (!sheet?.open || !selection) return;
		sheet
			.querySelector<HTMLElement>(".sheet-head button")
			?.focus({ preventScroll: true });
		if (body.current?.parentElement) body.current.parentElement.scrollTop = 0;
	}, [selection]);
	const approved =
		card?.kind === "managed"
			? card.decision?.choice === "approve"
			: card?.revision === 2 && card.outcome === "approved";
	const title = !selection
		? t("Cards waiting")
		: card
			? approvalStatus(
					card,
					card.kind === "managed" ? card.frame?.wording : wording,
				).label
			: status === "unavailable"
				? t("Reconnecting…")
				: status === "checking" || (status === "ready" && checking)
					? t("Loading…")
					: miss === "clock"
						? t("Check your device clock and reopen this card.")
						: t("No longer available");
	const others =
		card && view.choices
			? rows.filter(
					(row) =>
						row.kind === "approval" &&
						row.id !== card.ref &&
						view.choices?.get(row.id) === row.approval.generation,
				)
			: [];
	return (
		<Sheet
			open
			title={title}
			onClose={closeWaitingList}
			immediate
			heading={
				<span
					className="waiting-heading"
					data-approved={approved || undefined}
					aria-live="polite"
				>
					<Icon name={approved ? "check" : "shield"} size={18} />
					{title}
				</span>
			}
		>
			<div className="waiting-content" ref={body}>
				{!selection ? (
					<Picker rows={rows} view={view} />
				) : card ? (
					<div
						className="approval-dialog"
						key={card.ref}
						data-approved={approved || undefined}
					>
						<ExactApprovalCard
							dialog
							card={card}
							timeZone={timeZone}
							slot={selection.prompt}
						/>
						{others.length > 0 && (
							<div className="approval-next">
								<span>
									{plural(
										others.length,
										"{count} other approval waiting",
										"{count} other approvals waiting",
									)}
								</span>
								{others.map(
									(row) =>
										row.kind === "approval" && (
											<button
												type="button"
												key={row.id}
												onClick={() => openWaiting([row], scope)}
											>
												<span>
													{t("View “{title}”", {
														title: titleOf(row),
													})}
												</span>
												<Icon name="chevron" size={16} />
											</button>
										),
								)}
							</div>
						)}
					</div>
				) : (
					<p role="status">
						{status === "unavailable"
							? t(
									"Not connected right now. Try again when the connection is back.",
								)
							: title}
					</p>
				)}
			</div>
		</Sheet>
	);
}

function Picker({ rows, view }: { rows: WaitingEntry[]; view: WaitingView }) {
	const rooms = useSelector((state) => state.rooms);
	const tasks = useContext(PrimaryStatus);
	const { now } = useLive();
	const { timeZone } = useConfig();
	return (
		<ul className="waiting-list">
			{rows.map((row) => {
				const room =
					row.kind === "native" ? rooms[row.card.room]?.view : undefined;
				const parent = room?.parent ? rooms[room.parent]?.view : undefined;
				const source =
					row.kind === "approval"
						? approvalSource(row.approval, rooms, tasks, view.owner)?.label
						: parent
							? `${parent.displayName} › ${room?.displayName ?? ""}`
							: (room?.displayName ?? row.card.room);
				const at =
					row.kind === "approval" ? row.approval.at : row.card.frame.at;
				return (
					<li key={`${row.kind}:${row.id}`}>
						<button
							type="button"
							onClick={() =>
								openWaiting(
									[row],
									view.scope,
									view.scroller ? (view.scroller.deref() ?? null) : undefined,
								)
							}
						>
							<strong
								className={
									row.kind === "approval" || row.card.frame.kind === "approval"
										? "waiting-action"
										: undefined
								}
							>
								{titleOf(row)}
							</strong>
							<span className="meta">
								{source}
								{at ? ` · ${ago(at, now, timeZone)}` : ""}
							</span>
						</button>
					</li>
				);
			})}
		</ul>
	);
}
