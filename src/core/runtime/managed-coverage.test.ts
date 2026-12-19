import { expect, test } from "bun:test";
import { Type } from "typebox";
import type { ManagedAdmission } from "../plugin-api/managed-approvals.ts";
import { describeDb } from "../testing/database.ts";
import {
	login,
	managedFixture,
	press,
	requester,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { ApprovalOperationStore } from "./approval-operation-store.ts";
import { managedSource } from "./managed-record.ts";

const store = new ApprovalOperationStore(managedSource);

describeDb("managed producer proof", () => {
	const fixture = managedFixture();
	test("a listed session extension executes an unheld call once, even without a target", async () => {
		const f = await fixture(true, false, true);
		f.state.held = f.state.bound = false;
		expect(await f.issue()).toEqual([]);
		expect(f.effects.map((e) => e.items)).toEqual([["a", "b"]]);
		expect(f.effects[0]?.turn.approvedBy).toBeUndefined();
	});
	test("an extension's real path survives publication and a verified cold rebind", async () => {
		const f = await fixture(true, false, true);
		await f.runtime().preflight();
		const [card] = await f.issue();
		expect(card).toBeDefined();
		expect(
			(await store.locate(f.sql, required(card).ref))?.binding.payload
				.registration,
		).toBe("<inline:bundles>");
		f.restart();
		await f.service().decide(sam, press(required(card)));
		await f.drain();
		expect(f.effects.map((e) => e.items)).toEqual([["a", "b"]]);
		expect(f.effects[0]?.turn.approvedBy?.principalId).toBe(sam.principalId);
		expect(f.effects[0]?.ids).toHaveLength(1);
	});
	test("an unrelated late Pi registration preserves the queued decision and next hold", async () => {
		const f = await fixture();
		let late: (() => void) | undefined;
		f.plan.mcp = [
			...f.plan.mcp,
			{
				name: "late",
				phase: "mcp",
				snapshot: () => ({
					revision: 0,
					factory: () => (pi) => {
						late = () =>
							pi.registerTool({
								name: "late_tool",
								label: "late",
								description: "Additional tool",
								parameters: Type.Object({}),
								execute: async () => {
									throw new Error("Unselected tool ran");
								},
							});
					},
				}),
			},
		];
		const card = required((await f.issue())[0]);
		const release = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => release.promise);
		try {
			expect((await f.service().decide(sam, press(card)))?.phase).toBe(
				"queued",
			);
			required(late)();
		} finally {
			release.resolve();
			await busy;
			await f.drain();
		}
		const next = await f.issue();
		expect([
			(await store.locate(f.sql, card.ref))?.phase,
			f.effects.length,
			next.length,
		]).toEqual(["succeeded", 1, 1]);
	});
	test("same-name same-path re-registration while queued does not inherit a decision", async () => {
		const f = await fixture(true, false, true);
		const card = required((await f.issue())[0]);
		const release = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => release.promise);
		try {
			expect((await f.service().decide(sam, press(card)))?.phase).toBe(
				"queued",
			);
			f.state.replace();
		} finally {
			release.resolve();
			await busy;
			await f.drain();
		}
		expect((await store.locate(f.sql, card.ref))?.phase).toBe("stale");
		expect(f.effects).toHaveLength(0);
	});
	test("live proof: a changed defineTool run cannot borrow the wrapper's registration", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		const run = f.spec.run;
		f.spec.run = (_, turn) => run({ items: ["replacement"] }, turn);
		await f.service().decide(sam, press(card));
		await f.drain();
		expect(f.effects).toHaveLength(0);
	});
	test("live proof: the last hook cannot change the active selection around the approved tool", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		f.state.before = async () => f.state.narrow();
		await f.service().decide(sam, press(card));
		await f.drain();
		expect(f.effects).toHaveLength(0);
	});
	test("live proof: a frozen admission cannot switch principals during the source lookup", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		let id = "ada";
		const changing = Object.freeze({
			...sam,
			get principalId() {
				return id;
			},
		});
		f.state.issued.add(changing);
		f.state.logins.set(changing, requester);
		f.state.check = async () => {
			id = sam.principalId;
		};
		expect(await f.service().read(changing, card.ref)).toBeUndefined();
	});
	test("a different extension winning the name fails preflight and cannot publish for the declared owner", async () => {
		const f = await fixture(true, false, true);
		const shadow = { ...f.contribution, name: "unrelated", managed: undefined };
		f.plan.tools = [shadow, ...f.plan.tools];
		await expect(f.runtime().preflight()).rejects.toThrow(
			"Invalid approval operation",
		);
		expect(await f.issue()).toEqual([]);
		expect(f.effects).toHaveLength(0);
	});
	test("cold rebind checks the original registration version and full effective selection", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		const spec = required(f.contribution.managed?.deliver_bundle);
		f.contribution.managed = { deliver_bundle: { ...spec, version: 2 } };
		f.restart();
		expect(await f.service().read(sam, card.ref)).toBeUndefined();
		f.contribution.managed = { deliver_bundle: spec };
		const snapshot = f.contribution.snapshot;
		f.contribution.snapshot = () => ({
			...snapshot(),
			groups: [{ name: "extra", tools: ["read_attachment"] }],
		});
		f.restart();
		expect(await f.service().decide(sam, press(card))).toBeUndefined();
		await f.drain();
		expect(f.effects).toHaveLength(0);
	});
	test("a source cannot cover a missing registration, missing owner binder or another contribution's declaration", async () => {
		const f = await fixture();
		const register = (tool: string) =>
			f.service().register({ ...f.source, name: "second", tools: [tool] });
		expect(() => register("missing")).toThrow();
		delete f.contribution.managed;
		expect(() => register("deliver_bundle")).toThrow();
		f.contribution.managed = {
			missing: { version: 1, bind: () => ({ target: "A", provider: "B" }) },
		};
		expect(() => register("missing")).toThrow();
	});
	test("two sources cannot override the one registered tool's target and provider", async () => {
		const f = await fixture();
		const other = f.service().register({
			...f.source,
			name: "second",
			resolve: (call) => ({
				...required(f.source.resolve(call)),
				target: "foreign",
				provider: "foreign",
			}),
		});
		const first = required((await f.issue())[0]);
		await (await f.stage(1, false, false, other)).commit();
		const second = required(
			(await f.service().list(sam)).find((card) => card.source === "second"),
		);
		for (const { ref } of [first, second])
			expect((await store.locate(f.sql, ref))?.binding.target).toEqual({
				id: "box:a:1",
				generation: "service:1",
			});
		expect(f.service().coverage()).toEqual(["deliver_bundle"]);
	});
	test("a missing target for a held call never stages or falls through to a text hold", async () => {
		const f = await fixture();
		f.state.bound = false;
		expect(await f.issue()).toEqual([]);
		expect(f.effects).toHaveLength(0);
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
	});
	for (const invalid of [
		"principal",
		"identity",
		"system",
		"blank",
		"expired",
		"copy",
	])
		test(`rejects a ${invalid} admission even when source access returns the requester`, async () => {
			const f = await fixture();
			const card = required((await f.issue())[0]);
			const bad =
				invalid === "copy"
					? Object.freeze({ ...sam })
					: login(
							{
								...requester,
								principalId:
									invalid === "principal"
										? "ada"
										: invalid === "system"
											? "system"
											: invalid === "blank"
												? " "
												: sam.principalId,
								id: invalid === "identity" ? "desk:44" : sam.id,
							},
							() => invalid !== "expired",
						);
			if (invalid !== "copy") f.state.issued.add(bad);
			f.state.logins.set(bad, requester);
			const api = f.service();
			expect(await api.read(bad, card.ref)).toBeUndefined();
			expect(await api.control(bad, card)).toBeUndefined();
			expect(await api.stop(bad, stop(card))).toBeUndefined();
			expect(await api.decide(bad, press(card))).toBeUndefined();
			expect((await api.read(sam, card.ref))?.phase).toBe("open");
		});
	test("an adapter veto during the final policy lookup prevents effect", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		let live = true;
		const session: ManagedAdmission = login(requester, () => live);
		f.state.issued.add(session);
		f.state.logins.set(session, requester);
		f.state.check = async (e) => {
			if (e.kind === "effect")
				f.state.named = async () => {
					live = false;
					return [sam.principalId];
				};
		};
		await f.service().decide(session, press(card));
		await f.drain();
		expect(live).toBe(false);
		expect(f.effects).toHaveLength(0);
	});
	test("a claimed occurrence revoked in PostgreSQL while queued cannot spend after restart", async () => {
		const f = await fixture();
		await f.sql`CREATE TABLE firing (id text PRIMARY KEY, session text NOT NULL)`;
		await f.sql`INSERT INTO firing VALUES ('slot:1', ${f.key})`;
		const register = () =>
			f.service().occasion("standing", async (tx, call) => {
				const [row] =
					await tx`SELECT id FROM firing WHERE id=${call.occasion?.proof} AND session=${call.session} FOR SHARE`;
				return row ? { current: () => true } : undefined;
			});
		register();
		f.state.occasion = { kind: "standing", proof: "slot:1" };
		const [a, b] = await f.issue(2);
		f.restart();
		register();
		await f.service().stop(sam, stop(required(b)));
		const release = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => release.promise);
		try {
			expect((await f.service().decide(sam, press(required(a))))?.phase).toBe(
				"queued",
			);
			await f.sql`DELETE FROM firing WHERE id='slot:1'`;
			expect(await f.service().reissue(sam, required(b))).toBeUndefined();
		} finally {
			release.resolve();
			await busy;
			await f.drain();
		}
		expect((await store.locate(f.sql, required(a).ref))?.phase).toBe("stale");
		expect(f.effects).toHaveLength(0);
	});
	for (const kind of ["schedule", "standing"] as const) {
		test(`${kind} can prove the original claim for exact Stop and receipts after spend eligibility ends`, async () => {
			const f = await fixture();
			let eligible = true;
			const started = Promise.withResolvers<void>(),
				finish = Promise.withResolvers<void>();
			f.state.effect = async () => {
				started.resolve();
				await finish.promise;
			};
			f.state.occasion = { kind, proof: "claim:1" };
			const api = f.service();
			api.occasion(kind, async (_tx, call, purpose) => {
				if (call.occasion?.proof !== "claim:1" || call.session !== f.key)
					return;
				const original =
					purpose === "stop" || purpose === "control" || purpose === "receipt";
				return { current: () => original || eligible };
			});
			const [a, b] = await f.issue(2);
			const card = required(a);
			await api.decide(sam, press(card));
			try {
				await started.promise;
				eligible = false;
				expect(await api.read(sam, required(b).ref)).toBeUndefined();
				expect(await api.decide(sam, press(required(b)))).toBeUndefined();
				expect(await api.control(sam, card)).toEqual({
					target: required(card.target),
				});
				f.state.canStop = false;
				expect(await api.stop(sam, stop(card))).toBeUndefined();
				f.state.canStop = true;
				expect((await api.stop(sam, stop(card)))?.phase).toBe("stopping");
				expect(f.effects[0]?.turn.signal?.aborted).toBe(true);
			} finally {
				finish.resolve();
				await f.drain();
			}
			expect((await api.read(sam, card.ref))?.phase).toBe("stopped");
			expect(f.effects).toHaveLength(1);
		});
		test(`${kind} requires an occurrence verifier for publication`, async () => {
			const f = await fixture();
			f.state.occasion = { kind, proof: "claim:1" };
			await expect((await f.stage()).commit()).rejects.toThrow();
			expect(await f.service().list(sam)).toEqual([]);
		});
		test(`${kind} rechecks a locked durable claim after restart and vetoes after the final await`, async () => {
			const f = await fixture();
			f.state.occasion = { kind, proof: "claim:1" };
			let enabled = true,
				live = true,
				checks = 0;
			const register = () =>
				f.service().occasion(kind, async (tx, call) => {
					checks++;
					const [row] = await tx`SELECT ${call.occasion?.proof}::text AS proof`;
					if (
						enabled &&
						row.proof === "claim:1" &&
						call.occasion?.kind === kind &&
						call.session === f.key
					)
						return { current: () => live };
				});
			register();
			const card = required((await f.issue())[0]);
			f.restart();
			expect(await f.service().read(sam, card.ref)).toBeUndefined();
			register();
			enabled = false;
			expect(await f.service().list(sam)).toEqual([]);
			expect(await f.service().control(sam, card)).toBeUndefined();
			expect(await f.service().stop(sam, stop(card))).toBeUndefined();
			expect(await f.service().decide(sam, press(card))).toBeUndefined();
			enabled = true;
			f.state.check = async (e) => {
				if (e.kind === "effect")
					f.state.named = async () => {
						live = false;
						return [sam.principalId];
					};
			};
			expect((await f.service().decide(sam, press(card)))?.phase).toBe(
				"queued",
			);
			await f.drain();
			expect(checks).toBeGreaterThanOrEqual(10);
			expect(live).toBe(false);
			expect(f.effects).toHaveLength(0);
		});
	}
});
