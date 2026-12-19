import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { silentLogger } from "pi-roundtable/testing";
import {
	CodingDesk,
	type CodingResult,
	codingReport,
	integrationText,
} from "./coding-desk.ts";
import { GitRunner } from "./git-run.ts";
import { gate, request } from "./testing/coding-fixture.ts";
import { change, fixture, git, removeTemp } from "./testing/repo-fixture.ts";
import { WorkerTrees } from "./worktrees.ts";

afterEach(removeTemp);

for (const kind of [
	"staged",
	"unstaged",
	"untracked",
	"unreadable index",
	"failed",
	"cancelled",
	"timed out",
	"shutdown",
]) {
	test(`no new commits: keep and report the actual worktree for ${kind} work`, async () => {
		const { shelf } = await fixture();
		const clone = await shelf.add("sample/project");
		const head = await git(clone, "rev-parse", "HEAD");
		// A retained branch from a previous run forces a suffix, not the job number.
		await git(clone, "branch", "worker/1");
		const file =
			kind === "unstaged" || kind === "staged" ? "README.md" : "draft.txt";
		const written = gate<void>();
		const stopped = ["cancelled", "shutdown", "timed out"].includes(kind);
		await git(clone, "config", "status.showUntrackedFiles", "no");
		const results: CodingResult[] = [];
		let dir = "";
		const desk = new CodingDesk({
			shelf,
			logger: silentLogger(),
			timeoutMs: kind === "timed out" ? 50 : 30_000,
			deliver: async (result) => {
				results.push(result);
			},
			worker: {
				async run(job, signal) {
					dir = job.dir;
					writeFileSync(join(dir, file), "unfinished\n");
					if (kind === "staged") await git(dir, "add", file);
					if (kind === "unreadable index") {
						// Only the linked test worktree's index, not the clone's.
						writeFileSync(
							await git(dir, "rev-parse", "--git-path", "index"),
							"bad index",
						);
					}
					if (kind === "failed") throw new Error("worker failed");
					if (stopped) {
						written.resolve();
						await new Promise<void>((resolve) =>
							signal.addEventListener("abort", () => resolve(), { once: true }),
						);
					}
					return "no commits";
				},
			},
		});
		try {
			const { taskId } = await desk.start(request());
			if (kind === "cancelled") {
				await written.promise;
				expect(await desk.cancel(taskId, "Olive")).toMatchObject({
					status: "stopped",
					branch: "worker/1-2",
					dir,
				});
			}
			if (kind === "shutdown") {
				await written.promise;
				await desk.stop();
			}
			await desk.idle();
		} finally {
			await desk.stop();
		}
		const [result] = results;
		if (!result) throw new Error("missing worker report");
		expect(result.outcome.ok).toBe(kind !== "failed" && !stopped);
		expect(result.integration).toMatchObject({
			status: "refused",
			branch: "worker/1-2",
			dir,
		});
		const report = codingReport(result, "now");
		expect(report).toContain(
			`The branch worker/1-2 and its worktree ${dir} are kept.`,
		);
		if (kind === "timed out") expect(report).toContain("ran out of time");
		if (kind === "shutdown") expect(report).toContain("host shut down");
		if (kind === "unreadable index")
			expect(report).toContain("git status failed");
		else
			expect(result.state?.uncommitted).toEqual([
				`${kind === "staged" ? "M " : kind === "unstaged" ? " M" : "??"} ${file}`,
			]);
		expect(readFileSync(join(dir, file), "utf8")).toBe("unfinished\n");
		expect(await git(dir, "branch", "--show-current")).toBe("worker/1-2");
		expect(await git(clone, "rev-parse", "HEAD")).toBe(head);
		expect(await git(clone, "rev-parse", "worker/1")).toBe(head);
	});
}

const repo = "sample/project";

test("a hidden untracked file also blocks integration when the worker committed", async () => {
	const { shelf } = await fixture();
	const clone = await shelf.add(repo);
	const tree = await shelf.addWorktree(repo, 1);
	await git(clone, "config", "status.showUntrackedFiles", "no");
	await change(tree.dir);
	writeFileSync(join(tree.dir, "notes"), "draft");
	expect(await shelf.integrate(tree)).toMatchObject({
		status: "refused",
		reason: expect.stringContaining("?? notes"),
	});
	expect(await git(clone, "rev-parse", "HEAD")).toBe(tree.base);
	expect(await shelf.treeCommits(tree)).toHaveLength(1);
});

