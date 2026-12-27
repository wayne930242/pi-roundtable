// A real host whose knights work with the notebook: only what the model says is scripted.

import { expect } from "bun:test";
import {
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
	type ToolCall,
} from "@earendil-works/pi-ai";
import {
	type AccessConfig,
	type ActorFacts,
	type ChannelKey,
	IDENTITY,
	SCHEDULES,
	TASK_LEDGER,
	taskLedger,
} from "pi-roundtable";
import type {
	MessagesView,
	PocketAct,
	PocketActsPage,
	PocketNote,
	PocketPage,
} from "../api-types.ts";
import { until } from "./app-fixture.ts";
import { ADA_DISCORD, MEL_DISCORD } from "./app-host.ts";
import { rest } from "./e-host.ts";
import { barrier, managedWeb, need, single } from "./managed-web.ts";

type Seen = Parameters<FauxResponseFactory>[0];
/** The calls of one answer of the model, given what its last calls answered. */
type Step = (
	answer: string,
) => ToolCall | ToolCall[] | Promise<ToolCall | ToolCall[]>;

/** One call, or the turn's last words. */
type Reaction = ToolCall | string;

/** A call of the notebook tool `notebook_<name>`. */
export const calling = (name: string, args: ToolCall["arguments"]) =>
	fauxToolCall(`notebook_${name}`, args);

const ONE_OWNER: AccessConfig = {
	owners: [
		{
			name: "Ada",
			principal: ADA_DISCORD,
			identities: [`discord:${ADA_DISCORD}`],
		},
	],
	members: { identities: [`discord:${MEL_DISCORD}`] },
	provisioning: { app: "admitted" },
};

/** The first note a tool's answer names. */
export const noteIn = (answer: string) =>
	need(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/.exec(answer)?.[0]);

/** What was said to the model since its last answer. */
const sinceLast = ({ messages }: Seen) =>
	messages
		.slice(messages.findLastIndex(({ role }) => role === "assistant") + 1)
		.filter(({ role }) => role !== "system");

/** What the calls of the model's last answer came to, in turn. */
function answered(seen: Seen) {
	return sinceLast(seen)
		.flatMap((message) =>
			message.role === "toolResult" ? message.content : [],
		)
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("\n");
}

