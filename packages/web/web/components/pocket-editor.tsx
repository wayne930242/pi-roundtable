import {
	lazy,
	type ReactNode,
	Suspense,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { hostOf } from "../../src/pocket/preview.ts";
import { BLOCK_HINT } from "../lib/block-hint.ts";
import { composingKey } from "../lib/ime.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { useInView } from "../lib/pane.ts";
import { PAPERS, paperName, putAway, save } from "../lib/pocket-actions.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { putText } from "../lib/pocket-fields.ts";
import { usePocket } from "../lib/pocket-live.ts";
import { useLooking } from "../lib/pocket-look.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { installPocketStyle } from "../lib/pocket-style.ts";
import { blocksOf, itemLine, linksOf, tick } from "../lib/pocket-text.ts";
import { navigate } from "../lib/router.ts";
import { PAPER, underRoute } from "../lib/steady-pages.ts";
import { useWorkVisit, workHref } from "../lib/work-return.ts";
import { BareTextArea } from "./bare-fields.tsx";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { type BodyHandle, PocketBody, useComposing } from "./pocket-body.tsx";
import { KnightWords, TaskChip } from "./pocket-chip.tsx";
import { KnightButton, Standing } from "./pocket-knight.tsx";
import { Failure, Loading } from "./states.tsx";

const PocketTaskSheet = lazy(() =>
	import("./pocket-task-sheet.tsx").then((m) => ({
		default: m.PocketTaskSheet,
	})),
);

/** One note, open to be read and written in. It saves by itself: when the typing rests, and when it is left. */
export default function PocketEditor({ id }: { id: string }) {
	installPocketStyle();
	const book = usePocket();
	const paper = book?.paper(id);
	const [missing, setMissing] = useState(false);
	const wanted = book && !paper ? book : undefined;
	useEffect(() => {
		if (!wanted) return;
		let asked = true;
		wanted.refresh([id]).then(
			() => asked && setMissing(!wanted.paper(id)),
			() => asked && setMissing(true),
		);
		return () => {
			asked = false;
		};
	}, [wanted, id]);
	useInView(() => () => book?.flush(id), `${id} ${book?.owner}`);
	const visit = useWorkVisit();
	const back = (
		<a
			className="icon-button"
			href={workHref(visit?.source ?? { pane: "pocket" })}
			aria-label={t("Back")}
		>
			<Icon name="back" />
		</a>
	);
	if (!book || !paper)
		return (
			<section className="pocket-editor">
				<header className="steady-head pocket-head">{back}</header>
				<div className="steady-body pocket-scroll">
					{missing ? (
						<Failure message={t("This note could not be opened.")} />
					) : (
						<Loading />
					)}
				</div>
			</section>
		);
	return (
		<Open
			book={book}
			paper={paper}
			back={back}
			leave={() => {
				if (!visit) return navigate("pocket");
				const { pane, key } = underRoute(
					{ pane: "pocket", key: id },
					visit,
					PAPER,
				);
				navigate(pane, key);
			}}
		/>
	);
}

function Open({
	book,
	paper,
	back,
	leave,
}: {
	book: PocketBook;
	paper: Paper;
	back: ReactNode;
	leave(): void;
}) {
	const { id, title, body, color, pinned, archived, tasks, state } = paper;
	const { knight, suggestions } = paper;
	// A note with something to draw is shown drawn; any other, and one with a suggestion to answer,
	// opens ready to be written in.
	const [drawn, setDrawn] = useState(
		() => BLOCK_HINT.test(body) && !suggestions.length,
	);
	const [making, setMaking] = useState(false);
	const writer = useRef<BodyHandle>(undefined);
	const sheet = useRef<HTMLDivElement>(null);
	const links = linksOf(body);
	const [task] = tasks.slice(-1);
	useLooking(book, paper);
	return (
		<section
			className="pocket-editor"
			data-paper={color}
			aria-label={title.trim() || t("Note")}
		>
			<header className="steady-head pocket-head">
				{back}
				<Standing paper={paper} />
				{archived && knight === null ? null : (
					<KnightButton book={book} paper={paper} />
				)}
				<button
					type="button"
					className="icon-button"
					aria-label={drawn ? t("Write") : t("Preview")}
					onClick={() => setDrawn(!drawn)}
				>
					<Icon name={drawn ? "edit" : "eye"} />
				</button>
				<button
					type="button"
					className="icon-button pocket-pinned"
					aria-label={pinned ? t("Unpin") : t("Pin")}
					data-on={pinned || undefined}
					onClick={() => save(book, id, { pinned: !pinned })}
				>
					<Icon name="pin" />
				</button>
				<button
					type="button"
					className="icon-button"
					aria-label={archived ? t("Restore") : t("Archive")}
					onClick={() => {
						if (archived) return book.restore(id);
						putAway(book, id);
						leave();
					}}
				>
					<Icon name={archived ? "refresh" : "archive"} />
				</button>
			</header>
			<div className="pocket-paper" ref={sheet}>
				<div className="pocket-text">
					{state === "clash" && paper.theirs ? (
						<Clash
							book={book}
							id={id}
							theirs={paper.theirs}
							here={paper.here}
						/>
					) : null}
					<Title
						book={book}
						id={id}
						title={title}
						done={() => {
							if (drawn) setDrawn(false);
							else writer.current?.focusStart();
						}}
					/>
					{drawn ? (
						<Drawn
							body={body}
							tick={(line) => book.edit(id, { body: tick(body, line) })}
						/>
					) : (
						<PocketBody
							book={book}
							id={id}
							body={body}
							suggestions={suggestions}
							knight={knight ?? ""}
							handle={writer}
						/>
					)}
					<p className="visually-hidden" role="status">
						{suggestions.length
							? plural(
									suggestions.length,
									"{count} suggestion",
									"{count} suggestions",
								)
							: null}
					</p>
					{drawn && knight && suggestions.length ? (
						<p className="pocket-tasks">
							<button
								type="button"
								className="pocket-chip"
								onClick={() => setDrawn(false)}
							>
								<KnightWords knight={knight} count={suggestions.length} />
							</button>
						</p>
					) : null}
					{links.length ? (
						<p className="pocket-links">
							{links.map((url) => (
								<a
									key={url}
									href={url}
									target="_blank"
									rel="noreferrer noopener"
								>
									<Icon name="openForm" size={14} />
									{hostOf(url)}
								</a>
							))}
						</p>
					) : null}
					{tasks.length ? (
						<p className="pocket-tasks">
							{tasks.map((one) => (
								<TaskChip key={one.id} task={one} link />
							))}
						</p>
					) : null}
					{drawn ? null : (
						// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the paper under the text is a larger target for the last field, which the keyboard reaches itself
						<div
							className="pocket-rest"
							onClick={() => writer.current?.focusEnd()}
						/>
					)}
				</div>
			</div>
			<footer className="pocket-tools">
				{PAPERS.map((one) => (
					<button
						key={one}
						type="button"
						className="pocket-swatch"
						data-paper={one}
						aria-label={paperName(one)}
						aria-pressed={one === color}
						onClick={() => save(book, id, { color: one })}
					/>
				))}
				<button
					type="button"
					className="icon-button"
					aria-label={t("Checklist item")}
					disabled={drawn}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => writer.current?.toggleItem()}
				>
					<Icon name="ticked" />
				</button>
				{task ? (
					<button
						type="button"
						className="secondary pocket-turn"
						onClick={() => navigate("tasks", `task:${task.id}`)}
					>
						{t("See the task")}
					</button>
				) : (
					<button
						type="button"
						className="pocket-turn"
						onClick={() => setMaking(true)}
					>
						{t("Make it a task")}
					</button>
				)}
			</footer>
			{making ? (
				<Suspense fallback={null}>
					<PocketTaskSheet
						book={book}
						id={id}
						paper={sheet}
						onClose={() => setMaking(false)}
					/>
				</Suspense>
			) : null}
		</section>
	);
}

