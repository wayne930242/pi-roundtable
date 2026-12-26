// The fixture app alone builds this entry. It never talks to an owner or Google.

import { useState } from "react";
import { createRoot } from "react-dom/client";
import type {
	RoomMessage,
	RoomView,
	SpaceCard,
	SpaceDraft,
} from "../../src/api-types.ts";
import { ZH_TW } from "../../src/i18n/zh-tw.ts";
import type { GuestInvited, SharesView } from "../../src/space/share-types.ts";
import { App } from "../app.tsx";
import { api } from "../lib/api.ts";
import { store } from "../lib/app-store.ts";
import { ConfigContext } from "../lib/config.ts";
import { loadKit } from "../lib/kit.ts";
import { installSteadyStyle } from "../lib/steady-style.ts";
import { teamApi } from "../lib/team-api.ts";

import { builderServer } from "../space/builder/builder-fixture.ts";
import { FixtureStage, prepareApp } from "../space/dispatch-fixture.tsx";
import { SpaceShelf } from "../space/shelf.tsx";
import { SpaceView } from "../space/space-view.tsx";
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
if (state >= 51 && state <= 57)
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
if (state < 73) createRoot(root).render(<Owner />);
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
if (state < 73) reveal();
else await dispatch(root, state);

// 73–79 follow the seven dispatch pictures. 80 and 81 show a failed job and a failed draft.
async function dispatch(root: HTMLElement, state: number) {
	const wide = innerWidth >= 760;
	installSteadyStyle();
	await loadKit();
	const from = { agent: "scout", name: "偵察" };
	const room = "app:agent.guide";
	const helper = {
		name: "space-builder",
		displayName: "空間小幫手",
		about: "Makes a new Space or changes an existing one for its owner.",
	};
	const rooms: RoomView[] = [
		["guide", "Robin"],
		["scout", "偵察"],
		["reader", "學術研究員"],
	].map(([name = "", displayName = ""]) => ({
		key: `app:agent.${name}`,
		kind: "agent",
		name,
		displayName,
		home: false,
		readOnly: false,
		mode: { yolo: false, longRunning: false },
		typing: false,
		stoppable: false,
	}));
	store.dispatch({ type: "rooms_loaded", rooms });
	api.session = async () => ({
		principal: { id: "owner", name: "Owner" },
		surface: "app",
		auth: "none",
		helpers: true,
	});
	api.models = async () => ({ models: [] });
	teamApi.allPresets = async () => ({
		max: 20,
		builtIn: [helper],
		presets: ["展覽情報員", "比價員", "讀書摘要員"].map((displayName, i) => ({
			name: ["art", "price", "books"][i] ?? "",
			agent: i === 2 ? "reader" : "scout",
			displayName,
			prompt: "",
			skills: ["records"],
			recruits: [],
		})),
	});

	const chat = [73, 74, 80].includes(state);
	function conversation() {
		const messages: RoomMessage[] = [];
		function line(
			text: string,
			kind: RoomMessage["kind"] = "agent",
			job?: NonNullable<RoomMessage["intercom"]>["kind"],
		) {
			const message: RoomMessage = {
				id: messages.length + 1,
				room,
				kind,
				text,
				agent: "guide",
				author: kind === "agent" ? "Robin" : "我",
				files: [],
				at: new Date().toISOString(),
				...(job && {
					intercom: {
						kind: job,
						peer: { name: "space-builder#8", displayName: helper.displayName },
					},
				}),
			};
			messages.push(message);
		}
		line("今天有什麼要我決定的？", "owner");
		line("沒有。讀書會大綱下午會好。");
		line("幫我做個空間記每個月的水電瓦斯，看得出哪個月特別高。", "owner");
		line("好，我請空間小幫手做。做好了跟你說。");
		line(
			"做一個記水電瓦斯帳單的空間\n每種帳單記一筆，每個月的合計排成一張圖。",
			"agent",
			"sent",
		);
		if (state !== 73) line("", "agent", state === 80 ? "failed" : "answered");
		if (state === 74)
			line(
				`「水電瓦斯」做好了，已經可以用，現在只有你看得到。\n每種帳單記一筆，每個月的合計排成一張圖，哪個月特別高，一眼就看出來。\n\n[打開「水電瓦斯」](${location.origin}/#/space/${uuid(1)})`,
			);
		return messages;
	}

	const b = builderServer([
		{ name: chat ? "水電瓦斯" : "健康紀錄" },
		{ name: "想看的展", more: { cloth: "wine" } },
		{ name: "台南三天", more: { cloth: "bark", people: ["林雅婷"] } },
	]);
	const book = new SpacesBook({ owner: "fixture" });
	const draft = uuid(10);
	const at = state === 78 ? `new:${draft}` : uuid(state === 77 ? 3 : 2);
	const trip = state === 77;
	const button = state === 78;
	function drawing() {
		const space = button ? "週末走走" : trip ? "台南三天" : "想看的展";
		const page = button ? "想去的" : trip ? "行程" : "快結束的";
		const parts = button
			? ["海邊那條步道", "山上喝茶", "老街和碼頭"]
			: trip
				? [
						"10:31　高鐵，台北到台南",
						"13:00　旅店放行李",
						"15:00　美術館",
						"19:30　鱔魚麵",
					]
				: [
						"陶的日常　　　12/30",
						"港口老照片　　1/3",
						"紙做的房子　　1/10",
						"一百張椅子　　1/24",
					];
		const labels = parts
			.map(
				(part, i) =>
					`<text x="26" y="109" font-size="12" dy="${22 * i}">${trip ? "" : "□　"}${part}</text>`,
			)
			.join("");
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="350" height="220" viewBox="0 0 350 220"><rect width="350" height="220" fill="#e5d9bb"/><rect x="18" y="18" width="198" height="184" rx="14" fill="#faf2dc" stroke="#28231a" stroke-width="1.5"/><g fill="#28231a" font-family="sans-serif"><text x="28" y="45" font-size="17" font-weight="bold">${space}</text><text x="28" y="74" font-size="14">${page}</text>${labels}${button ? '<rect x="28" y="170" width="170" height="24" rx="8" fill="#754b00"/><text x="82" y="187" fill="white" font-size="12">這週末去哪</text>' : ""}<g font-size="13" font-weight="bold" fill="#674000"><text x="230" y="96">${button ? "去過就打勾" : trip ? "晚一小時" : "最快結束的"}</text><text x="230" y="171">${button ? "按了請 Robin 挑" : trip ? "換了一家" : "看過就打勾"}</text></g></g></svg>`;
		return { space, page, parts, svg, width: 350, height: 220 };
	}

	async function spaces() {
		const drafts: SpaceDraft[] =
			state === 76
				? [
						{ id: uuid(8), from, state: "building", topic: "記跑鞋跑了幾公里" },
						{
							id: uuid(9),
							from,
							state: "say",
							topic: "記每天喝多少水",
							question: "喝一杯記一次，還是睡前記？",
						},
					]
				: button
					? [
							{
								id: draft,
								from,
								state: "open",
								topic: "週末走走",
								title: "週末走走",
							},
						]
					: [];
		book.server.ask = async <T,>(path: string): Promise<T> => {
			const url = new URL(`/api/${path}`, location.href);
			const response = await b.server.answer(
				url.pathname.slice(1),
				url.searchParams,
			);
			if (!response?.ok) throw new Error("Unknown fixture read");
			if (path !== "spaces") return (await response.json()) as T;
			const { spaces } = (await response.json()) as { spaces: SpaceCard[] };
			for (const [i, card] of spaces.entries()) {
				if (i === 0) {
					if (card.cover)
						card.cover.lead = {
							name: "昨晚睡了",
							text: "6 小時 48 分",
							when: "昨天",
						};
					continue;
				}
				card.cover = {
					lead: null,
					bars: [],
					list: {
						ticks:
							i === 1
								? [false, false, false, false]
								: [true, true, false, true],
						left: i === 1 ? 5 : 2,
					},
				};
				if (i === 1) card.from = from;
				if (i === 2 && !button) card.waiting = true;
			}
			return {
				spaces: !wide && state === 76 ? spaces.slice(1) : spaces,
				archived: 0,
				drafts,
			} as T;
		};
		await book.load();
		await book.talks.of(null).load();
		if (state === 76) return <SpaceShelf />;
		b.ask(
			button
				? "做一個週末走走的空間，記想去的地方，再放一顆問去哪的按鈕。"
				: trip
					? "高鐵改點了，第一天的行程全部往後挪，晚餐也換一家。"
					: "加一頁「快結束的」，先結束的排前面，看過的可以打勾。",
			at,
		);
		Object.assign(b.rows(at)[0] ?? {}, { from });
		b.draw(
			{
				drawing: drawing(),
				will: button
					? "你會有一個「週末走走」，想去的都列好，不知道去哪就按一下。"
					: trip
						? "第一天全部往後一小時，晚餐換成鱔魚麵。"
						: "會多一頁「快結束的」，先結束的排前面，看過的當場就能打勾。",
				...(trip
					? { waiting: "readers", seenBy: { people: ["林雅婷"], entry: true } }
					: button
						? {
								waiting: "button",
								also: {
									added: [],
									pages: [],
									kinds: [],
									here: [
										"按「這週末去哪」會請 Robin：看這個週末的天氣，從想去的地方挑一個給我。",
									],
								},
							}
						: { steps: ["join", "try", "swap"] }),
			},
			at,
		);
		if (state === 75) b.step("try", at);
		book.talks.show(at);
		return <SpaceView id={at} />;
	}
	if (chat || state === 79 || state === 81) {
		const failed: SpaceDraft = {
			id: draft,
			from,
			state: "failed",
			topic: "記每天喝多少水",
		};
		if (state === 81) {
			const key = `new:${draft}`;
			b.ask(failed.topic, key);
			Object.assign(b.rows(key)[0] ?? {}, { from });
			b.fail("no_idea", {}, key);
		}
		prepareApp({
			rooms,
			messages: conversation(),
			server: b.server,
			page: chat ? "" : state === 79 ? "presets" : "space",
			drafts: state === 81 ? [failed] : [],
			titles: ["讀書會投影片大綱", "本週收據整理", "每日傍晚檢查"],
		});
		createRoot(root).render(<App />);
		return;
	}
	const content = await spaces();
	createRoot(root).render(
		<FixtureStage
			book={book}
			current={3}
			labels={["Robin", "任務", "筆記", "空間", "更多"]}
		>
			{content}
		</FixtureStage>,
	);
}
