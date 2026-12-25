// The fixture app alone builds this entry. It never talks to an owner or Google.

import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ZH_TW } from "../../src/i18n/zh-tw.ts";
import type { GuestInvited, SharesView } from "../../src/space/share-types.ts";
import { ConfigContext } from "../lib/config.ts";
import "../lib/layout-icons.ts";
import "../lib/space-icons.ts";
import { setPresentation } from "../lib/messages.ts";
import { initTheme } from "../lib/theme.ts";
import { SpacesBook } from "../space/book.ts";
import { PageBody } from "../space/page-body.tsx";
import { time } from "../space/parts/bits.tsx";
import { ShareSheet } from "../space/sheets/share.tsx";
import { OpenSpaceContext } from "../space/space-context.ts";
import { spaceServer, uuid } from "../space/space-fixture.ts";
import { installSpaceStyle } from "../space/style.ts";

const state = Number(new URL(location.href).searchParams.get("state"));
const root = document.getElementById("guest");
if (!root) throw new Error("No fixture root");
document.documentElement.lang = "zh-TW";
document.documentElement.dataset.look = "vellum";
initTheme();
document.documentElement.dataset.steady = innerWidth >= 760 ? "wide" : "narrow";
setPresentation({ locale: "zh-TW", messages: ZH_TW });
installSpaceStyle();
const link = "https://shared.example.test/?openExternalBrowser=1";
const title = "健康";
const sample = spaceServer([{ name: title }], { time });
type Person = GuestInvited["person"];
const person = (
	id: number,
	status: Person["guest"]["state"],
	spaces: string[],
	address = `reader${id}@example.test`,
): Person => {
	const shared = spaces.includes(title);
	const active = status === "active";
	return {
		id: `guest:${uuid(id)}`,
		name: active ? (id === 1 ? "林雅婷" : `讀者 ${id}`) : address,
		...(active && shared && { sees: true as const }),
		guest: {
			address,
			link,
			spaces,
			cloths: spaces.map((space) => (space === title ? "pine" : "wine")),
			shared,
			state: status,
			invitedAt: "2026-12-25T00:00:00Z",
			lapsesAt: "2027-01-08T00:00:00Z",
		},
	};
};
const people: Person[] = [];
if (state >= 51)
	people.push(
		person(
			1,
			state <= 52 ? "waiting" : "active",
			state === 55
				? ["讀書"]
				: state === 53 || state >= 56
					? [title, "讀書"]
					: [title],
		),
	);
if (state === 54) people.push(person(2, "lapsed", [title]));
if (state === 55) people.push(person(2, "waiting", ["台南三天"]));
if (state === 57)
	for (let i = 2; i <= 20; i++)
		people.push(person(i, i === 4 ? "waiting" : "active", ["讀書"]));
const book = new SpacesBook({ owner: "fixture-owner" });
book.server.ask = async <T,>(
	path: string,
	{ method = "GET", body }: { method?: string; body?: unknown } = {},
): Promise<T> => {
	const [, id, area, who] = path.split("/").map(decodeURIComponent);
	if (id === "guests") {
		const index = people.findIndex((p) => p.id === area);
		if (index >= 0) people.splice(index, 1);
		return { ended: true } as T;
	}
	if (area === "guests") {
		const address = (body as { address: string }).address;
		const index = people.findIndex((p) => p.guest.address === address);
		if (index >= 0) people.splice(index, 1);
		const next = person(100 + people.length, "waiting", [title], address);
		people.push(next);
		return { person: next } as T;
	}
	if (area === "shares") {
		if (method === "GET")
			return {
				people: [...people],
				guests: { count: people.length, limit: 20, link },
			} satisfies SharesView as T;
		const index = people.findIndex((p) => p.id === who);
		const was = people[index];
		const shared = method === "PUT";
		if (was) {
			const { sees: _, ...rest } = was;
			const spaces = was.guest.spaces.filter((n) => n !== title);
			if (shared) spaces.push(title);
			people[index] = {
				...rest,
				...(shared && was.guest.state === "active" && { sees: true as const }),
				guest: { ...was.guest, spaces, shared },
			};
		}
		return { shared } as T;
	}
	const response = await sample.answer(`api/${path}`, new URLSearchParams());
	if (!response) throw new Error("Unknown fixture path");
	return (await response.json()) as T;
};
const space = book.space(uuid(1));
await space.load();
function Owner() {
	const [open, set] = useState(true);
	const view = space.view;
	if (!view) return null;
	return (
		<ConfigContext.Provider
			value={{ title: "App", panes: [], timeZone: "UTC" }}
		>
			<OpenSpaceContext.Provider value={space}>
				<main className="guest">
					<div className="space-room">
						<header className="space-head">
							<div className="space-name">
								<h1>{title}</h1>
							</div>
							<button type="button" onClick={() => set(true)}>
								誰看得到
							</button>
						</header>
						<div className="space-scroll">
							<PageBody space={space} def={view.def} page="today" />
						</div>
					</div>
					<ShareSheet
						open={open}
						book={book}
						space={space}
						onClose={() => set(false)}
						onLook={() => location.assign("/?state=64")}
					/>
				</main>
			</OpenSpaceContext.Provider>
		</ConfigContext.Provider>
	);
}
createRoot(root).render(<Owner />);
const until = Date.now() + 5000;
function reveal() {
	const row = document.querySelector<HTMLButtonElement>(".invite-line button");
	const field = document.querySelector<HTMLInputElement>("#space-invite");
	if (!row && !field) {
		if (Date.now() < until) requestAnimationFrame(reveal);
		return;
	}
	if (state === 50 && field) {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(field, "reader@example");
		field.dispatchEvent(new Event("input", { bubbles: true }));
		requestAnimationFrame(() => field.form?.requestSubmit());
	}
	if ([51, 52, 53, 56].includes(state)) row?.click();
	if (state === 51 || state === 56)
		requestAnimationFrame(() =>
			document
				.querySelector<HTMLButtonElement>(
					state === 51
						? ".invite-inside > button"
						: ".invite-pair button:last-child",
				)
				?.click(),
		);
}
reveal();
