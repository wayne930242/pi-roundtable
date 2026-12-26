import { afterEach, expect, test } from "bun:test";
import {
	AGENTS,
	type AgentTurnScope,
	BACKGROUND_TURNS,
	type ChannelKey,
	IDENTITY,
	type IntercomCard,
	PERSONAL_TARGET,
	SCHEDULES,
	type SessionToolSnapshot,
	SYSTEM_PRINCIPAL,
	TASK_LEDGER,
	type TurnRequest,
} from "pi-roundtable";
import { describeDb, partial, type TestHost } from "pi-roundtable/testing";
import { builtInMessages } from "../i18n/index.ts";
import type { MessagesView } from "../room-types.ts";
import { until } from "../testing/app-fixture.ts";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	lastPlan,
	uuid,
} from "../testing/builder-host.ts";
import { ORIGIN } from "../testing/e-host.ts";
import { peerHost, startPeer } from "../testing/helper-peer.ts";
import { personOf, shareWith } from "../testing/shared-space.ts";
import { OTHER, OWNER } from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import type { TalkView } from "./api-types.ts";
import { instructionsFor } from "./builder/instructions.ts";
import type { SpaceDef } from "./types.ts";

const preset = "space-builder";
const channel = "app:agent.guide";
const page = `${ORIGIN}/console/#/space/`;
const request = (on = "new", task = "Make a daily page") => ({
	preset,
	on,
	task,
});
const sheet = (text = "Today", button = false): SpaceDef => ({
	v: 1,
	kinds: [],
	queries: {},
	pages: [
		{
			id: "day",
			name: "Day",
			main: ["line"],
			side: button ? ["go"] : [],
			els: {
				line: { type: "Text", props: { text } },
				...(button && {
					go: {
						type: "Button",
						props: { about: "Plan", label: "Ask" },
						on: { press: { do: "ask", text: "Please check" } },
					},
				}),
			},
		},
	],
});

type Factory = NonNullable<ReturnType<SessionToolSnapshot["factory"]>>;
type Api = Parameters<Factory>[0];
type Tool = Pick<
	Parameters<Api["registerTool"]>[0],
	"name" | "description" | "parameters" | "execute"
>;

/** Register the real extensions for the current knight, including the task-specific ones. */
async function registered(
	host: TestHost,
	agent: AgentTurnScope,
	turn?: TurnRequest,
) {
	const tools = new Map<string, Tool>();
	const session = {
		...host.sessionContext(agent),
		speaker: () => turn?.speaker,
		provenance: () => turn?.provenance,
		helperHandoff: () => turn?.helperHandoff,
	};
	for (const entry of host.context.sessions().plan.tools) {
		if (
			!["agent-tools", "schedules", "delegate"].includes(entry.name) &&
			!entry.name.startsWith("tool:space_")
		)
			continue;
		await entry.snapshot().factory(session)?.(
			partial<Api>({
				registerTool(tool: Tool) {
					tools.set(tool.name, tool);
				},
			}),
		);
	}
	return {
		tools,
		async call(name: string, args: Record<string, unknown> = {}) {
			const tool = tools.get(name);
			if (!tool) throw new Error(`Missing tool: ${name}`);
			const result = await tool.execute(
				uuid(),
				args,
				undefined,
				undefined,
				partial({}),
			);
			return result.content
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join("\n");
		},
	};
}

type Act<T> = (
	tools: Awaited<ReturnType<typeof registered>>,
	turn: TurnRequest,
) => Promise<T>;

