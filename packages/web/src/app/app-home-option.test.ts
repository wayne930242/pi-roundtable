import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { describeDb } from "pi-roundtable/testing";
import type { ConfigView, RoomsView } from "../api-types.ts";
import { bootE, type EHost, rest } from "../testing/e-host.ts";

// Runs against a real PostgreSQL, as the other hosted tests do.
describeDb("appearance.home reaches the page's config", () => {
	let boot: EHost;
	beforeAll(async () => {
		boot = await bootE({
			local: true,
			console: { appearance: { home: "chats", openCoordinator: true } },
		});
	}, 30_000);
	afterAll(async () => {
		await boot?.stop();
		if (boot) rmSync(boot.dataDir, { recursive: true, force: true });
	});

	test("coordinator entry keeps the chat list as home and sends no room key", async () => {
		const config = (await (await rest(boot, "config")).json()) as ConfigView;
		expect(config.app).toEqual({
			surface: "app",
			protocol: "roundtable.app.v1",
			home: "chats",
			openCoordinator: true,
		});
	});

	test("only an owner can discover the coordinator through the room list", async () => {
		const view = (await (await rest(boot, "rooms")).json()) as RoomsView;
		expect(
			view.rooms.filter((room) => room.coordinator).map((room) => room.key),
		).toEqual(["app:agent.guide"]);
		const member = await rest(boot, "rooms", { who: "mel" });
		expect(member.status).toBe(404);
		expect(await member.text()).not.toContain("app:agent.guide");
	});
});
