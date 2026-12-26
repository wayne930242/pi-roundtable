import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../components/icons.tsx";
import { Failure } from "../components/states.tsx";
import { panelId, Tabs, tabId } from "../components/tabs.tsx";
import { EASE_OUT } from "../lib/back-swipe.ts";
import { useConfig } from "../lib/config.ts";
import { clock } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { reducedMotion } from "../lib/motion.ts";
import { useInView } from "../lib/pane.ts";
import { hrefFor } from "../lib/router.ts";
import { useSpaces } from "../lib/space-live.ts";
import { bringBack } from "./acts.ts";
import type { SpacesBook } from "./book.ts";
import { WithHelper } from "./builder/panel.tsx";
import { AdjustPlace } from "./builder-places.tsx";
import { seenBy, sharedBy } from "./cover.tsx";
import { HeldStrip, LeftStrip } from "./left-strip.tsx";
import type { OpenSpace } from "./open-space.ts";
import { OwnerMenu } from "./owner-menu.tsx";
import { PageBody } from "./page-body.tsx";
import { AsSeen } from "./shared.tsx";
import { SpaceShelf } from "./shelf.tsx";
import { OpenSpaceContext, useFollow } from "./space-context.ts";
import { installSpaceStyle } from "./style.ts";

/** One Space: its name, who sees it, its pages, and the page he is at. */
export function SpaceView({ id }: { id: string }) {
	installSpaceStyle();
	const book = useSpaces();
	if (id.startsWith("new:")) return <SpaceShelf key={id} draft={id} />;
	return (
		<WithHelper key={id} at={id}>
			<div className="space-room">
				{book ? <Room book={book} space={book.space(id)} /> : <Head name="" />}
			</div>
		</WithHelper>
	);
}

/** His Space, or for a while what someone he shares it with sees. */
function Room({ book, space }: { book: SpacesBook; space: OpenSpace }) {
	const [person, setPerson] = useState<string>();
	// The preview replaces Opened, but not this visit to the owner's Space.
	useInView(() => {
		const card = book.cards?.find((one) => one.id === space.id);
		if (!person && card?.waiting && !card.by && !card.archivedAt)
			book.talks.show(space.id);
		return undefined;
	}, `${space.id} ${!!book.cards}`);
	if (person === undefined)
		return <Opened book={book} space={space} onLook={setPerson} />;
	return (
		<AsSeen
			book={book}
			space={space}
			person={person}
			onBack={() => setPerson(undefined)}
		>
			{(seen) => <Opened book={book} space={seen} />}
		</AsSeen>
	);
}

function Head({
	name,
	space,
	menu,
}: {
	name: string;
	space?: OpenSpace | undefined;
	menu?: ReactNode;
}) {
	const view = space?.view;
	return (
		<header className="space-head">
			<a
				className="icon-button"
				href={hrefFor("space")}
				aria-label={t("Back to all Spaces")}
			>
				<Icon name="back" />
			</a>
			<div className="space-name">
				<h1>{name}</h1>
				{view ? (
					<p>
						<Icon
							name={view.by || view.people.length ? "people" : "lock"}
							size={14}
						/>
						<span>{view.by ? sharedBy(view, view.by) : seenBy(view)}</span>
					</p>
				) : null}
			</div>
			{space?.owner ? <AdjustPlace space={space.id} /> : null}
			{menu}
		</header>
	);
}

function Opened({
	book,
	space,
	onLook,
}: {
	book: SpacesBook;
	space: OpenSpace;
	onLook?(name: string): void;
}) {
	useFollow(space);
	useInView(() => {
		book.arrive(space.id);
		space.visit();
		return undefined;
	}, space.id);
	const card = book.cards?.find((one) => one.id === space.id);
	const { view, state } = space;
	const name = view?.name ?? card?.name ?? "";
	if (state === "gone")
		return (
			<>
				<Head name="" />
				<div className="space-alone">
					<h2>
						{view?.by
							? t("This Space is not shared with you now.")
							: t("This Space is not here any more.")}
					</h2>
					<HeldStrip space={space} />
					<a href={hrefFor("space")}>{t("Back to all Spaces")}</a>
				</div>
			</>
		);
	if (!view)
		return (
			<>
				<Head name={name} />
				{state === "failed" ? (
					<div className="space-alone">
						<Failure message={t("This Space could not be read.")} />
						<button
							type="button"
							className="secondary"
							onClick={() => void space.load()}
						>
							{t("Try again")}
						</button>
					</div>
				) : (
					<Bones />
				)}
			</>
		);
	return (
		<OpenSpaceContext.Provider value={space}>
			<Head
				name={name}
				space={space}
				menu={
					onLook && space.owner ? (
						<OwnerMenu book={book} space={space} onLook={onLook} />
					) : null
				}
			/>
			<Pages book={book} space={space} />
		</OpenSpaceContext.Provider>
	);
}