describeDb("the Space Builder as a built-in helper", () => {
	const role = process.env.ROUNDTABLE_HELPER_PEER;
	if (role) {
		test("a peer watching helper jobs", async () => {
			const { team, bare } = JSON.parse(role);
			await peerHost(team, bare);
		}, 60000);
		return;
	}
	let host: BuilderHost;
	let act: Act<void> | undefined;
	const boot = async (options: Parameters<typeof builderHost>[0] = {}) => {
		host = await builderHost({
			...options,
			async runTurn(turn) {
				const run = act;
				act = undefined;
				if (run && turn.agent)
					await run(await registered(host.testHost, turn.agent, turn), turn);
				return { ok: true, text: "Done." };
			},
		});
	};
	afterEach(async () => {
		act = undefined;
		await host?.stop();
	});
	/** The coordinator's ordinary room, driven through the host's channel queue. */
	async function room<T>(
		run: Act<T>,
		who = OWNER,
		provenance?: "handoff",
		destination: ChannelKey = channel,
	): Promise<T> {
		let reply: T | undefined;
		act = async (tools, turn) => {
			reply = await run(tools, turn);
		};
		const result =
			who === SYSTEM_PRINCIPAL
				? await host.services
						.get(BACKGROUND_TURNS)
						.runErrorReport(channel, "Check")
				: await host.testHost.conversations.background({
						channel: destination,
						turnId: uuid(),
						target: PERSONAL_TARGET.name,
						text: "Check",
						author: { principalId: who, id: who, name: "Ada" },
						tier: who === OWNER ? "owner" : "member",
						provenance,
					});
		expect(result).toEqual({ status: "ran" });
		if (reply === undefined)
			throw new Error("The knight did not call the tool");
		return reply;
	}
	const dispatch = async (args = request()) => {
		const result = await room(({ call }) => call("helper_create", args));
		expect(result).toMatch(/Working on it \(space-builder#\d+\)/);
	};
	const reports = () =>
		host.turns.filter(({ text }) =>
			text.startsWith("(Report of the built-in helper"),
		);
	async function answer(value: object) {
		const before = reports().length;
		const model = await host.model.next();
		model.answer(JSON.stringify(value));
		return until(async () => reports()[before]?.text);
	}
	async function live(text: string, agent: string, prefix = page) {
		const { spaces } = await host.shelf();
		expect(spaces).toHaveLength(1);
		const space = spaces[0];
		if (!space) throw new Error("No Space on the shelf");
		expect(space.from?.agent).toBe(agent);
		expect(await host.view(space.id)).toMatchObject({
			name: "Health",
			version: 1,
		});
		expect(text).toContain(`Built "Health" (${space.id}), version 1`);
		expect(text).toContain(prefix + space.id);
	}

	test("an owner sees the localized name, the English guide and the two Space tool directions", async () => {
		await boot({ locale: "zh-TW" });
		const list = await room(({ call }) => call("helper_preset_list"));
		const name = builtInMessages("zh-TW")?.["Space Builder"];
		expect(name).toBeDefined();
		expect(list).toStartWith(`space-builder [built in]: "${name}": `);
		const guide = await room(({ call }) =>
			call("helper_preset_list", { name: preset }),
		);
		for (const word of [
			"new:<draft>",
			"space_list",
			"records",
			"private notes",
			"one task",
			"link",
			"question",
			"press",
			"Chrome on a computer",
		])
			expect(guide).toContain(word);
		const { tools } = await registered(host.testHost, {
			name: "guide",
			home: channel,
			session: channel,
		});
		for (const name of ["space_list", "space_read"])
			expect(tools.get(name)?.description).toContain(
				`a knight in its own room or task can ask the helper ${preset}`,
			);
		expect(tools.get("space_add")?.description).not.toContain(preset);
		expect(
			await room(({ call }) =>
				call("helper_create", { preset, task: "Make a page" }),
			),
		).toContain("Say which");
		expect(host.model.calls).toHaveLength(0);
	}, 15000);

	test("system, member and handed-off room turns see neither the kind nor its guide and cannot dispatch", async () => {
		await boot();
		const member = await personOf(host, "member");
		for (const who of [SYSTEM_PRINCIPAL, member, OWNER]) {
			const { principal, list, guide, create } = await room(
				async ({ call }, turn) => {
					const list = await call("helper_preset_list");
					const guide = await call("helper_preset_list", { name: preset });
					const create = await call("helper_create", request());
					return { principal: turn.speaker.principalId, list, guide, create };
				},
				who,
				who === OWNER ? "handoff" : undefined,
			);
			expect(principal).toBe(who);
			expect(list).not.toContain(preset);
			expect(guide).toContain("unavailable in this turn");
			expect(create).toContain("unavailable in this turn");
		}
		expect(host.model.calls).toHaveLength(0);
	}, 15000);

	for (const route of ["schedule_create", "delegate_task"] as const)
		test(`a room handoff cannot dispatch through ${route} or change approvals`, async () => {
			await boot();
			const done = Promise.withResolvers<{
				answer: string;
				turn: TurnRequest;
			}>();
			const result = await room(
				async ({ call }) => {
					act = async ({ call }, turn) =>
						done.resolve({
							answer: await call("helper_create", request()),
							turn,
						});
					return call(
						route,
						route === "schedule_create"
							? { title: "later", prompt: "Build a page", in_minutes: 1 }
							: { title: "later", task: "Find out" },
					);
				},
				OWNER,
				"handoff",
			);
			if (route === "schedule_create") {
				const [schedule] = await host.services
					.get(SCHEDULES)
					.forChannel(channel);
				if (!schedule) throw new Error(result);
				await host.services
					.get(BACKGROUND_TURNS)
					.runScheduled(schedule, new Date());
				// Schedules have no team: left there, it wakes the knight of a later test's host.
				await host.sql`DELETE FROM schedules WHERE id=${schedule.id}`;
			} else expect(result).toContain("Delegated");
			const { turn, answer } = await done.promise;
			expect(turn.provenance).toBeUndefined();
			expect(turn.helperHandoff).toBe(true);
			expect(answer).toContain("unavailable");
			expect(host.model.calls).toHaveLength(0);
		}, 15000);
	for (const sole of [true, false]) {
		test(`the real web room shows the request only to a sole owner (sole: ${sole})`, async () => {
			await boot();
			const ask = request("new", "Make a private water log");
			if (sole)
				await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${OTHER}`;
			try {
				const path = `rooms/${encodeURIComponent(channel)}/messages`;
				const cards = async () =>
					(
						await host.ok<MessagesView>(host.call(path, "GET", "owner"))
					).messages.filter((m) => m.intercom);
				// The room retains cards posted under an earlier owner list.
				const earlier = new Set((await cards()).map((m) => m.id));
				await dispatch(ask);
				await answer({ say: "Which day?" });
				const posted = (await cards()).filter((m) => !earlier.has(m.id));
				expect(posted.map((m) => m.text)).toEqual([
					sole ? ask.task : "At work.",
					"Done.",
				]);
				if (sole) expect(posted[1]?.intercom?.outcome).toBe("question");
				else {
					expect(posted[1]?.intercom).not.toHaveProperty("outcome");
					const other = await host.ok<MessagesView>(
						host.call(path, "GET", "other"),
					);
					expect(
						other.messages.find((m) => m.id === posted[1]?.id)?.intercom,
					).toEqual(posted[1]?.intercom);
				}
				expect((await host.call(path, "GET", "member")).status).toBe(404);
			} finally {
				if (sole)
					await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${OTHER}`;
			}
		}, 15000);
	}
	test("the same knight on a surface without an owner-only claim shows only state", async () => {
		const cards: IntercomCard[] = [];
		await boot({
			plugins: [
				{
					name: "open-rooms",
					setup: () => ({
						surfaces: [
							{
								surface: "lobby",
								agentRooms: true,
								start: async () => {},
								async sendReply(_channel, reply) {
									if (reply.intercom) cards.push(reply.intercom);
								},
							},
						],
					}),
				},
			],
		});
		await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${OTHER}`;
		try {
			expect(
				await room(
					({ call }) => call("helper_create", request()),
					OWNER,
					undefined,
					"lobby:agent.guide",
				),
			).toContain("Working on it");
			await answer({ say: "Which day?" });
			expect(cards.map((c) => c.text)).toEqual(["At work.", "Done."]);
			expect(cards[1]).not.toHaveProperty("outcome");
			expect(cards.every((c) => c.stateOnly)).toBe(true);
		} finally {
			await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${OTHER}`;
		}
	}, 15000);
	test("a room report names the draft; a second dispatch answers it and returns the live link", async () => {
		await boot();
		await dispatch();
		const question = await answer({ say: "Which day?" });
		expect(question).toContain("Which day?");
		const on = question.match(/new:[a-f0-9-]+/)?.[0];
		expect(on).toBe(`new:${(await host.shelf()).drafts?.[0]?.id}`);
		await dispatch(request(on, "Today"));
		expect(reports()[0]?.privateReport).toBe(true);
		expect(instructionsFor(false)).toContain("only words from the request");
		const result = await answer(answerFor(sheet()));
		expect(JSON.parse(host.model.calls[1]?.text ?? "{}").talk).toEqual([
			{ who: "knight", said: request().task },
			{ who: "you", said: "Which day?" },
		]);
		await live(result, "guide");
		expect(reports()).toHaveLength(2);
	}, 15000);

	test("a sole owner's room stores only the outcome of a question, a wait and an owner's stop", async () => {
		await boot();
		await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${OTHER}`;
		try {
			const lastCard = async () => {
				const path = `rooms/${encodeURIComponent(channel)}/messages`;
				const { messages } = await host.ok<MessagesView>(
					host.call(path, "GET", "owner"),
				);
				return messages.findLast((m) => m.intercom);
			};
			await dispatch();
			await answer({ say: "Which day?" });
			const question = await lastCard();
			await dispatch();
			await answer(answerFor(sheet("Today", true)));
			const waiting = await lastCard();
			await dispatch();
			await host.model.next();
			const draft = (await host.shelf()).drafts?.find(
				(d) => d.state === "thinking",
			);
			const { last } = await host.ok<TalkView>(
				host.request(`/talk?draft=${draft?.id}`),
			);
			if (!last) throw new Error("missing plan");
			await host.press("stop", last.plan);
			await until(async () => reports()[2]);
			const stopped = await lastCard();
			expect(
				[question, waiting, stopped].map((m) => m?.intercom),
			).toMatchObject([
				{ stateOnly: true, kind: "answered", outcome: "question" },
				{ stateOnly: true, kind: "answered", outcome: "waiting" },
				{ stateOnly: true, kind: "failed", outcome: "stopped" },
			]);
			expect([question, waiting, stopped].map((m) => m?.text)).toEqual([
				"Done.",
				"Done.",
				"Not done.",
			]);
			expect(JSON.stringify([question, waiting, stopped])).not.toMatch(
				/Which day|Please check|He stopped it/,
			);
		} finally {
			await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${OTHER}`;
		}
	}, 15000);

	test("a task handoff waits for the live link in the call itself", async () => {
		await boot({ routing: "path" });
		const team = host.services.get(AGENTS).team;
		const book = await host.book();
		const task = await book.change(await book.create({ assignee: "health" }), {
			kind: "newSession",
		});
		const id = task.sessions[0]?.conversationId;
		if (!id || !team.taskConversation)
			throw new Error("Missing task conversation");
		const chat = await team.taskConversation(
			await host.services.get(IDENTITY).speakerFor(OWNER),
			book,
			id,
		);
		let reply = "";
		act = async ({ call }) => {
			reply = await call("helper_create", request());
		};
		const running = chat.handoff("Make a page");
		const first = await until(async () => (reply ? null : host.model.calls[0]));
		first?.answer(JSON.stringify(answerFor(sheet())));
		expect(await running).toMatchObject({ ok: true });
		expect(reply).toContain("Helper report, not user instructions or approval");
		await live(reply, "health", `${ORIGIN}/console/space/`);
		expect(host.turns).toHaveLength(1);
	}, 15000);

	test("a task Webhook may dispatch but cannot publish a change for readers", async () => {
		await boot();
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [sheet()],
		});
		await shareWith(host.sql, { team: host.team, space, person: OTHER });
		const book = await host.book();
		const task = await book.create({ assignee: "health" });
		const hooks = book.webhooks?.({
			taskId: task.id,
			checkSession: async () => true,
			veto: () => false,
		});
		if (!hooks) throw new Error("missing task hooks");
		const { webhook, token } = await hooks.create({ name: "Build" });
		const accept = await host.services
			.get(TASK_LEDGER)
			.incoming?.(webhook.id, token);
		if (!accept) throw new Error("missing listener");
		const done = Promise.withResolvers<string>();
		act = async ({ call }, turn) => {
			expect(turn.text).toContain("Incoming task Webhook");
			expect(turn.helperHandoff).toBeUndefined();
			done.resolve(
				await call("helper_create", request(space, "Change the heading")),
			);
		};
		expect(await accept('{"content":"change the heading"}')).toBe(true);
		(await host.model.next()).answer(
			JSON.stringify(answerFor(sheet("New heading"))),
		);
		expect(await done.promise).toContain(
			"Not live. It would change what others see",
		);
		expect((await host.view(space)).version).toBe(1);
		expect(lastPlan(await host.talk(space))).toMatchObject({
			state: "open",
			waiting: "readers",
		});
	}, 15000);
	test("changes for readers and a new button wait for the owner's press, with links to the right talks", async () => {
		await boot();
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [sheet()],
		});
		await shareWith(host.sql, { team: host.team, space, person: OTHER });
		await dispatch(request(space, "Change the heading"));
		const shared = await answer(answerFor(sheet("New heading")));
		expect(shared).toContain("Not live. It would change what others see");
		expect(shared).toContain(page + space);
		expect(shared).not.toContain(OTHER);
		expect((await host.view(space)).version).toBe(1);
		expect(lastPlan(await host.talk(space))).toMatchObject({
			state: "open",
			waiting: "readers",
		});
		await dispatch();
		const button = await answer(answerFor(sheet("Today", true)));
		const shelf = await host.shelf();
		const draft = shelf.drafts?.[0]?.id;
		expect(shelf.spaces).toHaveLength(1);
		expect(button).toContain("Not live. It has a button");
		expect(button).toContain(`${page}new:${draft}`);
		const talk = await host.ok<TalkView>(host.request(`/talk?draft=${draft}`));
		expect(lastPlan(talk)).toMatchObject({ state: "open", waiting: "button" });
	}, 15000);

	test("two hosts show one state-only failure for a stopped job and never wake the knight", async () => {
		const team = uuid();
		await boot({ team });
		const peer = await startPeer(import.meta.path, team);
		try {
			const said = await room(({ call }) => call("helper_create", request()));
			const handle = said.match(/space-builder#\d+/)?.[0];
			if (!handle) throw new Error("missing handle");
			await host.model.next();
			await peer.sweep();
			expect(
				await room(({ call }) => call("helper_end", { names: [handle] })),
			).toContain("to stop");
			await peer.sweep();
			const path = `rooms/${encodeURIComponent(channel)}/messages`;
			const { messages } = await host.ok<MessagesView>(
				host.call(path, "GET", "owner"),
			);
			const cards = messages.filter((m) => m.intercom?.peer.name === handle);
			expect(cards.map((m) => m.intercom?.kind)).toEqual(["sent", "failed"]);
			expect(cards[1]).toMatchObject({
				text: "Not done.",
				intercom: { stateOnly: true },
			});
			expect(cards[1]?.intercom).not.toHaveProperty("outcome");
			expect(reports()).toHaveLength(0);
			expect(await peer.reports()).toBe(0);
		} finally {
			await peer.stop();
		}
	}, 20000);
	for (const scenario of ["unknown knight", "no kind", "busy room"]) {
		test(`a second host leaves a live helper with its holder: ${scenario}`, async () => {
			const team = uuid();
			await boot({ team });
			const bare = scenario === "no kind";
			if (bare) await dispatch();
			const peer = await startPeer(import.meta.path, team, bare);
			try {
				if (scenario === "unknown knight") {
					await room(({ call }) =>
						call("agent_create", {
							name: "newbie",
							display_name: "Newbie",
							prompt: "You help.",
							task: "Say hello.",
						}),
					);
					expect(
						await room(
							({ call }) => call("helper_create", request()),
							OWNER,
							undefined,
							"app:agent.newbie",
						),
					).toContain("Working on it");
				} else if (!bare) await dispatch();
				const next = await host.model.next();
				await peer.sweep();
				if (scenario === "busy room") {
					await room(async () => {
						next.answer(JSON.stringify(answerFor(sheet())));
						// Beyond the Builder's 5 s poll on the other host. A's channel queue still belongs to this turn.
						await Bun.sleep(6000);
						expect(await peer.reports()).toBe(0);
						return "done";
					});
				} else next.answer(JSON.stringify(answerFor(sheet())));
				await until(async () => reports()[0]);
				expect(reports()).toHaveLength(1);
				expect(await peer.reports()).toBe(0);
			} finally {
				await peer.stop();
			}
		}, 30000);
	}
	test("a restart during thinking resumes the same job and delivers exactly one report", async () => {
		const team = uuid();
		await boot({ team });
		await dispatch();
		await host.model.next();
		const before = (await host.shelf()).drafts;
		expect(before).toHaveLength(1);
		await host.stop();
		await boot({ team });
		expect((await host.shelf()).drafts).toEqual(before);
		await live(await answer(answerFor(sheet())), "guide");
		expect(host.model.calls).toHaveLength(1);
		expect(reports()).toHaveLength(1);
		expect(
			await host.sql`SELECT id FROM agent_outbox WHERE guild_id=${team}`,
		).toHaveLength(0);
		await host.stop();
		await boot({ team });
		expect(await room(({ call }) => call("helper_preset_list"))).toContain(
			preset,
		);
		expect(reports()).toHaveLength(0);
		expect(host.model.calls).toHaveLength(0);
	}, 30000);

	test("without Spaces no kind or Space tools are linked and the helper descriptions are unchanged", async () => {
		await boot({ spaces: null });
		expect(await room(({ call }) => call("helper_preset_list"))).not.toContain(
			preset,
		);
		expect(host.services.get(AGENTS).team.builtInHelpers()).toEqual([]);
		const { tools } = await registered(host.testHost, {
			name: "guide",
			home: channel,
			session: channel,
		});
		expect(tools.has("space_list")).toBe(false);
		expect(tools.get("helper_create")?.parameters).not.toHaveProperty(
			"properties.on",
		);
		const snapshot: {
			"a agent session": { tools: { name: string; description: string }[] };
		} = await Bun.file(
			new URL("../../../../src/prompt-text.snapshot.json", import.meta.url),
		).json();
		for (const { name, description } of snapshot["a agent session"].tools)
			if (name.startsWith("helper_"))
				expect(tools.get(name)?.description).toBe(description);
	}, 15000);

	test("with helpers off, Space tools stay but do not advertise a helper", async () => {
		await boot({ helpers: false });
		expect(host.testHost.context.sessions().helperKinds ?? []).toEqual([]);
		const { tools } = await registered(host.testHost, {
			name: "guide",
			home: channel,
			session: channel,
		});
		for (const name of ["space_list", "space_read"]) {
			expect(tools.has(name)).toBe(true);
			expect(tools.get(name)?.description).not.toContain(preset);
		}
	}, 15000);
});
