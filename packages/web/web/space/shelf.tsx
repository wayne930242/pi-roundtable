import type { SpaceCard } from "../../src/api-types.ts";
import { Icon } from "../components/icons.tsx";
import { Failure } from "../components/states.tsx";
import { translate as t } from "../lib/messages.ts";
import { useInView } from "../lib/pane.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { useSpaces } from "../lib/space-live.ts";
import type { SpacesBook } from "./book.ts";
import { WithHelper } from "./builder/panel.tsx";
import {
	ArchivedPlace,
	FirstSpacePlace,
	NewSpacePlace,
} from "./builder-places.tsx";
import { Cover, seenBy } from "./cover.tsx";
import { installSpaceStyle } from "./style.ts";

/** All the Spaces of a person, each a book on a shelf. */
export function SpaceShelf() {
	installSpaceStyle();
	const book = useSpaces();
	const ready = book?.cards !== undefined;
	// With one Space there is nothing to choose: the first visit goes straight into it.
	useInView(() => {
		if (!ready) return undefined;
		const only = book.only;
		book.arrive();
		if (only) navigate("space", only, { replace: true });
		return undefined;
	}, `${ready}`);
	return (
		<WithHelper at={null}>
			<div className="space-shelf">
				<header className="steady-head">
					<h1>{t("Spaces")}</h1>
				</header>
				<div className="steady-body">
					{ready && !book.only && !(book.failed && !book.cards?.length) ? (
						<Books book={book} cards={book.cards ?? []} />
					) : book?.failed ? (
						<div className="space-alone">
							<Failure message={t("Your Spaces could not be read.")} />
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
}: {
	book: SpacesBook;
	cards: readonly SpaceCard[];
}) {
	if (!cards.length && !book.archived)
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
	return (
		<>
			<div className="space-books">
				{cards.map((card) => (
					<a
						key={card.id}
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
					</a>
				))}
				<NewSpacePlace />
			</div>
			{book.archived ? <ArchivedPlace book={book} /> : null}
		</>
	);
}
