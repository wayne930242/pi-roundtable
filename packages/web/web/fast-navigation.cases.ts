import { expect, test } from "bun:test";
import { resolveCharacter } from "pi-roundtable/characters";
import type { RoomView } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import type { WorkFixture } from "./work-index.test.tsx";
import { viewport } from "./workspace-fixture.tsx";

export function fastNavCases(fixture: () => WorkFixture) {
	for (const trigger of [".work-overflow", ".work-footer button.secondary"]) {
		test(`Forward restores ${trigger} without a blank Back step`, async () => {
			const { boot, page, shown, find, type } = fixture();
			await boot("/app/");
			await type(".composer textarea", "unfinished");
			const route = { rtCard: "card", rtWork: "visit" };
			window.history.replaceState(route, "");
			await page.click(await shown(".room-picture"));
			await shown(".work-index input");
			await page.act(loadTwins);
			const menu = trigger === ".work-overflow" ? ".entry-list" : ".work-menu";
			await page.click(await shown(trigger));
			await shown(`dialog[open] ${menu}`);
			const back = () => page.act(() => window.history.back());
			const forward = () => page.act(() => window.history.forward());
			for (const close of [false, true]) {
				await back();
				expect(document.activeElement === find(trigger)).toBe(true);
				await forward();
				expect(!!find(`dialog[open] ${menu}`)).toBe(true);
				if (close)
					await page.click(await shown("dialog[open] .sheet-head button"));
				else await back();
				expect(!!find("dialog[open]")).toBe(false);
				expect(document.activeElement === find(trigger)).toBe(true);
				await page.click(await shown(trigger));
				await shown(`dialog[open] ${menu}`);
			}
			await back();
			await back();
			expect(window.history.state).toEqual(route);
			await forward();
			await shown('.switcher[data-state="open"] .work-index input');
			await page.act(loadTwins);
			await forward();
			await shown(`dialog[open] ${menu}`);
			await back();
			await back();
			expect(window.history.state).toEqual(route);
			expect(
				((await shown(".composer textarea")) as HTMLTextAreaElement).value,
			).toBe("unfinished");
		});
		test(`Back dismisses only ${trigger} and restores focus`, async () => {
			const { boot, page, shown, find } = fixture();
			await boot("/app/");
			await page.click(await shown(".room-picture"));
			await shown(".work-index input");
			await page.act(loadTwins);
			const opener = await shown(trigger);
			await page.click(opener);
			await shown("dialog[open]");
			await page.act(() => window.history.back());
			expect(!!find("dialog[open]")).toBe(false);
			expect(!!find('.switcher[data-state="open"]')).toBe(true);
			expect(document.activeElement === opener).toBe(true);
			await page.act(() => window.history.back());
			await shown('.switcher[data-state="closed"]');
		});
	}
	for (const open of ["portrait", "swipe", "resize"]) {
		test(`a stale sheet never opens on ${open}, Back or retry`, async () => {
			const { boot, page, shown, find } = fixture();
			await boot("/app/");
			await shown(".room-picture");
			if (open === "resize") {
				await page.click(await shown(".room-picture"));
				await page.click(await shown(".work-footer button.secondary"));
				await shown("dialog[open]");
				await page.act(() => viewport(1024));
				await page.act(() => window.history.forward());
				await page.act(() => window.history.forward());
				await page.act(() => {
					window.dispatchEvent(new Event("resize"));
					viewport(390);
				});
				await shown(".room-picture");
				await page.act(() => window.history.back());
				expect(find(".switcher")?.dataset.state).toBe("closed");
				await page.act(() => window.history.forward());
			} else {
				// A tab reloaded on a sheet has the old history but no live drawer.
				const stale = {
					rtSwitcher: true,
					rtDrawer: "retired",
					rtWork: "route",
				};
				window.history.pushState(stale, "");
				window.history.pushState({ ...stale, rtWorkSheet: "settings" }, "");
			}
			if (open === "portrait") await page.click(await shown(".room-picture"));
			else {
				const surface = await shown(".room");
				const touch = (type: string, clientX: number) =>
					page.act(() => {
						surface.dispatchEvent(
							new PointerEvent(type, {
								pointerType: "touch",
								pointerId: 1,
								bubbles: true,
								clientX,
								clientY: 380,
							}),
						);
					});
				await touch("pointerdown", 5);
				await touch("pointermove", 300);
				await shown('.switcher[data-state="dragging"] .work-footer');
				expect(!!find("dialog[open]")).toBe(false);
				await touch("pointerup", 300);
			}
			await shown('.switcher[data-state="open"] .work-index input');
			await page.act(loadTwins);
			for (const trigger of [
				".work-footer button.secondary",
				".work-overflow",
				".work-footer button.secondary",
			]) {
				await page.click(await shown(trigger));
				await page.click(await shown("dialog[open] .sheet-head button"));
				expect(!!find("dialog[open]")).toBe(false);
			}
			await page.act(() => window.history.back());
			expect(find(".switcher")?.dataset.state).toBe("closed");
			expect(window.history.state?.rtSwitcher).toBeFalsy();
			if (open !== "resize") expect(window.history.state?.rtWork).toBe("route");
			await page.act(() => window.history.back());
			expect(find(".switcher")?.dataset.state).toBe("closed");
		});
	}
	test("Forward cannot leave a hidden menu step when no fixed entries remain", async () => {
		const { boot, page, find, shown } = fixture();
		await boot("/app/");
		await page.click(await shown(".room-picture"));
		await shown(".work-index input");
		await page.act(loadTwins);
		await page.click(await shown(".work-overflow"));
		await shown("dialog[open] .entry-list");
		await page.act(() => window.history.back());
		const guide = store.getState().rooms["app:agent.guide"]?.view;
		if (!guide) throw Error("no guide");
		await page.act(() =>
			store.dispatch({
				type: "rooms_loaded",
				rooms: [{ ...guide, fixedEntry: undefined }],
			}),
		);
		await page.act(() => window.history.forward());
		expect(find(".entry-section")).toBeNull();
		expect(window.history.state?.rtWorkSheet).toBeFalsy();
		await page.act(() => window.history.back());
		await shown('.switcher[data-state="closed"]');
	});
	for (const failed of [false, true]) {
		test(`Forward shows the entry step while the index ${failed ? "fails" : "reloads"}`, async () => {
			const { boot, config, page, shown, json } = fixture();
			const listing = Promise.withResolvers<Response>();
			let reloading = false;
			await boot("/app/", config, 390, (path) =>
				reloading && path === "api/tasks" ? listing.promise : undefined,
			);
			await page.click(await shown(".room-picture"));
			await shown(".work-index input");
			await page.act(loadTwins);
			await page.click(await shown(".work-overflow"));
			await shown("dialog[open] .entry-list");
			await page.act(() => window.history.back());
			await page.act(() => window.history.back());
			reloading = true;
			await page.act(() => window.history.forward());
			const settings = await shown(".work-footer button.secondary");
			await page.act(() => window.history.forward());
			await shown("dialog[open]");
			if (failed) {
				await page.act(() => listing.resolve(json({}, 500)));
				await shown('dialog[open] [role="alert"]');
				await page.act(() => window.history.back());
				await shown('.switcher[data-state="open"] .work-footer');
				await page.act(() => window.history.back());
				await shown('.switcher[data-state="closed"]');
				return;
			}
			await page.click(await shown("dialog[open] .sheet-head button"));
			await page.click(settings);
			await shown("dialog[open] .work-menu");
			await page.act(() =>
				listing.resolve(json({ tasks: [], rules: [], more: false })),
			);
			await shown(".work-index input");
			await shown("dialog[open] .work-menu");
			await page.act(() => window.history.back());
			expect(document.activeElement?.closest(".work-footer")).not.toBeNull();
			await page.act(() => window.history.back());
			await shown('.switcher[data-state="closed"]');
		});
	}
	test("More settings stays open when the loaded index replaces the loading footer", async () => {
		const { boot, config, page, shown, find, json } = fixture();
		const listing = Promise.withResolvers<Response>();
		await boot("/app/", config, 390, (path) =>
			path === "api/tasks" ? listing.promise : undefined,
		);
		await page.click(await shown(".room-picture"));
		const trigger = ".work-footer button.secondary";
		const original = await shown(trigger);
		await page.click(original);
		await shown("dialog[open] .work-menu");
		await page.act(() =>
			listing.resolve(json({ tasks: [], rules: [], more: false })),
		);
		await shown(".work-index input");
		expect(original.isConnected).toBe(false);
		expect(!!find("dialog[open] .work-menu")).toBe(true);
		await page.act(() => window.history.back());
		expect(document.activeElement === find(trigger)).toBe(true);
		await page.act(() => window.history.back());
		await shown('.switcher[data-state="closed"]');
	});
	function loadTwins(names = ["operations-east", "operations-west", "news"]) {
		const guide = store.getState().rooms["app:agent.guide"]?.view;
		if (!guide) throw Error("no guide");
		const character = resolveCharacter({ class: "scribe" });
		const twins = names.map(
			(name): RoomView => ({
				...guide,
				character,
				name,
				key: `app:agent.${name}`,
				displayName: "Cross-team discussion desk ".repeat(4).trim(),
				coordinator: undefined,
				home: false,
				fixedEntry: true,
			}),
		);
		store.dispatch({
			type: "rooms_loaded",
			rooms: [{ ...guide, fixedEntry: true }, ...twins],
		});
	}
	for (const action of ["select", "owner", "resize"]) {
		test(`no drawer or sheet step remains after ${action}`, async () => {
			const { boot, page, shown, ready, find } = fixture();
			window.history.replaceState(null, "", "/app/rooms");
			window.history.pushState(null, "", "/app/");
			await boot("/app/");
			await page.click(await shown(".room-picture"));
			await shown(".work-index input");
			await page.act(loadTwins);
			await page.click(await shown(".work-overflow"));
			const row = await shown("dialog[open] .entry-list button");
			if (action === "owner") await ready("other");
			else if (action === "resize") await page.act(() => viewport(1024));
			else {
				await page.click(row);
				await shown("[data-primary] .room-head");
				expect(store.getState().focus).toBe("app:agent.operations-west");
				await page.act(() => window.history.back());
			}
			expect(!!find("dialog[open]")).toBe(false);
			expect(window.history.state?.rtSwitcher).toBeFalsy();
			expect(window.location.pathname).toBe("/app/");
			await page.act(() => window.history.back());
			expect(window.location.pathname).toBe("/app/rooms");
		});
	}
	test("a numbered handle stays with its knight when the listing changes order", async () => {
		const { boot, config, page, shown } = fixture();
		await boot("/app/", config, 1024);
		await shown(".work-index input");
		const pair = ["east-coordinator", "operations-east-coordinator"];
		await page.act(() => loadTwins(pair));
		const selector = '.work-entries button[title$="@east-coordinator"] small';
		const before = (await shown(selector)).textContent;
		await page.act(() => loadTwins(pair.reverse()));
		expect((await shown(selector)).textContent).toBe(before);
	});
	for (const [first, second] of [
		["operations-east-coordinator", "operations-west-coordinator"],
		["operations", "frontline"],
		["operationscoordinatorone", "operationscoordinatortwo"],
	] as const) {
		test(`compact handles distinguish ${first} and ${second} without shortening the sheet`, async () => {
			const { boot, config, page, shown } = fixture();
			await boot("/app/", config, 1024);
			await shown(".work-index input");
			await page.act(() => loadTwins([first, second, "news"]));
			const inline = await shown(".work-entries button:nth-child(2)");
			await page.click(await shown(".work-overflow"));
			const row = await shown(".entry-list button");
			expect(row.querySelector("small")?.textContent).toBe(`@${second}`);
			await page.click(row);
			const active = await shown(".work-overflow[aria-current]");
			const tags = [inline, active].map(
				(button) => button.querySelector("small")?.textContent,
			);
			for (const tag of tags) expect(tag).toMatch(/^.{1,6}$/);
			expect(tags[0]).not.toBe(tags[1]);
			if (first.includes("-east-")) {
				expect(tags[0]).toContain("east");
				expect(tags[1]).toContain("west");
			}
			expect(inline.getAttribute("aria-label")).toContain(`@${first}`);
			expect(active.getAttribute("aria-label")).toContain(`@${second}`);
		});
	}
	test("identical fixed entry portraits and long labels still identify each knight", async () => {
		const { boot, config, page, shown } = fixture();
		await boot("/app/", config, 1440);
		await shown(".work-index input");
		await page.act(loadTwins);
		const inline = await shown(".work-entries button:nth-child(2)");
		expect(inline.querySelector("small")?.textContent).toContain("east");
		expect(inline.getAttribute("aria-label")).toContain("@operations-east");
		expect(inline.title).toContain("operations-east");
		await page.click(await shown(".work-overflow"));
		const rows = (await shown(".entry-list")).querySelectorAll("button");
		for (const [i, name] of ["operations-west", "news"].entries()) {
			expect(rows[i]?.textContent).toContain(name);
			expect(rows[i]?.title).toContain(name);
		}
		await page.click(rows.item(0));
		const overflow = await shown(".work-overflow[aria-current]");
		expect(overflow.querySelector("small")?.textContent).toContain("west");
		expect(overflow.getAttribute("aria-label")).toContain("@operations-west");
		expect(store.getState().focus).toBe("app:agent.operations-west");
	});
	for (const count of [1, 2, 3, 4, 12]) {
		test(`only listed, visible fixed entries are switches (${count})`, async () => {
			const { boot, config, shown, find, page, source, posts, type } =
				fixture();
			await boot("/app/", config, 1440);
			await shown(".work-index input");
			const guide = store.getState().rooms["app:agent.guide"]?.view;
			if (!guide) throw Error("no guide");
			const entry = (n: number): RoomView => ({
				...guide,
				key: `app:agent.entry${n}`,
				name: `entry${n}`,
				displayName: `Desk ${n}`,
				coordinator: undefined,
				home: false,
				fixedEntry: true,
			});
			const entries: RoomView[] = [
				{ ...guide, fixedEntry: true },
				...Array.from({ length: count - 1 }, (_, n) => entry(n + 1)),
			];
			await page.act(() => {
				store.dispatch({
					type: "rooms_loaded",
					rooms: [
						...entries,
						entry(99),
						{ ...entry(98), fixedEntry: undefined },
						{ ...entry(97), kind: "group" },
						{ ...entry(95), readOnly: true },
						{
							...entry(94),
							helper: { parent: guide.key, parentName: guide.displayName },
						},
					],
					hidden: [entry(99).key],
				});
				store.dispatch({ type: "room_viewed", view: entry(96) });
			});
			const row = await shown(".work-entries");
			expect(row.querySelectorAll("button").length).toBe(Math.min(count, 3));
			expect(row.querySelector("[aria-current]")?.textContent).toContain(
				guide.displayName,
			);
			expect(find(".task-index")?.textContent).not.toContain(
				source.displayName,
			);
			expect(!!find('.work-footer a[href="/app/schedules"]')).toBe(false);
			if (count <= 3) {
				expect(!!find(".work-overflow")).toBe(false);
				await page.click(row.querySelector("button:last-child"));
				expect(store.getState().focus).toBe(entries.at(-1)?.key);
				return;
			}
			await page.click(await shown(".work-overflow"));
			const menu = await shown("dialog[open] .entry-list");
			expect(
				[...menu.querySelectorAll("button")].map((b) => b.textContent.trim()),
			).toEqual(entries.slice(2).map((e) => e.displayName));
			await page.click(menu.querySelector("button:last-child"));
			await shown("[data-primary] .room-head");
			expect(store.getState().focus).toBe(entry(count - 1).key);
			expect(
				(await shown(".work-overflow[aria-current]")).textContent,
			).toContain(`Desk ${count - 1}`);
			await type(".composer textarea", "only here");
			await page.act(() => {
				window.dispatchEvent(new Event("resize"));
				viewport(390);
			});
			await shown(".work-shortcuts");
			expect((find(".composer textarea") as HTMLTextAreaElement).value).toBe(
				"only here",
			);
			await page.click(await shown(".room-picture"));
			await page.click(await shown(".work-overflow"));
			const choice = await shown("dialog[open] .entry-list button");
			await page.act(() => {
				choice.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
				);
			});
			// The browser sends cancel to the sheet, not to the drawer behind it.
			expect(!!find('.switcher[data-state="open"]')).toBe(true);
			expect(posts).toEqual([]);
		});
	}
}
