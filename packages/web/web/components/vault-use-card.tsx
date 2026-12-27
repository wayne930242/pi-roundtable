import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { VaultUse } from "../../src/vault/types.ts";
import { useCharacters } from "../lib/characters.ts";
import { useConfig } from "../lib/config.ts";
import { clock } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { useKnightName } from "../lib/pocket-knight.ts";
import { hrefFor } from "../lib/router.ts";
import { reading, resultLabel } from "../lib/vault-results.ts";
import type { Card, Decision, VaultDesk } from "../lib/vault-uses.ts";
import { PageCharacter } from "./character.tsx";
import { Icon, type IconName } from "./icons.tsx";

function Timer({ until }: { until: string }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	const left = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
	return (
		<time dateTime={until}>
			<Icon name="timer" size={16} />
			{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
		</time>
	);
}
function Heading({
	agent,
	title,
	subtitle,
	children,
}: {
	agent: string;
	title: string;
	subtitle: ReactNode;
	children: ReactNode;
}) {
	const characters = useCharacters();
	return (
		<header>
			<PageCharacter name={agent} spec={characters[agent]} size={40} />
			<div>
				<strong>{title}</strong>
				<div>{subtitle}</div>
			</div>
			{children}
		</header>
	);
}
/** Keep the signed request intact. Spell out invisible characters only where the owner reads it. */
function visibleText(text: string, body = false) {
	return text.replace(
		/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800]/gu,
		(char) => {
			if (
				char === " " ||
				(body ? char === "\n" || char === "\t" : /\p{Zs}/u.test(char))
			)
				return char;
			const code = (char.codePointAt(0) ?? 0).toString(16).toUpperCase();
			return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
		},
	);
}
function Note({ title }: { title: string }) {
	return (
		<p className="vault-using">
			<Icon name="lock" size={17} />
			{t("Using “{title}”", { title: visibleText(title) })}
		</p>
	);
}
interface Props {
	desk: VaultDesk;
	card: Card;
	name: string;
}
function Ask({ desk, card: { use }, name }: Props) {
	const { ask, agent, noteTitle, method, work, host, previousWithheld } = use;
	const [look, setLook] = useState(false);
	if (!ask) return null;
	const read = reading(method);
	const decide = (decision: Decision, label: string) => (
		<button
			type="button"
			className={
				decision === "decline" || (read && decision === "once")
					? "secondary"
					: ""
			}
			disabled={desk.pending.has(use.id)}
			onClick={() => desk.decide(use, decision)}
		>
			{label}
		</button>
	);
	return (
		<>
			<Heading
				agent={agent}
				title={
					read
						? t("{name} wants to read data", { name })
						: t("{name} wants to change data", { name })
				}
				subtitle={
					work.kind === "direct" ? (
						t("Work you assigned in the main conversation")
					) : (
						<a href={hrefFor("tasks", `task:${work.id}`)}>
							{visibleText(work.title)}
							<Icon name="chevron" size={16} />
						</a>
					)
				}
			>
				<Timer until={use.expiresAt} />
			</Heading>
			<div className="vault-operation">
				<span data-write={!read || undefined}>
					<Icon name={read ? "search" : "edit"} size={16} />
					{read ? t("Reads data only") : t("Changes data on the site")}
				</span>
				<strong>{host}</strong>
				<code>
					{method} {visibleText(ask.path)}
				</code>
				{ask.body !== null && (
					<>
						<button
							type="button"
							className="vault-body"
							aria-expanded={look}
							onClick={() => setLook(!look)}
						>
							{look ? t("Hide body") : t("View body")}
							<Icon name="down" />
						</button>
						{look && (
							<>
								{ask.contentType && (
									<code>Content-Type: {visibleText(ask.contentType)}</code>
								)}
								<code>{visibleText(ask.body, true)}</code>
							</>
						)}
					</>
				)}
			</div>
			<Note title={noteTitle} />
			<p>
				{t("{name} says: {purpose}", {
					name,
					purpose: visibleText(ask.purpose),
				})}
			</p>
			{previousWithheld && (
				<small>
					{t("The last answer contained sensitive data. Please decide again.")}
				</small>
			)}
			<small>
				{read
					? t(
							"Allowing this work also allows further reads without asking again.",
						)
					: t("Changes always require your approval.")}
			</small>
			<div className="vault-decisions" data-read={read || undefined}>
				{read && decide("work", t("Allow for this work"))}
				{decide("once", read ? t("Just once") : t("Allow once"))}
				{decide("decline", t("Decline request"))}
			</div>
		</>
	);
}
function Consent({ desk, card: { use, ended, held }, name }: Props) {
	const consent = use.consent ?? ended;
	const withheld = held ?? (use.state === "withheld" ? use : undefined);
	if (!consent) return null;
	const count = consent.requests.length;
	return (
		<>
			<Heading
				agent={use.agent}
				title={
					ended
						? t("{name} finished reading", { name })
						: t("{name} is reading data", { name })
				}
				subtitle={use.host}
			>
				<small>
					{ended
						? t("{count} requests", { count })
						: t("{count} of 20 requests", { count })}
				</small>
			</Heading>
			<Note title={use.noteTitle} />
			<ul>
				{consent.requests.map((row) => (
					<li key={row.id}>
						<code>{row.method}</code>
						<code>
							{row.path === undefined ? t("Read data") : visibleText(row.path)}
						</code>
						<span data-state={row.state}>
							{row.state === "sending" ? (
								<>
									<Icon name="sending" className="vault-sending" size={14} />
									{t("Sending")}
								</>
							) : row.state === "answered" ? (
								t("Received")
							) : (
								resultLabel(
									row.state,
									row.id === withheld?.id ? withheld.why : null,
								)
							)}
						</span>
					</li>
				))}
			</ul>
			{ended ? (
				withheld ? (
					<Result use={withheld} name={name} />
				) : (
					<small>{t("The work permission has ended.")}</small>
				)
			) : (
				<button
					type="button"
					className="secondary vault-stop"
					disabled={desk.pending.has(use.id)}
					onClick={() => desk.decide(use, "stop")}
				>
					<Icon name="stop" size={18} />
					{t("Stop")}
				</button>
			)}
		</>
	);
}
function stopped(why: string | null) {
	switch (why) {
		case "ended":
			return t("The work ended.");
		case "stopped":
			return t("The work stopped.");
		case "reassigned":
			return t("The task was reassigned.");
		case "changed":
			return t("The note changed.");
		case "archived":
			return t("The note was archived.");
		case "revoked":
			return t("The note was revoked.");
		case "login":
			return t("You signed out.");
		case "restart":
			return t("The host restarted.");
		default:
			return t("Permission ended.");
	}
}
function details(use: VaultUse, name: string): [IconName, string] {
	switch (use.state) {
		case "answered":
			return ["check", t("{name} will continue", { name })];
		case "withheld":
			if (use.why === "stopped") return ["stop", t("You pressed Stop.")];
			return [
				"shield",
				use.why && !["sensitive", "not-text", "too-large"].includes(use.why)
					? stopped(use.why)
					: t("{name} did not receive it either", { name }),
			];
		case "failed":
			return [
				"close",
				t("Could not connect. Another attempt needs your approval."),
			];
		case "unknown":
			return ["uncertain", t("Check the site before trying again.")];
		case "declined":
			return ["prohibited", t("Nothing was sent.")];
		case "expired":
			return ["timer", t("You’ll be asked again if needed.")];
		case "dropped":
			return [
				"stop",
				t("{reason} Nothing was sent.", { reason: stopped(use.why) }),
			];
		default:
			return ["sending", use.host];
	}
}
function Result({ use, name }: { use: VaultUse; name: string }) {
	const { timeZone } = useConfig();
	const [icon, detail] = details(use, name);
	return (
		<div className="vault-result" role="status">
			<span>
				<Icon name={icon} size={18} />
			</span>
			<div>
				<strong>{resultLabel(use.state, use.why)}</strong>
				<small>{detail}</small>
			</div>
			<time dateTime={use.createdAt}>{clock(use.createdAt, timeZone)}</time>
		</div>
	);
}
function UseCard({ desk, card }: { desk: VaultDesk; card: Card }) {
	const { use, ended } = card;
	const name = visibleText(useKnightName(use.agent)).replace(/\p{Zs}+/gu, " ");
	const ref = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		if (desk.target === use.id && ref.current) {
			desk.target = undefined;
			ref.current.focus({ preventScroll: true });
			ref.current.scrollIntoView?.({ block: "center" });
		}
	});
	const consent = !!(use.consent || ended);
	const waiting = use.state === "waiting" && !!use.ask;
	const props = { desk, card, name };
	return (
		<article
			className="vault-use"
			tabIndex={-1}
			ref={ref}
			data-state={consent ? "consent" : use.state}
			aria-label={t("Vault request")}
		>
			{consent ? (
				<Consent {...props} />
			) : waiting ? (
				<Ask key={use.ask?.digest} {...props} />
			) : (
				<Result use={use} name={name} />
			)}
			{desk.failed.has(use.id) && (
				<p role="alert">
					{t("Could not confirm the result. Check the current request.")}
				</p>
			)}
		</article>
	);
}
export default function VaultCards({
	desk,
	cards,
}: {
	desk: VaultDesk;
	cards: readonly Card[];
}) {
	return (
		<>
			{cards.map((card) => (
				<UseCard desk={desk} card={card} key={card.use.id} />
			))}
		</>
	);
}
