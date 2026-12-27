import {
	lazy,
	type RefObject,
	Suspense,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { openMenu } from "../lib/action-menu.ts";
import { ConfigContext } from "../lib/config.ts";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import { useInView } from "../lib/pane.ts";
import { usePaperWall } from "../lib/paper-wall.ts";
import { noteJot, orderItems } from "../lib/pocket-actions.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { grow, putText } from "../lib/pocket-fields.ts";
import { usePocket } from "../lib/pocket-live.ts";
import { showPocketPanel } from "../lib/pocket-panel.ts";
import type { View } from "../lib/pocket-paper.ts";
import { installPocketStyle } from "../lib/pocket-style.ts";
import { navigate } from "../lib/router.ts";
import { NEW_VAULT, unavailable } from "../lib/vault-note.ts";
import { BareTextArea } from "./bare-fields.tsx";
import { Icon } from "./icons.tsx";
import { PocketCard } from "./pocket-card.tsx";
import { SearchField } from "./search-field.tsx";
import { Failure, Loading } from "./states.tsx";

const PocketTaskSheet = lazy(() =>
	import("./pocket-task-sheet.tsx").then((m) => ({
		default: m.PocketTaskSheet,
	})),
);

/** How long the typing of a search rests before the server is asked for what this device has not read. */
const ASK_MS = 250;

/** The papers of the notebook, and the box a thought is dropped into. `panel` is the one beside a conversation. */
export function PocketWall({
	open,
	panel = false,
}: {
	/** The note that is open beside the wall. */
	open?: string | undefined;
	panel?: boolean;
}) {
	installPocketStyle();
	const book = usePocket();
	const vault = useContext(ConfigContext)?.app?.vault;
	const [archived, setArchived] = useState(false);
	const [searching, setSearching] = useState(false);
	const [q, setQ] = useState("");
	const [making, setMaking] = useState<string>();
	const fresh = useRef<string>(undefined);
	const view: View = { archived, q: searching ? q : "" };
	const wanted = JSON.stringify([view, book?.order]);
	const asked = searching && q.trim() !== "";

	useInView(() => {
		if (book && !asked && book.listing(view) !== "ready") book.load(view);
		return undefined;
	}, `${wanted} ${book?.owner}`);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `wanted` holds the view and its order
	useEffect(() => {
		if (!book || !asked) return;
		const rest = setTimeout(() => book.load(view), ASK_MS);
		return () => clearTimeout(rest);
	}, [book, asked, wanted]);

	const title = archived
		? t("Archived notes")
		: panel
			? t("Pocket notebook")
			: t("Notebook");
	return (
		<div className="pocket-wall" data-panel={panel || undefined}>
			<header className="steady-head pocket-head">
				{archived ? (
					<button
						type="button"
						className="icon-button"
						aria-label={t("Back")}
						onClick={() => setArchived(false)}
					>
						<Icon name="back" />
					</button>
				) : null}
				<h1>{title}</h1>
				<button
					type="button"
					className="icon-button"
					aria-label={t("Search the notebook")}
					aria-expanded={searching}
					onClick={() => {
						setSearching(!searching);
						setQ("");
					}}
				>
					<Icon name="search" />
				</button>
				{archived ? null : (
					<button
						type="button"
						className="icon-button"
						aria-label={t("Notebook menu")}
						aria-haspopup="menu"
						onClick={({ currentTarget }) => {
							const box = currentTarget.getBoundingClientRect();
							openMenu({
								title: t("Notebook"),
								items: [
									...(vault
										? [
												{
													id: "vault",
													label: t("New Vault note"),
													icon: "lock" as const,
													unavailable: unavailable(vault),
													run: () => navigate("pocket", NEW_VAULT),
												},
											]
										: []),
									{
										id: "archived",
										label: t("Archived notes"),
										icon: "archive",
										run: () => setArchived(true),
									},
									...(book ? orderItems(book) : []),
								],
								at: { x: box.left, y: box.bottom },
								via: "key",
								source: currentTarget,
							});
						}}
					>
						<Icon name="more" />
					</button>
				)}
				{panel ? (
					<button
						type="button"
						className="icon-button"
						aria-label={t("Put away")}
						onClick={() => showPocketPanel(false)}
					>
						<Icon name="side-panel" />
					</button>
				) : null}
			</header>
			{searching ? (
				<search className="pocket-search">
					<SearchField
						label={t("Search the notebook")}
						value={q}
						onChange={setQ}
					/>
				</search>
			) : null}
			{book ? (
				<Papers
					key={archived ? "archived" : "wall"}
					book={book}
					view={view}
					open={open}
					fresh={fresh}
					makeTask={setMaking}
				/>
			) : (
				<div className="steady-body pocket-scroll">
					<Loading />
				</div>
			)}
			{book && !archived ? (
				<Quick
					book={book}
					added={(id) => {
						fresh.current = id;
						setSearching(false);
						setQ("");
					}}
				/>
			) : null}
			{book && making ? (
				<Suspense fallback={null}>
					<PocketTaskSheet
						book={book}
						id={making}
						onClose={() => setMaking(undefined)}
					/>
				</Suspense>
			) : null}
		</div>
	);
}

function Papers({
	book,
	view,
	open,
	fresh,
	makeTask,
}: {
	book: PocketBook;
	view: View;
	open: string | undefined;
	fresh: RefObject<string | undefined>;
	makeTask(id: string): void;
}) {
	const list = useRef<HTMLUListElement>(null);
	const scroller = useRef<HTMLDivElement>(null);
	const papers = book.papers(view);
	const state = book.listing(view);
	// Another order begins at its top. Before the papers move: they glide from where they are seen.
	const { order } = book;
	const drawn = useRef(order);
	useLayoutEffect(() => {
		if (drawn.current === order) return;
		drawn.current = order;
		if (scroller.current) scroller.current.scrollTop = 0;
	}, [order]);
	usePaperWall(list, papers.map((paper) => paper.id).join(" "), fresh);
	const retry = (
		<button type="button" className="secondary" onClick={() => book.load(view)}>
			{t("Try again")}
		</button>
	);
	return (
		<div ref={scroller} className="steady-body pocket-scroll">
			{state === "failed" ? (
				<div className="pocket-notice">
					{papers.length ? (
						<p role="status">
							{t("The notebook is out of reach. What you write is kept here.")}
						</p>
					) : (
						<Failure message={t("The notebook could not be read.")} />
					)}
					{retry}
				</div>
			) : null}
			{papers.length ? (
				<ul ref={list} className="pocket-papers">
					{papers.map((paper) => (
						<PocketCard
							key={paper.id}
							book={book}
							paper={paper}
							open={paper.id === open}
							makeTask={makeTask}
						/>
					))}
				</ul>
			) : state === "ready" ? (
				<p className="empty">
					{view.q?.trim()
						? t("No note says that.")
						: view.archived
							? t("Nothing is archived.")
							: t("No notes yet. Drop the first one below.")}
				</p>
			) : state === "failed" ? null : (
				<Loading />
			)}
			{book.more(view) &&
			state !== "failed" &&
			(papers.length || state === "ready") ? (
				<More
					busy={state === "loading"}
					load={() => book.load({ ...view, next: true })}
				/>
			) : null}
		</div>
	);
}

/** Reads the next papers as the end of the wall comes near; it is a button too. */
function More({ busy, load }: { busy: boolean; load(): void }) {
	const button = useRef<HTMLButtonElement>(null);
	const latest = useRef(load);
	latest.current = load;
	useEffect(() => {
		if (busy || !button.current || typeof IntersectionObserver === "undefined")
			return;
		const near = new IntersectionObserver(
			(seen) => {
				if (seen.some((one) => one.isIntersecting)) latest.current();
			},
			{ rootMargin: "600px" },
		);
		near.observe(button.current);
		return () => near.disconnect();
	}, [busy]);
	return (
		<button
			ref={button}
			type="button"
			className="secondary pocket-more"
			disabled={busy}
			onClick={load}
		>
			{busy ? t("Loading…") : t("Load more")}
		</button>
	);
}

/** Type, then Enter or the button: the thought is a paper at once. */
function Quick({ book, added }: { book: PocketBook; added(id: string): void }) {
	const box = useRef<HTMLTextAreaElement>(null);
	const { text } = book.jot;
	const [ready, setReady] = useState(text.trim() !== "");
	useLayoutEffect(() => {
		if (box.current) grow(box.current);
	}, []);
	// The words can go without this box: a logout makes a note of them, and another page can use them.
	useLayoutEffect(() => {
		if (!box.current || box.current.value === text) return;
		putText(box.current, text);
		setReady(text.trim() !== "");
	});
	const add = () => {
		const id = noteJot(book);
		if (id === undefined) return;
		box.current?.focus();
		added(id);
	};
	return (
		<form
			className="pocket-quick"
			onSubmit={(event) => {
				event.preventDefault();
				add();
			}}
		>
			<BareTextArea
				ref={box}
				rows={1}
				className="pocket-jot"
				aria-label={t("Jot something down…")}
				placeholder={t("Jot something down…")}
				defaultValue={text}
				enterKeyHint="done"
				onInput={({ currentTarget }) => {
					book.jot.text = currentTarget.value;
					grow(currentTarget);
					setReady(currentTarget.value.trim() !== "");
				}}
				onKeyDown={(event) => {
					if (
						event.key !== "Enter" ||
						event.shiftKey ||
						composingKey(event.nativeEvent)
					)
						return;
					event.preventDefault();
					add();
				}}
			/>
			<button
				type="submit"
				className="icon-button"
				data-ready={ready || undefined}
				aria-label={t("Keep as a note")}
				// The box keeps the focus, and a phone its keyboard.
				onMouseDown={(event) => event.preventDefault()}
			>
				<Icon name="plus" />
			</button>
			{ready && !book.jot.kept ? (
				<span role="status" className="pocket-jot-warning">
					{t("Not sent, and lost if you close the page")}
				</span>
			) : null}
		</form>
	);
}
