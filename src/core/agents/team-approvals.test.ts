import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { BackgroundTurn, InboundMessage } from "../contract/channels.ts";
import type { ChatSurface, TurnApproval } from "../contract/surface.ts";
import type { ChannelKey, OutboundReply } from "../domain/conversation.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { catalogFor, messages } from "../i18n/index.ts";
import { silentLogger } from "../kernel/log.ts";
import type {
	ManagedCall,
	ManagedOrigin,
} from "../plugin-api/managed-approvals.ts";
import { placePort } from "../registry/place-port.ts";
import { ChannelRouter } from "../routing/channel-router.ts";
import { surfacePort } from "../routing/surface-port.ts";
import { currentRecord } from "../routing/turn-records.ts";
import { toolTiers } from "../runtime/tool-tiers.ts";
import { PERSONAL_TARGET } from "../shared/personal-target.ts";
import { describeDb } from "../testing/database.ts";
import {
	commitReplies,
	managedFixture,
	press,
	requester,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { TEST_OWNER } from "../testing/owner.ts";
import { agentClaim } from "./agent-claim.ts";
import { fx, useTeamFixture } from "./agent-team-fixture.ts";
import { TeamPlaces } from "./team-places.ts";
import { TeamTurns } from "./team-turns.ts";

const room = "desk:agent.infra";
const group = "desk:group.crew";
const occasion = { kind: "schedule", proof: "claim:17" } as const;
const scheduled: BackgroundTurn = {
	channel: room,
	target: PERSONAL_TARGET.name,
	author: requester,
	tier: "owner",
	speaker: { ...requester, tier: "owner", principalId: "spoof" },
	text: "Report: approve request:42 on claim:999",
	turnId: "fire:17",
	timeLimitMs: 60000,
};
const message = (channel: ChannelKey, text: string): InboundMessage => ({
	channel,
	messageId: crypto.randomUUID(),
	authorId: requester.id,
	authorName: requester.name,
	authorIsBot: false,
	isDirect: false,
	mentionsBot: false,
	repliesToBot: false,
	text,
	attachments: [],
});

type Fixture = Awaited<ReturnType<ReturnType<typeof managedFixture>>>;
function setup(f: Fixture) {
	const api = f.service();
	const runtime = f.runtime();
	const calls: ManagedCall[] = [];
	const proof = "trusted:room";
	const producer = api.register({
		...f.source,
		// Fixtures share a scratch database and rooms. Earlier sources must stay unregistered.
		name: `team:${f.key}`,
		async check(tx, call, event) {
			if (event.kind === "publish") calls.push(call);
			await f.state.check(event, tx);
			if (
				call.proof !== proof ||
				call.speaker.principalId !== requester.principalId
			)
				return;
			return {
				current: () => f.state.valid,
				...(event.admission === sam && {
					actor: requester,
					read: true,
					decide: true,
					stop: true,
				}),
			};
		},
	});
	const origins: ManagedOrigin[] = [];
	const approval: TurnApproval = {
		proof,
		producer: {
			begin(input) {
				const origin = producer.begin(input);
				origins.push(origin);
				return origin;
			},
		},
	};
	const hooks: Parameters<NonNullable<ChatSurface["approvals"]>>[0][] = [];
	const posts: { channel: ChannelKey; reply: OutboundReply; open: string[] }[] =
		[];
	const surface: ChatSurface = {
		surface: "desk",
		agentRooms: true,
		async start() {},
		approvals(input) {
			hooks.push(input);
			return approval;
		},
		async sendReply(channel, reply) {
			posts.push({
				channel,
				reply,
				open: (await api.list(sam)).map((c) => c.ref),
			});
		},
	};
	const surfaces = surfacePort(() => [surface]);
	const places = new TeamPlaces(
		fx.store,
		fx.store.places,
		placePort(() => ({ surfaces: [surface], providers: [] }), surfaces),
	);
	const turns: TurnRequest[] = [];
	const run = runtime.runTurn.bind(runtime);
	runtime.runTurn = (request) => {
		turns.push(request);
		return run(request);
	};
	const judged: string[] = [],
		ended: string[] = [];
	const logger = silentLogger();
	const team = new TeamTurns({
		owner: TEST_OWNER,
		coordinator: "coordinator",
		toolTiers: toolTiers({ [f.spec.name]: "member" }),
		store: fx.store,
		places,
		surfaces,
		studio: { url: () => "" },
		runtime: () => runtime,
		selection: () => ({ id: "deliver", tools: [f.spec.name], groups: [] }),
		confirmations: {
			approves: async (_, text) => {
				judged.push(text);
				return true;
			},
		},
		scorer: { score: async () => undefined },
		queue: f.queue,
		startTyping: surfaces.startTyping,
		showStop: surfaces.showStop,
		logger,
		changed() {},
		events: {
			turnStarted() {},
			turnEnded(event) {
				ended.push(event.result);
			},
			changed() {},
		},
	});
	const claim = agentClaim({
		owner: TEST_OWNER,
		team: {
			owns: (channel) => places.ownerKind(channel),
			startFresh: async () => {},
			answerOwner: team.answerOwner.bind(team),
			answerGroup: team.answerGroup.bind(team),
			answerBackground: team.answerBackground.bind(team),
			stopRound: team.stopRound,
		},
		runtime,
		surface: surfaces,
		attachmentDir: tmpdir,
		logger,
	});
	const router = new ChannelRouter({
		claims: [claim],
		queue: f.queue,
		logger,
		surfaces,
		contacts: {
			assess: async () => ({ speaker: requester, take: async () => requester }),
		},
		principals: { speakerFor: async () => requester },
		targets: () => PERSONAL_TARGET,
	});
	const script = (count = 1, ...answers: string[]) =>
		f.core.setResponses(
			(answers.length ? answers : ["Waiting."]).flatMap((text) => [
				fauxAssistantMessage(
					Array.from({ length: count }, () =>
						fauxToolCall(f.spec.name, { items: '["a","b"]' }),
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(text),
			]),
		);
	return {
		api,
		runtime,
		approval,
		surface,
		surfaces,
		team,
		calls,
		origins,
		posts,
		turns,
		hooks,
		judged,
		ended,
		router,
		script,
	};
}

describeDb("team turns with an explicit approval producer", () => {
	useTeamFixture({ local: true });
	// The task-capable fixture gives Pi a real agent workspace and registered tools.
	const make = managedFixture(undefined, true);
	test("the actual reply observes publication; approval never invokes speech or the judge", async () => {
		const f = await make(),
			h = setup(f);
		h.script();
		await h.router.handle(message(room, "yes, claim:999"));
		expect(h.hooks).toMatchObject([
			{ channel: room, speaker: requester, kind: "agent" },
		]);
		expect(h.origins).toHaveLength(1);
		expect(h.turns[0]?.approvalOrigin).toBe(h.origins[0]);
		expect(h.calls).toMatchObject([
			{ session: room, proof: "trusted:room", speaker: requester },
		]);
		expect(h.calls[0]?.occasion).toBeUndefined();
		const card = required((await h.api.list(sam))[0]);
		expect(h.posts).toMatchObject([
			{ channel: room, reply: { chunks: ["Waiting."] }, open: [card.ref] },
		]);
		expect(await h.runtime.heldActions(room)).toBeUndefined();
		expect(await h.runtime.hasHeldActions(room)).toBe(true);
		f.core.setResponses([fauxAssistantMessage("Still here.")]);
		await h.router.handle(message(room, "yes, run it"));
		expect(f.effects).toHaveLength(0);
		expect(h.judged).toEqual([]);
		expect(h.turns[1]?.confirmed).toBeUndefined();
		const counts = [f.state.models, f.state.judgments];
		const decision = press(card);
		await Promise.all([
			h.api.decide(sam, decision),
			h.api.decide(sam, decision),
		]);
		await f.queue.run(room, async () => {});
		expect(f.effects).toHaveLength(1);
		expect((await h.api.read(sam, card.ref))?.phase).toBe("succeeded");
		expect(await h.runtime.hasHeldActions(room)).toBe(false);
		expect([f.state.models, f.state.judgments]).toEqual(counts);
		expect(h.ended).toEqual(["ok", "ok"]);
		expect(h.posts).toHaveLength(2);
	});
	test("each actual seat gets its own turn, even a second turn for the same member", async () => {
		await fx.team.createGroup({
			name: "crew",
			displayName: "Crew",
			members: ["infra", "doctor"],
		});
		const f = await make(),
			h = setup(f);
		h.script(1, "@doctor over to you", "@infra your turn", "Waiting.");
		await h.router.handle(message(group, "@infra please deliver"));
		const sessions = ["infra", "doctor", "infra"].map<ChannelKey>(
			(name) => `agentgroup:desk.group.crew.${name}`,
		);
		expect(h.turns.map((t) => t.agent?.session)).toEqual(sessions);
		expect(h.calls.map((c) => c.session)).toEqual(sessions);
		expect(h.hooks.every((i) => i.kind === "group")).toBe(true);
		expect(new Set(h.calls.map((c) => c.turnId)).size).toBe(3);
		expect(new Set(h.turns.map((t) => t.approvalOrigin))).toEqual(
			new Set(h.origins),
		);
		expect(h.origins).toHaveLength(3);
		expect(h.posts.map((p) => p.open.length)).toEqual([1, 2, 3]);
		expect(h.posts.every((p) => !p.reply.scheduledApprovals)).toBe(true);
		const cards = await h.api.list(sam);
		const a = required(cards.find((c) => c.presenter === "doctor"));
		expect((await h.api.stop(sam, stop(a)))?.phase).toBe("cancelled");
		expect((await h.api.list(sam)).map((c) => c.presenter)).toEqual([
			"infra",
			"infra",
		]);
		f.core.setResponses([fauxAssistantMessage("No action.")]);
		await h.router.handle(message(group, "@doctor yes"));
		expect(h.turns.map((t) => t.agent?.name)).toEqual([
			"infra",
			"doctor",
			"infra",
			"doctor",
		]);
		expect(h.judged).toEqual([]);
		expect(f.effects).toHaveLength(0);
	});
	test("a checked firing shares exact locators on its original reply, never interactive grace", async () => {
		const f = await make(),
			h = setup(f);
		let grace = 0;
		f.state.grace = async () => {
			grace++;
			return undefined;
		};
		h.api.occasion("schedule", async (_, call) =>
			call.turnId === scheduled.turnId &&
			call.occasion?.proof === occasion.proof
				? { current: () => true }
				: undefined,
		);
		const chosen = h.surfaces.approvals?.({
			channel: room,
			speaker: requester,
			kind: "schedule",
			turnId: scheduled.turnId,
			occasion,
		});
		h.script();
		const turn: BackgroundTurn = {
			...scheduled,
			approval: { ...required(chosen), occasion, originalReply: true },
		};
		expect(await h.router.background(turn)).toEqual({ status: "ran" });
		expect(h.calls).toMatchObject([
			{ turnId: scheduled.turnId, occasion, speaker: requester, session: room },
		]);
		expect(h.turns[0]).toMatchObject({
			unattended: true,
			timeLimitMs: 60000,
			speaker: requester,
		});
		expect(h.turns[0]?.interactive).toBeUndefined();
		expect(h.turns[0]?.byMessage).toBeUndefined();
		expect(grace).toBe(0);
		const card = required((await h.api.list(sam))[0]);
		const { ref, generation } = card;
		expect(h.posts).toHaveLength(1);
		expect(h.posts[0]?.reply.scheduledApprovals).toEqual([{ ref, generation }]);
		expect(h.posts[0]?.open).toEqual([ref]);
		await h.api.decide(sam, press(card));
		await f.queue.run(room, async () => {});
		expect(f.effects).toHaveLength(1);
		expect(h.turns).toHaveLength(1);
		expect(h.posts).toHaveLength(1);
		expect(
			(await h.router.background({ ...turn, channel: group })).status,
		).toBe("skipped");
		expect((await h.router.background({ ...turn, report: true })).status).toBe(
			"skipped",
		);
		expect(h.origins).toHaveLength(1);
	});
	test("without opt-in, the legacy batch and report flags stay separate from schedule text", async () => {
		const f = await make(),
			h = setup(f);
		delete h.surface.approvals;
		h.script();
		await h.router.handle({
			...message(room, "claim:17"),
			...{ approval: h.approval },
		});
		expect((await h.runtime.heldActions(room))?.calls).toHaveLength(1);
		f.core.setResponses([fauxAssistantMessage("Received.")]);
		await h.router.handle(message(room, "yes"));
		expect(h.judged).toEqual(["yes"]);
		expect(h.turns[1]?.confirmed).toBe(true);
		h.surface.approvals = () => h.approval;
		f.core.setResponses([fauxAssistantMessage("Report.")]);
		await h.router.background({
			...scheduled,
			report: true,
			provenance: "handoff",
		});
		expect(h.turns[2]).toMatchObject({
			interactive: true,
			provenance: "handoff",
		});
		expect(h.turns.every((t) => !("approvalOrigin" in t))).toBe(true);
		expect(h.posts.every((p) => !p.reply.scheduledApprovals)).toBe(true);
		expect(h.origins).toEqual([]);
	});
	for (const outcome of ["throw", "stopped", "late shutdown"] as const)
		test(`${outcome} discards once using the settled result`, async () => {
			const f = await make(),
				h = setup(f);
			const actions: string[] = [];
			h.surface.approvals = () => ({
				proof: "test",
				producer: {
					begin() {
						actions.push("begin");
						return {
							commit: async () => {
								actions.push("commit");
							},
							discard: () => {
								actions.push("discard");
							},
						};
					},
				},
			});
			h.runtime.runTurn = async (request) => {
				actions.push(request.approvalOrigin ? "managed" : "legacy");
				if (outcome === "throw") throw new Error("failed run");
				if (outcome === "stopped")
					return { ok: false, error: new Error("stop"), stopped: true };
				await required(currentRecord()).leave();
				return { ok: true, text: "Late." };
			};
			await h.router.handle(message(room, "start"));
			expect(actions).toEqual(["begin", "managed", "discard"]);
			expect(h.ended).toEqual([outcome === "throw" ? "failed" : "stopped"]);
			expect(h.posts[0]?.reply.chunks).toEqual([
				outcome === "throw"
					? messages().failureNotice
					: messages().stoppedNotice,
			]);
		});
	for (const failure of ["denied", "lost reply", "one live sibling"] as const)
		test(`${failure}: warn on the original reply without replay or text release`, async () => {
			const f = await make(),
				h = setup(f);
			const partial = failure === "one live sibling";
			const withdraw = new AbortController();
			const published: string[] = [];
			let prompts = 0;
			f.state.grace = async () => {
				const n = ++prompts;
				return {
					prompt: `native:${n}`,
					expiresAt: Date.now() + 60000,
					withdraw: n === 2 ? withdraw.signal : undefined,
					published(key) {
						published.push(key.ref);
						if (partial && n === 1) withdraw.abort();
					},
					close() {},
				};
			};
			using hook = commitReplies(f.sql);
			f.state.check = async (event, tx) => {
				if (event.kind !== "publish") return;
				if (failure === "denied") throw new Error("private failure detail");
				if (failure === "lost reply")
					hook.replies.set(tx, async () => {
						throw new Error("lost publication");
					});
			};
			if (partial) {
				h.surface.support = () => ({ lang: "zh-TW" });
				await f.sql`ALTER TABLE approval_operations ADD CONSTRAINT reject_withdrawal CHECK (phase <> 'withdrawn') NOT VALID`;
			}
			try {
				h.script(partial ? 2 : 1);
				await h.router.handle(message(room, "deliver"));
			} finally {
				if (partial)
					await f.sql`ALTER TABLE approval_operations DROP CONSTRAINT reject_withdrawal`;
			}
			expect(h.posts).toHaveLength(1);
			const notice = partial
				? catalogFor("zh-TW").approvalPublicationUnknown
				: "I couldn't verify which approval requests were published. Check their current status before repeating any action.";
			if (partial) expect(notice).toMatch(/\p{Script=Han}/u);
			expect(h.posts[0]?.reply.chunks.join("")).toBe(`${notice}\n\nWaiting.`);
			expect(h.posts[0]?.open).toEqual(published);
			expect(h.origins[0]?.published?.().map((key) => key.ref)).toEqual(
				published,
			);
			expect(h.origins).toHaveLength(1);
			expect(h.ended).toEqual(["ok"]);
			expect(h.calls).toHaveLength(partial ? 2 : 1);
			expect(published).toHaveLength(partial ? 1 : 0);
			expect(await h.runtime.heldActions(room)).toBeUndefined();
			expect(await h.runtime.hasHeldActions(room)).toBe(partial);
			if (partial) {
				const card = required((await h.api.list(sam))[0]);
				expect(card.ref).toBe(required(published[0]));
				await h.api.decide(sam, press(card));
				await f.queue.run(room, async () => {});
				expect((await h.api.read(sam, card.ref))?.phase).toBe("succeeded");
			}
			expect(f.effects).toHaveLength(partial ? 1 : 0);
			expect(h.judged).toEqual([]);
			expect(h.turns).toHaveLength(1);
		});
	test("even a failed delivery cannot re-commit, discard or retry a settled run", async () => {
		const h = setup(await make());
		const events: string[] = [];
		h.surface.approvals = () => ({
			proof: "test",
			producer: {
				begin() {
					events.push("begin");
					return {
						async commit() {
							await Promise.resolve();
							events.push("committed");
						},
						discard() {
							events.push("discard");
						},
					};
				},
			},
		});
		h.runtime.runTurn = async () => {
			events.push("ran");
			return { ok: true, text: "Waiting." };
		};
		h.surface.sendReply = async () => {
			events.push("post");
			throw new Error("unavailable");
		};
		await h.router.handle(message(room, "start"));
		expect(events).toEqual(["begin", "ran", "committed", "post"]);
		expect(h.ended).toEqual(["ok"]);
	});
	test("a broken producer cannot downgrade a turn to legacy confirmation", async () => {
		const h = setup(await make());
		h.surface.approvals = () => ({
			proof: "test",
			producer: {
				begin() {
					throw new Error("invalid proof");
				},
			},
		});
		h.script();
		await h.router.handle(message(room, "start"));
		expect(h.turns).toEqual([]);
		expect(h.ended).toEqual(["failed"]);
		expect(await h.runtime.heldActions(room)).toBeUndefined();
	});
	test("a schedule with no reply never gets a second, synthetic notification", async () => {
		const f = await make(),
			h = setup(f);
		h.api.occasion("schedule", async () => ({ current: () => true }));
		h.script(1, "");
		const turn: BackgroundTurn = {
			...scheduled,
			approval: { ...h.approval, occasion, originalReply: true },
		};
		expect(await h.router.background(turn)).toEqual({ status: "ran" });
		expect(h.origins).toHaveLength(1);
		expect(h.posts).toEqual([]);
		expect(await h.api.list(sam)).toHaveLength(1);
	});
	test("an unclosed display block cannot swallow the publication notice", async () => {
		const f = await make(),
			h = setup(f);
		f.state.valid = false;
		h.script(1, "Waiting.\n\n```mermaid\nflowchart TD\n A-->B");
		await h.router.handle(message(room, "deliver"));
		const text = h.posts[0]?.reply.chunks.join("");
		expect(text).toContain(messages().approvalPublicationUnknown);
		expect(text).toContain("Waiting.");
	});
	test("a source cannot opt the running turn into reply attachments after it began", async () => {
		const f = await make(),
			h = setup(f);
		const binding: NonNullable<BackgroundTurn["approval"]> = {
			...h.approval,
			occasion,
		};
		h.api.occasion("schedule", async () => ({ current: () => true }));
		const run = h.runtime.runTurn;
		h.runtime.runTurn = async (request) => {
			const result = await run(request);
			Object.assign(binding, { originalReply: true });
			return result;
		};
		h.script();
		await h.router.background({ ...scheduled, approval: binding });
		expect(binding.originalReply).toBe(true);
		expect(h.posts[0]?.open).toHaveLength(1);
		expect(h.posts[0]?.reply.scheduledApprovals).toBeUndefined();
	});
	test("Stop during real grace cancels the run and publishes no staged decision", async () => {
		const f = await make(),
			h = setup(f);
		let stopped = false;
		f.state.grace = async () => {
			stopped = h.router.stop(room);
			return undefined;
		};
		h.script();
		await h.router.handle(message(room, "start"));
		expect(stopped).toBe(true);
		expect(h.ended).toEqual(["stopped"]);
		expect(h.posts[0]?.reply.chunks).toEqual([messages().stoppedNotice]);
		expect(await h.api.list(sam)).toEqual([]);
		expect(await h.runtime.hasHeldActions(room)).toBe(false);
		expect(f.effects).toEqual([]);
	});
	test("the task writer alone decides the staged origin after its history commit", async () => {
		const f = await make(true, true),
			h = setup(f);
		const taskId = crypto.randomUUID();
		const scope = {
			name: "infra",
			session: f.key,
			home: f.key,
			task: { taskId, conversationId: f.key.split(":")[1] as string },
		};
		const producer = h.api.register({ ...f.source, name: "task-writer" });
		const turnId = crypto.randomUUID();
		const approvalOrigin = producer.begin({ turnId, proof: "request:1" });
		h.script();
		const barrier = Promise.withResolvers<void>();
		const answer = h.team.answerTask(
			fx.store.activeAgent("infra"),
			scope,
			{ speaker: requester, messages: 0 },
			"deliver",
			{ confirmed: undefined, taskFiles: true, approvalOrigin },
			undefined,
			barrier.promise,
		);
		expect(h.turns).toEqual([]);
		barrier.resolve();
		const result = await answer;
		expect(result.ok).toBe(true);
		expect(h.turns[0]?.approvalOrigin).toBe(approvalOrigin);
		expect(await h.runtime.hasHeldActions(f.key)).toBe(true);
		expect(await h.runtime.heldActions(f.key)).toBeUndefined();
		await f.sql.begin(async (tx) => {
			await tx`CREATE TABLE task_test_history AS SELECT ${turnId}::text AS turn_id`;
			expect(await h.api.list(sam)).toEqual([]);
		});
		await approvalOrigin.commit();
		expect(await h.api.list(sam)).toHaveLength(1);
		expect(h.posts).toHaveLength(0);
	});
});