/** Boots the host. `alone`: Ada is its one owner and Mel a member; else Ada and Bob are its owners. */
export async function notebookHost(
	alone: boolean,
	pocket = true,
	provider = "faux",
	vault?: { keyFile: string; logger: import("pi-roundtable").Logger },
) {
	const app = await managedWeb(false, {
		pocket,
		provider,
		...(vault && { vault }),
		plugins: [
			taskLedger(),
			{
				name: "research",
				// A host names the built-in tools its knights have.
				setup: () => ({
					agentSelection: () => ({ tools: ["delegate_task"], groups: [] }),
				}),
			},
		],
		...(alone && { access: ONE_OWNER }),
	});
	const { core, context, sql, surface } = app;
	const at = { socket: app.socketPath };

	async function ask<T>(path: string, who = "owner", body?: object) {
		const response = await rest(at, path, {
			who,
			...(body && { method: "POST", body: JSON.stringify(body) }),
		});
		expect(response.ok).toBe(true);
		return (await response.json()) as T;
	}

	/** Scripts a turn: its calls, each from what the ones before came to, then its last words. */
	function play(steps: Step[], end = "Done.") {
		const turn = {
			answers: [] as string[],
			sent: [] as string[],
			/** The prompt and the tools it began with, apart from what was said before. */
			offered: "",
		};
		const step =
			(make: Step | undefined): FauxResponseFactory =>
			async (seen) => {
				const answer = answered(seen);
				if (turn.sent.length) turn.answers.push(answer);
				else
					turn.offered = JSON.stringify(
						seen.messages.filter(({ role }) => role === "system"),
					);
				turn.sent.push(JSON.stringify(seen.messages));
				return make
					? fauxAssistantMessage([await make(answer)].flat(), {
							stopReason: "toolUse",
						})
					: fauxAssistantMessage(end);
			};
		core.appendResponses([...steps, undefined].map(step));
		return turn;
	}

	/** Answers as many requests, of whichever knight, each by what it was sent since its last answer, and in all. */
	function react(
		requests: number,
		make: (sent: string, all: string) => Reaction | Promise<Reaction>,
	) {
		const answer: FauxResponseFactory = async (seen) => {
			const made = await make(
				JSON.stringify(sinceLast(seen)),
				JSON.stringify(seen.messages),
			);
			return typeof made === "string"
				? fauxAssistantMessage(made)
				: fauxAssistantMessage(made, { stopReason: "toolUse" });
		};
		core.appendResponses(Array.from({ length: requests }, () => answer));
	}

	/** Runs `start`, and waits until as many turns as it starts in the room have ended. What a stopped one left unsaid goes. */
	async function during(
		start: () => unknown,
		{ room = single as ChannelKey, turns = 1 } = {},
	) {
		const before = app.state.turns;
		await start();
		await until(
			async () => app.state.turns >= before + turns || undefined,
			15_000,
		);
		await context.queue.run(room, async () => {});
		core.setResponses([]);
	}

	return {
		...app,
		at,
		ask,
		play,
		react,
		during,
		/** A message of a person in a knight's room, as the page hands it to the host. */
		say(actor: ActorFacts, text = "Go on.", room: ChannelKey = single) {
			surface.deliver({
				channel: room,
				messageId: `test-${crypto.randomUUID()}`,
				actor,
				authorId: actor.subject,
				authorName: actor.name,
				authorIsBot: false,
				isDirect: false,
				mentionsBot: false,
				repliesToBot: false,
				text,
				attachments: [],
			});
		},
		/** Makes a webhook of finch's room; the answer posts to it. */
		async hook(name: string) {
			const made = await ask<{ url: string }>(
				"agents/finch/webhooks",
				"owner",
				{ name },
			);
			const url = `http://localhost${new URL(made.url).pathname}`;
			return async (content: string) => {
				const response = await fetch(url, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ content }),
					unix: app.socketPath,
				});
				expect(response.status).toBe(204);
			};
		},
		/** Gives the host one more owner while `run` runs, as its command line does from outside. */
		async withSecondOwner(run: () => Promise<void>) {
			await sql`INSERT INTO principals (id, display_name) VALUES ('second', 'Sam')`;
			try {
				await sql`INSERT INTO principal_roles (principal_id, role, source)
					VALUES ('second', 'owner', 'cli')`;
				await run();
			} finally {
				await sql`DELETE FROM principals WHERE id='second'`;
			}
		},
		/** A schedule of Ada's in finch's room that is due now; it runs once the scheduler starts. */
		schedule(title: string) {
			const now = new Date();
			return context.services.get(SCHEDULES).create({
				channel: single,
				target: "owner",
				title,
				prompt: "Look after the notes.",
				createdById: ADA_DISCORD,
				createdByName: "Ada",
				createdTier: "owner",
				nextRun: now,
				recurrence: {
					kind: "once",
					date: now.toISOString().slice(0, 10),
					time: "00:00",
				},
			});
		},
		/** A task of Ada's in finch's hands: its conversation, and how to hand the work over there. */
		async task() {
			const { services } = context;
			const owner = {
				...(await services.get(IDENTITY).speakerFor(ADA_DISCORD)),
				identity: { provider: "discord", subject: ADA_DISCORD },
				id: `discord:${ADA_DISCORD}`,
			};
			const book = services.get(TASK_LEDGER).forOwner(owner);
			const task = await book.create({ assignee: "finch" });
			const linked = await book.change(task, { kind: "newSession" });
			const { conversationId } = need(linked.sessions[0]);
			const talk = await need(app.agents.team.taskConversation)(
				owner,
				book,
				conversationId,
			);
			return {
				place: `agenttask:${conversationId}`,
				said: async () => need(await book.history(conversationId)).messages,
				handoff: () =>
					talk.handoff("Go on.", undefined, undefined, crypto.randomUUID()),
			};
		},
		/** A note of the person's own. */
		async write(body: string, who = "owner", title = "") {
			const id = crypto.randomUUID() as string;
			const response = await rest(at, `pocket/${id}`, {
				method: "PUT",
				who,
				body: JSON.stringify({ title, body }),
			});
			expect(response.status).toBe(200);
			return id;
		},
		/** The person's own change of a note at the version they see. */
		async type(id: string, body: string, who = "owner") {
			const [note] = (await ask<PocketPage>(`pocket?ids=${id}`, who)).notes;
			const response = await rest(at, `pocket/${id}`, {
				method: "PATCH",
				who,
				body: JSON.stringify({ version: need(note).version, body }),
			});
			expect(response.status).toBe(200);
		},
		async note(id: string, who = "owner"): Promise<PocketNote> {
			const { notes } = await ask<PocketPage>(`pocket?ids=${id}`, who);
			return need(notes[0]);
		},
		async notes(who = "owner") {
			return (await ask<PocketPage>("pocket", who)).notes;
		},
		/** What knights did, the oldest first. */
		async acts(query: string, who = "owner"): Promise<PocketAct[]> {
			const page = await ask<PocketActsPage>(`pocket/acts?${query}`, who);
			return page.acts.toReversed();
		},
		/** The room's stored messages, the oldest first. */
		async messages(room: ChannelKey = single) {
			const path = `rooms/${encodeURIComponent(room)}/messages`;
			return (await ask<MessagesView>(path)).messages;
		},
		/** Keeps a note's row, so that a change of it waits; `waiting` ends when `writers` of them do. */
		async hold(id: string) {
			const row = barrier();
			const held = sql.begin(async (tx) => {
				await tx`SELECT 1 FROM web_pocket_notes WHERE id=${id} FOR UPDATE`;
				await row.wait();
			});
			await row.reached;
			const blocked = async () => {
				const [found] =
					await sql`SELECT count(*)::int AS n FROM pg_stat_activity
					WHERE datname=current_database() AND wait_event_type='Lock'`;
				return found.n as number;
			};
			return {
				waiting: (writers = 1) =>
					until(async () => (await blocked()) >= writers || undefined, 10_000),
				/** Lets them go on, and waits until none of them is at work any more. */
				async release() {
					row.release();
					await held;
					await until(async () => {
						const [busy] =
							await sql`SELECT count(*)::int AS n FROM pg_stat_activity
							WHERE datname=current_database() AND pid<>pg_backend_pid()
							AND state LIKE 'idle in transaction%'`;
						return (busy.n === 0 && (await blocked()) === 0) || undefined;
					}, 10_000);
				},
			};
		},
	};
}
