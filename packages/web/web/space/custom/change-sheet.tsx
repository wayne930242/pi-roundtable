import {
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type SyntheticEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import type { FrameChange } from "../../../src/space/frame/writes.ts";
import type { Kind } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import type { Wording } from "../custom-place.tsx";
import { cutTo } from "./cut.ts";

/** The finger may still be on its way to a button of the part. */
const EARLY_MS = 500;
const MOST = 300;

/** Whether every field of the change is one that the kind has now. */
export const isOfKind = (
	{ before, after }: FrameChange,
	kind: Kind | undefined,
): kind is Kind =>
	kind !== undefined &&
	Object.keys({ ...before, ...after }).every((id) =>
		kind.fields.some((field) => field.id === id && !field.retired),
	);

/**
 * The page asks whether a record is to be changed as a part of it wants. It is the browser's modal
 * dialog, above everything and with the rest of the page out of reach, frames too. It is closed
 * before it answers, and the page puts the focus nowhere after it: the browser gives it back.
 */
export function ChangeSheet({
	change,
	kind,
	wording,
	onAnswer,
}: {
	change: FrameChange;
	kind: Kind;
	wording: Wording;
	/** `true` by its own button alone. */
	onAnswer(yes: boolean): void;
}) {
	const box = useRef<HTMLDialogElement>(null);
	const opened = useRef(0);
	/** A pointer went down here once the half second was over. */
	const pressed = useRef(false);
	const over = useRef(false);
	useLayoutEffect(() => {
		const dialog = box.current;
		if (!dialog || dialog.open) return;
		dialog.showModal();
		opened.current = performance.now();
		// On none of its buttons: a key that is still held down would press it.
		dialog.focus();
	}, []);

	const answer = (yes: boolean) => {
		if (over.current) return;
		over.current = true;
		if (box.current?.open) box.current.close();
		onAnswer(yes);
	};
	const isEarly = () => performance.now() - opened.current < EARLY_MS;
	const drop = (event: SyntheticEvent) => {
		event.preventDefault();
		event.stopPropagation();
	};
	const { before, after } = change;
	const fields = kind.fields.filter(
		({ id }) => Object.hasOwn(before, id) || Object.hasOwn(after, id),
	);
	return createPortal(
		<dialog
			ref={box}
			className="space-ask"
			tabIndex={-1}
			aria-labelledby="space-ask-title"
			{...ONLY_HERE}
			onPointerDownCapture={() => {
				pressed.current = !isEarly();
			}}
			onClickCapture={(event: MouseEvent) => {
				const aimed = !event.detail || pressed.current;
				if (isEarly() || !aimed) drop(event);
			}}
			onKeyDownCapture={(event: KeyboardEvent) => {
				if (isEarly() || event.repeat) drop(event);
			}}
			onCancel={(event) => {
				event.preventDefault();
				event.stopPropagation();
				if (!isEarly()) answer(false);
			}}
			onClose={(event) => {
				event.stopPropagation();
				answer(false);
			}}
		>
			<h2 id="space-ask-title">{t("Change this record?")}</h2>
			<p>
				<b>{kind.name}</b> <span>{change.when}</span>
			</p>
			<p className="space-ask-line">
				<Value text={change.text} />
			</p>
			<div className="space-ask-body">
				{fields.map((field) => (
					<dl key={field.id} aria-label={field.name}>
						<dt>{t("{name} now", { name: field.name })}</dt>
						<dd>
							<Value text={wording.toldValue(field, before[field.id])} />
						</dd>
						<dt>{t("Changes to")}</dt>
						<dd data-next="">
							<Value text={wording.toldValue(field, after[field.id])} />
						</dd>
					</dl>
				))}
			</div>
			<div className="space-two">
				<button type="button" onClick={() => answer(true)}>
					{t("Change it")}
				</button>
				<button
					type="button"
					className="secondary"
					onClick={() => answer(false)}
				>
					{t("Leave it as it is")}
				</button>
			</div>
		</dialog>,
		document.body,
	);
}

/** A value as it stands, by itself: what a part wants to write is no sentence of the page. */
function Value({ text }: { text: string }) {
	const [all, setAll] = useState(false);
	if (!text) return <i>{t("empty")}</i>;
	const { text: cut, left } = cutTo(text, MOST);
	return (
		<>
			<bdi>{all ? text : cut}</bdi>
			{left && !all ? (
				<button
					type="button"
					className="secondary"
					onClick={() => setAll(true)}
				>
					{t("{count} more characters", { count: left })}
				</button>
			) : null}
		</>
	);
}

/** It stands in the React tree of the page, whose swipes and keys must not hear of it. */
const stop = (event: SyntheticEvent) => event.stopPropagation();
const ONLY_HERE: Record<string, (event: PointerEvent) => void> =
	Object.fromEntries(
		["onPointerDown", "onPointerMove", "onPointerUp", "onPointerCancel"].map(
			(name) => [name, stop],
		),
	);
