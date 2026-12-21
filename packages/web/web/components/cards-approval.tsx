import { useCallback, useContext, useRef } from "react";
import type {
	ApprovalDetail,
	PromptApproval,
	PromptFrame,
} from "../../src/api-types.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { canStop } from "../lib/approval-client.ts";
import { isOpen, nativeAnswer } from "../lib/approval-index.ts";
import {
	approvalSource,
	approvalStatus,
} from "../lib/approval-presentation.ts";
import { installApprovalStyle } from "../lib/approval-style.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import type { CardState } from "../lib/rooms.ts";
import { PrimaryStatus } from "../lib/task-status.ts";
import { Collapse, CopyButton, Shell, useAnswering } from "./cards-shell.tsx";
import { PageCharacter } from "./character.tsx";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";

export function ApprovalCard({
	card,
	timeZone,
	frame,
}: {
	card: CardState;
	timeZone: string;
	frame: Extract<PromptFrame, { kind: "approval" }>;
}) {
	const { sent, send } = useAnswering(card);
	const index = useSelector((state) => state.approvals);
	const exact = index?.byPrompt.get(frame.id);
	if (exact || index?.checkingPrompts?.has(frame.id))
		return (
			<ExactApprovalCard card={exact} timeZone={timeZone} slot={frame.id} />
		);
	const hint = index?.native.get(frame.id);
	// The room socket delivered this readable frame. A hint governs answering, not reading.
	const ordinary = !index || hint?.kind === "ordinary";
	const timeout = frame.purpose === "turn-timeout";
	const disabled = sent || !nativeAnswer(index, frame.id);
	const answer = (approved: boolean) =>
		store.approvals.native(
			card,
			() => send({ type: "approval", prompt: frame.id, approved }),
			index !== undefined,
		);
	const { approval } = frame;
	return (
		<Shell
			card={card}
			timeZone={timeZone}
			tone={timeout ? "timeout" : "action"}
			icon={timeout ? "timer" : "shield"}
			title={frame.title}
		>
			<MessageMarkdown source={frame.message} />
			{approval ? <ApprovalDetails approval={approval} /> : null}
			{approval?.copy && !card.outcome ? (
				<CopyButton copy={approval.copy} />
			) : null}
			{frame.speakerOnly ? (
				<p className="hint">
					{t("Only the person this turn answers can approve it.")}
				</p>
			) : null}
			{frame.approvers?.length && !index ? (
				<p className="hint">
					{t("{names} can approve this, and so can an owner.", {
						names: frame.approvers.join(", "),
					})}
				</p>
			) : null}
			{frame.late && !card.outcome && ordinary ? (
				<p className="hint">
					{t(
						"The turn stopped waiting. Your answer starts a new turn in this room.",
					)}
				</p>
			) : null}
			<Collapse open={!card.outcome}>
				<div className="actions">
					<button
						type="button"
						className="secondary"
						disabled={disabled}
						onClick={() => answer(false)}
					>
						{frame.wording?.decline ??
							(timeout ? t("Stop turn") : t("Decline"))}
					</button>
					<button
						type="button"
						disabled={disabled}
						onClick={() => answer(true)}
					>
						{frame.wording?.approve ?? (timeout ? t("Continue") : t("Approve"))}
					</button>
				</div>
				{frame.wording?.footer ? (
					<p className="hint">{frame.wording.footer}</p>
				) : null}
			</Collapse>
		</Shell>
	);
}

function ApprovalDetails({ approval }: { approval: PromptApproval }) {
	return (
		<details className="prompt-details">
			<summary>{t("Details")}</summary>
			<dl className="facts">
				<div>
					<dt>{t("Tool")}</dt>
					<dd>{approval.tool}</dd>
				</div>
				<div>
					<dt>{t("Action")}</dt>
					<dd>{approval.action}</dd>
				</div>
			</dl>
			{Object.keys(approval.input).length ? (
				<pre className="prompt-input">
					{JSON.stringify(approval.input, null, 2)}
				</pre>
			) : null}
			{approval.files?.length ? (
				<ul className="prompt-files">
					{approval.files.map((file) => (
						<li key={file.path}>
							<Icon name="file" size={14} />
							<code>{file.path}</code>
							{file.bytes === undefined ? null : (
								<span className="meta">{file.bytes} B</span>
							)}
						</li>
					))}
				</ul>
			) : null}
			{approval.truncated ? (
				<p className="hint">
					{t("Long values are cut here; the action runs with the full text.")}
				</p>
			) : null}
		</details>
	);
}

