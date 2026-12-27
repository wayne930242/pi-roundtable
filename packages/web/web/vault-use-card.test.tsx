import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { RoomMessage } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	desk,
	guide,
	type SteadyFixture,
	steadyFixture,
	task,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());
const path = "/orders?name=<img>";
const purpose = "<b>Not a button</b>";
const waiting = (method = "GET", ms = 300000) => ({
	id: uuid(10),
	note: uuid(1),
	noteTitle: "Printing",
	host: "api.print.example",
	method,
	work: { kind: "task", id: task.id, title: task.title },
	agent: "scribe",
	createdAt: new Date().toISOString(),
	expiresAt: new Date(Date.now() + ms).toISOString(),
	state: "waiting",
	why: null,
	httpStatus: null,
	ask: {
		path,
		purpose,
		body: method === "POST" ? "<img src=x>" : null,
		contentType: "text/plain",
		digest: "printed",
	},
});
const boot = async (use: object, route = "/app/", response = 200) => {
	const server = pocketServer();
	const sent: unknown[] = [];
	const principals: (string | null)[] = [];
	let current = use;
	const reads = new Map<string, object>();
	await f.boot({
		path: route,
		width: 390,
		settings: {
			...config,
			...(config.app && {
				app: { ...config.app, pocket: true, vault: { ready: true } },
			}),
		},
		answer: async (url, query, init) => {
			if (!url.startsWith("api/pocket/uses"))
				return server.answer(url, query, init);
			principals.push(new Headers(init?.headers).get("x-task-principal"));
			if (init?.method === "POST") {
				sent.push({
					url,
					body: init.body ? JSON.parse(String(init.body)) : null,
				});
				current = {
					...waiting(),
					state: response === 409 ? "declined" : "sending",
					ask: undefined,
				};
				return Response.json({ use: current }, { status: response });
			}
			if (query.has("use"))
				return { use: reads.get(query.get("use") ?? "") ?? current };
			return { uses: "gone" in current ? [] : [current], next: null };
		},
	});
	return {
		sent,
		principals,
		reads,
		refresh: async (next: object) => {
			current = next;
			await f.page.act(() => {
				const frame = { type: "pocket" as const, ids: [], uses: true as const };
				for (const listener of frameListeners) listener(frame);
			});
		},
	};
};
const press = async (text: string) =>
	f.page.click(await f.shown(".vault-use button", text));
