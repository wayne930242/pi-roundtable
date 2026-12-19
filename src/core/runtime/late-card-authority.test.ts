import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { SQL } from "bun";
import type { Speaker } from "../identity/speakers.ts";
import type { ApprovedBy, PromptWait } from "../interactions/prompts.ts";
import { describeDb } from "../testing/database.ts";
import {
	managedFixture,
	owner,
	press,
	requester,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";

const tool = "deliver_bundle";
const items = ["a", "b"];
const linked: ApprovedBy = {
	principalId: requester.principalId,
	speakerId: "second:7",
	name: requester.name,
};
const other: ApprovedBy = {
	principalId: owner.principalId,
	speakerId: owner.id,
	name: owner.name,
	owner: true,
};
function yes(by?: ApprovedBy) {
	return {
		kind: "approval" as const,
		approved: true,
		by: by?.name ?? "unknown",
		approvedBy: by,
		prompt: "earlier-card",
	};
}

// An old host supplies only late. A checked refusal must never retry that path.
function answer(wait: PromptWait, by?: ApprovedBy, current?: () => boolean) {
	return wait.approveLate
		? wait.approveLate(yes(by), current)
		: wait.late(yes(by));
}

describeDb("legacy approval when the reservation changes after posting", () => {
	const create = managedFixture();
	async function setup(immediate?: ApprovedBy | "cancelled", unnamed = false) {
		const cards: { wait?: PromptWait; personal: boolean }[] = [];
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
						cards.push({ wait, personal: !!options?.speakerOnly });
						if (!immediate) return "pending";
						if (immediate === "cancelled") return immediate;
						options?.approvedBy?.(immediate);
						return "approved";
					},
					async ask() {
						return undefined;
					},
				}),
			},
			unnamed,
		);
		f.state.named = async () => [requester.principalId, owner.principalId];
		async function offer(
			speaker: Speaker,
			interactive = false,
			input = items,
			runtime = f.runtime(),
		) {
			f.state.speakerOnly = false;
			let result = "";
			f.core.setResponses([
				fauxAssistantMessage([fauxToolCall(tool, { items: input })], {
					stopReason: "toolUse",
				}),
				(context) => {
					result = JSON.stringify(context.messages.at(-1));
					return fauxAssistantMessage("Done.");
				},
			]);
			const turn = await runtime.runTurn({
				channel: f.key,
				speaker,
				byMessage: true,
				interactive,
				selection: { id: "deliver", tools: [tool], groups: ["extra"] },
				text: "Please deliver.",
			});
			expect(turn.ok).toBe(true);
			f.state.speakerOnly = true;
			return result;
		}
		async function original(
			speaker = requester,
			input = items,
			runtime = f.runtime(),
		) {
			await offer(speaker, true, input, runtime);
			expect(cards.map((card) => card.personal)).toEqual([false]);
			return required(cards[0]?.wait);
		}
		async function reserve() {
			const card = required((await f.issue())[0]);
			return async () => {
				expect(await f.service().read(sam, card.ref)).toEqual(card);
				expect((await f.service().stop(sam, stop(card)))?.phase).toBe(
					"cancelled",
				);
			};
		}
		return { f, cards, offer, original, reserve };
	}

	for (const retry of [true, false])
		test(`a late owner press cannot be banked ${retry ? "with" : "without"} an intervening retry`, async () => {
			const { f, original, reserve, offer } = await setup();
			const wait = await original();
			const end = await reserve();
			const text = await answer(wait, other);
			if (retry) await offer(owner);
			expect(f.effects).toHaveLength(0);
			expect(f.runtime().pendingConfirmation(f.key)).toBeUndefined();
			await end();
			await offer(owner);
			expect({ effects: f.effects.length, text }).toEqual({
				effects: 0,
				text: undefined,
			});
		});

	test("a synchronous caller cannot announce or bank an unchecked approval", async () => {
		const { f, original, reserve, offer } = await setup();
		const wait = await original();
		const end = await reserve();
		const text: string | undefined = wait.late(yes(other));
		await end();
		await offer(owner);
		expect([text, f.effects.length]).toEqual([undefined, 0]);
	});

	for (const stage of [true, false])
		test(`a separate pool sees a ${stage ? "staged" : "published"} reservation, even on an unnamed card`, async () => {
			const { f, original, reserve, offer } = await setup(undefined, true);
			const pool = new SQL(f.url, { max: 2 });
			try {
				const { runtime } = f.peer(pool);
				const wait = await original(requester, items, runtime);
				const staged = stage ? await f.stage() : undefined;
				const end = staged ? () => staged.discard() : await reserve();
				const text = await answer(wait, stage ? other : undefined);
				await end();
				await offer(owner, false, items, runtime);
				expect([text, f.effects.length]).toEqual([undefined, 0]);
			} finally {
				await pool.close();
			}
		});

	test("the card's original speaker cannot borrow the next turn's identity", async () => {
		const { f, original, reserve, offer } = await setup();
		const wait = await original(owner);
		const end = await reserve();
		const text = await answer(wait, linked);
		await end();
		await offer(requester);
		expect([text, f.effects.length]).toEqual([undefined, 0]);
	});

	test("failure to read reservations is not absence, even when service returns", async () => {
		const { f, original, offer } = await setup();
		const wait = await original();
		await f.sql`ALTER TABLE approval_operations RENAME TO unavailable_calls`;
		let text: string | undefined;
		try {
			text = await answer(wait, other);
		} finally {
			await f.sql`ALTER TABLE unavailable_calls RENAME TO approval_operations`;
		}
		await offer(owner);
		expect([text, f.effects.length]).toEqual([undefined, 0]);
	});

	for (const when of ["before", "after", "unreserved", "unrelated"])
		test(`a lawful press still runs once: ${when}`, async () => {
			const { f, original, reserve, offer } = await setup();
			const input = when === "unrelated" ? ["b", "a"] : items;
			const wait = await original(requester, input);
			const end =
				when === "after" || when === "unrelated" ? await reserve() : undefined;
			if (when === "after") await end?.();
			expect(await answer(wait, other)).toContain(tool);
			if (when === "before") await (await reserve())();
			await offer(owner, false, input);
			await offer(owner, false, input);
			expect(f.effects).toHaveLength(1);
			expect(f.effects[0]).toMatchObject({
				items: input,
				turn: { approvedBy: other, approvedPrompt: "earlier-card" },
			});
			if (when === "unrelated") await end?.();
		});

	test("the requester may use a linked identity; the personal card remains independent", async () => {
		const { f, original, offer } = await setup();
		const wait = await original();
		const card = required((await f.issue())[0]);
		expect(await answer(wait, linked)).toContain(tool);
		await offer(requester);
		expect(f.effects).toHaveLength(1);
		expect(f.effects[0]?.turn.approvedBy).toEqual(linked);
		expect((await f.service().decide(sam, press(card)))?.phase).toBe("queued");
		await f.drain();
		expect(f.effects).toHaveLength(2);
	});

	test("the same card admits a fresh Yes after a denied press and a genuine end", async () => {
		const { f, original, reserve, offer } = await setup();
		const wait = await original();
		const end = await reserve();
		expect(await answer(wait, other)).toBeUndefined();
		await end();
		expect(await answer(wait, other)).toContain(tool);
		await offer(owner);
		await offer(owner);
		expect(f.effects).toHaveLength(1);
	});

	test("the approver cannot change while the reservation check is in flight", async () => {
		const { f, original, reserve, offer } = await setup();
		const wait = await original();
		const end = await reserve();
		const person = { ...other };
		const checking = answer(wait, person);
		person.principalId = requester.principalId;
		const text = await checking;
		await end();
		await offer(owner);
		expect([text, f.effects.length]).toEqual([undefined, 0]);
	});

	test("a decline during admission defeats the late Yes and leaves no release", async () => {
		const { f, original, offer } = await setup();
		const wait = await original();
		const checking = answer(wait, other);
		expect(
			wait.late({ kind: "approval", approved: false, by: requester.name }),
		).toContain("declined");
		expect(await checking).toBeUndefined();
		await offer(owner);
		expect(f.effects).toHaveLength(0);
		expect(f.state.declines).toBe(1);
	});

	test("a withdrawn or already answered card cannot mint another release", async () => {
		const { f, original, offer } = await setup();
		const wait = await original();
		expect(await answer(wait, linked, () => false)).toBeUndefined();
		const texts = await Promise.all([
			answer(wait, linked),
			answer(wait, linked),
		]);
		expect(texts.filter(Boolean)).toHaveLength(1);
		await offer(requester);
		await offer(requester);
		expect(f.effects).toHaveLength(1);
	});

	for (const by of [other, linked, "cancelled"] as const)
		test(`an immediate ${by === "cancelled" ? "stop" : by.name} is reported accurately`, async () => {
			const { f, offer, reserve, cards } = await setup(by);
			const end = await reserve();
			const message = await offer(requester, true);
			expect(cards.map((card) => card.personal)).toEqual([true]);
			expect(f.effects).toHaveLength(by === linked ? 1 : 0);
			expect(f.runtime().pendingConfirmation(f.key)).toBeUndefined();
			expect(f.state.declines).toBe(0);
			await end();
			if (by === linked)
				expect(message).toContain("approved on its card and ran");
			else if (by === "cancelled")
				expect(message).toContain("The turn was stopped.");
			else {
				expect(message).not.toContain("The turn was stopped.");
				expect(message).toContain(
					"The held operation is unavailable. It did not run.",
				);
			}
		});
});
