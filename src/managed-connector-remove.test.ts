import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { ConnectorRegistry } from "../packages/mcp/src/connectors/connector-registry.ts";
import {
	gatewayOptions,
	type McpConnectorsOptions,
	mcpConnectors,
} from "../packages/mcp/src/connectors/connectors-plugin.ts";
import { approvalOperationsMigration } from "./core/runtime/approval-migration.ts";
import { ApprovalOperationStore } from "./core/runtime/approval-operation-store.ts";
import { managedSource } from "./core/runtime/managed-record.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "./core/testing/fixture-database.ts";
import { ada, press, required, stop } from "./core/testing/managed-fixture.ts";
import { policySession } from "./core/testing/managed-policy-session.ts";
import { describeDb, testPlugin } from "./testing.ts";

const operations = new ApprovalOperationStore(managedSource);
const cleanup: (() => void)[] = [];
let db: ScratchDatabase;
let host: Awaited<ReturnType<typeof testPlugin>> | undefined;
const endpoint =
	"https://upstream.invalid/hidden-path-42?private=never-in-proof";
const admin = "https://forge.invalid";
const input = { name: "notes" };
const gateway = gatewayOptions({
	url: admin,
	jwtSecret: "synthetic",
	user: "operator@example.invalid",
});

async function seed(id = "1") {
	await db.sql`INSERT INTO owner_connectors(name, url, description, gateway_id, server_id, created_at)
		VALUES ('notes',${endpoint},'a notebook',${`gw${id}`},${`sv${id}`},'2026-01-01 00:00:00.123456+00')`;
}
const rows = async () =>
	(
		await db.sql`SELECT gateway_id, server_id FROM owner_connectors ORDER BY name`
	).map((row: { gateway_id: string; server_id: string }) => [
		row.gateway_id,
		row.server_id,
	]);

async function setup(mode: "off" | "missing" | "wrong-server" | "on" = "on") {
	if (mode !== "missing") await seed();
	const deletions: string[] = [];
	const state = {
		generation: "provider-and-grant-v1",
		onDelete: async (_path: string) => Response.json({ success: true }),
	};
	const fetcher = spyOn(globalThis, "fetch").mockImplementation(
		Object.assign(
			async (url: unknown, init?: { method?: string }) => {
				const path = String(url).split("?")[0]?.slice(admin.length) ?? "";
				if (!String(url).startsWith(`${admin}/`))
					throw new Error("Not the inert gateway");
				if (init?.method === "DELETE") {
					deletions.push(path);
					return state.onDelete(path);
				}
				if (init?.method === "POST" || init?.method === "PUT")
					return Response.json({ success: true });
				if (path === "/servers")
					return Response.json([
						{
							name: "roundtable-conn-notes",
							id: mode === "wrong-server" ? "sv2" : "sv1",
						},
					]);
				if (path.endsWith("/tools"))
					return Response.json([
						{
							id: "t1",
							name: "notes-read",
							gatewaySlug: "notes",
							gatewayId: "gw1",
						},
					]);
				throw new Error("Unexpected request");
			},
			{
				preconnect: () => {
					throw new Error("Unexpected preconnect");
				},
			},
		),
	);
	cleanup.push(() => fetcher.mockRestore());
	const attach = spyOn(ConnectorRegistry, "attach");
	const options: McpConnectorsOptions = {
		...gateway,
		resyncIntervalMs: 0,
		...(mode === "off"
			? {}
			: {
					managedRemoval: ({
						name,
						gatewayId,
						serverId,
					}: {
						name: string;
						gatewayId: string;
						serverId: string;
					}) =>
						name === "notes" && gatewayId === "gw1" && serverId === "sv1"
							? state.generation || undefined
							: undefined,
				}),
	};
	let registry: ConnectorRegistry;
	const failures: unknown[] = [];
	const successes: unknown[] = [];
	try {
		host = await testPlugin(mcpConnectors(options), { database: db.sql });
		const actual = attach.mock.results[0]?.value;
		if (!(actual instanceof ConnectorRegistry))
			throw new Error("Missing connector registry");
		registry = actual;
		const { logger } = required(attach.mock.calls[0]?.[1]);
		const errors = spyOn(logger, "error").mockImplementation((fields) => {
			failures.push(fields);
		});
		const info = spyOn(logger, "info").mockImplementation((fields) => {
			successes.push(fields);
		});
		cleanup.push(
			() => errors.mockRestore(),
			() => info.mockRestore(),
		);
	} finally {
		attach.mockRestore();
	}
	const tool = required(
		host.contribution.tools?.find((t) => t.name === "connector_remove"),
	);
	const rules = [...required(host.contribution.holdRules)];
	const install = () =>
		policySession(db, cleanup, {
			name: tool.name,
			tool: tool.session,
			tier: tool.minTier,
			rules,
			input,
		});
	return {
		host,
		tool,
		registry,
		state,
		options,
		deletions,
		install,
		failures,
		successes,
	};
}