const SHIFT = 28;

function Pages({ book, space }: { book: SpacesBook; space: OpenSpace }) {
	const { page, view } = space;
	const scroll = useRef<HTMLDivElement>(null);
	const pages = view?.def.pages ?? [];
	const at = pages.findIndex((one) => one.id === page?.id);
	const before = useRef({ id: page?.id, at });
	useLayoutEffect(() => {
		const was = before.current;
		before.current = { id: page?.id, at };
		const box = scroll.current;
		if (!box || was.id === page?.id) return;
		box.scrollTop = 0;
		const drawn = box.firstElementChild;
		if (reducedMotion() || typeof drawn?.animate !== "function") return;
		const side = at < was.at ? -SHIFT : SHIFT;
		drawn.animate(
			[
				{ transform: `translate3d(${side}px, 0, 0)`, opacity: 0 },
				{ transform: "none", opacity: 1 },
			],
			{ duration: 190, easing: EASE_OUT },
		);
	});
	const { fresh } = space;
	// The parts are drawn by the renderer, which knows nothing of a mark.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the parts of another page are other ones
	useLayoutEffect(() => {
		const parts = fresh.flatMap(
			(el) =>
				scroll.current?.querySelector<HTMLElement>(`[data-el="${el}"]`) ?? [],
		);
		for (const part of parts) part.dataset.fresh = "";
		parts[0]?.scrollIntoView?.({ block: "nearest" });
		return () => {
			for (const part of parts) delete part.dataset.fresh;
		};
	}, [fresh, page?.id]);
	if (!view || !page) return null;
	const prefix = `space-${space.id}`;
	return (
		<>
			<Tabs
				className="space-tabs"
				label={t("Pages")}
				prefix={prefix}
				value={page.id}
				tabs={pages.map(({ id, name }) => ({ value: id, label: name }))}
				onChange={(id) => space.turn(id)}
			/>
			<Notices book={book} space={space} />
			<div
				ref={scroll}
				className="steady-body space-scroll"
				role="tabpanel"
				id={panelId(prefix, page.id)}
				aria-labelledby={tabId(prefix, page.id)}
			>
				<PageBody key={page.id} space={space} def={view.def} page={page.id} />
			</div>
		</>
	);
}

function Notices({ book, space }: { book: SpacesBook; space: OpenSpace }) {
	const { timeZone } = useConfig();
	const { view, away, readAt } = space;
	return (
		<>
			{away && readAt ? (
				<p className="space-strip" role="status">
					{t("Out of reach. This is how it was at {time}.", {
						time: clock(readAt, timeZone),
					})}
				</p>
			) : null}
			{view?.older ? (
				<p className="space-strip">
					{t(
						"The newest version does not open here, so this is the one before.",
					)}
				</p>
			) : null}
			{view?.archivedAt ? (
				<div className="space-strip">
					<p>{t("This Space is archived. It takes no entry.")}</p>
					{space.owner ? (
						<button
							type="button"
							className="secondary"
							onClick={() => void bringBack(book, view)}
						>
							{t("Put it back")}
						</button>
					) : null}
				</div>
			) : null}
			<LeftStrip space={space} />
		</>
	);
}

/** Each part has its place before its numbers are here, so nothing moves when they come. */
const Bones = () => (
	<div className="space-scroll" aria-busy="true">
		<div className="space-cols">
			<div className="space-main">
				<span className="space-bone" data-tall="" />
				<span className="space-bone" data-tall="" />
			</div>
			<div className="space-side">
				<span className="space-bone" data-tall="" />
				<span className="space-bone" />
			</div>
		</div>
	</div>
);
