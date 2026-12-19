import { equal, ok, deepStrictEqual as same } from "node:assert/strict";
import { OwnerDesk } from "../../app/desk.ts";
import { SocketRoute } from "../../app/socket.ts";
import { Sockets } from "../../app/sockets.ts";
import { HostApp } from "../../host/host-app.ts";
import { WebAppRegistry } from "../../web-app.ts";

export const room = "app:board.room1234";
export const other = "app:board.room5678";
export const drain = () => new Promise((done) => setImmediate(done));
const steps = [
	{ id: "terms", required: true, label: "Terms", open: { page: "terms" } },
];

// Record attempts and actual sends separately: the gate can suppress a direct notice.
class Observed extends Sockets {
	notices = [];
	direct;
	afterPublication;
	deliver(frame, audience, except) {
		if (frame.type === "host_message" && this.afterPublication) {
			const closePrompt = this.afterPublication;
			this.afterPublication = undefined;
			super.deliver(frame, audience, except);
			// The post has reached the queue, but the host drain has not run yet.
			return closePrompt();
		}
		if (
			frame.type !== "room_changed" ||
			!("connection" in audience) ||
			audience.audience
		)
			return super.deliver(frame, audience, except);
		const c = audience.connection;
		this.notices.push([
			c.speakerId,
			frame.room,
			c.subscriptions.has(frame.room),
		]);
		this.direct = c;
		try {
			return super.deliver(frame, audience, except);
		} finally {
			this.direct = undefined;
		}
	}
}

