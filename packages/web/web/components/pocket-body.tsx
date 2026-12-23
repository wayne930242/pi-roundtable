import {
	type KeyboardEvent,
	type MouseEvent,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import type { PocketSuggestion } from "../../src/api-types.ts";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import {
	type Cards,
	endOf,
	holdStill,
	linesOf,
	sameCards,
	standOf,
	useCards,
} from "../lib/pocket-cards.ts";
import {
	caretOf,
	carryCaret,
	type Fields,
	grow,
	nameFields,
	placeOf,
	putCaret,
	putText,
} from "../lib/pocket-fields.ts";
import { decline, take } from "../lib/pocket-knight.ts";
import {
	blocksOf,
	type Caret,
	type Edit,
	joinUp,
	toggleItem,
	typeInto,
} from "../lib/pocket-text.ts";
import { tickItem, writeBody } from "../lib/pocket-write.ts";
import { BareTextArea } from "./bare-fields.tsx";
import { Icon } from "./icons.tsx";
import { SuggestionCard } from "./pocket-suggestion.tsx";

/**
 * A word being composed holds the note: nothing that arrives may change the field under it. `keep`
 * writes into the note what its field says: when the word is done, or its field leaves the page.
 */
export function useComposing(
	book: PocketBook,
	id: string,
	keep: (node: HTMLTextAreaElement) => void,
) {
	const field = useRef<HTMLTextAreaElement>(undefined);
	const last = useRef({ id, keep });
	useLayoutEffect(() => {
		last.current = { id, keep };
	});
	useEffect(
		() => () => {
			const node = field.current;
			// Another place where the note is open may hold it.
			if (!node) return;
			field.current = undefined;
			if (last.current.id === id) last.current.keep(node);
			book.release(id);
		},
		[book, id],
	);
	return {
		in: (node: HTMLTextAreaElement) => field.current === node,
		now: () => field.current !== undefined,
		start(node: HTMLTextAreaElement) {
			field.current = node;
			book.hold(id);
		},
		end(node: HTMLTextAreaElement) {
			field.current = undefined;
			// What was written is taken before anything else comes in.
			keep(node);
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
	/** Puts the caret at a place of the text. */
	focusAt(caret: Caret): void;
}

/**
 * The text of a note, one field for each block of its lines (`blocksOf`), so an item of a list has
 * its box and a suggestion can stand under its paragraph without a change of the text. The fields are the
 * browser's own and are never drawn over what is typed: the text goes from the field to the note, and only
 * a note that differs goes back to the field.
 */
export function PocketBody({
	book,
	id,
	body,
	suggestions,
	knight,
	handle,
}: {
	book: PocketBook;
	id: string;
	body: string;
	suggestions: Cards;
	/** Whose suggestions they are. */
	knight: string;
	handle: RefObject<BodyHandle | undefined>;
}) {
	const root = useRef<HTMLDivElement>(null);
	const nodes = useRef(new Map<number, HTMLTextAreaElement>());
	/** What each field was made with. Safari writes a field anew when its default changes, also under a word being composed. */
	const first = useRef(new Map<number, string>());
	const writing = useRef<number>(undefined);
	const caret = useRef<Caret>(undefined);
	/** The name of the field a word is composed in. */
	const composed = useRef<number>(undefined);
	const composing = useComposing(book, id, (node) =>
		typed(fields.names.indexOf(composed.current ?? -1), node),
	);
	const held = useRef<Fields>(undefined);
	/** The suggestion a key answered: the focus goes to its paragraph when it leaves. */
	const answered = useRef<string>(undefined);

	const before = held.current;
	const written = nodes.current.get(writing.current ?? -1);
	const field = written === document.activeElement ? written : undefined;
	const busy =
		field !== undefined &&
		(composing.in(field) || field.selectionStart !== field.selectionEnd);
	const { cards, drawn } = useCards(suggestions, body, busy);
	const cuts = linesOf(cards);

	// Where the caret and the cards stand, read before this drawing reaches them.
	const stood =
		field && before
			? caretOf(before, writing.current, field.selectionStart)
			: undefined;
	const place =
		stood &&
		!busy &&
		!caret.current &&
		(drawn.body !== body || linesOf(drawn.cards) !== cuts)
			? carryCaret(drawn.body, body, stood)
			: undefined;
	const stand =
		root.current && !sameCards(drawn.cards, cards)
			? standOf(root.current, drawn.cards, stood?.line)
			: undefined;

	// biome-ignore lint/correctness/useExhaustiveDependencies: another text, or another line of a card, makes other fields
	const fields = useMemo(
		() =>
			nameFields(
				held.current,
				body,
				blocksOf(body, new Set(cards.map((one) => one.at))),
				writing.current,
				(caret.current ?? place)?.line,
			),
		[body, cuts],
	);
	const { blocks } = fields;

	useLayoutEffect(() => {
		held.current = fields;
		fields.names.forEach((name, n) => {
			const node = nodes.current.get(name);
			const block = fields.blocks[n];
			if (node && block && !composing.in(node)) putText(node, block.text);
		});
		const left = drawn.cards.find((one) => one.id === answered.current);
		if (left && !cards.some((one) => one.id === left.id)) {
			answered.current = undefined;
			if (document.activeElement === document.body)
				caret.current = endOf(left, drawn.body, body);
		}
		const to = caret.current ?? place;
		caret.current = undefined;
		if (stand && root.current)
			holdStill(root.current, stand, cards, (to ?? stood)?.line);
		const spot = to && placeOf(fields, to);
		const node = spot && nodes.current.get(spot.name);
		if (node) putCaret(node, spot.at);
	});

	const apply = (edit: Edit) => {
		caret.current = edit.caret;
		if (edit.body !== body) writeBody(book, id, body, edit.body);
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
		const node = nodes.current.get(fields.names[n + by] ?? -1);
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
			const node = nodes.current.get(writing.current ?? -1);
			const at = node && caretOf(fields, writing.current, node.selectionStart);
			// The empty field under a list is on no line yet.
			const lines = body.split("\n").length;
			apply(toggleItem(body, at && at.line < lines ? at : undefined));
		},
		focusEnd() {
			const node = nodes.current.get(fields.names.at(-1) ?? -1);
			if (node) putCaret(node, node.value.length);
		},
		focusStart() {
			const node = nodes.current.get(fields.names[0] ?? -1);
			if (node) putCaret(node, 0);
		},
		focusAt(caret) {
			const place = placeOf(fields, caret);
			const node = place && nodes.current.get(place.name);
			if (node) putCaret(node, place.at);
		},
	};

	const answer =
		(how: typeof take, one: PocketSuggestion) => async (byKey: boolean) => {
			if (byKey) answered.current = one.id;
			await how(book, id, one);
		};
	// The field keeps the focus, and a phone its keyboard; a composed word ends first.
	const onMouseDown = (event: MouseEvent) => {
		if (!composing.now()) event.preventDefault();
	};

	return (
		<div className="pocket-body" ref={root}>
			{blocks.flatMap((block, n) => {
				const name = fields.names[n] ?? n;
				const made = first.current.get(name) ?? block.text;
				first.current.set(name, made);
				return [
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
								onClick={() => tickItem(book, id, body, block.from)}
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
							defaultValue={made}
							onFocus={() => {
								writing.current = name;
							}}
							onInput={({ currentTarget }) => {
								grow(currentTarget);
								if (!composing.in(currentTarget)) typed(n, currentTarget);
							}}
							onCompositionStart={({ currentTarget }) => {
								composed.current = name;
								composing.start(currentTarget);
							}}
							onCompositionEnd={({ currentTarget }) =>
								composing.end(currentTarget)
							}
							onKeyDown={(event) => onKeyDown(event, n)}
						/>
					</div>,
					...cards
						.filter(({ at }) => at >= block.from && at < block.to)
						.map((one) => (
							<SuggestionCard
								key={one.id}
								one={one}
								knight={knight}
								arrived={before !== undefined}
								take={answer(take, one)}
								decline={answer(decline, one)}
								onMouseDown={onMouseDown}
							/>
						)),
				];
			})}
		</div>
	);
}
