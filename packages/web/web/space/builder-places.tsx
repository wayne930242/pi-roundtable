import { type ReactNode, useState } from "react";
import { Icon } from "../components/icons.tsx";
import { useMedia } from "../lib/media.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { onScreen } from "../lib/pane.ts";
import { navigate } from "../lib/router.ts";
import { useSpaces } from "../lib/space-live.ts";
import type { SpacesBook } from "./book.ts";
import { TalkBox } from "./builder/box.tsx";
import { Examples } from "./builder/examples.tsx";
import { glide } from "./builder/glide.ts";
import { ArchivedSheet } from "./sheets/archived.tsx";
import { useFollow } from "./space-context.ts";

// Where the Helper comes in. On a host without a Builder, and for a person who is no owner, each
// place is empty: a button that leads nowhere would be worse than none.

/** Opens the talk about a Space, or about a new one, and puts it away again. */
function useDoor(book: SpacesBook, space: string | null) {
	const talks = useFollow(book.talks);
	const talk = useFollow(talks.of(space));
	const wide = useMedia("(min-width: 1024px)");
	const open = talks.open?.at === space;
	const turn = (change: () => void) => (wide ? glide(change) : change());
	const show = () => {
		if (space === null && talks.open?.at?.startsWith("new:")) navigate("space");
		talks.show(space);
	};
	return {
		talks,
		talk,
		open,
		door: {
			type: "button",
			"data-helper-door": "",
			"aria-expanded": open,
			onClick: () => turn(() => (open ? talks.hide() : show())),
		} as const,
		enter: () => turn(show),
	};
}

const Working = () => (
	<>
		<span className="space-spin" />
		{t("At work")}
	</>
);

/** In the head of a Space: change something of it. */
export function AdjustPlace({ space }: { space: string }): ReactNode {
	const book = useSpaces();
	return book ? <Adjust book={book} id={space} /> : null;
}
function Adjust({ book, id }: { book: SpacesBook; id: string }) {
	const { talks, talk, door } = useDoor(book, id);
	const space = useFollow(book.space(id));
	const archived = space.view?.archivedAt != null;
	// Words written before it was archived are still his to copy or throw away.
	if (!talks.on || (archived && !talk.held)) return null;
	return (
		<button {...door} className="secondary space-adjust">
			{talk.working ? (
				<Working />
			) : (
				<>
					<Icon name="tool" size={18} />
					{t("Adjust")}
				</>
			)}
		</button>
	);
}

/** After the last book of the shelf: a new Space. */
export function NewSpacePlace(): ReactNode {
	const book = useSpaces();
	return book ? <New book={book} /> : null;
}
function New({ book }: { book: SpacesBook }) {
	const { talks, talk, door } = useDoor(book, null);
	if (!talks.on) return null;
	return (
		<button {...door} className="space-book space-new">
			<span className="space-cloth">
				{talk.working ? (
					<Working />
				) : (
					<>
						<Icon name="plus" size={24} />
						{t("A new Space")}
					</>
				)}
			</span>
		</button>
	);
}

/** The first time: say what you want. Without a Builder it is what it holds. */
export function FirstSpacePlace({
	children,
}: {
	children: ReactNode;
}): ReactNode {
	const book = useSpaces();
	return book ? <First book={book}>{children}</First> : children;
}
function First({ book, children }: { book: SpacesBook; children: ReactNode }) {
	const { talks, talk, open, door, enter } = useDoor(book, null);
	if (!talks.on) return children;
	const send = () => {
		if (!talk.text.trim()) return;
		enter();
		void talk.send();
	};
	return (
		<>
			<h2>{t("Say what you want, in one sentence")}</h2>
			<p>
				{t(
					"A Space is a small tool of your own, to record your blood pressure or plan what to read. The Helper draws it for you first, and makes it once you say yes.",
				)}
			</p>
			{talk.turns.length ? (
				<button {...door} className="secondary">
					{talk.working ? <Working /> : t("Go on with the Helper")}
				</button>
			) : open ? null : (
				<>
					<TalkBox talk={talk} onSend={send} />
					<Examples
						talk={talk}
						onWords={() => onScreen(".space-tell textarea")?.focus()}
					/>
				</>
			)}
		</>
	);
}

/** Under the books: the Spaces put away. */
export function ArchivedPlace({ book }: { book: SpacesBook }): ReactNode {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				className="link-button space-archived"
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				<Icon name="archive" size={18} />
				{plural(book.archived, "{count} archived", "{count} archived")}
			</button>
			<ArchivedSheet book={book} open={open} onClose={() => setOpen(false)} />
		</>
	);
}