// A barrier is a particular request, not a delay. Verify entry before releasing it.
export async function run(scenario) {
	const registry = new WebAppRegistry("app");
	const warnings = [];
	const logger = { warn: (...args) => warnings.push(args) };
	const sockets = new Observed(logger);
	const pauses = [];
	function pause(stage, id = "a") {
		const p = { ...Promise.withResolvers(), stage, id, entered: false };
		pauses.push(p);
		const reached = () => ok(p.entered, `${stage} for ${id} was not reached`);
		const release = async (answer = true) => {
			reached();
			p.resolve(answer);
			await drain();
		};
		return Object.assign(release, { reached });
	}
	function take(stage, id) {
		const p = pauses.find(
			(p) => !p.entered && p.stage === stage && p.id === id,
		);
		if (p) p.entered = true;
		return p?.promise;
	}
	const active = new Set();
	const gates = new Set();
	const reads = [];
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async ({ principalId }, key) => {
			reads.push([principalId, key]);
			if ((await take("read", principalId)) !== false)
				return { read: true, act: true, send: [] };
		},
		buttons: async ({ speakerId }) => {
			await take("buttons", speakerId);
			return ["ok"];
		},
	});
	const desk = new OwnerDesk({
		broadcast: (frame, key) => sockets.deliver(frame, { room: key }),
		graceMs: 60_000,
		namesOf: async () => [],
		resume: () => {},
		logger,
	});
	let serial = 0;
	let stored;
	const host = new HostApp({
		registry,
		sockets,
		desk,
		logger,
		now: () => 1,
		app: { activityOf: () => ({ typing: true, stoppable: false }) },
		cards: {
			create: async (key, card) => {
				stored = {
					...card,
					room: key,
					id: "c",
					createdAt: new Date(1),
					updatedAt: new Date(1),
				};
				return stored;
			},
			get: async () => stored,
		},
		log: {
			appendOnce: async ({ room, text }) => ({
				created: true,
				message: { id: ++serial, room, text, files: [] },
			}),
		},
	});
	host.install();
	const canRead = (c, key = room) => host.access.readNow(c, key);
	sockets.setRoomReader(canRead);
	const route = new SocketRoute({
		sockets,
		registry,
		logger,
		desk,
		audienceOf: (room) => ({ room }),
		uploads: { maxBytes: 1 },
		authenticator: {
			recheck: async ({ session: id }) => {
				if ((await take("login", id)) === false)
					return { refusal: "forbidden", status: 403 };
				return {
					visitor: {
						principal: { id, displayName: id },
						tier: "owner",
						speakerId: id,
						roles: [],
					},
				};
			},
		},
		gate: {
			required: async ({ speakerId: id }) => {
				const captured = gates.has(id);
				await take("gate", id);
				return captured ? steps : [];
			},
		},
	}).route();
	const prompts = new Map();
	function ask(label = "open") {
		const stop = new AbortController();
		void desk.prompts(room).confirm(label, "Question", stop.signal, "owner");
		const frame = desk
			.openFrames()
			.find(({ frame }) => frame.prompt.title === label)?.frame;
		ok(frame, `Missing open prompt: ${label}`);
		prompts.set(frame.prompt.id, { label, stop });
		return () => stop.abort();
	}
	function describe(f, c) {
		switch (f.type) {
			case "gate":
				return `gate:${f.steps.length}`;
			case "refused":
				return `refused:${f.code}`;
			case "prompt":
				return `prompt:${f.prompt.title}`;
			case "prompt_closed":
				return `closed:${prompts.get(f.prompt)?.label}`;
			case "host_message":
				return `post:${f.message.text}`;
			case "host_card":
				return `card:${f.card.body}`;
			case "room_changed":
				return sockets.direct === c ? "direct" : f.type;
			default:
				return f.type;
		}
	}
	async function open(id = "a") {
		const c = {
			principal: { id, name: id },
			session: id,
			speakerId: id,
			tier: "owner",
			roles: [],
			gated: false,
			visible: true,
			subscriptions: new Set(),
		};
		const frames = [];
		const closes = [];
		const socket = {
			data: c,
			send(raw) {
				const f = JSON.parse(raw);
				const value = describe(f, c);
				if (
					value !== "direct" &&
					!["ready", "gate", "refused"].includes(f.type)
				) {
					const key = f.room ?? room;
					ok(
						active.has(socket) &&
							!c.gated &&
							c.subscriptions.has(key) &&
							canRead(c, key),
						`Room frame without a live subscription and grant: ${value}`,
					);
				}
				frames.push(value);
				return "sent";
			},
			close: (code, reason) => closes.push([code, reason]),
		};
		route.open(socket);
		active.add(socket);
		await drain();
		same(frames.splice(0), ["ready"]);
		return {
			c,
			frames,
			closes,
			member: () => c.subscriptions.has(room),
			ready: () => canRead(c),
			gate: (on) => (on ? gates.add(id) : gates.delete(id)),
			send: (type, key = room) =>
				route.message(
					socket,
					JSON.stringify(
						type === "visibility"
							? { type, visible: true }
							: { type, room: key },
					),
				),
			close: () => {
				route.close(socket, 1000, "");
				active.delete(socket);
			},
		};
	}
	// Observe the real read promises without replacing them or awaiting them here.
	function observeWaiters() {
		const events = [];
		const read = host.access.read.bind(host.access);
		let index = 0;
		host.access.read = (viewer, key) => {
			const id = ++index;
			events.push(`start:${id}`);
			const pending = read(viewer, key);
			void pending.then(() => events.push(`settled:${id}`));
			return pending;
		};
		return events;
	}
	async function refresh() {
		const answer = pause("read");
		registry.rooms.accessChanged("a");
		for (const { data } of active)
			if (data.speakerId === "a") equal(canRead(data), false, "Veto now");
		await drain();
		answer.reached();
		return answer;
	}
	try {
		const a = await open();
		await scenario({
			a,
			open,
			pause,
			ask,
			refresh,
			reads,
			observeWaiters,
			notices: sockets.notices,
			post: async (text = "new", key = room, afterPublication) => {
				sockets.afterPublication = afterPublication;
				await registry.rooms.post(key, {
					author: { kind: "member", name: "Ada" },
					text,
				});
				await drain();
				equal(sockets.afterPublication, undefined);
			},
			render: async () => {
				const release = pause("buttons");
				await registry.rooms.card(room, {
					title: "Title",
					body: "old",
					buttons: [{ id: "ok", label: "OK" }],
				});
				await drain();
				release.reached();
				return release;
			},
		});
		same(warnings, []);
	} finally {
		for (const socket of active) route.close(socket, 1000, "");
		for (const p of pauses) p.resolve(false);
		for (const { stop } of prompts.values()) stop.abort();
		desk.stop();
		host.stop();
		await drain();
		equal(sockets.size, 0);
	}
}
