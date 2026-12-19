import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Type } from "typebox";
import { defineTool, type ToolTurn } from "../plugin-api/define.ts";
import { takeEffect, withinEffect } from "../plugin-api/managed-effect.ts";
import { describeDb } from "../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../testing/fixture-database.ts";
import {
	ada,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { policySession } from "../testing/managed-policy-session.ts";
import { approvalOperationsMigration } from "./approval-migration.ts";

test("the exact object grants once, never a copy, and a failed run leaves no proof", async () => {
	const input = { item: "bag" };
	let proof: ToolTurn["managed"];
	let live = true;
	const execute = () =>
		withinEffect(
			input,
			"deliver",
			"1",
			{ target: "bag", provider: "shop" },
			() => live,
			async () => true,
			async () => {
				expect(takeEffect({ ...input }, "deliver", "1")).toBeUndefined();
				expect(() => takeEffect(input, "other", "1")).toThrow();
				expect(() => takeEffect(input, "deliver", "2")).toThrow();
				proof = required(takeEffect(input, "deliver", "1"));
				expect(() => takeEffect(input, "deliver", "1")).toThrow();
				expect(await proof.verify()).toBe(true);
				const waiting = proof.verify();
				live = false;
				expect(await waiting).toBe(false);
				throw new Error("execution failed");
			},
		);
	await expect(execute()).rejects.toThrow("execution failed");
	live = true;
	expect(required(proof).current()).toBe(false);
	await expect(execute()).rejects.toThrow("Reused");
});

describeDb("a managed tool's last wait", () => {
	const fixture = managedFixture();
	for (const change of [
		"none",
		"registration",
		"target",
		"provider",
		"source",
		"policy",
		"stop",
	]) {
		test(`the effect fence checks ${change} inside run and expires when it returns`, async () => {
			const f = await fixture();
			const card = required((await f.issue())[0]);
			const entered = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			const observed: boolean[] = [];
			f.state.effect = async (turn) => {
				entered.resolve();
				await finish.promise;
				if (turn.managed)
					observed.push(
						(await turn.managed.verify()) && turn.managed.current(),
					);
			};
			await f.service().decide(sam, press(card));
			try {
				await entered.promise;
				if (change === "registration") f.spec.run = async () => "replaced";
				if (change === "target") f.state.target = "box:b:1";
				if (change === "provider") f.state.provider = "service:2";
				if (change === "source") f.state.allowed = false;
				if (change === "policy") f.state.named = async () => [];
				if (change === "stop") await f.service().stop(sam, stop(card));
			} finally {
				finish.resolve();
				await f.drain();
			}
			expect(observed).toEqual([change === "none"]);
			const proof = required(f.effects[0]?.turn.managed);
			expect(proof).toMatchObject({ target: "box:a:1", provider: "service:1" });
			expect(Object.isFrozen(proof)).toBe(true);
			expect(proof.current()).toBe(false);
			expect(await proof.verify()).toBe(false);
		});
	}
	test("neither the original unheld path nor a legacy text approval has an effect proof", async () => {
		const unheld = await fixture();
		unheld.state.held = false;
		await unheld.issue();
		expect(required(unheld.effects[0]).turn.managed).toBeUndefined();
		const legacy = await fixture(false, false, false, {}, true);
		legacy.state.speakerOnly = false;
		await legacy.say(false);
		await legacy.say(true);
		expect(required(legacy.effects[0]).turn.managed).toBeUndefined();
	});
});

describeDb("managed automatic effects", () => {
	let db: ScratchDatabase;
	const cleanup: (() => void)[] = [];
	beforeAll(async () => {
		db = await scratchDatabase();
		await approvalOperationsMigration.up(db.sql);
	});
	afterEach(() => {
		for (const close of cleanup.splice(0).reverse()) close();
	});
	afterAll(() => db.drop());
	for (const change of ["none", "auto", "policy", "arguments", "source"]) {
		test(`automatic admission rechecks ${change} without granting again`, async () => {
			const observed: boolean[] = [];
			let retained: ToolTurn | undefined;
			let description = "Send this item";
			const tool = defineTool({
				name: "deliver",
				minTier: "owner",
				description: "Send one item",
				parameters: Type.Object({ item: Type.String() }),
				managed: { version: 1, bind: () => ({ target: "a", provider: "a:1" }) },
				hold: () => description,
				async run(args, turn) {
					retained = turn;
					await Promise.resolve();
					if (change === "auto") f.state.yolo = false;
					if (change === "policy") description = "Changed";
					if (change === "arguments") args.item = "b";
					if (change === "source") f.state.current = false;
					if (turn.managed)
						observed.push(
							(await turn.managed.verify()) && turn.managed.current(),
						);
					return "ok";
				},
			});
			const f = await policySession(db, cleanup, {
				name: tool.name,
				tool: tool.session,
				rules: [required(tool.hold)],
				tier: tool.minTier,
				input: { item: "a" },
			});
			f.state.yolo = true;
			f.state.allow.push("tool:deliver");
			expect(await f.issue()).toEqual([]);
			expect(f.state.auto).toHaveLength(1);
			expect(observed).toEqual([change === "none"]);
			expect(retained?.managed?.current()).toBe(false);
			expect(await f.api().list(ada)).toEqual([]);
		});
	}
});
