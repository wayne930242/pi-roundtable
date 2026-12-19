import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { HeldCall } from "../domain/conversation.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { PromptWait } from "../interactions/prompts.ts";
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
import { approverOf } from "./extensions/gate-refusals.ts";
import { CONFIRMATION_TTL_MS } from "./extensions/held-calls.ts";

const tool = "deliver_bundle";
const same = ["a", "b"];
const other = ["b", "a"];
const peer = { ...requester, id: "desk:9", principalId: "kai", name: "Kai" };
const linked = { ...requester, id: "second:7" };
type Fixture = Awaited<ReturnType<ReturnType<typeof managedFixture>>>;

async function offer(
	f: Fixture,
	speaker: Speaker,
	path: "legacy" | "managed",
	options: {
		interactive?: boolean;
		confirmed?: boolean;
		confirmedCalls?: HeldCall[];
		calls?: string[][];
	} = {},
) {
	const { calls = [same], ...flags } = options;
	const origin =
		path === "managed"
			? f
					.service()
					.register({
						...f.source,
						name: crypto.randomUUID(),
						resolve: (call) => ({
							...required(f.source.resolve(call)),
							requesterPrincipalId: call.speaker.principalId,
						}),
					})
					.begin({ turnId: crypto.randomUUID(), proof: "request:1" })
			: undefined;
	let answer = "",
		prompt = "";
	f.core.setResponses([
		(context) => {
			prompt = JSON.stringify(context.messages.at(-1));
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
	const result = await f.runtime().runTurn({
		channel: f.key,
		speaker,
		byMessage: true,
		...flags,
		approvalOrigin: origin,
		interim: { post: async () => ({ edit: async () => {} }) },
		selection: { id: "deliver", tools: [tool], groups: ["extra"] },
		text: "Please deliver.",
	});
	expect(result.ok).toBe(true);
	return { answer, prompt, origin, commit: () => origin?.commit() };
}

function stored(f: Fixture, speaker = requester, age = 0) {
	return f.confirmations.save(f.key, {
		selectionId: "original",
		heldAt: new Date(Date.now() - age),
		speakerId: speaker.id,
		principalId: speaker.principalId,
		calls: [
			{
				tool,
				input: JSON.stringify({ items: same }),
				action: "private-canary",
				speakerOnly: true,
			},
		],
	});
}

async function rows(f: Fixture) {
	const rows: { phase: string }[] =
		await f.sql`SELECT phase FROM approval_operations WHERE scope_id=${f.key}`;
	return rows.map((r) => r.phase);
}

describeDb(
	"legacy and managed approval authority share one conversation",
	() => {
		const create = managedFixture();
		async function make(unnamed = false) {
			const seen = {
				auto: 0,
				yolo: false,
				grace: 0,
				by: undefined as Speaker | undefined,
				waits: [] as (PromptWait | undefined)[],
			};
			const f = await create(
				true,
				false,
				false,
				{
					prompts: () => ({
						async ask() {
							return undefined;
						},
						async confirm(
							_title,
							_message,
							_signal,
							_tier,
							wait,
							_details,
							options,
						) {
							seen.waits.push(wait);
							if (!seen.by) return "pending";
							options?.approvedBy?.(required(approverOf(seen.by)));
							options?.approvedPrompt?.("real-card");
							return "approved";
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
			f.state.grace = async () => {
				seen.grace++;
				return undefined;
			};
			f.state.named = async () => [
				sam.principalId,
				ada.principalId,
				peer.principalId,
			];
			return { f, seen };
		}
		for (const cold of [false, true])
			for (const speaker of [owner, peer])
				test(`${cold ? "restored" : "live"} legacy reservation vetoes managed presentation by ${speaker.tier}`, async () => {
					const { f, seen } = await make();
					await offer(f, requester, "legacy", { interactive: cold });
					const before = structuredClone(
						required(await f.runtime().heldActions(f.key)),
					);
					if (cold) f.restart();
					const denied = await offer(f, speaker, "managed", {
						interactive: true,
						confirmed: true,
					});
					await denied.commit();
					expect([seen.grace, await rows(f), f.effects.length]).toEqual([
						0,
						[],
						0,
					]);
					expect(denied.prompt + denied.answer).not.toMatch(
						/Deliver the bundle|Waiting for a decision|Sam/,
					);
					expect(await f.runtime().heldActions(f.key)).toEqual(before);
					seen.by = linked;
					await offer(
						f,
						linked,
						"legacy",
						cold
							? { interactive: true }
							: { confirmed: true, confirmedCalls: before.calls },
					);
					expect(
						f.effects.map((effect) => effect.turn.approvedBy?.speakerId),
					).toEqual([linked.id]);
				});
		for (const policy of ["free", "auto"])
			test(`old reservation still applies when managed policy becomes ${policy}`, async () => {
				const { f, seen } = await make(true);
				await stored(f);
				f.state.held = seen.yolo = policy === "auto";
				f.state.speakerOnly = false;
				const attempt = await offer(f, owner, "managed", {
					calls: [same, other],
				});
				await attempt.commit();
				expect(f.effects.map((e) => e.items)).toEqual([other]);
				expect(seen.auto).toBe(Number(seen.yolo));
				expect(attempt.answer + attempt.prompt).not.toContain("private-canary");
			});
		test("seed 429: only the unrelated call runs across cold restores; the original clock never moves", async () => {
			const { f } = await make();
			await stored(f);
			const before = structuredClone(await f.runtime().heldActions(f.key));
			f.state.held = false;
			let seed = 429;
			for (let n = 0; n < 8; n++) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				const bits = seed >>> 16;
				if (bits & 1) f.restart();
				const distinct = ["a", `b\u0000\n🧭${bits}`];
				const attempt = await offer(
					f,
					bits & 2 ? owner : peer,
					bits & 4 ? "managed" : "legacy",
					{
						calls: bits & 8 ? [same, distinct] : [distinct, same],
					},
				);
				await attempt.commit();
				expect(f.effects).toHaveLength(n + 1);
				expect(f.effects.at(-1)?.items).toEqual(distinct);
				expect(await f.runtime().heldActions(f.key)).toEqual(before);
			}
		});
		for (const actor of [owner, requester])
			for (const original of [owner, requester])
				test(`ordinary managed card: requester ${original.name}, actual approver ${actor.name} under Sam's new legacy hold`, async () => {
					const { f } = await make();
					f.state.speakerOnly = false;
					await (await offer(f, original, "managed")).commit();
					const api = f.service();
					const login = actor === owner ? ada : sam;
					const card = required((await api.list(login))[0]);
					f.state.speakerOnly = true;
					await offer(f, requester, "legacy");
					const snapshot = structuredClone(
						await f.runtime().heldActions(f.key),
					);
					f.state.speakerOnly = false;
					const list = await api.list(login);
					const read = await api.read(login, card.ref);
					const result = await api.decide(login, press(card));
					await f.drain();
					const allowed = original === requester && actor === requester;
					expect([
						list.length,
						!!read,
						result?.phase,
						f.effects.length,
					]).toEqual(
						allowed ? [1, true, "queued", 1] : [0, false, undefined, 0],
					);
					expect(await f.runtime().heldActions(f.key)).toEqual(snapshot);
					if (!allowed)
						expect((await api.stop(login, stop(card)))?.phase).toBe(
							"cancelled",
						);
				});
		test("a restored legacy reservation vetoes reissue even when the predecessor's policy is live", async () => {
			const { f } = await make();
			const first = required((await f.issue())[0]);
			expect((await f.service().stop(sam, stop(first)))?.phase).toBe(
				"cancelled",
			);
			await stored(f, owner);
			f.restart();
			expect(await f.service().reissue(sam, first)).toBeUndefined();
			expect(await rows(f)).toEqual(["cancelled"]);
			expect((await f.runtime().heldActions(f.key))?.principalId).toBe(
				owner.principalId,
			);
		});
		test("a cold legacy reservation also vetoes an otherwise valid personal managed decision", async () => {
			const { f } = await make();
			const first = required((await f.issue())[0]);
			await stored(f, owner);
			f.restart();
			const api = f.service();
			const read = await api.read(sam, first.ref);
			const answer = await api.decide(sam, press(first));
			await f.drain();
			expect([!!read, !!answer, f.effects.length]).toEqual([false, false, 0]);
			expect((await api.stop(sam, stop(first)))?.phase).toBe("cancelled");
		});
		test("ordinary stage rechecks a legacy reservation acquired after capture, before publishing", async () => {
			const { f } = await make();
			f.state.speakerOnly = false;
			const staged = await offer(f, owner, "managed");
			f.state.speakerOnly = true;
			await offer(f, requester, "legacy");
			f.state.speakerOnly = false;
			await staged.commit();
			expect(await rows(f)).toEqual([]);
			expect(staged.origin?.published?.()).toEqual([]);
			expect((await f.runtime().heldActions(f.key))?.principalId).toBe(
				requester.principalId,
			);
		});
		test("queued approval cannot spend after an intervening personal legacy request", async () => {
			const { f } = await make();
			f.state.speakerOnly = false;
			const card = required((await f.issue())[0]);
			const release = Promise.withResolvers<void>();
			const busy = f.queue.run(f.key, () => release.promise);
			try {
				expect((await f.service().decide(ada, press(card)))?.phase).toBe(
					"queued",
				);
				f.state.speakerOnly = true;
				await offer(f, requester, "legacy");
				f.state.speakerOnly = false;
			} finally {
				release.resolve();
				await busy;
				await f.drain();
			}
			expect(f.effects).toHaveLength(0);
			expect((await f.runtime().heldActions(f.key))?.calls).toHaveLength(1);
		});
		test("a managed hold checks the original requester as well as the actual actor on an older ordinary card", async () => {
			const { f } = await make();
			f.state.speakerOnly = false;
			await (await offer(f, owner, "managed")).commit();
			const older = required((await f.service().list(sam))[0]);
			f.state.speakerOnly = true;
			const fresh = required((await f.issue())[0]);
			f.state.speakerOnly = false;
			const decision = await f.service().decide(sam, press(older));
			await f.drain();
			expect([!!decision, f.effects.length]).toEqual([false, 0]);
			f.state.speakerOnly = true;
			expect(await f.service().read(sam, fresh.ref)).toEqual(fresh);
		});
		for (const first of ["managed", "legacy"])
			test(`declining the ${first} card preserves the identical sibling and its deadline`, async () => {
				const { f, seen } = await make();
				const card = required((await f.issue())[0]);
				await offer(f, linked, "legacy", { interactive: true });
				const original = structuredClone(
					required(await f.runtime().heldActions(f.key)),
				);
				const wait = required(seen.waits[0]);
				const decline = () =>
					wait.late({
						kind: "approval",
						by: requester.name,
						approved: false,
						approvedBy: approverOf(requester),
					});
				if (first === "legacy") expect(decline()).toContain("declined");
				else
					expect(
						(await f.service().decide(sam, press(card, "decline")))?.phase,
					).toBe("declined");
				f.state.held = false;
				await (
					await offer(f, owner, first === "legacy" ? "legacy" : "managed")
				).commit();
				expect(f.effects).toHaveLength(0);
				f.state.held = true;
				if (first === "legacy")
					expect(await f.service().read(sam, card.ref)).toEqual(card);
				else {
					expect(await f.runtime().heldActions(f.key)).toEqual(original);
					expect(decline()).toContain("declined");
				}
			});
		test("only the exact personal calls submitted to the text judge can be released", async () => {
			const { f } = await make();
			await stored(f);
			const original = required(await f.runtime().heldActions(f.key));
			const judged = {
				...required(original.calls[0]),
				action: "earlier-description",
			};
			const veto = await offer(f, linked, "legacy", {
				confirmed: true,
				confirmedCalls: [judged],
			});
			expect(veto.prompt).not.toContain("private-canary");
			expect(f.effects).toHaveLength(0);
			expect(await f.runtime().heldActions(f.key)).toEqual(original);
			await offer(f, linked, "legacy", {
				confirmed: true,
				confirmedCalls: structuredClone(original.calls),
			});
			expect(f.effects).toHaveLength(1);
		});
		test("every matching legacy request must allow the speaker, not only the first", async () => {
			const { f } = await make();
			await stored(f);
			const original = required(await f.confirmations.load(f.key));
			const second = {
				...required(original.calls[0]),
				originalPrincipalId: owner.principalId,
			};
			await f.confirmations.save(f.key, {
				...original,
				calls: [...original.calls, second],
			});
			f.state.held = false;
			await (await offer(f, requester, "managed")).commit();
			expect(f.effects).toHaveLength(0);
			expect((await f.runtime().heldActions(f.key))?.calls).toHaveLength(2);
		});
		test("the original 24-hour cutoff releases a cold reservation", async () => {
			const { f } = await make();
			await stored(f, requester, CONFIRMATION_TTL_MS);
			f.state.held = false;
			await (await offer(f, owner, "managed")).commit();
			expect(f.effects).toHaveLength(1);
		});
		test("a prior ordinary text grant without a verified requester cannot release a newly personal call", async () => {
			const { f } = await make();
			await f.confirmations.save(f.key, {
				selectionId: "original",
				heldAt: new Date(),
				calls: [
					{ tool, input: JSON.stringify({ items: same }), action: "original" },
				],
			});
			await offer(f, owner, "legacy", { confirmed: true });
			expect(f.effects).toHaveLength(0);
		});
	},
);
