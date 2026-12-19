// Standalone: intentionally red on the old implementation. Not a bun test file.
import { equal, fail, deepStrictEqual as same } from "node:assert/strict";
import { OwnerDesk } from "../../app/desk.ts";
import { viewerOfSocket } from "../../app/socket-options.ts";
import { Sockets } from "../../app/sockets.ts";
import { HostAccess } from "../../host/access.ts";
import { installFrames } from "../../host/frames.ts";
import { HostRoomsService, ListedKinds } from "../../host/rooms-service.ts";
import { WebAppRegistry } from "../../web-app.ts";

const room = "app:board.room1234";
const pair = ["host_card", "host_message"];
const prompts = ["prompt", "prompt_closed"];
const drain = () => new Promise((resolve) => setImmediate(resolve));
const baseline = process.argv[2] === "--baseline";
same(process.argv.slice(2), baseline ? ["--baseline"] : []);
const failures = [];
let checks = 0;

// Only persistence, the room kind and transport are local fixtures. The delivery
// chain, hold/release, membership handlers, desk and memo are the real ones.
async function run(order, scenario) {
	const registry = new WebAppRegistry("app");
	const logger = { warn: (...args) => fail(JSON.stringify(args)) };
	const sockets = new Sockets(logger);
	const gates = { a: [], b: [] };
	const buttons = Promise.withResolvers();
	let block = false;
	let rendering = false;
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async ({ principalId }) => {
			const gate = gates[principalId].find((read) => !read.entered);
			if (gate) {
				gate.entered = true;
				if (!(await gate.promise)) return;
			}
			return { read: true, act: true, send: [] };
		},
		buttons: async () => {
			rendering = true;
			await buttons.promise;
			return ["ok"];
		},
	});
	const access = new HostAccess({ registry, sockets, logger, now: () => 1 });
	registry.setAccess(access);
	sockets.setRoomReader((c, key) => access.readNow(c, key));
	const frames = { a: [], b: [] };
	const clients = {};
	const stored = () => ({
		id: "card",
		room,
		title: "Card",
		body: "",
		...(block ? { buttons: [{ id: "ok", label: "OK" }] } : {}),
		createdAt: new Date(1),
		updatedAt: new Date(1),
	});
	const rooms = new HostRoomsService({
		registry,
		sockets,
		access,
		logger,
		listed: new ListedKinds(),
		cards: { create: async () => stored(), get: async () => stored() },
		log: {
			appendOnce: async () => ({
				created: true,
				message: { id: 1, room, text: "next", files: [] },
			}),
		},
	});
	registry.provide({ rooms });
	const desk = new OwnerDesk({
		broadcast: (frame, key) => sockets.deliver(frame, { room: key }),
		graceMs: 60_000,
		namesOf: async () => [],
		resume: () => {},
		logger,
	});
	const stop = new AbortController();
	installFrames({
		registry,
		sockets,
		access,
		desk,
		app: { activityOf: () => ({ typing: false }) },
	});
	function membership(type, id = "b") {
		const connection = clients[id];
		return registry.frameHandler(type)({
			frame: { type, room },
			connection,
			viewer: viewerOfSocket(connection),
			refuse: (code) => fail(`${type}: ${code}`),
		});
	}
	const ready = (id) => access.readNow(clients[id], room);
	function invalidate(id) {
		const ids = id === "b" ? "b" : order;
		const result = {};
		for (const who of ids) {
			const gate = Promise.withResolvers();
			gates[who].push(gate);
			result[who] = async (answer) => {
				equal(gate.entered, true);
				gate.resolve(answer);
				await drain();
			};
		}
		if (id === "room") registry.rooms.changed(room);
		else registry.rooms.accessChanged(id);
		for (const who of ids) equal(ready(who), false, "撤權必須同步生效");
		return result;
	}
	try {
		for (const id of order) {
			const c = {
				principal: { id, name: id },
				tier: "owner",
				roles: [],
				started: true,
				speakerId: id,
				gated: false,
				visible: true,
				focus: room,
				subscriptions: new Set(),
			};
			clients[id] = c;
			sockets.add(c, {
				data: c,
				send(data) {
					frames[id].push(JSON.parse(data).type);
					return "sent";
				},
				close() {},
			});
			await membership("subscribe", id);
			equal(ready(id), true);
		}
		await scenario({
			frames,
			ready,
			membership,
			invalidate,
			subscribed: (id) => clients[id].subscriptions.has(room),
			disconnect: () => sockets.remove(clients.b),
			ask: () => {
				void desk
					.prompts(room)
					.confirm("OK?", "Question", stop.signal, "owner");
			},
			abort: () => stop.abort(),
			card: async (wait = false) => {
				block = wait;
				await registry.rooms.card(room, stored());
				if (wait) {
					await drain();
					equal(rendering, true);
				}
			},
			finish: async () => {
				buttons.resolve();
				await drain();
			},
			post: () =>
				registry.rooms.post(room, {
					text: "next",
					author: { name: "a", kind: "member" },
				}),
		});
		checks++;
	} finally {
		for (const gate of Object.values(gates).flat()) gate.resolve(false);
		buttons.resolve();
		stop.abort();
		desk.stop();
		for (const c of Object.values(clients)) sockets.remove(c);
		access.stop();
		await drain();
	}
}

