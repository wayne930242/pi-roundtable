import {
	type KeyboardEvent,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import {
	type Fields,
	grow,
	nameFields,
	placeOf,
	putCaret,
	putText,
} from "../lib/pocket-fields.ts";
import {
	blocksOf,
	type Caret,
	type Edit,
	joinUp,
	tick,
	toggleItem,
	typeInto,
} from "../lib/pocket-text.ts";
import { BareTextArea } from "./bare-fields.tsx";
import { Icon } from "./icons.tsx";

/** A word being composed holds the note: nothing that arrives may change the field under it. */
export function useComposing(book: PocketBook, id: string) {
	const field = useRef<HTMLTextAreaElement>(undefined);
	useEffect(() => () => book.release(id), [book, id]);
	return {
		in: (node: HTMLTextAreaElement) => field.current === node,
		start(node: HTMLTextAreaElement) {
			field.current = node;
			book.hold(id);
		},
		/** `keep` takes what was written before anything else comes in. */
		end(keep: () => void) {
			field.current = undefined;
			keep();
			book.release(id);
		},
	};
}

/** What the tools under the paper ask of the body. */
export interface BodyHandle {
	/** Turns the line of the caret into an item of a list, or back. */
	toggleItem(): void;
	/** Goes on writing where the text ends. */
	focusEnd(): void;
	focusStart(): void;
}

/**
 * The text of a note, one field for each block of its lines (`blocksOf`), so an item of a list has
 * its box and a part of its own can stand under a paragraph without a change of the text. The fields are the
 * browser's own and are never drawn over what is typed: the text goes from the field to the note, and only
 * a note that differs goes back to the field.
 */
export function PocketBody({
	book,
	id,
	body,
	handle,
}: {
	book: PocketBook;
	id: string;
	body: string;
	handle: RefObject<BodyHandle | undefined>;
}) {
	const nodes = useRef(new Map<number, HTMLTextAreaElement>());
	const writing = useRef<number>(undefined);
	const caret = useRef<Caret>(undefined);
	const composing = useComposing(book, id);
	const held = useRef<Fields>(undefined);
	const fields = useMemo(
		() => nameFields(held.current, body, blocksOf(body), writing.current),
		[body],
	);
	const { blocks, names } = fields;

	useLayoutEffect(() => {
		held.current = fields;
		fields.names.forEach((name, n) => {
			const node = nodes.current.get(name);
			const block = fields.blocks[n];
			if (node && block && !composing.in(node)) putText(node, block.text);
		});
		const place = caret.current && placeOf(fields, caret.current);
		caret.current = undefined;
		const node = place && nodes.current.get(place.name);
		if (node) putCaret(node, place.at);
	});

	const apply = (edit: Edit) => {
		caret.current = edit.caret;
		if (edit.body !== body) book.edit(id, { body: edit.body });
		else if (edit.caret) {
			// Only the caret moves, to the field above.
			const place = placeOf(fields, edit.caret);
			const node = place && nodes.current.get(place.name);
			caret.current = undefined;
			if (node) putCaret(node, place.at);
		}
	};
	const typed = (n: number, node: HTMLTextAreaElement) => {
		const block = blocks[n];
		if (block && node.value !== block.text)
			apply(typeInto(body, block, node.value, node.selectionStart));
	};
	const step = (n: number, by: 1 | -1): boolean => {
		const node = nodes.current.get(names[n + by] ?? -1);
		if (!node) return false;
		putCaret(node, by > 0 ? 0 : node.value.length);
		return true;
	};
	const onKeyDown = (
		event: KeyboardEvent<HTMLTextAreaElement>,
		n: number,
	): void => {
		const { key, currentTarget: node } = event;
		if (event.shiftKey || composingKey(event.nativeEvent)) return;
		const at = node.selectionStart;
		if (at !== node.selectionEnd) return;
		const block = blocks[n];
		if (at === 0 && key === "Backspace" && block) {
			const edit = joinUp(body, block);
			if (!edit) return;
			event.preventDefault();
			apply(edit);
		} else if (
			(at === 0 && /^Arrow(Up|Left)$/.test(key) && step(n, -1)) ||
			(at === node.value.length &&
				/^Arrow(Down|Right)$/.test(key) &&
				step(n, 1))
		)
			event.preventDefault();
	};

	handle.current = {
		toggleItem() {
			const n = names.indexOf(writing.current ?? -1);
			const node = nodes.current.get(names[n] ?? -1);
			const block = blocks[n];
			let at: Caret | undefined;
			if (node && block) {
				const above = node.value.slice(0, node.selectionStart).split("\n");
				at = {
					line: block.from + above.length - 1,
					column:
						(above.at(-1)?.length ?? 0) +
						(block.kind === "check" ? block.lead : 0),
				};
			}
			// The empty field under a list is on no line yet.
			apply(toggleItem(body, block?.from === block?.to ? undefined : at));
		},
		focusEnd() {
			const node = nodes.current.get(names.at(-1) ?? -1);
			if (node) putCaret(node, node.value.length);
		},
		focusStart() {
			const node = nodes.current.get(names[0] ?? -1);
			if (node) putCaret(node, 0);
		},
	};

	return (
		<div className="pocket-body">
			{blocks.map((block, n) => {
				const name = names[n] ?? n;
				return (
					<div
						key={name}
						className="pocket-block"
						data-kind={block.kind}
						data-done={(block.kind === "check" && block.done) || undefined}
					>
						{block.kind === "check" ? (
							// biome-ignore lint/a11y/useSemanticElements: a box beside its own text field, drawn like the preview's
							<button
								type="button"
								role="checkbox"
								className="pocket-tick"
								aria-checked={block.done}
								aria-label={block.text.trim() || t("Checklist item")}
								// The field keeps the focus, and a phone its keyboard.
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => book.edit(id, { body: tick(body, block.from) })}
							>
								{block.done ? <Icon name="check" size={14} /> : null}
							</button>
						) : null}
						<BareTextArea
							ref={(node) => {
								if (!node) return;
								nodes.current.set(name, node);
								return () => void nodes.current.delete(name);
							}}
							rows={1}
							className="pocket-field"
							aria-label={
								block.kind === "check" ? t("Checklist item") : t("Note")
							}
							placeholder={body ? undefined : t("Write…")}
							defaultValue={block.text}
							onFocus={() => {
								writing.current = name;
							}}
							onInput={({ currentTarget }) => {
								grow(currentTarget);
								if (!composing.in(currentTarget)) typed(n, currentTarget);
							}}
							onCompositionStart={({ currentTarget }) =>
								composing.start(currentTarget)
							}
							onCompositionEnd={({ currentTarget }) =>
								composing.end(() => typed(n, currentTarget))
							}
							onKeyDown={(event) => onKeyDown(event, n)}
						/>
					</div>
				);
			})}
		</div>
	);
}
