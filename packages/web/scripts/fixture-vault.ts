// FIXTURE_GUESTS=1, ?state=101..121 in frame order; 122 exercises text direction in a write.
import type { PocketNote, RoomMessage, RoomView } from "../src/api-types.ts";
import { VAULT_SAMPLE as words } from "../src/i18n/zh-tw-vault.ts";
import type { VaultUse, VaultUseState, VaultView } from "../src/vault/types.ts";
import { pocketServer, uuid } from "../web/pocket-fixture.ts";

export const content = "made-up-example-text-not-a-real-key-0001";
const host = "api.print.example";
const now = Date.now();
const date = (ms = 0) => new Date(now + ms).toISOString();
const states: VaultUseState[] = [
	"sending",
	"answered",
	"withheld",
	"failed",
	"unknown",
	"declined",
	"expired",
	"dropped",
];
const method = "GET";
const first = "/v1/orders?status=open";
const report =
	"/v1/reports/shipments?from=2026-12-01&to=2026-12-27&status=delivered,returned&warehouse=taipei-2&fields=order_id,paper,quantity,delivered_at&sort=-delivered_at&page=1&per_page=100";
const body = `{ "item": "weekly-a4",\n  "copies": 300,\n  "deliver_on": "2027-01-01",\n  "send_to": "${words.room}" }`;
const room = "app:agent.guide";
export const rooms: RoomView[] = (
	[
		["guide", "Robin"],
		["blog", words.blog],
		["reader", words.reader],
	] as const
).map(([name, displayName]) => ({
	key: `app:agent.${name}`,
	kind: "agent",
	name,
	displayName,
	home: name === "guide",
	...(name === "guide" && {
		coordinator: true as const,
		fixedEntry: true as const,
	}),
	readOnly: false,
	mode: { yolo: false, longRunning: false },
	typing: false,
	stoppable: false,
}));
const note = (
	id: number,
	title: string,
	color: PocketNote["color"],
	state: VaultView["state"],
	website: string | null = host,
	length = content.length,
): Partial<PocketNote> => ({
	id: uuid(id),
	kind: "vault",
	title,
	color,
	vault: {
		host: website,
		place: "bearer",
		header: null,
		state,
		write: true,
		lines: 1,
		length,
		contentVersion: 1,
		sealedAt: date(),
		checks: ["sendable", "single-line", "no-edge-space"],
	},
});
const print = note(10, words.title, "sky", "ready");
const mail = note(11, words.mail, "vellum", "ready", "api.mail.example", 64);
const books = note(12, words.books, "stone", "ready", null, 16);
const plain = words.plain.map(
	([title, body], i): Partial<PocketNote> => ({
		id: uuid(20 + i),
		title,
		body,
		pinned: i === 0,
		color: (["rose", "sage", "vellum", "stone"] as const)[i] ?? "vellum",
	}),
);
const [a, b, c, d] = plain;
const broken = [
	note(13, words.mail, "vellum", "locked", "api.mail.example", 64),
	b,
	note(14, words.old, "rose", "revoked"),
	a,
	note(15, words.oldMail, "stone", "erasing", "api.mail.example", 64),
	print,
	c,
];
const task = (id: string, title: string, agent: string) => ({
	id,
	title,
	assignee: agent,
	status: "open",
	description: "",
	handoff: "",
	progress: "",
	version: 1,
	assignmentVersion: 1,
	createdAt: date(),
	updatedAt: date(),
	sessions: [
		{
			taskId: id,
			agent,
			assignmentVersion: 1,
			conversationId: id,
			createdAt: date(),
		},
	],
	history: [],
});
const tasks = [
	task("print", words.task, "blog"),
	task("deck", words.deck, "reader"),
];
export function vaultSample(state: number) {
	const write = [112, 114, 120, 121, 122].includes(state);
	const form = state === 102 || state === 103;
	const list =
		state === 110
			? plain
			: state >= 106 && state <= 109
				? broken
				: [a, form ? undefined : print, b, mail, c, books, d];
	const server = pocketServer(
		list.flatMap((item) => (item ? [item] : [])).reverse(),
	);
	const messages: RoomMessage[] = [];
	const say = (text: string, kind: "owner" | "agent") =>
		messages.push({
			id: messages.length + 1,
			room,
			kind,
			author: kind === "owner" ? "Owner" : "Robin",
			...(kind === "agent" && { agent: "guide" }),
			text,
			at: date(-60000 + messages.length * 30000),
			files: [],
		});
	if (state === 116) {
		say(words.found, "owner");
		say(words.reply, "agent");
		Object.assign(
			server.knight("show", uuid(10), {}, { agent: "guide", place: room }),
			{ at: date(-40000), reply: 2 },
		);
	} else if (state !== 115)
		say(
			write ? words.go : state === 113 ? words.ask : words.order,
			write ? "agent" : "owner",
		);
	// Ended uses between the request and its answer.
	if (state === 123) say(words.reply, "agent");
	const use: VaultUse = {
		id: uuid(60),
		note: uuid(10),
		noteTitle: words.title,
		agent: write ? "blog" : "guide",
		work: write
			? { kind: "task", id: "print", title: words.task }
			: { kind: "direct" },
		host,
		method: write ? "POST" : method,
		state: "waiting",
		why: null,
		httpStatus: null,
		createdAt: date(state === 123 ? -45000 : 0),
		expiresAt: date((write ? 186 : state === 113 ? 292 : 273) * 1000),
	};
	const ask = {
		path: write ? "/v1/orders" : state === 113 ? report : first,
		body:
			state === 122
				? "memo=\u202E&001=tnuoma&amount=9000&name=\u05D0&ref=21\u200B\u2800"
				: write
					? body
					: null,
		contentType:
			state === 122
				? "application/x-www-form-urlencoded"
				: write
					? "application/json"
					: null,
		purpose: write ? words.write : state === 113 ? words.report : words.read,
		digest: "fixture",
	};
	const consent = {
		requests: [
			first,
			...[2041, 2043, 2047, 2052].map((id) => `/v1/orders/${id}/shipping`),
		]
			.slice(0, state === 118 ? 3 : 5)
			.map((path, i) => ({
				method,
				id: uuid(60 + i),
				path,
				state:
					state === 118 && i === 2
						? ("sending" as const)
						: ("answered" as const),
			})),
	};
	const history = ["answered", "answered", "declined", "unknown"].map(
		(status, i) => ({
			...use,
			id: uuid(80 + i),
			state: status,
			agent: i % 2 ? "blog" : "guide",
			method: i === 1 ? "POST" : "GET",
			createdAt: date(-([0, 1, 1, 3][i] ?? 0) * 86400000 - i * 3600000),
		}),
	);
	let ended = false;
	function live() {
		if (state === 115 || state === 123)
			return states.map((status, i) => ({
				...use,
				id: uuid(70 + i),
				state: status,
				why: status === "dropped" ? "stopped" : "sensitive",
			}));
		if (state === 118 || state === 119)
			return ended ? [] : [{ ...use, state: "answered", consent }];
		return (state >= 111 && state <= 114) || state >= 120
			? [{ ...use, ask }]
			: [];
	}
	const answer = async (
		path: string,
		query: URLSearchParams,
		init?: RequestInit,
	) => {
		if (path === "api/rooms")
			return { rooms, hidden: [], folders: [], pins: [] };
		if (path.endsWith("/messages")) return { messages, more: false, cards: [] };
		if (path.endsWith("/commands")) return { commands: [] };
		if (path === "api/tasks")
			return { tasks, more: false, rules: rooms.slice(1) };
		if (path === "api/tasks/status")
			return state < 120 || state === 122
				? { cards: [] }
				: {
						cards: tasks.map(({ id: taskId, assignee: agent, title }) => ({
							taskId,
							agent,
							title,
							assignmentVersion: 1,
							conversationId: taskId,
							status: "running",
							revision: 1,
							placement: 1,
							placedAt: date(),
							updatedAt: date(),
							readOnly: false,
						})),
					};
		for (const one of tasks) {
			if (path === `api/tasks/${one.id}`) return one;
			if (path === `api/tasks/${one.id}/sessions/${one.id}/history`) {
				const lines =
					one.id === "print"
						? [words.mine, words.answer, words.ready]
						: [words.outline, words.draft];
				return {
					session: one.sessions[0],
					messages: lines.map((text, i) => ({
						id: String(i + 1),
						turnId: String(i),
						role: i ? "assistant" : "user",
						text,
						at: date(i * 1000),
						files: [],
					})),
				};
			}
		}
		if (path === "api/pocket/uses")
			return query.has("use")
				? { use: { ...use, state: "answered" } }
				: { uses: query.has("note") ? history : live(), next: null };
		if (path.endsWith("/vault/open")) return { content };
		if (path.startsWith("api/pocket")) return server.answer(path, query, init);
		return { entries: [], more: false };
	};
	return {
		answer,
		finish() {
			ended = true;
		},
	};
}
