import { expect, test } from "bun:test";
import type { PromptScope } from "pi-roundtable";
import type { Answerer } from "../app/desk.ts";
import { desk, ROOM, tick } from "./desk-fixture.ts";

interface AudienceActors {
	ADA: Answerer;
	BEA: Answerer;
	SCOPE: PromptScope;
}

export function deskAudienceCases({ ADA, BEA, SCOPE }: AudienceActors) {
	const MEMBER_SCOPE: PromptScope = {
		principalId: "mel",
		speakerId: "app:mel",
		tier: "admin",
		escalate: "owners",
	};
	const MEL: Answerer = {
		principalId: "mel",
		tier: "admin",
		speakerId: "app:mel",
		name: "Mel",
	};
	const NIA: Answerer = { ...MEL, principalId: "nia", name: "Nia" };

	test("an approval naming approvers is answered by them and by owners, never by the speaker or a reader", async () => {
		const { instance, promptId } = desk();
		const result = instance
			.prompts(ROOM, MEMBER_SCOPE)
			.confirm("t", "m", undefined, "admin", undefined, undefined, {
				approvers: ["dee"],
			});
		await tick();
		// The speaker was not named, and neither was a reader of the room.
		expect(instance.approve(MEL, promptId(), true)).toBe("forbidden");
		expect(instance.approve(NIA, promptId(), false)).toBe("forbidden");
		expect(instance.approve(ADA, promptId(), true)).toBeUndefined();
		expect(await result).toBe("approved");
	});

	for (const approvers of [[], ["nia"]]) {
		test(`speaker-only with [${approvers}] cannot post for an unnamed non-owner`, async () => {
			const { instance, frames } = desk();
			try {
				const result = instance
					.prompts(ROOM, MEMBER_SCOPE)
					.confirm("t", "m", undefined, "admin", undefined, undefined, {
						approvers,
						speakerOnly: true,
					});
				await Promise.resolve();
				expect(frames).toEqual([]);
				expect(await result).toBe("unavailable");
			} finally {
				instance.stop();
			}
		});

		for (const escalate of ["none", "owners"] as const) {
			test(`${escalate} scope with [${approvers}] rechecks the only speaker's owner status`, async () => {
				const { instance, promptId, kept, frames } = desk();
				const calls: string[] = [];
				try {
					const result = instance
						.prompts(ROOM, { ...SCOPE, escalate })
						.confirm("t", "m", undefined, "admin", undefined, undefined, {
							approvers,
							speakerOnly: escalate === "owners",
							approvedBy: (by) => calls.push(by.speakerId),
							approvedPrompt: (prompt) => calls.push(prompt),
						});
					await Promise.resolve();
					const id = promptId();
					for (const from of [BEA, NIA, { ...ADA, tier: "admin" as const }]) {
						for (const approved of [true, false]) {
							expect(instance.approve(from, id, approved)).toBe("forbidden");
						}
					}
					expect(kept).toEqual([]);
					expect(calls).toEqual([]);
					expect(frames).toHaveLength(1);
					expect(instance.approve(ADA, id, true)).toBeUndefined();
					expect(await result).toBe("approved");
					expect(calls).toEqual([ADA.speakerId, id]);
					expect(kept).toHaveLength(1);
				} finally {
					instance.stop();
				}
			});
		}
	}

	test("a named speaker may answer from another identity at the required tier, never by label", async () => {
		const { instance, promptId } = desk();
		const result = instance
			.prompts(ROOM, MEMBER_SCOPE)
			.confirm("t", "m", undefined, "admin", undefined, undefined, {
				approvers: ["mel", "nia"],
				speakerOnly: true,
			});
		await Promise.resolve();
		const id = promptId();
		for (const approved of [true, false]) {
			expect(instance.approve({ ...NIA, name: "MEL" }, id, approved)).toBe(
				"forbidden",
			);
			expect(instance.approve({ ...MEL, tier: "member" }, id, approved)).toBe(
				"forbidden",
			);
		}
		expect(
			instance.approve({ ...MEL, speakerId: "token:mel" }, id, false),
		).toBeUndefined();
		expect(await result).toBe("declined");
	});

	test("an empty list still requires an owner after grace; only the accepted press resumes", async () => {
		const { instance, promptId, kept, resumed } = desk({ graceMs: 0 });
		const late: unknown[] = [];
		try {
			const result = await instance.prompts(ROOM, MEMBER_SCOPE).confirm(
				"t",
				"m",
				undefined,
				"admin",
				{
					late: (answer) => {
						late.push(answer);
						return "report";
					},
				},
				undefined,
				{ approvers: [] },
			);
			expect(result).toBe("pending");
			const id = promptId();
			for (const approved of [true, false]) {
				expect(instance.approve(MEL, id, approved)).toBe("forbidden");
			}
			expect(instance.isLate(id)).toBe(true);
			expect(kept).toEqual([]);
			expect(late).toEqual([]);
			expect(resumed).toEqual([]);
			expect(instance.approve(ADA, id, false)).toBeUndefined();
			expect(late).toMatchObject([{ prompt: id, approved: false, by: "Ada" }]);
			expect(resumed).toEqual(["Ada: report"]);
		} finally {
			instance.stop();
		}
	});

	test("a named approver answers at the tier the call needs now, and below it does not", async () => {
		const { instance, promptId } = desk();
		void instance
			.prompts(ROOM, MEMBER_SCOPE)
			.confirm("t", "m", undefined, "admin", undefined, undefined, {
				approvers: ["nia"],
			});
		await tick();
		expect(instance.approve({ ...MEL, name: "NIA" }, promptId(), false)).toBe(
			"forbidden",
		);
		expect(instance.approve({ ...NIA, tier: "member" }, promptId(), true)).toBe(
			"forbidden",
		);
		expect(instance.approve(NIA, promptId(), true)).toBeUndefined();
	});

	test("an approval naming no one is the speaker's at their tier, and the owners'", async () => {
		const { instance, promptId } = desk();
		void instance
			.prompts(ROOM, MEMBER_SCOPE)
			.confirm("t", "m", undefined, "admin");
		await tick();
		expect(instance.approve(NIA, promptId(), true)).toBe("forbidden");
		expect(instance.approve(MEL, promptId(), true)).toBeUndefined();
	});

	test("a question is the speaker's and the owners', and no one else answers or cancels it", async () => {
		const { instance, promptId } = desk();
		const asked = instance
			.prompts(ROOM, MEMBER_SCOPE)
			.ask("t", { question: "Which?", options: [{ label: "x" }] } as never);
		await tick();
		expect(instance.answer(NIA, promptId(), { choices: ["x"] })).toBe(
			"forbidden",
		);
		expect(instance.cancel(NIA, promptId())).toBe("forbidden");
		expect(
			instance.answer(MEL, promptId(), { choices: ["x"] }),
		).toBeUndefined();
		expect(await asked).toBeDefined();
	});

	test("a card with no scope is the owners' alone", async () => {
		const { instance, promptId } = desk();
		void instance.prompts(ROOM, undefined as never).confirm("t", "m");
		await tick();
		expect(instance.approve(MEL, promptId(), true)).toBe("forbidden");
		expect(instance.approve(ADA, promptId(), true)).toBeUndefined();
	});
}
