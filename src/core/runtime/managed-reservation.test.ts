import { expect, spyOn, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { SQL } from "bun";
import type { Speaker } from "../identity/speakers.ts";
import type { ApprovedBy, PromptWait } from "../interactions/prompts.ts";
import { DEFAULT_AUTONOMY } from "../modes/autonomy.ts";
import { describeDb } from "../testing/database.ts";
import {
	ada,
	managedFixture,
	owner,
	press,
	requester,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { InterimPoster } from "./interim-text.ts";

const tool = "deliver_bundle";
const same = ["a", "b"];
const different = ["b", "a"];
const member = { ...requester, principalId: "kai", id: "desk:9", name: "Kai" };
const barrier = () => Promise.withResolvers<void>();

type Fixture = Awaited<ReturnType<ReturnType<typeof managedFixture>>>;
interface Offer {
	via?: "legacy" | "managed";
	speaker?: Speaker;
	interactive?: boolean;
	confirmed?: boolean;
	calls?: string[][];
	channel?: `desk:${string}`;
	peer?: ReturnType<Fixture["peer"]>;
}

// Resolve each authentic speaker independently. Never invalidate the first
// source, actor, audience or history just to make the other person's request.
async function offer(f: Fixture, options: Offer = {}) {
	const {
		via,
		speaker = owner,
		calls = [same],
		interactive,
		confirmed,
		channel = f.key,
		peer,
	} = options;
	const service = peer?.service ?? f.service();
	const runtime = peer?.runtime ?? f.runtime();
	const origin =
		via === "legacy"
			? undefined
			: service
					.register({
						...f.source,
						name: crypto.randomUUID(),
						resolve: (call) => ({
							...required(f.source.resolve(call)),
							requesterPrincipalId: call.speaker.principalId,
						}),
					})
					.begin({ turnId: crypto.randomUUID(), proof: "request:1" });
	let answer = "",
		input = "";
	f.core.setResponses([
		(context) => {
			input = JSON.stringify(context.messages.at(-1));
			return fauxAssistantMessage(
				calls.map((items) => fauxToolCall(tool, { items })),
				{ stopReason: "toolUse" },
			);
		},
		(context) => {
			answer = JSON.stringify(context.messages.slice(-calls.length));
			return fauxAssistantMessage("Done.");
		},
	]);
	const result = await runtime.runTurn({
		channel,
		speaker,
		byMessage: true,
		interactive,
		confirmed,
		interim: { post: async () => ({ edit: async () => {} }) },
		selection: { id: "deliver", tools: [tool], groups: ["extra"] },
		text: confirmed ? "Confirm." : "Please deliver.",
		approvalOrigin: origin,
	});
	expect(result.ok).toBe(true);
	return { origin, input, answer, commit: () => origin?.commit() };
}

async function rows(f: Fixture): Promise<{ ref: string; phase: string }[]> {
	return f.sql`SELECT ref,phase FROM approval_operations WHERE scope_id=${f.key} ORDER BY ref`;
}

describeDb("a managed personal request reserves only its operation", () => {
	const create = managedFixture();
	async function make(unnamed = false) {
		const seen = { prompts: 0, grace: 0, auto: 0, yolo: false };
		const f = await create(
			true,
			false,
			false,
			{
				prompts: () => ({
					async confirm() {
						seen.prompts++;
						return "expired";
					},
					async ask() {
						return undefined;
					},
				}),
				modes: {
					peek: () => ({ yolo: seen.yolo, longRunning: false }),
					autoApproved: () => {
						seen.auto++;
					},
				},
				autonomy: {
					...DEFAULT_AUTONOMY,
					yolo: { allow: [`tool:${tool}`], card: [] },
				},
			},
			unnamed,
		);
		f.state.named = async () => [
			sam.principalId,
			ada.principalId,
			member.principalId,
		];
		f.state.grace = async () => {
			seen.grace++;
			return undefined;
		};
		return { f, seen };
	}
	for (const cold of [false, true])
		for (const via of ["managed", "legacy"] as const)
			test(`${cold ? "cold" : "live"} ${via}: neither an owner nor a peer gets a second offer or effect`, async () => {
				const { f, seen } = await make();
				const first = required((await f.issue())[0]);
				expect(await f.service().decide(ada, press(first))).toBeUndefined();
				if (cold) f.restart();
				for (const speaker of [owner, member]) {
					const attempt = await offer(f, { via, speaker, interactive: true });
					await attempt.commit();
					expect([seen.grace, seen.prompts]).toEqual([0, 0]);
					expect(attempt.answer).not.toContain(first.ref);
					expect(attempt.answer).not.toContain("Sam");
				}
				await (await offer(f, { via })).commit();
				await offer(f, { via: "legacy", confirmed: true });
				expect(f.runtime().pendingConfirmation(f.key)).toBeUndefined();
				expect(await rows(f)).toEqual([{ ref: first.ref, phase: "open" }]);
				expect(await f.service().list(ada)).toEqual([]);
				expect(await f.service().read(sam, first.ref)).toEqual(first);
				expect(f.effects).toEqual([]);
				expect((await f.service().decide(sam, press(first)))?.phase).toBe(
					"queued",
				);
				await f.drain();
				expect(f.effects.map((e) => e.turn.approvedBy?.principalId)).toEqual([
					sam.principalId,
				]);
			});
	for (const via of ["managed", "legacy"] as const) {
		for (const path of ["auto", "unheld"])
			test(`${via}: policy drift to ${path} doesn't spend or count the reserved call`, async () => {
				const { f, seen } = await make(true);
				const first = required((await f.issue())[0]);
				f.state.speakerOnly = false;
				f.state.held = seen.yolo = path === "auto";
				await (await offer(f, { via, calls: [same, different] })).commit();
				expect(f.effects.map((e) => e.items)).toEqual([different]);
				expect(seen.auto).toBe(Number(seen.yolo));
				expect(await rows(f)).toEqual([{ ref: first.ref, phase: "open" }]);
				f.state.held = f.state.speakerOnly = true;
				expect((await f.service().stop(sam, stop(first)))?.phase).toBe(
					"cancelled",
				);
			});
		test(`${via}: mixed batch only offers the unrelated input`, async () => {
			const { f } = await make();
			const first = required((await f.issue())[0]);
			await (await offer(f, { via, calls: [same, different] })).commit();
			if (via === "legacy") {
				expect(
					f
						.runtime()
						.pendingConfirmation(f.key)
						?.calls.map((c) => c.input),
				).toEqual([JSON.stringify({ items: different })]);
				await offer(f, { via, confirmed: true, calls: [different] });
			} else {
				const mine = await f.service().list(ada);
				expect(mine).toHaveLength(1);
				await f.service().decide(ada, press(required(mine[0])));
				await f.drain();
			}
			expect(f.effects.map((e) => e.items)).toEqual([different]);
			expect(await f.service().list(sam)).toEqual([first]);
		});
	}
	test("a prior text batch reveals and releases only the unreserved call", async () => {
		const { f } = await make();
		await f.issue();
		await f.confirmations.save(f.key, {
			// The control becomes personal on replay: its original requester must be known.
			principalId: owner.principalId,
			selectionId: "deliver",
			heldAt: new Date(),
			calls: [
				{
					tool,
					input: JSON.stringify({ items: same }),
					action: "foreign-only-canary",
				},
				{
					tool,
					input: JSON.stringify({ items: different }),
					action: "safe-control",
				},
			],
		});
		f.restart();
		const reply = await offer(f, {
			via: "legacy",
			confirmed: true,
			calls: [same, different],
		});
		expect(reply.input).toContain("safe-control");
		expect(reply.input).not.toContain("foreign-only-canary");
		expect(f.effects.map((e) => e.items)).toEqual([different]);
	});
	test("simultaneous reissues with distinct predecessors produce one winner", async () => {
		const { f } = await make();
		const api = f.service();
		const a = required((await f.issue())[0]);
		await api.stop(sam, stop(a));
		await (await offer(f)).commit();
		const b = required((await api.list(ada))[0]);
		await api.stop(ada, stop(b));
		const both = barrier();
		let entered = 0;
		f.state.check = async (event) => {
			if (event.kind !== "reissue") return;
			if (++entered === 2) both.resolve();
			await both.promise;
		};
		const results = await Promise.all([
			api.reissue(sam, a),
			api.reissue(ada, b),
		]);
		expect((await rows(f)).filter((row) => row.phase === "open")).toHaveLength(
			1,
		);
		expect(results.filter(Boolean)).toHaveLength(1);
	});
	test("a new surface of the same principal is independent; an unrelated room is free", async () => {
		const { f } = await make();
		const first = required((await f.issue())[0]);
		await (
			await offer(f, { speaker: { ...requester, id: "second:7" } })
		).commit();
		const second = required(
			(await f.service().list(sam)).find((c) => c.ref !== first.ref),
		);
		const channel = `desk:${crypto.randomUUID()}` as const;
		await offer(f, { via: "legacy", channel });
		expect(f.runtime().pendingConfirmation(channel)?.calls).toHaveLength(1);
		for (const card of [first, second]) {
			await f.service().decide(sam, press(card));
			await f.drain();
		}
		expect(f.effects.map((e) => e.turn.speaker?.id)).toEqual([
			requester.id,
			"second:7",
		]);
	});
	test("a non-personal operation reserves nothing", async () => {
		const { f } = await make();
		f.state.speakerOnly = false;
		await f.issue();
		await (await offer(f)).commit();
		expect(await f.service().list(ada)).toHaveLength(2);
	});
	test("named exclusions still constrain the original principal on a new route", async () => {
		const { f } = await make();
		f.state.named = async () => [ada.principalId];
		expect(await f.issue()).toEqual([]);
		expect(await rows(f)).toHaveLength(1);
		f.state.held = false;
		await offer(f, { via: "legacy", speaker: requester });
		expect(f.effects).toEqual([]);
	});
	for (const end of ["decline", "stop", "approve", "expiry"])
		test(`${end}: a genuine end permits a fresh operation`, async () => {
			const { f } = await make();
			const first = required((await f.issue())[0]);
			if (end === "stop") await f.service().stop(sam, stop(first));
			else if (end === "expiry") {
				// Move the original interval behind PostgreSQL's clock, not the test timeout.
				const [row] =
					await f.sql`SELECT binding FROM approval_operations WHERE ref=${first.ref}`;
				const binding = JSON.parse(row.binding);
				binding.heldAt = Date.now() - 86_400_001;
				binding.expiresAt = binding.heldAt + 86_400_000;
				await f.sql`UPDATE approval_operations SET binding=${JSON.stringify(binding)},expires_at=${new Date(binding.expiresAt)} WHERE ref=${first.ref}`;
				expect((await f.service().read(sam, first.ref))?.phase).toBe("expired");
			} else
				await f
					.service()
					.decide(sam, press(first, end === "approve" ? "approve" : "decline"));
			await f.drain();
			await (await offer(f)).commit();
			const card = required((await f.service().list(ada))[0]);
			expect(card.ref).not.toBe(first.ref);
			expect(await f.service().reissue(sam, first)).toBeUndefined();
			expect(await f.service().list(ada)).toEqual([card]);
		});
	test("queued until the original completes, even after the card disappears", async () => {
		const { f } = await make();
		const first = required((await f.issue())[0]);
		const release = barrier();
		const busy = f.queue.run(f.key, () => release.promise);
		try {
			expect((await f.service().decide(sam, press(first)))?.phase).toBe(
				"queued",
			);
			await (await offer(f)).commit();
			expect(await f.service().list(ada)).toEqual([]);
		} finally {
			release.resolve();
			await busy;
			await f.drain();
		}
		expect(f.effects).toHaveLength(1);
	});
	test("an independent pool cannot pass a live staged request, and discard frees it", async () => {
		const { f, seen } = await make();
		const staged = await f.stage();
		const db = new SQL(f.url, { max: 2 });
		try {
			const peer = f.peer(db);
			await (await offer(f, { peer, interactive: true })).commit();
			await offer(f, { peer, via: "legacy", interactive: true });
			expect([seen.grace, seen.prompts]).toEqual([0, 0]);
			expect(await rows(f)).toEqual([]);
			staged.discard();
			await (await offer(f, { peer })).commit();
			expect(await peer.service.list(ada)).toHaveLength(1);
		} finally {
			staged.discard();
			await db.close();
		}
	});
	test("a competitor cannot present during the first writer's source check", async () => {
		const { f, seen } = await make();
		const staged = await f.stage();
		const entered = barrier(),
			release = barrier();
		f.state.check = async (e) => {
			if (e.kind !== "publish") return;
			entered.resolve();
			await release.promise;
		};
		const committing = staged.commit();
		try {
			await entered.promise;
			const second = await offer(f, { peer: f.peer(), interactive: true });
			release.resolve();
			await second.commit();
		} finally {
			release.resolve();
			await committing;
		}
		expect(seen.grace).toBe(0);
		expect(await rows(f)).toHaveLength(1);
		expect(await f.service().list(sam)).toHaveLength(1);
	});
	test("a legacy call past its hook loses the effect if reissue won during the await", async () => {
		const { f } = await make();
		const first = required((await f.issue())[0]);
		await f.service().stop(sam, stop(first));
		const peer = f.peer();
		const entered = barrier(),
			release = barrier();
		f.state.before = async () => {
			entered.resolve();
			await release.promise;
		};
		f.state.held = false;
		const other = offer(f, { via: "legacy", peer });
		try {
			await entered.promise;
			f.state.held = true;
			const fresh = required(await f.service().reissue(sam, first));
			expect(fresh.expiresAt).toBe(first.expiresAt);
		} finally {
			release.resolve();
			await other;
		}
		expect(f.effects).toEqual([]);
	});
	for (const via of ["managed", "legacy"] as const)
		test(`${via}: the last flush before presentation cannot outlive the reservation check`, async () => {
			const { f, seen } = await make();
			const first = required((await f.issue())[0]);
			await f.service().stop(sam, stop(first));
			const entered = barrier(),
				resume = barrier();
			const flush = InterimPoster.prototype.flush;
			const hook = spyOn(
				InterimPoster.prototype,
				"flush",
			).mockImplementationOnce(async function (this: InterimPoster) {
				await flush.call(this);
				entered.resolve();
				await resume.promise;
			});
			f.state.speakerOnly = false;
			const pending = offer(f, { via, interactive: true, peer: f.peer() });
			try {
				await entered.promise;
				f.state.speakerOnly = true;
				expect(await f.service().reissue(sam, first)).toBeDefined();
			} finally {
				resume.resolve();
				hook.mockRestore();
				(await pending).origin?.discard();
			}
			expect([seen.prompts, seen.grace]).toEqual([0, 0]);
		});
	test("an older ordinary card cannot replace or spend a newer personal request", async () => {
		const { f } = await make();
		f.state.speakerOnly = false;
		await (await offer(f)).commit();
		const older = required((await f.service().list(ada))[0]);
		f.state.speakerOnly = true;
		const personal = required((await f.issue())[0]);
		f.state.speakerOnly = false;
		expect(await f.service().read(ada, older.ref)).toBeUndefined();
		expect(await f.service().decide(ada, press(older))).toBeUndefined();
		await f.drain();
		expect(f.effects).toEqual([]);
		f.state.speakerOnly = true;
		expect(await f.service().list(sam)).toEqual([personal]);
	});
	test("a withdrawn native stage no longer reserves the operation before commit", async () => {
		const { f } = await make();
		const cancel = new AbortController();
		f.state.grace = async () => ({
			prompt: "single",
			expiresAt: Date.now() + 60_000,
			withdraw: cancel.signal,
			published() {},
			close() {},
		});
		const stage = await f.stage(1, true);
		await (await offer(f)).commit();
		expect(await rows(f)).toHaveLength(0);
		cancel.abort();
		await (await offer(f)).commit();
		await stage.commit();
		expect(await f.service().list(ada)).toHaveLength(1);
		expect(await f.service().list(sam)).toEqual([]);
	});
	test("seed 437: reorder speakers, payloads and restarts without moving a personal deadline", async () => {
		const { f } = await make();
		const card = required((await f.issue())[0]);
		let seed = 437;
		const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
		const expected: string[][] = [];
		for (let n = 0; n < 12; n++) {
			const bits = next() >>> 16;
			if (bits & 1) f.restart();
			const actor = bits & 2 ? owner : member;
			const extra = ["a", `b\u0000\n\\"é🧭:${bits}`];
			const calls = bits & 4 ? [same, extra] : [extra, same];
			f.state.held = false;
			await (
				await offer(f, {
					speaker: actor,
					via: bits & 8 ? "legacy" : "managed",
					calls,
				})
			).commit();
			f.state.held = true;
			expected.push(extra);
			expect(f.effects.map((e) => e.items)).toEqual(expected);
			expect(await f.service().read(sam, card.ref)).toEqual(card);
		}
	});
	const ownerPress: ApprovedBy = {
		principalId: owner.principalId,
		speakerId: owner.id,
		name: owner.name,
		owner: true,
	};
	const samPress: ApprovedBy = {
		principalId: requester.principalId,
		speakerId: "other:7",
		name: requester.name,
	};
	async function withPress(by: ApprovedBy | undefined, late = false) {
		const cards: { personal: boolean; wait?: PromptWait }[] = [];
		const f = await create(
			true,
			false,
			false,
			{
				prompts: () => ({
					async confirm(
						_title,
						_message,
						_signal,
						_tier,
						wait,
						_details,
						options,
					) {
						cards.push({ personal: options?.speakerOnly === true, wait });
						if (late) return "pending";
						if (by) options?.approvedBy?.(by);
						return "approved";
					},
					async ask() {
						return undefined;
					},
				}),
			},
			!by,
		);
		f.state.named = async () => [requester.principalId, owner.principalId];
		return { f, cards };
	}
	const retry = {
		via: "legacy",
		speaker: requester,
		interactive: true,
	} as const;
	for (const by of [ownerPress, undefined, samPress])
		test(`legacy press by ${by?.principalId ?? "an unidentified person"} is checked independently of the turn speaker`, async () => {
			const { f, cards } = await withPress(by);
			const first = required((await f.issue())[0]);
			f.state.speakerOnly = false;
			// Pi runs sibling tools in parallel. Observe this press before issuing the control.
			await offer(f, retry);
			expect(f.effects).toHaveLength(by === samPress ? 1 : 0);
			await offer(f, { ...retry, calls: [different] });
			expect(f.effects.map((e) => e.items)).toEqual(
				by === samPress ? [same, different] : [different],
			);
			expect(cards.map((c) => c.personal)).toEqual([true, false]);
			f.state.speakerOnly = true;
			expect((await f.service().decide(sam, press(first)))?.phase).toBe(
				"queued",
			);
			await f.drain();
			expect(f.effects.at(-1)?.turn.approvedBy?.principalId).toBe(
				requester.principalId,
			);
		});
	test("an owner's late answer to a reserved legacy prompt produces no confirmation text or release", async () => {
		const { f, cards } = await withPress(ownerPress, true);
		const first = required((await f.issue())[0]);
		f.state.speakerOnly = false;
		await offer(f, retry);
		const wait = required(cards[0]?.wait);
		const reply = {
			kind: "approval" as const,
			approved: true,
			by: owner.name,
			approvedBy: ownerPress,
		};
		expect(wait.late(reply)).toBeUndefined();
		expect(await required(wait.approveLate)(reply)).toBeUndefined();
		await offer(f, { via: "legacy", speaker: owner });
		expect(f.effects).toEqual([]);
		f.state.speakerOnly = true;
		expect(await f.service().read(sam, first.ref)).toEqual(first);
	});
	for (const by of [samPress, undefined, ownerPress])
		test(`a release from before the reservation must still name the requester when spent: ${by?.principalId ?? "anonymous"}`, async () => {
			const { f, cards } = await withPress(by, true);
			f.state.speakerOnly = false;
			await offer(f, retry);
			expect(
				await required(cards[0]?.wait?.approveLate)({
					kind: "approval",
					approved: true,
					by: by?.name ?? "unknown",
					approvedBy: by,
				}),
			).toContain(tool);
			f.state.speakerOnly = true;
			await (await offer(f)).commit();
			expect(await f.service().list(ada)).toHaveLength(1);
			f.state.speakerOnly = false;
			await offer(f, { via: "legacy", speaker: owner });
			expect(f.effects).toHaveLength(by === ownerPress ? 1 : 0);
			expect(
				f.effects.map((e) => e.turn.approvedBy?.principalId),
			).toStrictEqual(by === ownerPress ? [owner.principalId] : []);
		});
	test("a legacy grant is rechecked after a later hook even if the turn speaker is the requester", async () => {
		const { f, cards } = await withPress(ownerPress);
		const first = required((await f.issue())[0]);
		await f.service().stop(sam, stop(first));
		const pending = barrier(),
			release = barrier();
		f.state.before = async () => {
			pending.resolve();
			await release.promise;
		};
		f.state.speakerOnly = false;
		const turn = offer(f, { ...retry, peer: f.peer() });
		try {
			await pending.promise;
			expect(cards.map((c) => c.personal)).toEqual([false]);
			f.state.speakerOnly = true;
			expect(await f.service().reissue(sam, first)).toBeDefined();
		} finally {
			release.resolve();
			await turn;
		}
		expect(f.effects).toEqual([]);
		const { answer } = await turn;
		expect(answer).not.toContain("approved on its card and ran");
		expect(answer).toContain("did not run");
	});
	test("an unrelated ask_user still runs when the managed ledger is unavailable", async () => {
		let asked = 0;
		const f = await create(true, false, false, {
			prompts: () => ({
				async confirm() {
					return "expired";
				},
				async ask() {
					asked++;
					return undefined;
				},
			}),
		});
		await f.issue();
		await f.sql`ALTER TABLE approval_operations RENAME TO unavailable_calls`;
		try {
			f.core.setResponses([
				fauxAssistantMessage(
					[fauxToolCall("ask_user", { questions: [{ question: "Where?" }] })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Done."),
			]);
			const result = await f.runtime().runTurn({
				channel: f.key,
				speaker: owner,
				byMessage: true,
				interactive: true,
				selection: { id: "ask", tools: ["ask_user"], groups: [] },
				text: "Ask me.",
			});
			expect(result.ok).toBe(true);
		} finally {
			await f.sql`ALTER TABLE unavailable_calls RENAME TO approval_operations`;
		}
		expect(asked).toBe(1);
		expect(f.effects).toEqual([]);
	});
	test("a missing ledger is not permission or a diagnostic for the model", async () => {
		const { f, seen } = await make();
		const first = required((await f.issue())[0]);
		await f.sql`ALTER TABLE approval_operations RENAME TO unavailable_calls`;
		try {
			for (const via of ["legacy", "managed"] as const) {
				const result = await offer(f, { via, interactive: true });
				result.origin?.discard();
				expect(result.answer).not.toContain("approval_operations");
			}
			f.state.held = false;
			await offer(f, { via: "legacy" });
		} finally {
			await f.sql`ALTER TABLE unavailable_calls RENAME TO approval_operations`;
		}
		f.state.held = true;
		expect([seen.prompts, seen.grace, f.effects.length]).toEqual([0, 0, 0]);
		expect(await f.service().list(sam)).toEqual([first]);
	});
});
