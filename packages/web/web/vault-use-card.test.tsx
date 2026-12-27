import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { frameListeners } from "./lib/frame-taps.ts";
import { pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	desk,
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
			if (query.has("use")) return { use: current };
			return { uses: "gone" in current ? [] : [current], next: null };
		},
	});
	return {
		sent,
		principals,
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
	await f.shown(".vault-use", "contained sensitive data");
	await press("Decline");
	expect(ctl.sent[0]).toMatchObject({
		body: { decision: "decline", digest: "printed" },
	});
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
	await press("Stop");
	expect(ctl.sent).toEqual([
		{ url: `api/pocket/uses/${uuid(10)}/stop`, body: null },
	]);
	await f.shown(".vault-use", "permission has ended");
	expect(f.find(".vault-use button")).toBeNull();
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