test("only the main conversation shows the operation; task and list lead to that card and the coordinator counts it", async () => {
	await boot(waiting(), `/app/room/${encodeURIComponent(desk.key)}`);
	await f.shown(".message", "Answer from desk");
	await f.shown('[data-root="conversation"] .steady-pip', "1");
	expect(f.find(".vault-use")).toBeNull();
	await f.go("tasks");
	const line = await f.shown(".vault-wait", "Waiting for your approval");
	expect(line.textContent).not.toContain("Printing");
	await f.go("tasks", `task:${task.id}`);
	const jump = await f.shown(".vault-wait");
	expect(document.body.textContent).not.toContain(purpose);
	await f.page.click(jump);
	await f.shown(".vault-use", path);
	expect(f.find(".vault-use")?.textContent).toContain(purpose);
	expect(f.find(".vault-use img[src=x],.vault-use b")).toBeNull();
});
test("only the requesting task shows that its work needs consent, until the use leaves waiting", async () => {
	const ctl = await boot(waiting(), "/app/tasks");
	await f.shown(".column-row", "Waiting for your consent");
	await f.go("tasks", `task:${task.id}`);
	await f.shown(".task-page .page-lead", "Waiting for your consent");
	await ctl.refresh({
		...waiting(),
		work: { kind: "task", id: "another", title: "Other" },
	});
	expect(f.find(".task-page .page-lead")?.textContent).not.toContain(
		"Waiting for your consent",
	);
	await f.go("tasks");
	await f.shown(".column-row", task.title);
	expect(f.find(".column-row")?.textContent).not.toContain(
		"Waiting for your consent",
	);
});
test("one press spends the displayed digest once, including a repeated press, then a socket refresh gets the ending", async () => {
	const ctl = await boot(waiting());
	const allow = await f.shown(".vault-use button", "Allow for this work");
	await f.page.act(() => {
		allow.click();
		allow.click();
	});
	await f.shown(".vault-use", "Sending");
	expect(ctl.sent).toEqual([
		{
			url: `api/pocket/uses/${uuid(10)}`,
			body: { decision: "work", digest: "printed" },
		},
	]);
	await ctl.refresh({
		...waiting(),
		state: "answered",
		ask: undefined,
		gone: true,
	});
	await f.shown(".vault-use", "Answer received");
	expect(new Set(ctl.principals)).toEqual(new Set(["owner"]));
	expect(f.find(".vault-use")?.textContent).not.toContain(path);
	expect(JSON.stringify({ ...localStorage })).not.toContain(path);
});
test("writes show the plain body on demand and never offer work; a stale press shows the other device's result", async () => {
	const ctl = await boot(waiting("POST"), "/app/", 409);
	const card = await f.shown(".vault-use", "Changes data");
	expect(card.textContent).not.toContain("Allow for this work");
	expect(card.textContent).not.toContain("<img src=x>");
	await press("View body");
	expect(card.textContent).toContain("<img src=x>");
	expect(card.querySelector("img[src=x]")).toBeNull();
	await press("Allow once");
	await f.shown(".vault-use", "You declined");
	expect(ctl.sent[0]).toMatchObject({ body: { decision: "once" } });
});
test("a previous withheld result changes the warning, not the decision", async () => {
	const ctl = await boot({ ...waiting("HEAD"), previousWithheld: true });
	const card = await f.shown(".vault-use", "contained sensitive data");
	expect(card.textContent).toContain("further reads without asking again");
	await press("Decline");
	expect(ctl.sent[0]).toMatchObject({
		body: { decision: "decline", digest: "printed" },
	});
});
test("the rendered operation spells out hidden text without changing the decision digest", async () => {
	const op = waiting("POST");
	const ctl = await boot({
		...op,
		agent: "scribe\u202E  \u3000x",
		work: { ...op.work, title: "task\u2028t" },
		noteTitle: "note\u2800n",
		ask: {
			...op.ask,
			path: "/orders?m=\u202E&21=di&id=99",
			body: "memo=\u202E&001=tnuoma&amount=9000\n\t\u05D0\u00a0\uFE0F\u200B\r",
			contentType: "application/\u2066json",
			purpose: "purpose\n\u2029\t\u0001",
		},
	});
	const card = await f.shown(".vault-use", "Changes data");
	await press("View body");
	for (const shown of [
		"/orders?m=\\u202E&21=di&id=99",
		"memo=\\u202E&001=tnuoma&amount=9000\n\t\u05D0\\u00A0\\uFE0F\\u200B\\u000D",
		"application/\\u2066json",
		"purpose\\u000A\\u2029\\u0009\\u0001",
		"task\\u2028t",
		"note\\u2800n",
		"scribe\\u202E x wants to change data",
	])
		expect(card.textContent).toContain(shown);
	await press("Allow once");
	expect(ctl.sent[0]).toMatchObject({
		body: { decision: "once", digest: "printed" },
	});
});
test("live read paths show otherwise invisible characters", async () => {
	const op = live();
	op.consent.requests = [
		{
			id: uuid(10),
			method: "GET",
			path: "/read\u200B\u2800",
			state: "answered",
		},
	];
	await boot(op);
	const card = await f.shown(".vault-use li", "/read");
	expect(card.textContent).toContain("/read\\u200B\\u2800");
});
for (const why of [
	"stopped",
	"login",
	"changed",
	"reassigned",
	"revoked",
	"archived",
	"restart",
	"ended",
	"sensitive",
	"too-large",
	"not-text",
])
	test(`a withheld answer after ${why} never claims that the request was not sent`, async () => {
		const ctl = await boot(why === "stopped" ? live() : waiting());
		await f.shown(".vault-use", path);
		await ctl.refresh({
			...waiting(),
			state: "withheld",
			why,
			ask: undefined,
			gone: true,
		});
		const card = await f.shown(".vault-result");
		expect(card.textContent).not.toContain("Nothing was sent");
		if (why === "stopped") {
			expect(card.textContent).toContain("Answer withheld");
			expect(card.textContent).toContain("You pressed Stop");
		}
		if (why === "login") expect(card.textContent).toContain("You signed out");
	});
