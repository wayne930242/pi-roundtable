import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { translate as t } from "../lib/messages.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { type Branch, HandoffEditor } from "./handoff-editor.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";

interface Message {
	id: string | number;
	text: string;
}
export function BranchText({
	message,
	raw,
	children,
}: {
	message: Message;
	raw: boolean;
	children: ReactNode;
}) {
	return (
		<div data-branch-message={message.id}>
			{raw ? <pre className="branch-raw">{message.text}</pre> : children}
		</div>
	);
}

/** Never infer Markdown from rendered text. A transformed or multi-message
 * range isn't a proof; the original-text switch gives a literal selection. */
function picked(button: HTMLButtonElement, messages: readonly Message[]) {
	const selection = window.getSelection();
	if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
	const range = selection.getRangeAt(0);
	const start = range.startContainer;
	const container = (
		start instanceof Element ? start : start.parentElement
	)?.closest<HTMLElement>("[data-branch-message]");
	if (
		!container?.contains(range.endContainer) ||
		!button.closest(".task-detail")?.contains(container)
	)
		return;
	const message = messages.find(
		(m) => String(m.id) === container.dataset.branchMessage,
	);
	const text = range.toString();
	if (!text.trim() || !message?.text.includes(text)) return;
	return typeof message.id === "number"
		? { message: message.id, text }
		: { message: message.id, text };
}

export function OriginalText({
	raw,
	toggle,
}: {
	raw: boolean;
	toggle(): void;
}) {
	return (
		<button
			type="button"
			className="icon-button"
			aria-pressed={raw}
			aria-label={t("Select original text")}
			title={t("Select original text")}
			onClick={toggle}
		>
			<Icon name="notes" size={19} />
		</button>
	);
}

export function BranchTools({
	source,
	title,
	draftKey,
	forget,
	messages,
	raw,
	toggle,
	labeled,
}: {
	labeled?: boolean;
	source: Branch["source"];
	title: string;
	draftKey: string;
	forget?(): void;
	messages: readonly Message[];
	raw: boolean;
	toggle(): void;
}) {
	const ctx = useHandoff();
	const board = useWorkVisit()?.memory.board;
	const [open, setOpen] = useState<Branch>();
	const captured = useRef<Branch["selection"]>(undefined);
	const cached = board?.handoffs.get(draftKey);
	const selection = cached?.selection ?? open?.selection;
	const lost =
		!!selection &&
		!messages.some(
			(m) => m.id === selection.message && m.text.includes(selection.text),
		);
	useLayoutEffect(() => {
		if (!lost) return;
		board?.handoffs.delete(draftKey);
		setOpen(undefined);
	}, [lost, draftKey, board]);
	if (!ctx || !board) return null;
	const label = t("Create branch task");
	const close = () => {
		if (ctx.writes.busy.has("create")) return;
		board.handoffs.delete(draftKey);
		setOpen(undefined);
	};
	return (
		<>
			{!labeled && !!messages.length && (
				<OriginalText raw={raw} toggle={toggle} />
			)}
			<button
				type="button"
				className="icon-button"
				aria-label={label}
				title={label}
				data-labeled={labeled || undefined}
				onPointerDown={(event) => {
					captured.current = picked(event.currentTarget, messages);
				}}
				onPointerCancel={() => {
					captured.current = undefined;
				}}
				onClick={(event) => {
					const selection =
						picked(event.currentTarget, messages) ??
						(event.detail ? captured.current : undefined);
					captured.current = undefined;
					setOpen({
						key: draftKey,
						forget,
						source,
						title,
						selection: cached ? cached.selection : selection,
					});
				}}
			>
				<Icon name="branch" />
				{labeled && label}
			</button>
			{open && !lost && (
				<Sheet title={label} open onClose={close}>
					<HandoffEditor branch={open} onClose={close} />
				</Sheet>
			)}
		</>
	);
}