function Title({
	book,
	id,
	title,
	done,
}: {
	book: PocketBook;
	id: string;
	title: string;
	done(): void;
}) {
	const field = useRef<HTMLTextAreaElement>(null);
	const composing = useComposing(book, id);
	useLayoutEffect(() => {
		const node = field.current;
		if (node && !composing.in(node)) putText(node, title);
	});
	const typed = (node: HTMLTextAreaElement) => {
		const text = node.value.replace(/[\r\n]+/g, " ");
		if (text !== title) book.edit(id, { title: text });
	};
	return (
		<div className="pocket-title">
			<BareTextArea
				ref={field}
				rows={1}
				className="pocket-field"
				aria-label={t("Title")}
				placeholder={t("Title")}
				defaultValue={title}
				enterKeyHint="next"
				onInput={({ currentTarget }) => {
					if (!composing.in(currentTarget)) typed(currentTarget);
				}}
				onCompositionStart={({ currentTarget }) =>
					composing.start(currentTarget)
				}
				onCompositionEnd={({ currentTarget }) =>
					composing.end(() => typed(currentTarget))
				}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || composingKey(event.nativeEvent)) return;
					event.preventDefault();
					done();
				}}
			/>
		</div>
	);
}

/** The items of a drawn body that are the note's own; a block that draws a list has its own. */
const drawnItems = (root: HTMLElement) =>
	[...root.querySelectorAll("li")].filter((item) =>
		item.querySelector(
			":scope > input[type=checkbox], :scope > p > input[type=checkbox]",
		),
	);

/** The note as a message is drawn, with its blocks; a press on an item of its lists ticks it. */
function Drawn({ body, tick }: { body: string; tick(line: number): void }) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a press on the drawn list is a shortcut; the keyboard ticks the boxes of the written view
		<div
			className="pocket-read"
			onClick={({ target, currentTarget }) => {
				if (!(target instanceof Element) || target.closest("a, button")) return;
				const item = target.closest("li");
				const items = drawnItems(currentTarget);
				const boxes = blocksOf(body).filter((one) => one.kind === "check");
				const at = item ? items.indexOf(item) : -1;
				// Where the two do not count the same lists, a press would tick another line.
				if (at < 0 || items.length !== boxes.length) return;
				const line = itemLine(body, at);
				if (line !== undefined) tick(line);
			}}
		>
			<MessageMarkdown source={body} />
		</div>
	);
}

/** Two texts of the same lines: both are here until the person says which one stays. */
function Clash({
	book,
	id,
	theirs,
	here,
}: {
	book: PocketBook;
	id: string;
	theirs: { title: string; body: string };
	here: boolean | undefined;
}) {
	return (
		<section className="pocket-clash" role="alert">
			<strong>
				{here
					? t("This note was also changed on another page of this device.")
					: t("This note was also changed on another device.")}
			</strong>
			<div className="pocket-theirs">
				{theirs.title ? <b>{theirs.title}</b> : null}
				{theirs.body}
			</div>
			<p>
				<button type="button" onClick={() => book.choose(id, "both")}>
					{t("Keep both")}
				</button>
				<button
					type="button"
					className="secondary"
					onClick={() => book.choose(id, "mine")}
				>
					{t("Keep what is written below")}
				</button>
				<button
					type="button"
					className="secondary"
					onClick={() => book.choose(id, "theirs")}
				>
					{t("Take the other one")}
				</button>
			</p>
		</section>
	);
}
