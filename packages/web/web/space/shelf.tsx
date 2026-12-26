import type { SpaceCard, SpaceDraft } from "../../src/api-types.ts";
import { Icon } from "../components/icons.tsx";
import { Failure } from "../components/states.tsx";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { onScreen, useInView } from "../lib/pane.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { sharedOnly } from "../lib/shared-spaces.ts";
import { useSpaces } from "../lib/space-live.ts";
import type { SpacesBook } from "./book.ts";
import { Face, requested } from "./builder/knight.tsx";
import { Mark } from "./builder/log.tsx";
import { WithHelper } from "./builder/panel.tsx";
import {
	ArchivedPlace,
	FirstSpacePlace,
	NewSpacePlace,
} from "./builder-places.tsx";
import { Cover, seenBy, Ticks } from "./cover.tsx";
import { installSpaceStyle } from "./style.ts";

/** All the Spaces of a person, each a book on a shelf. */
export function SpaceShelf({ draft }: { draft?: string } = {}) {
	installSpaceStyle();
	const book = useSpaces();
	const ready = book?.cards !== undefined;
	const guest = sharedOnly(useConfig());
	// With one Space there is nothing to choose: the first visit goes straight into it.
	useInView(
		() => {
			if (!book) return undefined;
			if (draft) {
				book.arrive(draft);
				book.talks.show(draft);
				return () => {
					if (book.talks.open?.at === draft) book.talks.hide();
				};
			}
			if (!ready) return undefined;
			const only = book.only;
			book.arrive();
			if (book.focusDraft) {
				const href = hrefFor("space", book.focusDraft);
				book.focusDraft = undefined;
				(
					onScreen(`.space-shelf a[href="${href}"]`) ??
					onScreen("[data-helper-door]")
				)?.focus();
			}
			if (only) navigate("space", only, { replace: true });
			return undefined;
		},
		`${draft ?? ""} ${draft ? !!book : ready}`,
	);
	return (
		<WithHelper at={draft ?? null}>
			<div className="space-shelf">
				<header className="steady-head">
					<h1>{t("Spaces")}</h1>
				</header>
				<div className="steady-body">
					{ready && !book.only && !(book.failed && !book.cards?.length) ? (
						<Books book={book} cards={book.cards ?? []} guest={guest} />
					) : book?.failed ? (
						<div className="space-alone">
							{guest && book.cards ? (
								<h2>{t("No Space is shared with you now.")}</h2>
							) : (
								<Failure message={t("Your Spaces could not be read.")} />
							)}
							<button
								type="button"
								className="secondary"
								onClick={() => void book.load()}
							>
								{t("Try again")}
							</button>
						</div>
					) : (
						<div className="space-books" aria-busy="true">
							<span className="space-cloth space-bone" />
							<span className="space-cloth space-bone" />
						</div>
					)}
				</div>
			</div>
		</WithHelper>
	);
}

function Books({
	book,
	cards,
	guest,
}: {
	book: SpacesBook;
	cards: readonly SpaceCard[];
	/** He has none of his own, and cannot have any. */
	guest: boolean;
}) {
	if (!cards.length && !book.archived && !book.drafts.length)
		return (
			<div className="space-first">
				<FirstSpacePlace>
					<h2>{t("No Spaces yet")}</h2>
					<p>
						{t(
							"A Space is a small tool of your own, to record your blood pressure or plan what to read.",
						)}
					</p>
				</FirstSpacePlace>
			</div>
		);
	const own = cards.filter(({ by }) => !by);
	const shared = cards.filter(({ by }) => by);
	return (
		<>
			{own.length || !guest ? (
				<div className="space-books">
					{own.map((card) => (
						<Book key={card.id} book={book} card={card} />
					))}
					{book.drafts.map((draft) => (
						<Draft key={draft.id} draft={draft} />
					))}
					<NewSpacePlace />
				</div>
			) : null}
			{shared.length ? (
				<>
					{guest ? null : (
						<h2 className="space-theirs">{t("Shared with you")}</h2>
					)}
					<div className="space-books">
						{shared.map((card) => (
							<Book key={card.id} book={book} card={card} />
						))}
					</div>
				</>
			) : null}
			{book.archived ? <ArchivedPlace book={book} /> : null}
		</>
	);
}

const Book = ({ book, card }: { book: SpacesBook; card: SpaceCard }) => (
	<a
		className="space-book"
		href={hrefFor("space", card.id)}
		// It is read while the finger is still down.
		onPointerDown={() => void book.space(card.id)}
	>
		<Cover card={card} />
		<span className="space-see">
			<Icon
				name={card.by || card.people.length ? "people" : "lock"}
				size={15}
			/>
			{seenBy(card)}
		</span>
		{card.from ? (
			<span className="space-see">
				<Face from={card.from} size={20} />
				{t("Made by {knight}", { knight: card.from.name })}
			</span>
		) : null}
		{card.waiting ? <Waiting /> : null}
	</a>
);

const Waiting = () => (
	<span className="space-see space-wait">
		<Mark size={20} />
		{t("A drawing is waiting for you")}
	</span>
);

function Draft({
	draft: { id, from, state, topic, title, question },
}: {
	draft: SpaceDraft;
}) {
	const busy = state === "thinking" || state === "building";
	const open = state === "open";
	return (
		<a
			className={`space-book ${busy ? "space-new" : "space-paper"}`}
			href={hrefFor("space", `new:${id}`)}
			onClick={(event) => {
				if (
					event.button !== 0 ||
					event.altKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.metaKey ||
					event.defaultPrevented
				)
					return;
				event.preventDefault();
				navigate("space", `new:${id}`, { fromShelf: true });
			}}
		>
			<span className="space-cloth">
				{busy ? (
					<>
						<Face from={from} size={46} />
						{t("{knight} is making one", { knight: from.name })}
						<span className="space-spin" />
					</>
				) : open ? (
					<>
						<b>{title || topic}</b>
						<svg viewBox="0 0 120 80" aria-hidden="true">
							<Ticks ticks={[false, false, false, false]} />
						</svg>
					</>
				) : (
					<>
						<span>
							<Mark size={24} />
							{state === "say"
								? t("A question for you")
								: state === "stopped"
									? t("Stopped. Nothing was put up.")
									: t("Not done")}
						</span>
						<b>{question || title || topic}</b>
					</>
				)}
			</span>
			{busy || open || question ? (
				<span className="space-see">
					<span className="space-topic">
						{open ? t("Just a drawing so far") : topic}
					</span>
				</span>
			) : null}
			{open ? (
				<Waiting />
			) : busy ? null : (
				<span className="space-see">
					<Face from={from} size={20} />
					{requested(from)}
				</span>
			)}
		</a>
	);
}
