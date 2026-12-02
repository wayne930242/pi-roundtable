import { expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIRST_UID, WorkspaceState } from "./state.ts";
import { unprivilegedHost } from "./testing/unprivileged-host.ts";

const DAY = 24 * 60 * 60 * 1000;

function setup() {
	const root = mkdtempSync(join(tmpdir(), "runner-state-"));
	const host = unprivilegedHost();
	let now = Date.now();
	const clock = {
		now: () => now,
		advance: (ms: number) => {
			now += ms;
		},
	};
	const open = (reservedUids?: readonly number[]) =>
		WorkspaceState.open({ root, host, now: clock.now, reservedUids });
	return { root, host, clock, open };
}

test("each conversation gets its own uid and a private directory it owns", async () => {
	const { root, host, open } = setup();
	const state = await open();
	const a = await state.workspace("conv-a");
	const b = await state.workspace("conv-b");
	expect(a.uid).toBe(FIRST_UID);
	expect(b.uid).toBe(FIRST_UID + 1);
	expect(a.dir).toBe(join(root, "conv-a"));
	expect(a.scratch).toBe(join(root, "conv-a", ".tmp"));
	expect(statSync(a.dir).mode & 0o777).toBe(0o700);
	expect(statSync(a.scratch).mode & 0o777).toBe(0o700);
	expect(host.chowned).toContainEqual({ path: a.dir, uid: a.uid });
	expect(host.chowned).toContainEqual({ path: a.scratch, uid: a.uid });
	expect((await state.workspace("conv-a")).uid).toBe(FIRST_UID);
	// The root lets each uid reach its own directory but not list the others.
	expect(statSync(root).mode & 0o777).toBe(0o711);
	expect(statSync(join(root, ".state")).mode & 0o777).toBe(0o700);
	expect(statSync(join(root, ".state", "uids.json")).mode & 0o777).toBe(0o600);
});

test("uids survive a restart, and a removed conversation's uid is never handed out again", async () => {
	const { root, open } = setup();
	const first = await open();
	await first.workspace("conv-a");
	await first.workspace("conv-b");
	const second = await open();
	expect((await second.workspace("conv-b")).uid).toBe(FIRST_UID + 1);
	expect(await second.remove("conv-a")).toBe(true);
	expect(existsSync(join(root, "conv-a"))).toBe(false);
	expect(await second.remove("conv-a")).toBe(false);
	const third = await open();
	expect((await third.workspace("conv-a")).uid).toBe(FIRST_UID + 2);
	expect((await third.workspace("conv-c")).uid).toBe(FIRST_UID + 3);
});

test("a missing scratch dir is made again, as the conversation's uid", async () => {
	const { host, open } = setup();
	const state = await open();
	const a = await state.workspace("conv-a");
	await Bun.$`rm -rf ${a.scratch}`.quiet();
	host.ran.length = 0;
	await state.workspace("conv-a");
	expect(existsSync(a.scratch)).toBe(true);
	expect(host.ran).toContainEqual({
		uid: a.uid,
		argv: ["mkdir", "-p", "-m", "700", a.scratch],
	});
});

test("idle is measured from the last use, and kept across a restart", async () => {
	const { clock, open } = setup();
	const state = await open();
	await state.workspace("old");
	clock.advance(20 * DAY);
	await state.workspace("recent");
	clock.advance(11 * DAY);
	expect(await state.idle(30)).toEqual(["old"]);
	await state.workspace("old");
	expect(await state.idle(30)).toEqual([]);
	clock.advance(31 * DAY);
	const reopened = await open();
	expect((await reopened.idle(30)).sort()).toEqual(["old", "recent"]);
});

test("a directory the state does not know is idle by its modification time", async () => {
	const { root, clock, open } = setup();
	const state = await open();
	await Bun.$`mkdir ${join(root, "stray")}`.quiet();
	expect(await state.idle(30)).toEqual([]);
	clock.advance(31 * DAY);
	expect(await state.idle(30)).toEqual(["stray"]);
	expect(await state.remove("stray")).toBe(true);
});

test("first uses at once get uids in the order they were asked for", async () => {
	const { open } = setup();
	const state = await open();
	const ids = Array.from({ length: 12 }, (_, i) => `conv-${i}`);
	const got = await Promise.all(ids.map((id) => state.workspace(id)));
	expect(got.map((w) => w.uid)).toEqual(ids.map((_, i) => FIRST_UID + i));
});

test("a lost state file hands out no uid a workspace holds: each keeps the uid that owns it", async () => {
	const { root, open } = setup();
	const first = await open();
	const a = await first.workspace("conv-a");
	await first.workspace("conv-b");
	const c = await first.workspace("conv-c");
	await first.remove("conv-b");
	rmSync(join(root, ".state", "uids.json"));
	const second = await open();
	expect((await second.workspace("conv-a")).uid).toBe(a.uid);
	expect((await second.workspace("conv-c")).uid).toBe(c.uid);
	expect((await second.workspace("conv-new")).uid).toBe(c.uid + 1);
});

test("a workspace another uid owns is refused, not handed over", async () => {
	const { host, open } = setup();
	const state = await open();
	const a = await state.workspace("conv-a");
	await host.chown(a.dir, 31_337);
	await expect(state.workspace("conv-a")).rejects.toThrow(/owned by uid 31337/);
});

test("no conversation gets a reserved uid, such as the socket directory owner's", async () => {
	const { root, host, open } = setup();
	const first = await open();
	const a = await first.workspace("conv-a");
	expect(a.uid).toBe(FIRST_UID);
	const second = await open([FIRST_UID, FIRST_UID + 1]);
	expect((await second.workspace("conv-b")).uid).toBe(FIRST_UID + 2);
	// One that already holds it, from before the uid was reserved, is refused.
	await expect(second.workspace("conv-a")).rejects.toThrow(/reserved/);
	// Nor is a directory a reserved uid owns adopted when the state is rebuilt.
	rmSync(join(root, ".state", "uids.json"));
	await host.chown(join(root, "conv-b"), FIRST_UID + 2);
	const third = await open([FIRST_UID]);
	await expect(third.workspace("conv-a")).rejects.toThrow(/owned by uid/);
	expect((await third.workspace("conv-b")).uid).toBe(FIRST_UID + 2);
	expect((await third.workspace("conv-c")).uid).toBe(FIRST_UID + 3);
});

test("a state file that is not the runner's is refused rather than overwritten", async () => {
	const { root, open } = setup();
	await open();
	writeFileSync(join(root, ".state", "uids.json"), "{not json");
	await expect(open()).rejects.toThrow(/uids\.json/);
	expect(readFileSync(join(root, ".state", "uids.json"), "utf8")).toBe(
		"{not json",
	);
});
