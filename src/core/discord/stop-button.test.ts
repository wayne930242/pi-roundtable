import { expect, test } from "bun:test";
import { type Interaction, MessageFlags } from "discord.js";
import type { StopOptions } from "../contract/surface.ts";
import { messages } from "../i18n/index.ts";
import { STOP_BUTTON_ID, StopPanels, stopButtonModule } from "./stop-button.ts";

const channel = "discord:555";
function fixture() {
	let now = 0;
	const timers = new Map<() => Promise<void>, number>();
	const panels = new StopPanels({
		now: () => now,
		schedule: (tick, delay) => {
			timers.set(tick, now + delay);
			return () => timers.delete(tick);
		},
	});
	const advance = async (ms = 5000) => {
		now += ms;
		for (const [tick, due] of [...timers])
			if (due <= now) {
				timers.delete(tick);
				await tick();
			}
	};
	const sends: string[] = [];
	const edits: string[] = [];
	const deletes: string[] = [];
	const warnings: string[] = [];
	const stops: string[] = [];
	const io = {
		send: async () => {},
		edit: async () => {},
		delete: async () => {},
		guard: async () => true,
	};
	const show = (options: StopOptions = {}) =>
		panels.show(
			channel,
			options,
			async () => ({
				send: async (payload) => {
					sends.push(JSON.stringify(payload));
					const id = String(sends.length);
					await io.send();
					return {
						id,
						edit: async (content: string) => {
							edits.push(content);
							await io.edit();
						},
						delete: async () => {
							deletes.push(id);
							await io.delete();
						},
					};
				},
			}),
			(_, what) => warnings.push(what),
		);
	const module = stopButtonModule({
		panels,
		guard: {
			allows: async (actor) => actor.user.id === "owner" && (await io.guard()),
		},
		conversations: {
			stop: (key) => {
				stops.push(key);
				return true;
			},
		},
	});
	const press = async (user = "owner", id = "1", channelId = "555") => {
		let response = "";
		// SAFETY: the real handler uses only these interaction fields.
		const interaction = {
			isButton: () => true,
			customId: STOP_BUTTON_ID,
			user: { id: user },
			channelId,
			message: id ? { id } : undefined,
			reply: async (answer: { flags: number; content: string }) => {
				expect(answer.flags).toBe(MessageFlags.Ephemeral);
				response = answer.content;
			},
		} as unknown as Interaction;
		expect(await module.handle(interaction)).toBe(true);
		return response;
	};
	return {
		panels,
		timers,
		advance,
		io,
		show,
		sends,
		edits,
		deletes,
		warnings,
		stops,
		press,
	};
}

test("only a live matching message grants its requester one bound stop, never a channel fallback", async () => {
	const f = fixture();
	let calls = 0;
	f.show({ requesterId: "author", stop: () => ++calls === 1 });
	await f.advance();
	for (const [user, id, where] of [
		["owner", "", "555"],
		["author", "2", "555"],
		["owner", "1", "556"],
		["stranger", "1", "555"],
	])
		await f.press(user, id, where);
	expect(calls).toBe(0);
	expect(await f.press("author")).toBe(messages().stopDone);
	f.show({ requesterId: "author", stop: () => ++calls === 1 });
	await f.advance();
	await f.press("author");
	await f.press("owner");
	expect(calls).toBe(1);
	expect(await f.press("owner", "2")).toBe(messages().stopIdle);
	await f.press("author", "2");
	expect(calls).toBe(2);
	expect(f.stops).toEqual([]);
});

test("owner-only background panel: recheck after guard, replacement, double click and deletion", async () => {
	const f = fixture();
	const old = f.show();
	await f.advance();
	expect(await f.press("author")).toBe(messages().stopOwnerOnly);
	const pending = Promise.withResolvers<boolean>();
	f.io.guard = () => pending.promise;
	const press = f.press();
	f.show();
	old();
	old.progress?.({ type: "tool_start", id: "old", tool: "image_generate" });
	await f.advance();
	expect(f.sends[1]).not.toContain("Generating");
	pending.resolve(true);
	expect(await press).toBe(messages().stopIdle);
	expect(f.stops).toEqual([]);
	await Promise.all([f.press("owner", "2"), f.press("owner", "2")]);
	expect(f.stops).toEqual([channel]);
	f.show();
	await f.advance();
	f.panels.deleted(channel, "3");
	await f.press("owner", "3");
	expect(f.stops).toEqual([channel]);
	expect(f.timers.size).toBe(0);
});

