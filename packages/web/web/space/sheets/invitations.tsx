import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
	GuestInvited,
	SharesView,
	SpaceShared,
} from "../../../src/space/share-types.ts";
import { TextField } from "../../components/fields.tsx";
import { Icon } from "../../components/icons.tsx";
import { Sheet } from "../../components/sheet.tsx";
import { useConfig } from "../../lib/config.ts";
import { composingKey } from "../../lib/ime.ts";
import { translate as t } from "../../lib/messages.ts";
import type { SpacesBook } from "../book.ts";
import type { OpenSpace } from "../open-space.ts";
import { refusalText } from "../wording.ts";
import { newId, refusalOf } from "../writes.ts";
import {
	dateOf,
	EndQuestion,
	type Guest,
	InvitationRow,
} from "./invitation-row.tsx";

type Screen = { mode: "send" | "end"; person: Guest };
type Action = {
	method: "POST" | "PUT" | "DELETE";
	path: string;
	body: { requestId: string; address?: string };
	done(answer: GuestInvited | SpaceShared | { ended: true }): void;
};
type Notice = { text: string; undo?: () => void };
interface Props {
	book: SpacesBook;
	space: OpenSpace;
	open: boolean;
	onClose(): void;
	onLook(name: string): void;
	answer: SharesView;
	limit: NonNullable<SharesView["guests"]>;
	again(): void;
	title: string;
	principals: ReactNode;
	others: ReactNode;
}

