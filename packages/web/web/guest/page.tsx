import { useEffect, useRef, useState } from "react";
import type { GuestMe } from "../../src/guests/api-types.ts";
import { entryKinds } from "../../src/space/parts.ts";
import { Icon } from "../components/icons.tsx";
import { Notices } from "../components/notices.tsx";
import { Sheet } from "../components/sheet.tsx";
import { panelId, Tabs, tabId } from "../components/tabs.tsx";
import { ConfigContext } from "../lib/config.ts";
import { clock } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { setTheme, useTheme } from "../lib/theme.ts";
import { Cover } from "../space/cover.tsx";
import { guestInitial } from "../space/guest-initial.ts";
import { LeftStrip } from "../space/left-strip.tsx";
import type { OpenSpace } from "../space/open-space.ts";
import { PageBody } from "../space/page-body.tsx";
import { EntrySignIn } from "../space/parts/entry.tsx";
import { OpenSpaceContext, useFollow } from "../space/space-context.ts";
import { SignInLink } from "./sign-in.tsx";
import type { Visit } from "./visit.ts";

export function GuestPage({ visit }: { visit: Visit }) {
	const { me, space, endedBy, left } = useFollow(visit);
	useEffect(() => visit.watch(), [visit]);
	useEffect(() => {
		if (left) location.replace("/");
	}, [left]);
	if (endedBy !== undefined)
		return <Ended name={endedBy} unsaved={visit.unsaved} />;
	if (!me || visit.checking)
		return visit.away ? <Retry visit={visit} /> : <main aria-busy="true" />;
	// Only timeZone is read by the shared parts. Never fetch a console configuration.
	return (
		<ConfigContext.Provider
			value={{ title: me.ownerName, panes: [], timeZone: me.timeZone }}
		>
			<main key={me.id} className="guest">
				{space ? (
					<Room key={space.id} visit={visit} space={space} me={me} />
				) : (
					<Shelf visit={visit} me={me} />
				)}
				<Notices />
			</main>
		</ConfigContext.Provider>
	);
}
type Props = { visit: Visit; me: GuestMe };
function Shelf({ visit, me }: Props) {
	const name = me.ownerName;
	return (
		<div className="space-shelf">
			<header className="space-head">
				<div className="space-name">
					<h1>
						{visit.cards?.length
							? t("{name} shared with you", { name })
							: t("{name}’s Spaces", { name })}
					</h1>
				</div>
				<Account visit={visit} me={me} />
			</header>
			{visit.stopped ? (
				<p className="space-strip" role="status">
					{t("This Space is not shared with you now.")}
				</p>
			) : null}
			{visit.expired ? (
				<Expired visit={visit} />
			) : visit.away ? (
				<Retry visit={visit} />
			) : null}
			<div className="space-scroll" aria-busy={!visit.cards}>
				{visit.cards?.length ? (
					<div className="space-books">
						{visit.cards.map((card) => (
							<button
								key={card.id}
								type="button"
								className="space-book"
								onClick={() => void visit.open(card.id)}
							>
								<Cover card={card} />
							</button>
						))}
					</div>
				) : visit.cards ? (
					<div className="guest-empty">
						<h2>{t("No Spaces are shared with you right now")}</h2>
						<p>
							{t("When {name} shares a Space with you, it will appear here.", {
								name,
							})}
						</p>
					</div>
				) : null}
			</div>
		</div>
	);
}
function Room({ visit, me, space }: Props & { space: OpenSpace }) {
	const { view, page, readAt, away, state } = useFollow(space);
	const name = me.ownerName;
	const prefix = `space-${space.id}`;
	const many = (visit.cards?.length ?? 0) > 1;
	const inCard = visit.expired && page && entryKinds(page).length > 0;
	const [continued, setContinued] = useState(false);
	const resumed = visit.resumed;
	useEffect(() => {
		if (resumed) {
			visit.resumed = false;
			setContinued(true);
		}
	}, [resumed, visit]);
	useEffect(() => {
		if (!continued) return;
		const timer = setTimeout(() => setContinued(false), 4500);
		return () => clearTimeout(timer);
	}, [continued]);
	return (
		<OpenSpaceContext.Provider value={space}>
			<div className="space-room">
				<header className="space-head">
					{many ? (
						<button
							type="button"
							className="icon-button"
							aria-label={t("Back to what {name} shared with you", { name })}
							onClick={() => visit.back()}
						>
							<Icon name="back" />
						</button>
					) : null}
					<div className="space-name">
						<h1>
							{view?.name ??
								visit.cards?.find((card) => card.id === space.id)?.name}
						</h1>
						<p>
							<span>
								{view?.def.pages.some((p) => entryKinds(p).length)
									? t("Shared by {name}. You can add an entry.", { name })
									: t("Space shared by {name}", { name })}
							</span>
						</p>
					</div>
					<Account visit={visit} me={me} />
				</header>
				{view && page ? (
					<Tabs
						className="space-tabs"
						label={t("Pages")}
						prefix={prefix}
						value={page.id}
						tabs={view.def.pages.map(({ id, name }) => ({
							value: id,
							label: name,
						}))}
						onChange={(id) => space.turn(id)}
					/>
				) : null}
				{continued && !visit.expired ? (
					<p className="space-strip" role="status">
						{t("Signed in. You can continue.")}
					</p>
				) : null}
				{visit.expired ? (
					inCard ? null : (
						<Expired visit={visit} />
					)
				) : visit.away || away || state === "failed" ? (
					<Retry visit={visit} time={readAt && clock(readAt, me.timeZone)} />
				) : null}
				{view && page ? (
					<>
						<LeftStrip space={space} />
						<div
							className="space-scroll"
							key={page.id}
							role="tabpanel"
							id={panelId(prefix, page.id)}
							aria-labelledby={tabId(prefix, page.id)}
						>
							<EntrySignIn.Provider
								value={inCard ? <Expired visit={visit} inCard /> : null}
							>
								<PageBody space={space} def={view.def} page={page.id} />
							</EntrySignIn.Provider>
						</div>
					</>
				) : null}
			</div>
		</OpenSpaceContext.Provider>
	);
}
function Retry({ visit, time }: { visit: Visit; time?: string }) {
	return (
		<div className="space-strip" role="status">
			<p>
				{time
					? t("Out of reach. This is how it was at {time}.", { time })
					: t("This Space could not be read.")}
			</p>
			<button
				type="button"
				className="secondary"
				onClick={() => void visit.refresh()}
			>
				{t("Try again")}
			</button>
		</div>
	);
}
function Expired({ visit, inCard }: { visit: Visit; inCard?: boolean }) {
	return (
		<div
			className={`${inCard ? "space-doubt" : "space-strip"} guest-expired`}
			role="status"
		>
			<p>
				<b>
					{visit.hasWords()
						? t("Your sign-in expired. This entry has not been saved.")
						: t("Your sign-in expired.")}
				</b>{" "}
				{t("Your words stay on this device. Sign in to continue.")}
			</p>
			<SignInLink />
		</div>
	);
}
function Account({ me, visit }: Props) {
	const button = useRef<HTMLButtonElement>(null);
	const { preference } = useTheme();
	const [show, set] = useState<"account" | "confirm">();
	const [busy, wait] = useState(false);
	const [error, fail] = useState(false);
	const close = () => set(undefined);
	const logout = async () => {
		wait(true);
		fail(false);
		try {
			await visit.logout();
		} catch {
			fail(true);
		} finally {
			wait(false);
		}
	};
	const title = t("Your account, {name}", { name: me.name });
	const confirm = show === "confirm";
	return (
		<>
			<button
				type="button"
				className="icon-button guest-me"
				ref={button}
				aria-label={title}
				onClick={() => set("account")}
			>
				<span>{guestInitial(me.name)}</span>
			</button>
			<Sheet
				key={confirm ? "confirm" : "account"}
				iconClose
				title={confirm ? t("An entry has not been saved") : me.name}
				heading={
					confirm ? undefined : (
						<span className="guest-identity">
							<b>{me.name}</b>
							<small>{me.address}</small>
						</span>
					)
				}
				open={!!show}
				onClose={close}
				anchor={() => (confirm ? null : button.current)}
			>
				<div className="guest-account">
					{confirm ? (
						<>
							<p>{visit.preview()}</p>
							<p>{t("Logging out now will discard these words.")}</p>
							<div className="guest-confirm">
								<button
									type="button"
									className="secondary"
									onClick={() => {
										visit.stay();
										close();
									}}
									disabled={busy}
								>
									{t("Stay signed in for now")}
								</button>
								<button
									type="button"
									className="secondary danger"
									disabled={busy}
									onClick={() => void logout()}
								>
									{t("Log out")}
								</button>
							</div>
						</>
					) : (
						<>
							<fieldset>
								<legend>{t("Page appearance")}</legend>
								<div className="guest-choices">
									{(
										[
											["system", t("Match device")],
											["light", t("Light page")],
											["dark", t("Dark page")],
										] as const
									).map(([key, label]) => (
										<button
											key={key}
											className="secondary"
											type="button"
											aria-pressed={key === preference}
											onClick={() => setTheme(key)}
										>
											{label}
										</button>
									))}
								</div>
							</fieldset>
							<button
								className="secondary guest-logout"
								type="button"
								disabled={busy || visit.expired}
								onClick={() =>
									visit.hasWords() ? set("confirm") : void logout()
								}
							>
								<Icon name="logout" />
								{t("Log out")}
							</button>
						</>
					)}
					{error ? (
						<p role="alert">{t("Could not log out. Try again.")}</p>
					) : null}
				</div>
			</Sheet>
		</>
	);
}
function Ended({ name, unsaved }: { name: string; unsaved: string }) {
	const [copied, set] = useState<boolean>();
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(unsaved);
			set(true);
		} catch {
			set(false);
		}
	};
	return (
		<main className="guest-ended">
			<span className="space-cloth" aria-hidden="true">
				<b>{t("{name}’s Spaces", { name })}</b>
				<svg
					viewBox="0 0 120 80"
					fill="none"
					stroke="currentColor"
					strokeWidth="2.2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M24 74V34L60 12l36 22v40ZM24 43h72M60 43v31" />
				</svg>
			</span>
			<section>
				<h1>{t("{name} ended this invitation", { name })}</h1>
				<p>
					{t(
						"You can no longer see the contents. Your entries are still there. Ask to be invited again to see them.",
					)}
				</p>
				{unsaved ? (
					<div className="guest-unsaved">
						<p>
							{t(
								"These words were not saved. They will disappear when you leave this page.",
							)}
						</p>
						<p>{unsaved}</p>
						<button
							type="button"
							className="secondary"
							onClick={() => void copy()}
							aria-live="polite"
						>
							{copied ? t("Copied") : t("Copy")}
						</button>
						{copied === false ? (
							<p role="alert">{t("Could not copy.")}</p>
						) : null}
					</div>
				) : null}
				<a href="/">{t("Back to sign-in")}</a>
			</section>
		</main>
	);
}