/** The same control in a native slot, the primary conversation and an exact dialog. */
export function ExactApprovalCard({
	card,
	timeZone,
	slot,
	dialog,
}: {
	/** Only an invalidated inline slot can have a position without a detail. */
	card: ApprovalDetail | undefined;
	timeZone: string;
	dialog?: boolean;
	/** Only an existing room slot can supply its original wording after the operation ends. */
	slot?: string | undefined;
}) {
	const index = useSelector((state) => state.approvals);
	const rooms = useSelector((state) => state.rooms);
	const tasks = useContext(PrimaryStatus);
	const owner = useSelector((state) => state.principal?.id);
	const native = useSelector(
		(state) => (slot ? state.cards[slot]?.frame : undefined),
		slot,
	);
	// Ref cleanup runs before React detaches the article. Measure once, including
	// any expanded details, without retaining the article or its contents.
	const height = useRef(0);
	const measure = useCallback((node: HTMLElement | null) => {
		if (node)
			return () => {
				height.current = node.getBoundingClientRect().height;
			};
	}, []);
	if (!index || (card && index.byRef.get(card.ref) !== card)) return null;
	installApprovalStyle();
	if (!card || index.verifying?.has(card.ref)) {
		if (dialog) return null;
		return (
			<article
				key="checking"
				className="prompt prompt-action exact-approval"
				inert
				ref={(node) => {
					if (node && height.current) node.style.height = `${height.current}px`;
				}}
			>
				{t("Loading…")}
			</article>
		);
	}
	const active = isOpen(card);
	const source = approvalSource(card, rooms, tasks, owner);
	const view = card.kind === "live" && card.revision === 2 ? undefined : card;
	const frame =
		view?.frame ??
		(slot && index.byPrompt.get(slot) === card && native?.kind === "approval"
			? native
			: undefined);
	const status = approvalStatus(card, frame?.wording);
	const timeout = frame?.purpose === "turn-timeout";
	const message = view?.kind === "managed" ? view.message : frame?.message;
	const copy =
		frame?.approval?.copy ?? (view?.kind === "managed" ? view.copy : undefined);
	const stopping =
		index.status !== "ready" || index.pending.has(`stop:${card.ref}`);
	const disabled = stopping || index.pending.has(card.ref);
	const date = active ? card.expiresAt : status.at;
	return (
		<article
			ref={measure}
			className="prompt prompt-action exact-approval"
			data-approval={card.ref}
			data-ended={active ? undefined : "true"}
			aria-label={frame?.title || status.label}
		>
			<header className="prompt-head">
				<span className="prompt-icon">
					<Icon name={timeout ? "timer" : "shield"} size={18} />
				</span>
				<strong>{status.label}</strong>
				{date ? (
					<time dateTime={date}>
						<Icon name="timer" size={16} />
						{active
							? t("Expires {at}", { at: when(date, timeZone) })
							: when(date, timeZone)}{" "}
						{timeZone === "Asia/Taipei" ? t("(Taipei)") : `· ${timeZone}`}
					</time>
				) : null}
			</header>
			{frame?.title ? (
				<strong className="approval-title">{frame.title}</strong>
			) : null}
			{message ? <MessageMarkdown source={message} /> : null}
			{frame?.approval ? <ApprovalDetails approval={frame.approval} /> : null}
			{active && copy ? <CopyButton copy={copy} /> : null}
			{active && card.kind === "managed" ? (
				<p className="hint">
					{t(
						"Approval allows only this operation at its source. Declining does not start a turn.",
					)}
				</p>
			) : null}
			{active && frame?.wording?.footer ? (
				<p className="hint">{frame.wording.footer}</p>
			) : null}
			{status.note ? <p className="hint">{status.note}</p> : null}
			<footer>
				{source && view ? (
					<div className="approval-source">
						<PageCharacter
							spec={source.character}
							name={source.presenter}
							size={36}
						/>
						<span>
							<strong>{source.label}</strong>
							<small>
								{t("Requested by {name}", { name: view.requester })}
							</small>
						</span>
					</div>
				) : null}
				{dialog && active && (
					<p className="hint close-hint">
						{t("Closing leaves this card waiting.")}
					</p>
				)}
				<div className="actions">
					{canStop(card) ? (
						<button
							type="button"
							disabled={stopping}
							className="secondary"
							onClick={() => void store.approvals.stop(card)}
						>
							{t("Stop operation")}
						</button>
					) : null}
					{active ? (
						<>
							<button
								type="button"
								className="secondary"
								disabled={disabled}
								onClick={() => void store.approvals.decide(card, "decline")}
							>
								{frame?.wording?.decline ??
									(timeout ? t("Stop turn") : t("Decline"))}
							</button>
							<button
								type="button"
								disabled={disabled}
								onClick={() => void store.approvals.decide(card, "approve")}
							>
								{frame?.wording?.approve ??
									(timeout ? t("Continue") : t("Approve once"))}
							</button>
						</>
					) : null}
				</div>
			</footer>
		</article>
	);
}