for (const kind of ["dirty", "unmerged", "switched", "locked"]) {
	test(`direct cleanup refuses a ${kind} worker without a forced retry`, async () => {
		const { shelf } = await fixture();
		const clone = await shelf.add(repo);
		const tree = await shelf.addWorktree(repo, 1);
		if (kind === "dirty") writeFileSync(join(tree.dir, "notes"), "draft");
		if (kind === "unmerged") await change(tree.dir);
		if (kind === "switched") await git(tree.dir, "switch", "-c", "other");
		if (kind === "locked") await git(clone, "worktree", "lock", tree.dir);
		const before = await git(clone, "rev-parse", tree.branch);
		await expect(shelf.removeWorktree(tree)).rejects.toThrow();
		expect(await git(clone, "rev-parse", tree.branch)).toBe(before);
		expect(await git(clone, "worktree", "list")).toContain(tree.dir);
		if (kind === "dirty")
			expect(readFileSync(join(tree.dir, "notes"), "utf8")).toBe("draft");
	});
}

test("a reused directory is not the earlier worker's worktree", async () => {
	const { shelf } = await fixture();
	const clone = await shelf.add(repo);
	const first = await shelf.addWorktree(repo, 1);
	await shelf.removeWorktree(first);
	const second = await shelf.addWorktree(repo, 1);
	expect(second.dir).toBe(first.dir);
	await expect(shelf.removeWorktree(first)).rejects.toThrow();
	expect(await git(clone, "worktree", "list")).toContain(second.dir);
	expect(await git(second.dir, "branch", "--show-current")).toBe(second.branch);
});

for (const mode of ["clean", "merged", "in use", "list failed"]) {
	test(`Git without worktree list -z: ${mode}`, async () => {
		const { shelf } = await fixture();
		const clone = await shelf.add(repo);
		const other = join(shelf.dir, "other\ncheckout with spaces");
		class LegacyGit extends GitRunner {
			override async run(command: string[], cwd?: string) {
				if (command.includes("worktree") && command.includes("list")) {
					if (command.includes("-z"))
						return { code: 129, err: "unknown switch z", out: "" };
					if (mode === "list failed")
						return { code: 1, err: "cannot enumerate", out: "" };
					if (mode === "in use")
						await git(clone, "worktree", "add", other, "worker/1");
				}
				return super.run(command, cwd);
			}
		}
		const trees = new WorkerTrees(
			shelf.dir,
			() => clone,
			new LegacyGit(() => undefined),
		);
		const tree = await trees.add(repo, 1);
		if (mode === "merged") await change(tree.dir);
		const result = await trees.integrate(tree);
		if (mode === "clean" || mode === "merged") {
			expect(result.status).toBe(mode === "merged" ? "merged" : "nothing");
			expect(result).not.toHaveProperty("cleanup");
			expect(await git(clone, "branch", "--list", tree.branch)).toBe("");
		} else {
			expect(integrationText(result, tree.branch)).toContain(
				mode === "in use" ? "checked out elsewhere" : "cannot enumerate",
			);
			expect(await git(clone, "rev-parse", tree.branch)).toBe(tree.base);
		}
	});
}

// A real Git invocation, with a writer crossing the last status/cleanup boundary.
class BeforeRemoval extends GitRunner {
	constructor(readonly write: () => Promise<void>) {
		super(() => undefined);
	}
	override async run(command: string[], cwd?: string) {
		if (command.includes("worktree") && command.includes("remove"))
			await this.write();
		return super.run(command, cwd);
	}
}

for (const committed of [false, true]) {
	test(`Git itself guards late hidden files (${committed ? "merged" : "no commits"}) and reports cleanup separately`, async () => {
		const { shelf } = await fixture();
		const clone = await shelf.add(repo);
		await git(clone, "config", "status.showUntrackedFiles", "no");
		const trees = new WorkerTrees(
			shelf.dir,
			() => clone,
			new BeforeRemoval(async () => {
				writeFileSync(join(tree.dir, "late.txt"), "last draft");
			}),
		);
		const tree = await trees.add(repo, 1);
		if (committed) await change(tree.dir);
		const tip = await git(tree.dir, "rev-parse", "HEAD");
		const result = await trees.integrate(tree);
		expect(result.status).toBe(committed ? "merged" : "refused");
		const report = integrationText(result, tree.branch);
		expect(report).toContain(tree.branch);
		expect(report).toContain(tree.dir);
		expect(report).toContain("worktree remove");
		expect(readFileSync(join(tree.dir, "late.txt"), "utf8")).toBe("last draft");
		expect(await git(clone, "rev-parse", "HEAD")).toBe(tip);
		expect(await git(clone, "rev-parse", tree.branch)).toBe(tip);
	});
}

test("a newer branch tip at removal survives even after Git removed the worktree", async () => {
	const { shelf } = await fixture();
	const clone = await shelf.add(repo);
	const trees = new WorkerTrees(
		shelf.dir,
		() => clone,
		new BeforeRemoval(() => change(tree.dir)),
	);
	const tree = await trees.add(repo, 1);
	const result = await trees.integrate(tree);
	expect(existsSync(tree.dir)).toBe(false);
	expect(await git(clone, "log", "-1", "--format=%s", tree.branch)).toBe(
		"Add change.txt",
	);
	expect(integrationText(result, tree.branch)).toContain("branch worker/1");
	expect(await git(clone, "rev-parse", "HEAD")).toBe(tree.base);
});