/** Keep the address and any unanswered action through every revision of the Space. */
export function Invitations({
	book,
	space,
	open,
	onClose,
	onLook,
	answer,
	limit,
	again,
	title,
	principals,
	others,
}: Props) {
	const { timeZone } = useConfig();
	const name = space.view?.name ?? "";
	const guests = answer.people.filter((one): one is Guest => !!one.guest);
	const here = guests.filter((p) => p.guest.shared),
		rest = guests.filter((p) => !p.guest.shared);
	const [all, expand] = useState(false);
	const shown = !all && rest.length > 5 ? rest.slice(0, 3) : rest;
	const [screen, show] = useState<Screen>();
	const [opened, pick] = useState<string>();
	const [address, write] = useState("");
	const [adding, add] = useState(false);
	const [error, report] = useState("");
	const [notice, tell] = useState<Notice>();
	const [lost, remember] = useState<Action>();
	const [busy, wait] = useState(false);
	const acting = useRef(false);
	const panel = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (open && screen) panel.current?.focus();
	}, [open, screen]);
	const back = () => {
		pick(screen?.person.id);
		show(undefined);
		report("");
	};
	const full = limit.count >= limit.limit;
	const perform = async (action: Action) => {
		if (acting.current || book.ended.aborted) return;
		acting.current = true;
		wait(true);
		remember(undefined);
		report("");
		tell(undefined);
		try {
			const answer = await book.server.ask<Parameters<Action["done"]>[0]>(
				action.path,
				action,
			);
			if (book.ended.aborted) return;
			action.done(answer);
			again();
			book.changed([space.id]);
		} catch (failure) {
			if (book.ended.aborted) return;
			const result = refusalOf(failure);
			if (result.is === "lost") remember(action);
			else if (action.body.address && result.code === "gone")
				report(t("That account cannot be invited. Check their address."));
			else if (action.body.address && result.code === "bad_request")
				report(
					t(
						"The address is incomplete. The part after @ should look like gmail.com.",
					),
				);
			else if (result.code === "full") {
				report(t("End an invitation before inviting someone else."));
				again();
			} else report(refusalText(result));
		} finally {
			acting.current = false;
			wait(false);
		}
	};
	const give = (person: Guest, on: boolean) =>
		void perform({
			method: on ? "PUT" : "DELETE",
			path: `spaces/${space.id}/shares/${encodeURIComponent(person.id)}`,
			body: { requestId: newId() },
			done(result) {
				if (!("shared" in result)) return;
				pick(undefined);
				if (result.shared === on)
					tell({
						text: on
							? person.guest.state === "waiting"
								? t("Shared. They can see it once they sign in.")
								: t("{name} can see it now. Remember to let them know.", {
										name: person.name,
									})
							: t("Stopped sharing with {name}", { name: person.name }),
						undo: () => give(person, !on),
					});
			},
		});
	const invite = (email: string, renew = false) => {
		const value = email.trim();
		const old = guests.find(
			(p) => p.guest.address.toLowerCase() === value.toLowerCase(),
		);
		if (!value) return report(t("Enter their email address first."));
		if (!value.includes("@"))
			return report(t("Include @, as in name@gmail.com."));
		if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value))
			return report(
				t(
					"The address is incomplete. The part after @ should look like gmail.com.",
				),
			);
		if (old && old.guest.state !== "lapsed") {
			if (old.guest.shared) return report(t("They are already listed above."));
			give(old, true);
			return;
		}
		void perform({
			method: "POST",
			path: `spaces/${space.id}/guests`,
			body: { address: value, requestId: newId() },
			done(result) {
				if (!("person" in result)) return;
				if (!renew) {
					write("");
					add(false);
				}
				const { person } = result;
				if (person.guest.state === "active")
					tell({
						text: t("{name} can see it now. Remember to let them know.", {
							name: person.name,
						}),
					});
				else show({ mode: "send", person });
			},
		});
	};
	const end = (person: Guest) =>
		void perform({
			method: "DELETE",
			path: `spaces/guests/${encodeURIComponent(person.id)}`,
			body: { requestId: newId() },
			done() {
				show(undefined);
				pick(undefined);
				tell({
					text: t("Ended the invitation for {name}", { name: person.name }),
				});
				book.again();
			},
		});
	const row = (person: Guest) => (
		<InvitationRow
			key={person.id}
			person={person}
			space={name}
			timeZone={timeZone}
			expanded={person.id === opened}
			toggle={() => pick(opened === person.id ? undefined : person.id)}
			invite={() => invite(person.guest.address, true)}
			send={() => show({ mode: "send", person })}
			end={() => show({ mode: "end", person })}
			look={() => {
				onClose();
				onLook(person.name);
			}}
			share={() => give(person, !person.guest.shared)}
		/>
	);
	const first = !answer.people.length;
	const form = first || adding || address.length > 0;
	const heading =
		screen?.mode === "end"
			? t("End the invitation for {name}?", { name: screen.person.name })
			: screen
				? t("Send them this message")
				: title;
	return (
		<Sheet
			open={open}
			title={heading}
			onClose={onClose}
			holdsWords={!!address || !!lost || busy}
		>
			<div className="space-sharing invite" ref={panel} tabIndex={-1}>
				{notice ? (
					<div role="status" className="invite-notice">
						{notice.text}
						{notice.undo ? (
							<button type="button" className="secondary" onClick={notice.undo}>
								{t("Undo")}
							</button>
						) : null}
					</div>
				) : null}
				<fieldset disabled={busy || !!lost} aria-busy={busy}>
					{screen?.mode === "send" ? (
						<Message
							person={screen.person}
							space={name}
							timeZone={timeZone}
							back={back}
						/>
					) : screen ? (
						<EndQuestion
							person={screen.person}
							back={back}
							end={() => end(screen.person)}
						/>
					) : (
						<>
							{first ? (
								<p className="space-small">
									{t(
										"Enter their email address. They can see this Space once they sign in.",
									)}
								</p>
							) : null}
							{principals || here.length ? (
								<ul>
									{principals}
									{here.map(row)}
								</ul>
							) : null}
							{others}
							{rest.length ? (
								<>
									<h3>{t("People already invited")}</h3>
									<p className="space-small">
										{t(
											"Choose Share to let them see every page here and add entries.",
										)}
									</p>
									<ul>{shown.map(row)}</ul>
									{rest.length > shown.length ? (
										<button
											type="button"
											className="secondary invite-quiet invite-more"
											onClick={() => expand(true)}
										>
											{t("{count} more people", {
												count: rest.length - shown.length,
											})}
										</button>
									) : null}
								</>
							) : null}
							{full ? (
								<div className="space-allow">
									<b>
										{t("You have invited the maximum of {count} people.", {
											count: limit.limit,
										})}
									</b>
									<p>{t("End an invitation before inviting someone else.")}</p>
								</div>
							) : null}
							{form && (!full || address) ? (
								<form
									noValidate
									onSubmit={(event) => {
										event.preventDefault();
										invite(address);
									}}
									onKeyDown={(event) => {
										if (
											event.key === "Enter" &&
											composingKey(event.nativeEvent)
										)
											event.preventDefault();
									}}
								>
									{first ? null : <h3>{t("Invite someone")}</h3>}
									<label htmlFor="space-invite">
										{t("Their email address")}
									</label>
									<TextField
										id="space-invite"
										name="mail"
										type="email"
										inputMode="email"
										autoCapitalize="off"
										spellCheck={false}
										autoComplete="off"
										value={address}
										aria-invalid={!!error || undefined}
										aria-describedby="invite-help"
										onChange={(event) => {
											write(event.target.value);
											report("");
										}}
									/>
									<p
										id="invite-help"
										className="space-small"
										role={error ? "alert" : undefined}
									>
										{error ||
											t("Gmail, or a Google account at work or school.")}
									</p>
									<div className="space-allow">
										<p>
											{t(
												"They can see every page and add an entry. They cannot press other buttons or change this Space. They will see pages you add later too.",
											)}
										</p>
										<button type="submit" disabled={full}>
											{t("Invite")}
										</button>
									</div>
								</form>
							) : full ? null : (
								<button
									type="button"
									className="secondary invite-add"
									onClick={() => {
										add(true);
										pick(undefined);
										requestAnimationFrame(() =>
											panel.current?.querySelector("input")?.focus(),
										);
									}}
								>
									<Icon name="plus" />
									{t("Invite someone")}
								</button>
							)}
						</>
					)}
				</fieldset>
				{error && (screen || !form || (full && !address)) ? (
					<p role="alert">{error}</p>
				) : null}
				{lost ? (
					<div role="alert" className="invite-notice">
						{t("Not sure whether that went through.")}
						<button
							type="button"
							className="secondary"
							onClick={() => void perform(lost)}
						>
							{t("Ask again")}
						</button>
					</div>
				) : null}
			</div>
		</Sheet>
	);
}
function Message({
	person,
	space,
	timeZone,
	back,
}: {
	person: Guest;
	space: string;
	timeZone: string;
	back(): void;
}) {
	const { address, link } = person.guest;
	const [copied, set] = useState<boolean>();
	const text = t(
		"I shared “{space}” with you. Sign in with the Google account {address} by {date}:",
		{ space, address, date: dateOf(person, timeZone) },
	);
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(`${text}\n${link}`);
			set(true);
		} catch {
			set(false);
		}
	};
	return (
		<>
			<p className="space-small">
				{t("We do not send email. Send it via LINE or another app.")}
			</p>
			<div className="space-allow invite-message">
				<p>{text}</p>
				<p>{link}</p>
			</div>
			<div className="invite-inside">
				<button type="button" onClick={() => void copy()}>
					<Icon name={copied ? "check" : "copy"} />
					<span aria-live="polite">
						{copied ? t("Message copied") : t("Copy this message")}
					</span>
				</button>
				{copied === false ? <p role="alert">{t("Could not copy.")}</p> : null}
				<button type="button" className="secondary invite-quiet" onClick={back}>
					{t("Back to the list")}
				</button>
			</div>
		</>
	);
}
