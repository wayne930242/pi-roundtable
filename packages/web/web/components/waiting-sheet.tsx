import { useLayoutEffect, useRef } from "react";
import { useSelector } from "../lib/app-store.ts";
import {
	type Approval,
	isOpen,
	type WaitingEntry,
} from "../lib/approval-index.ts";
import {
	approvalSource,
	approvalStatus,
} from "../lib/approval-presentation.ts";
import { useApproval, useWaiting } from "../lib/approvals.ts";
import { useConfig } from "../lib/config.ts";
import { ago } from "../lib/format.ts";
import { useLive } from "../lib/live.ts";
import { plural, translate as t } from "../lib/messages.ts";
import {
	closeWaitingList,
	openWaiting,
	useWaitingView,
	type WaitingView,
} from "../lib/waiting.ts";
import { installWaitingStyle } from "../lib/waiting-style.ts";
import { ExactApprovalCard } from "./cards-approval.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";

function titleOf(card: Approval) {
	return (
		card.frame?.title ||
		(card.kind === "managed" && card.message) ||
		t("Awaiting approval")
	);
}

export function WaitingSheetHost() {
	const view = useWaitingView();
	const viewer = useSelector((state) => state.principal?.id);
	const changed = !!view && viewer !== view.owner;
	useLayoutEffect(() => {
		if (changed) closeWaitingList();
	}, [changed]);
	return !changed && view ? <WaitingSheet view={view} /> : null;
}

function WaitingSheet({ view }: { view: WaitingView }) {
	installWaitingStyle();
	const { timeZone } = useConfig();
	const { selection, scope } = view;
	const rows = useWaiting(scope);
	const detail = useApproval(selection?.ref, selection?.generation);
	const status = useSelector((state) =>
		state.forbidden || state.gate?.length ? undefined : state.approvals?.status,
	);
	const checking = !!detail && selection?.beforeRefresh?.deref() === detail;
	const card = status === "ready" && !checking ? detail : undefined;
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
				: status === "checking" || checking
					? t("Loading…")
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
							card={card}
							timeZone={timeZone}
							slot={selection.prompt}
						/>
						{isOpen(card) && (
							<p className="hint close-hint">
								{t("Closing leaves this card waiting.")}
							</p>
						)}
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
												{t("View “{title}”", { title: titleOf(row.approval) })}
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
						? approvalSource(row.approval, rooms)?.label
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
							<strong>
								{row.kind === "approval"
									? titleOf(row.approval)
									: row.card.frame.title}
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
