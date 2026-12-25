import type { GuestInvited } from "../../../src/space/share-types.ts";
import { Icon } from "../../components/icons.tsx";
import { locale, translate as t } from "../../lib/messages.ts";
import { guestInitial } from "../guest-initial.ts";

export type Guest = GuestInvited["person"];
export function dateOf(person: Guest, timeZone: string) {
	const formatted = new Intl.DateTimeFormat(locale(), {
		month: "long",
		day: "numeric",
		timeZone,
	}).format(new Date(person.guest.lapsesAt));
	return formatted
		.replace(/(\d)([\u6708\u65e5])/gu, "$1 $2")
		.replace(/\u6708(?=\d)/u, "\u6708 ");
}
export function InvitationRow({
	person,
	space,
	timeZone,
	expanded,
	toggle,
	invite,
	send,
	end,
	look,
	share,
}: {
	person: Guest;
	space: string;
	timeZone: string;
	expanded: boolean;
	toggle(): void;
	invite(): void;
	send(): void;
	end(): void;
	look(): void;
	share(): void;
}) {
	const { guest, name } = person;
	const { state, spaces, shared, address } = guest;
	const lapsed = state === "lapsed";
	const waiting = state === "waiting";
	const names = spaces.map((name) => t("“{name}”", { name })).join(" ");
	const description = lapsed
		? t("Expired without signing in")
		: shared
			? waiting
				? t("Waiting for sign-in by {date}", { date: dateOf(person, timeZone) })
				: address
			: !spaces.length
				? t("No Spaces shared with them now")
				: waiting
					? t("Not signed in yet. Invited to {spaces}", { spaces: names })
					: t("They can see {spaces}", { spaces: names });
	const label = (
		<>
			<span className="space-initial" aria-hidden="true">
				{state === "active" ? guestInitial(name) : address[0]?.toUpperCase()}
			</span>
			<span>
				<b>{name}</b>
				<small data-late={lapsed || undefined}>{description}</small>
			</span>
		</>
	);
	return (
		<li className="invite-row">
			<div className="invite-line">
				{lapsed ? (
					<div className="space-person">{label}</div>
				) : (
					<button
						type="button"
						className="space-person"
						aria-expanded={expanded}
						onClick={toggle}
					>
						{label}
						{shared ? <Icon name="chevron" /> : null}
					</button>
				)}
				{!shared && !lapsed ? (
					<button
						type="button"
						className="secondary"
						aria-label={t("Share with {name}", { name })}
						onClick={share}
					>
						{t("Share")}
					</button>
				) : null}
			</div>
			{expanded || lapsed ? (
				<div className="invite-inside">
					{shared && !lapsed ? (
						<button
							type="button"
							className="secondary"
							onClick={waiting ? send : look}
						>
							<Icon name={waiting ? "copy" : "eye"} />
							{waiting ? t("Invitation text") : t("See what they see")}
						</button>
					) : null}
					<div className="invite-pair">
						{lapsed ? (
							<button type="button" className="secondary" onClick={invite}>
								{t("Invite again")}
							</button>
						) : shared ? (
							<button type="button" className="secondary" onClick={share}>
								{t("Stop sharing")}
								<small>{t("Only “{space}”", { space })}</small>
							</button>
						) : null}
						<button
							type="button"
							className={lapsed ? "secondary invite-quiet" : "secondary"}
							onClick={end}
						>
							{t("End invitation")}
							{!lapsed ? (
								<small>
									{spaces.length > 1
										? t("All {count} Spaces", { count: spaces.length })
										: t("They cannot sign in again")}
								</small>
							) : null}
						</button>
					</div>
				</div>
			) : null}
		</li>
	);
}

export function EndQuestion({
	person,
	back,
	end,
}: {
	person: Guest;
	back(): void;
	end(): void;
}) {
	const { state, spaces } = person.guest;
	const count = spaces.length;
	return (
		<>
			<p className="space-small">
				{count > 1
					? t(
							"They will lose access to these {count} Spaces and cannot sign in again.",
							{ count },
						)
					: count
						? t("They will lose access to this Space and cannot sign in again.")
						: t("They will not be able to sign in again.")}
			</p>
			<ul className="invite-ends">
				{spaces.map((space, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: different Spaces can have the same name; these are plain labels.
					<li key={i} data-cloth={person.guest.cloths?.[i]}>
						{space}
					</li>
				))}
			</ul>
			<p>
				{state === "active" ? t("Their entries will remain.") : null}
				{t(
					"This cannot be undone. To give them access later, invite them again.",
				)}
			</p>
			<div className="invite-pair">
				<button type="button" className="secondary" onClick={back}>
					{t("Not now")}
				</button>
				<button type="button" className="secondary danger" onClick={end}>
					{t("End invitation")}
				</button>
			</div>
		</>
	);
}