describeDb("the connector plugin's installed connector_remove", () => {
	beforeAll(async () => {
		db = await scratchDatabase();
		await approvalOperationsMigration.up(db.sql);
		await ConnectorRegistry.migration.up(db.sql);
	});
	afterEach(async () => {
		for (const dispose of cleanup.splice(0).reverse()) dispose();
		await host?.stop();
		host = undefined;
		await db.sql`DELETE FROM owner_connectors`;
	});
	afterAll(() => db.drop());
	test("unchanged default host and no implied coverage of connector grants or upstream tools", async () => {
		const h = await setup("off");
		expect(h.tool.session.managed).toBeUndefined();
		expect(h.host.holds(h.tool.name, input, {})).toContain(
			"https://upstream.invalid/",
		);
		expect(h.deletions).toEqual([]);
	});
	test("the original owner-only, never-auto rule releases one exact gateway/server pair", async () => {
		const h = await setup();
		expect(
			h.host.contribution.tools
				?.filter((t) => t.session.managed)
				.map((t) => t.name),
		).toEqual(["connector_remove"]);
		const f = await h.install();
		f.state.yolo = true;
		const card = required((await f.issue())[0]);
		const before = [f.state.models, f.state.judgments];
		const record = required(await operations.locate(db.sql, card.ref));
		expect(record.binding.payload.registration).toBe(
			"<inline:tool:connector_remove>",
		);
		expect(record.binding.payload.minTier).toBe("owner");
		expect(record.binding.payload.holdRules).toEqual(["connector"]);
		expect(record.binding.payload.policy).toContain("connector.yolo-never");
		expect(card.message).toContain("notes");
		expect(JSON.stringify([record, card])).not.toMatch(
			/https?:|hidden-path|never-in-proof|synthetic|forge\.invalid|provider-and-grant/,
		);
		expect(f.state.auto).toEqual([]);
		expect(h.deletions).toEqual([]);
		expect(await rows()).toEqual([["gw1", "sv1"]]);
		const decision = press(card);
		await f.api().decide(ada, decision);
		await f.drain();
		await f.api().decide(ada, decision);
		await f.drain();
		expect([f.state.models, f.state.judgments]).toEqual(before);
		expect(h.deletions).toEqual(["/servers/sv1", "/gateways/gw1"]);
		expect(await rows()).toEqual([]);
		expect(h.registry.list()).toEqual([]);
		expect(h.failures).toEqual([]);
		expect(h.successes).toEqual([{ connector: "notes" }]);
		expect((await operations.locate(db.sql, card.ref))?.phase).toBe(
			"succeeded",
		);
	});
	for (const reason of ["missing", "provider", "wrong-server"] as const) {
		test(`unproven ${reason} never falls back to a text grant`, async () => {
			const h = await setup(reason === "provider" ? "on" : reason);
			if (reason === "provider") h.state.generation = "";
			const f = await h.install();
			expect(await f.issue()).toEqual([]);
			expect(JSON.stringify(f.state.results)).toContain(
				"The held operation is unavailable",
			);
			expect(h.deletions).toEqual([]);
		});
	}
	for (const reason of [
		"recreated",
		"new-ids",
		"updated",
		"cached-route",
		"cached-instance",
		"unresolved-server",
		"deleted",
		"gateway",
		"server",
		"provider",
		"registration",
		"stopped",
	]) {
		test(`the original approval cannot transfer: ${reason}`, async () => {
			const h = await setup();
			const f = await h.install();
			const card = required((await f.issue())[0]);
			if (["recreated", "new-ids", "deleted"].includes(reason))
				await db.sql`DELETE FROM owner_connectors`;
			if (reason === "recreated") await seed();
			if (reason === "new-ids") await seed("2");
			if (reason === "updated")
				await db.sql`UPDATE owner_connectors SET url='https://upstream.invalid/new-path'`;
			if (reason === "cached-route")
				required(h.registry.list()[0]).url = "https://upstream.invalid/changed";
			if (reason === "cached-instance")
				required(h.registry.list()[0]).createdAt.setTime(0);
			if (reason === "unresolved-server")
				delete required(h.registry.list()[0]).server;
			if (reason === "gateway")
				required(h.registry.list()[0]).gatewayId = "gw2";
			if (reason === "server") required(h.registry.list()[0]).serverId = "sv2";
			if (reason === "provider") h.state.generation = "v2";
			if (reason === "registration") delete h.tool.session.managed;
			if (reason === "stopped") await f.api().stop(ada, stop(card));
			const before = await rows();
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(h.deletions).toEqual([]);
			expect(await rows()).toEqual(before);
			expect((await operations.locate(db.sql, card.ref))?.phase).not.toBe(
				"succeeded",
			);
		});
	}
	for (const reason of [
		"replace",
		"source",
		"provider",
		"registration",
		"stop",
	]) {
		test(`the locked row is checked again after waiting: ${reason}`, async () => {
			const h = await setup();
			const f = await h.install();
			const card = required((await f.issue())[0]);
			const entered = Promise.withResolvers<void>();
			const remove = h.registry.remove.bind(h.registry);
			const spy = spyOn(h.registry, "remove").mockImplementation((...args) => {
				const result = remove(...args);
				entered.resolve();
				return result;
			});
			try {
				await db.sql.begin(async (tx) => {
					await tx`SELECT name FROM owner_connectors FOR UPDATE`;
					await f.api().decide(ada, press(card));
					await Promise.race([
						entered.promise,
						f.drain().then(() => {
							throw new Error("Did not enter removal");
						}),
					]);
					if (reason === "replace")
						await tx`UPDATE owner_connectors SET gateway_id='gw2',server_id='sv2'`;
					if (reason === "source") f.state.current = false;
					if (reason === "provider") h.state.generation = "v2";
					if (reason === "registration") delete h.tool.session.managed;
					if (reason === "stop") await f.api().stop(ada, stop(card));
				});
			} finally {
				spy.mockRestore();
				await f.drain();
			}
			expect(h.deletions).toEqual([]);
			expect(await rows()).toEqual([
				reason === "replace" ? ["gw2", "sv2"] : ["gw1", "sv1"],
			]);
			expect([h.failures, h.successes]).toEqual([[], []]);
		});
	}
	for (const reason of [
		"provider",
		"server-error",
		"not-completed",
		"refused",
		"replacement",
		"gateway-error",
	]) {
		test(`no false success or retargeting during admin deletion: ${reason}`, async () => {
			const h = await setup();
			const f = await h.install();
			const card = required((await f.issue())[0]);
			h.state.onDelete = async (path) => {
				if (reason === "replacement") await seed("2");
				if (reason === "not-completed")
					return new Response(null, { status: 202 });
				if (reason === "refused") return Response.json({ success: false });
				if (reason === "provider") h.state.generation = "v2";
				if (
					reason === "server-error" ||
					(reason === "gateway-error" && path.startsWith("/gateways/"))
				)
					return new Response(endpoint, { status: 502 });
				return Response.json({ success: true });
			};
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(h.deletions).toEqual(
				reason === "gateway-error"
					? ["/servers/sv1", "/gateways/gw1"]
					: ["/servers/sv1"],
			);
			expect(await rows()).toEqual(
				reason === "replacement" ? [["gw2", "sv2"]] : [],
			);
			const record = required(await operations.locate(db.sql, card.ref));
			expect(record.phase).toBe("failed");
			expect(JSON.stringify(record)).not.toContain(endpoint);
			expect(h.successes).toEqual([]);
			expect(h.failures).toEqual([
				{
					connector: "notes",
					gatewayId: "gw1",
					serverId: "sv1",
					pending: ["provider", "replacement", "gateway-error"].includes(reason)
						? ["gateway"]
						: ["server", "gateway"],
				},
			]);
		});
	}
});