test("expiry removes the decision, task link and count without a socket frame", async () => {
	const ctl = await boot(waiting("GET", 750));
	await f.shown(".vault-use button", "Just once");
	await f.shown(".vault-use", "5 minutes");
	expect(f.find(".vault-use button")).toBeNull();
	expect(f.find('[data-root="conversation"] .steady-pip')).toBeNull();
	expect(ctl.sent).toHaveLength(0);
});
const live = () => ({
	...waiting(),
	state: "answered",
	ask: undefined,
	consent: {
		requests: [
			{ id: uuid(10), method: "GET", path, state: "answered" },
			{ id: uuid(11), method: "HEAD", state: "sending" },
		],
	},
});
test("a work consent lists live reads without inventing missing paths, stops once, and leaves the list", async () => {
	const ctl = await boot(live());
	await f.shown(".vault-use", path);
	expect(f.page.container.querySelectorAll(".vault-use li")).toHaveLength(2);
	expect(f.find('[data-root="conversation"] .steady-pip')).toBeNull();
	const second = { ...waiting(), id: uuid(11), ask: undefined, why: null };
	ctl.reads.set(uuid(11), { ...second, state: "sending" });
	await press("Stop");
	expect(ctl.sent).toEqual([
		{ url: `api/pocket/uses/${uuid(10)}/stop`, body: null },
	]);
	await f.shown(".vault-use", "permission has ended");
	expect(f.find(".vault-use button")).toBeNull();
	expect(f.find(".vault-use li:last-child")?.textContent).toContain("Sending");
	ctl.reads.set(uuid(11), { ...second, state: "withheld", why: "stopped" });
	await ctl.refresh({ ...live(), consent: undefined, gone: true });
	const over = await f.shown(".vault-use", "You pressed Stop");
	expect(over.textContent).not.toContain("Sending");
	expect(f.find(".vault-use li")?.textContent).toContain("Received");
	expect(f.find(".vault-use li:last-child")?.textContent).toContain(
		"Answer withheld",
	);
});
for (const [state, title] of [
	["sending", "Sending"],
	["answered", "Answer received"],
	["withheld", "Sensitive result"],
	["failed", "Not sent"],
	["unknown", "Delivery uncertain"],
	["declined", "You declined"],
	["expired", "5 minutes"],
	["dropped", "Cancelled"],
])
	test(`result: ${state}`, async () => {
		const ctl = await boot(waiting());
		await f.shown(".vault-use", path);
		await ctl.refresh({
			...waiting(),
			state,
			why: state === "dropped" ? "reassigned" : "sensitive",
			ask: undefined,
			gone: state !== "sending",
		});
		const card = await f.shown(".vault-use", title);
		expect(card.textContent).not.toContain(path);
		if (state === "dropped") expect(card.textContent).toContain("reassigned");
	});
/** The conversation from above: its messages from `first` on by id, and the uses. */
const order = (first: number) =>
	[...f.page.container.querySelectorAll<HTMLElement>("[data-mid], .vault-use")]
		.filter((e) => !e.parentElement?.closest("[data-mid]"))
		.map((e) => (e.dataset.mid ? Number(e.dataset.mid) : "use"))
		.filter((row) => row === "use" || row >= first);
const say = (id: number, kind: RoomMessage["kind"], at: number) =>
	f.page.act(() =>
		store.dispatch({
			type: "message",
			room: guide.key,
			message: {
				id,
				room: guide.key,
				kind,
				author: kind === "owner" ? "Owner" : guide.displayName,
				text: `Line ${id}`,
				at: new Date(at).toISOString(),
				files: [],
			},
		}),
	);
for (const [one, id] of [
	["a single use", 90],
	["an ended consent", 95],
] as const)
	test(`${one} waits below everything, and once over stands above its answer and what is said later`, async () => {
		const asked = Date.now();
		const ctl = await boot(one === "a single use" ? waiting() : live());
		await f.shown(".vault-use", path);
		await say(id, "agent", asked + 1000);
		expect(order(id)).toEqual([id, "use"]);
		await ctl.refresh({
			...waiting(),
			createdAt: new Date(asked).toISOString(),
			state: one === "a single use" ? "declined" : "answered",
			ask: undefined,
			gone: true,
		});
		await f.shown(".messages .vault-use");
		expect(order(id)).toEqual(["use", id]);
		await say(id + 1, "owner", asked + 2000);
		expect(order(id)).toEqual(["use", id, id + 1]);
	});