// Collect all intended assertion failures, but never swallow a different trace.
function expectFrames(label, actual, expected, old) {
	if (baseline) same(actual, old, label);
	try {
		same(actual, expected, label);
	} catch (error) {
		console.log(
			`${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`,
		);
		failures.push(error);
	}
}

for (const order of ["ba", "ab"]) {
	for (const allow of [true, false]) {
		for (const mode of ["settled", "pending", "both-a", "both-b"]) {
			await run(order, async (f) => {
				const release = f.invalidate(mode.startsWith("both") ? undefined : "b");
				await drain();
				if (mode === "settled") await release.b(allow);
				await f.card();
				await f.post();
				await drain();
				const first = mode === "both-b" ? "b" : "a";
				const slow = first === "b" ? "a" : "b";
				const permitted = first === "a" || allow;
				if (mode.startsWith("both")) {
					same(f.frames, { a: [], b: [] });
					await release[first](permitted);
				}
				equal(f.ready(first), permitted);
				const before = [...f.frames[first]];
				if (mode !== "settled") {
					equal(f.ready(slow), false);
					same(f.frames[slow], []);
					await release[slow](slow === "a" || allow);
				}
				equal(f.ready("a"), true);
				equal(f.ready("b"), allow);
				equal(f.subscribed("b"), allow);
				same(f.frames, { a: pair, b: allow ? pair : [] });
				if (!permitted) same(before, []);
				else if (mode === "settled") same(before, pair);
				else
					expectFrames(
						`${mode} ${order} ${allow}: ${first === "a" ? "甲不必等乙" : "乙不必等甲"}`,
						before,
						pair,
						order[0] === first ? ["host_card"] : [],
					);
			});
		}
	}
}

for (const allow of [true, false]) {
	for (const latestFirst of [true, false]) {
		await run("b", async (f) => {
			await f.card(true);
			const old = f.invalidate("room");
			await drain();
			f.ask();
			const current = f.invalidate("b");
			f.abort();
			await f.finish();
			if (!latestFirst) await old.b(!allow);
			same(f.frames.b, []);
			equal(f.ready("b"), false);
			await current.b(allow);
			if (latestFirst) await old.b(!allow);
			equal(f.ready("b"), allow);
			equal(f.subscribed("b"), allow);
			// No relative order between desk and host.
			same(
				f.frames.b.filter((x) => prompts.includes(x)),
				allow ? prompts : [],
			);
			same(
				f.frames.b.filter((x) => !prompts.includes(x)),
				allow ? ["host_card", "room_changed"] : [],
			);
		});
	}
}

for (const leave of ["unsubscribe", "disconnect"]) {
	await run("b", async (f) => {
		const hold = f.invalidate("b");
		f.ask();
		f.abort();
		await f.card();
		await drain();
		if (leave === "unsubscribe") await f.membership("unsubscribe");
		else f.disconnect();
		await hold.b(true);
		same(f.frames.b, []);
	});
}
for (const leave of ["unsubscribe", "disconnect", "later", "rejoin"]) {
	await run("b", async (f) => {
		await f.card(true);
		if (leave === "disconnect") f.disconnect();
		else await f.membership("unsubscribe");
		if (leave === "rejoin") await f.membership("subscribe");
		await f.finish();
		if (leave === "later") await f.membership("subscribe");
		if (leave === "rejoin")
			expectFrames(
				"重新訂閱不能收到舊訂閱的卡片",
				f.frames.b,
				[],
				["host_card"],
			);
		else same(f.frames.b, []);
	});
}
console.log(`${checks} cases, ${failures.length} counterexamples`);
equal(checks, 26);
if (baseline) equal(failures.length, 11);
else if (failures.length)
	throw new AggregateError(failures, "房間收訊規則未通過");