test("delayed single message coalesces parallel tools, omits private data and refreshes quiet elapsed time", async () => {
	const f = fixture();
	f.show()();
	await f.advance();
	expect(f.sends).toHaveLength(0);
	const hide = f.show();
	const start = (id: string, tool: string) =>
		hide.progress?.({ type: "tool_start", id, tool, preview: "SECRET query" });
	const end = (id: string) =>
		f.panels.progress(channel, {
			type: "tool_end",
			tool: "SECRET",
			id,
			ok: false,
		});
	start("SECRET parent", "dispatch_to_profile");
	start("SECRET child", "web_search");
	start("2", "get_search_content");
	await f.advance(4999);
	expect(f.sends).toHaveLength(0);
	await f.advance(1);
	expect(f.sends[0]).toContain("Searching the web");
	expect(f.sends[0]).toContain(STOP_BUTTON_ID);
	end("SECRET child");
	end("SECRET child");
	await f.advance(4999);
	expect(f.edits).toEqual([]);
	await f.advance(1);
	expect(f.edits[0]).toContain("Reading web pages");
	expect(f.edits[0]).toContain("1 completed");
	end("2");
	await f.advance();
	expect(f.edits[1]).toContain("Running a subtask");
	end("SECRET parent");
	start("4", "SECRET tool");
	await f.advance();
	expect(f.edits[2]).toContain("Working");
	end("4");
	await f.advance();
	expect(f.edits[3]).toContain("Preparing a reply");
	expect(f.edits[3]).toContain("4 completed");
	hide.progress?.({ type: "text", delta: "SECRET response" });
	await f.advance();
	await f.advance();
	expect(f.edits).toHaveLength(4);
	await f.advance();
	expect(f.edits[4]).toContain("40s elapsed");
	expect(f.sends).toHaveLength(1);
	expect([...f.sends, ...f.edits].join("")).not.toMatch(
		/SECRET|web_search|dispatch_to_profile|get_search_content|%/,
	);
	hide();
	hide();
	expect(f.deletes).toEqual(["1"]);
	expect(f.timers.size).toBe(0);
});

test("only exact allowlisted names select an activity", async () => {
	const f = fixture();
	const hide = f.show();
	const cases: [string[], string][] = [
		[["web_search"], "Searching the web"],
		[["fetch_content", "get_search_content"], "Reading web pages"],
		[["image_generate", "generate_image"], "Generating an image"],
		[["gif_search", "youtube_search"], "Looking for media"],
		[["read_attachment"], "Reading an attachment"],
		[["bash", "read", "write", "edit"], "Processing"],
		[["dispatch_to_profile"], "Running a subtask"],
		[["constructor", "__proto__", "web_search SECRET", "unknown"], "Working"],
	];
	for (const [names, label] of cases)
		for (const tool of names) {
			hide.progress?.({ type: "tool_start", id: "one", tool });
			await f.advance();
			expect(f.edits.at(-1) ?? f.sends[0]).toContain(label);
		}
	hide();
});

test("late send is removed and in-flight edits cannot queue or revive a hidden panel", async () => {
	const f = fixture();
	const send = Promise.withResolvers<void>();
	f.io.send = () => send.promise;
	const hide = f.show();
	const tick = f.advance();
	await Promise.resolve();
	expect(f.sends).toHaveLength(1);
	hide();
	send.resolve();
	await tick;
	expect(f.deletes).toEqual(["1"]);
	expect(f.timers.size).toBe(0);
	const edit = Promise.withResolvers<void>();
	f.io.edit = () => edit.promise;
	const next = f.show();
	await f.advance();
	const start = (tool: string) =>
		next.progress?.({ type: "tool_start", id: "a", tool });
	start("bash");
	const busy = f.advance();
	start("image_generate");
	await f.advance(20000);
	expect(f.edits).toHaveLength(1);
	edit.resolve();
	await busy;
	await f.advance();
	expect(f.edits[1]).toContain("Generating an image");
	const last = Promise.withResolvers<void>();
	f.io.edit = () => last.promise;
	start("gif_search");
	const outstanding = f.advance();
	f.panels.close();
	await f.press("owner", "2");
	expect(f.stops).toEqual([]);
	last.resolve();
	await outstanding;
	expect(f.deletes).toEqual(["1", "2"]);
	expect(f.timers.size).toBe(0);
});

test("transport failures are contained without resending or leaving an active button", async () => {
	const f = fixture();
	const fail = async () => {
		throw new Error("unavailable");
	};
	f.io.send = fail;
	f.show();
	await f.advance();
	expect(f.timers.size).toBe(0);
	f.io.send = async () => {};
	f.io.edit = fail;
	f.io.delete = fail;
	const hide = f.show();
	await f.advance();
	await f.advance(15000);
	hide();
	await f.press("owner", "2");
	expect(f.stops).toEqual([]);
	expect(f.timers.size).toBe(0);
	expect(f.sends).toHaveLength(2);
	expect(f.warnings).toEqual([
		"stop panel not shown",
		"stop panel not updated",
		"stop panel not removed",
	]);
});
