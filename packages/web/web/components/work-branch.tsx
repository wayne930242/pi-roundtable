import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { translate as t } from "../lib/messages.ts";
import { useHandoff, withoutPassage } from "../lib/work-handoff.ts";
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
export function picked(button: HTMLElement, messages: readonly Message[]) {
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

interface BranchSource {
	source: Branch["source"];
	title: string;
	draftKey: string;
	forget?(): void;
	/** None while they are not read: then nothing is known to be gone. */
	messages: readonly Message[] | undefined;
	/** Older messages than these are not read yet, so a passage missing here is not known to be gone. */
	partial?: boolean;
}

/** The form of a branch from one conversation: what opens it, with the passage it takes along, and the form. */
export function useBranch({
	source,
	title,
	draftKey,
	forget,
	messages,
	partial,
}: BranchSource) {
	const ctx = useHandoff();
	const board = useWorkVisit()?.memory.board;
	const [open, setOpen] = useState<Branch>();
	const own = open?.key === draftKey ? open : undefined;
	const cached = board?.handoffs.get(draftKey);
	const quoted = (cached ? cached.selection : own?.selection)?.message;
	const lost =
		quoted !== undefined &&
		!!messages &&
		!partial &&
		!messages.some((m) => m.id === quoted);
	// What is on its way is left as it was sent, until its answer is there.
	const busy = !!ctx?.writes.busy.has("create");
	useLayoutEffect(() => {
		if (!lost || busy || !board) return;
		if (cached) {
			board.handoffs.set(draftKey, withoutPassage(cached));
			board.changed.emit();
		}
		setOpen((held) =>
			held?.key === draftKey
				? { ...held, selection: undefined, gone: true }
				: held,
		);
	}, [lost, busy, cached, draftKey, board]);
	if (!ctx || !board) return;
	/** The person gives the draft up; a page that only goes out of view does not come here. */
	const close = () => {
		if (busy) return;
		board.handoffs.delete(draftKey);
		setOpen((held) => (held?.key === draftKey ? undefined : held));
	};
	return {
		open: (picked: Branch["selection"]) =>
			setOpen({
				key: draftKey,
				forget,
				source,
				title,
				selection: cached ? cached.selection : picked,
			}),
		// The one of another conversation waits until that one is open again.
		form: own && (
			<Sheet title={t("Create branch task")} open holdsWords onClose={close}>
				<HandoffEditor branch={own} onClose={close} />
			</Sheet>
		),
	};
}

export function BranchTools({
	raw,
	toggle,
	labeled,
	...branch
}: BranchSource & {
	labeled?: boolean;
	raw: boolean;
	toggle(): void;
}) {
	const { messages = [] } = branch;
	const captured = useRef<Branch["selection"]>(undefined);
	const form = useBranch(branch);
	if (!form) return null;
	const label = t("Create branch task");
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
					form.open(selection);
				}}
			>
				<Icon name="branch" />
				{labeled && label}
			</button>
			{form.form}
		</>
	);
}
