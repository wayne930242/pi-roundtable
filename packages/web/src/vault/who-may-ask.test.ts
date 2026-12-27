import { afterAll, beforeAll, expect, test } from "bun:test";
import { SYSTEM_PRINCIPAL } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { pocketHost } from "../testing/pocket-host.ts";
import { entry, type VaultHost, vaultHost } from "../testing/vault-host.ts";
import { vaultService } from "../testing/vault-service.ts";
import { press, taskTurn, vaultTurn, waiting } from "../testing/vault-turn.ts";

describeDb("an unconfigured host", () => {
	test("has no vault tool", async () => {
		const other = await pocketHost();
		try {
			expect(other.tools.some((t) => t.name === "notebook_use")).toBe(false);
		} finally {
			await other.stop();
		}
	});
});

describeDb("whose words can start a vault use", () => {
	let app: VaultHost;
	const id = crypto.randomUUID();
	beforeAll(async () => {
		app = await vaultHost();
		await app.call(`${id}/vault`, "PUT", entry);
	});
	afterAll(async () => app?.stop());

	test("the tool requires a key, is private to the owner and has no hold for YOLO to answer", async () => {
		const tool = vaultTurn(app).contribution;
		expect(tool).toMatchObject({ minTier: "owner", withheldFromHelpers: true });
		expect(tool?.hold).toBeUndefined();
	});

	test("schedules, webhooks, reports, agent messages, helpers, members, relays, Space asks and other surfaces get no card", async () => {
		const person = {
			id: "pocket:owner",
			principalId: "pocket-owner",
			name: "Owner",
			tier: "owner" as const,
		};
		const direct = "app:agent.guide";
		for (const turn of [
			...["schedule", "hook", "report"].map((kind) =>
				vaultTurn(app, {
					handle: {
						cause: {
							kind: kind as "schedule" | "hook" | "report",
							name: "activity",
						},
						onEnd() {},
					},
				}),
			),
			vaultTurn(app, { provenance: "handoff" }),
			vaultTurn(app, { helperHandoff: true }),
			vaultTurn(app, { speaker: { ...person, tier: "member" } }),
			vaultTurn(app, { speaker: { ...person, principalId: SYSTEM_PRINCIPAL } }),
			vaultTurn(app, { byMessage: false }),
			vaultTurn(app, { channel: "other:agent.guide" }),
			vaultTurn(app, {
				agent: { name: "scout", home: direct, session: direct },
			}),
			vaultTurn(app, {
				agent: { name: "guide", home: direct, session: direct, group: "group" },
			}),
			vaultTurn(app, { handle: { generated: true, onEnd() {} } }),
		])
			expect(await turn.run(id)).toContain("main conversation");
		expect(await app.call("uses")).toEqual({ uses: [], next: null });
	});

	test("a Space-created assignment, a generated steer and a scheduled question are not the owner's task; its own question is", async () => {
		const generated = await taskTurn(app);
		const space = crypto.randomUUID();
		await app.sql`INSERT INTO web_spaces (team_id,owner_id,id,name,cloth,cur) VALUES (${app.team},'pocket-owner',${space},'Example','pine',1)`;
		await app.sql`INSERT INTO web_space_runs (team_id,owner_id,space_id,el,task_id) VALUES (${app.team},'pocket-owner',${space},'button',${generated.task.id})`;
		expect(await generated.run(id)).toContain("main conversation");
		const own = await taskTurn(app);
		own.steerButton();
		expect(await own.run(id)).toContain("main conversation");
		for (const kind of ["schedule", "hook"] as const)
			expect(
				await vaultTurn(app, {
					...own.extra,
					handle: { cause: { kind, name: "question" }, onEnd() {} },
				}).run(id),
			).toContain("main conversation");
		const answer = vaultTurn(app, { ...own.extra, byMessage: true });
		const pending = answer.run(id);
		const card = await waiting(app, id);
		expect(card).toMatchObject({
			work: { kind: "task", id: own.task.id, title: "Orders" },
			agent: "scout",
		});
		await press(app, card, "decline");
		expect(await pending).toContain("declined");
		await answer.end();
	});

	test("a replacement knight with the same name cannot spend a waiting card", async () => {
		// Exercise the store's lifecycle directly: normal coordinator commands refuse to archive it.
		const store = app.agents.directory;
		if (
			!(
				"archiveAgent" in store &&
				typeof store.archiveAgent === "function" &&
				"deleteAgent" in store &&
				typeof store.deleteAgent === "function" &&
				"createAgent" in store &&
				typeof store.createAgent === "function"
			)
		)
			throw new Error("expected a database-backed directory");
		const service = await vaultService();
		const turn = vaultTurn(app);
		try {
			const pending = turn.run(id);
			const card = await waiting(app, id);
			await store.archiveAgent("guide");
			await store.deleteAgent("guide");
			await store.createAgent({
				name: "guide",
				displayName: "Replacement",
				prompt: "Read.",
			});
			expect(await press(app, card, "once", 409)).toMatchObject({
				use: { state: "dropped", why: "reassigned" },
			});
			expect(await pending).toContain("Nothing was sent");
			expect(service.requests).toEqual([]);
		} finally {
			await turn.end();
			await service.close();
		}
	}, 15000);
});
