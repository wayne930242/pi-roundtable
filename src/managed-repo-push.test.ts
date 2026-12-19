import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { renameSync } from "node:fs";
import {
	type CodingOptions,
	coding,
} from "../packages/coding/src/coding-plugin.ts";
import { GitRunner } from "../packages/coding/src/git-run.ts";
import {
	change,
	fixture,
	git,
	removeTemp,
} from "../packages/coding/src/testing/repo-fixture.ts";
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

const repo = "sample/project";
const operations = new ApprovalOperationStore(managedSource);
const cleanup: (() => void)[] = [];
const hosts: Awaited<ReturnType<typeof testPlugin>>[] = [];
let db: ScratchDatabase;

async function pushCase(mode: "held" | "owned" | "missing" | "off" = "held") {
	const { shelf, origin } = await fixture();
	const dir = await shelf.add(repo);
	await change(dir);
	const sha = await git(dir, "rev-parse", "HEAD");
	const remote = () => git(origin, "rev-parse", "main");
	const state = {
		generation: "account-v1",
		destination: origin,
		owned: mode === "owned",
	};
	const options: CodingOptions = {
		shelfDir: shelf.dir,
		model: "faux/worker",
		isOwnerRepo: () => state.owned,
		postChangeReport: async () => {},
		...(mode === "off"
			? {}
			: {
					managedPush: () =>
						state.generation
							? { generation: state.generation, destination: state.destination }
							: undefined,
				}),
	};
	const host = await testPlugin(coding(options));
	hosts.push(host);
	const report = () => host.runTool("repo_change_report", { repo });
	if (mode !== "missing") expect(await report()).toContain(sha);
	const tool = required(
		host.contribution.tools?.find((t) => t.name === "repo_push"),
	);
	const input = { repo, sha: sha.slice(0, 8) };
	const install = () =>
		policySession(db, cleanup, {
			tool: tool.session,
			name: tool.name,
			tier: tool.minTier,
			rules: [...required(host.contribution.holdRules)],
			input,
		});
	return {
		state,
		options,
		host,
		tool,
		dir,
		origin,
		sha,
		remote,
		before: await remote(),
		report,
		install,
		input,
	};
}

describeDb("the coding plugin's installed repo_push", () => {
	beforeAll(async () => {
		db = await scratchDatabase();
		await approvalOperationsMigration.up(db.sql);
	});
	afterEach(async () => {
		for (const dispose of cleanup.splice(0).reverse()) dispose();
		for (const host of hosts.splice(0)) await host.stop();
		removeTemp();
	});
	afterAll(() => db.drop());
	test("no implicit source, binding or new role on an unconfigured host", async () => {
		const h = await pushCase("off");
		expect(h.tool.session.managed).toBeUndefined();
		expect(h.tool.minTier).toBe("owner");
		expect(h.host.holds(h.tool.name, h.input, {})).toContain(h.origin);
	});
	for (const kind of ["https", "local", "revoked"]) {
		test(`legacy cards keep their actual destination and host wording outside a live plan: ${kind}`, async () => {
			const h = await pushCase();
			const target =
				kind === "https"
					? "https://elsewhere.example.invalid/x/y.git"
					: kind === "local"
						? `${h.origin}.other`
						: h.origin;
			// The shelf fetches only from the fixture. Never contact or push to the alternate destination.
			if (kind === "revoked") h.state.generation = "";
			else {
				await git(h.dir, "remote", "set-url", "--push", "origin", target);
				expect(await h.report()).toContain(h.sha);
			}
			const describe = () => h.host.holds(h.tool.name, h.input, {});
			expect(
				describe() ===
					`Push ${repo} commit ${h.input.sha} to ${target}, branch main`,
			).toBe(true);
			h.options.pushHoldText = (project, sha) => `Review ${project} at ${sha}`;
			expect(describe()).toBe(`Review ${repo} at ${h.input.sha}`);
			const f = await h.install();
			expect(await f.issue()).toEqual([]);
			expect(JSON.stringify(f.state.results)).toContain(
				"The held operation is unavailable",
			);
			expect(await h.remote()).toBe(h.before);
		});
	}
	test("the card names the full reported commit and branch; one press, one exact update", async () => {
		const h = await pushCase();
		const f = await h.install();
		const card = required((await f.issue())[0]);
		const binding = required(await operations.locate(db.sql, card.ref)).binding;
		expect(binding.payload.registration).toBe("<inline:tool:repo_push>");
		expect(binding.payload.holdRules).toEqual(["tool:repo_push"]);
		expect(binding.payload.minTier).toBe("owner");
		expect(card.message).toContain(h.sha);
		expect(card.message).toContain("main");
		expect(JSON.stringify([card, binding])).not.toContain(h.origin);
		expect(await h.remote()).toBe(h.before);
		const counts = [f.state.models, f.state.judgments];
		const decision = press(card);
		await f.api().decide(ada, decision);
		await f.drain();
		expect((await operations.locate(db.sql, card.ref))?.phase).toBe(
			"succeeded",
		);
		await f.api().decide(ada, decision);
		await f.drain();
		expect(await h.remote()).toBe(h.sha);
		expect([f.state.models, f.state.judgments]).toEqual(counts);
		expect(await f.issue()).toEqual([]);
		expect(JSON.stringify(f.state.results.at(-1))).toContain(
			"The held operation is unavailable",
		);
	});
	test("owner exemption still runs without provider evidence", async () => {
		const h = await pushCase("owned");
		h.state.generation = "";
		const f = await h.install();
		expect(await f.issue()).toEqual([]);
		expect(await h.remote()).toBe(h.sha);
	});
	test("a host that already allows tool:repo_push spends exactly once", async () => {
		const h = await pushCase();
		const f = await h.install();
		f.state.yolo = true;
		f.state.allow.push("tool:repo_push");
		expect(await f.issue()).toEqual([]);
		expect(f.state.auto).toHaveLength(1);
		expect(await h.remote()).toBe(h.sha);
	});
	for (const reason of ["missing", "provider", "destination", "sha"]) {
		test(`no target proof, no card or text: ${reason}`, async () => {
			const h = await pushCase(reason === "missing" ? "missing" : "held");
			if (reason === "provider") h.state.generation = "";
			if (reason === "destination") h.state.destination += ".other";
			if (reason === "sha") h.input.sha = "0123456789abcdef";
			const f = await h.install();
			expect(await f.issue()).toEqual([]);
			// One effort selection on the original turn, no second turn or release judge.
			expect([f.state.models, f.state.judgments]).toEqual([2, 1]);
			expect(JSON.stringify(f.state.results)).toContain(
				"The held operation is unavailable",
			);
			expect(await h.remote()).toBe(h.before);
		});
	}
	for (const reason of [
		"report",
		"head",
		"destination",
		"branch",
		"shelf",
		"provider",
		"ownership",
		"registration",
		"stop",
	]) {
		test(`changed ${reason} cannot spend the original press`, async () => {
			const h = await pushCase();
			const f = await h.install();
			const card = required((await f.issue())[0]);
			if (reason === "report") expect(await h.report()).toContain(h.sha);
			if (reason === "head") await change(h.dir, "more.txt");
			if (reason === "destination")
				await git(
					h.dir,
					"remote",
					"set-url",
					"--push",
					"origin",
					`${h.origin}.absent`,
				);
			if (reason === "branch")
				await git(h.origin, "symbolic-ref", "HEAD", "refs/heads/next");
			if (reason === "shelf") {
				renameSync(h.dir, `${h.dir}-old`);
				await git(h.origin, "clone", `${h.dir}-old`, h.dir);
				await git(h.dir, "remote", "set-url", "origin", h.origin);
			}
			if (reason === "provider") h.state.generation = "account-v2";
			if (reason === "ownership") h.state.owned = true;
			if (reason === "registration") delete h.tool.session.managed;
			if (reason === "stop") await f.api().stop(ada, stop(card));
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(await h.remote()).toBe(h.before);
		});
	}
	for (const reason of [
		"head",
		"branch",
		"remote",
		"source",
		"provider",
		"ownership",
		"registration",
		"stop",
	]) {
		test(`while status is returning: recheck ${reason} before spawning Git`, async () => {
			const h = await pushCase();
			const f = await h.install();
			const card = required((await f.issue())[0]);
			const original = GitRunner.prototype.git;
			let waited = false;
			const spy = spyOn(GitRunner.prototype, "git").mockImplementation(
				async function (this: GitRunner, dir, ...args) {
					const result = await original.call(this, dir, ...args);
					if (args[0] === "status") {
						if (reason === "head") await change(h.dir, "more.txt");
						if (reason === "branch")
							await git(h.origin, "symbolic-ref", "HEAD", "refs/heads/next");
						if (reason === "remote")
							await git(
								h.dir,
								"remote",
								"set-url",
								"--push",
								"origin",
								`${h.origin}.absent`,
							);
						if (reason === "source") f.state.current = false;
						if (reason === "provider") h.state.generation = "account-v2";
						if (reason === "ownership") h.state.owned = true;
						if (reason === "registration") delete h.tool.session.managed;
						if (reason === "stop") await f.api().stop(ada, stop(card));
						waited = true;
					}
					return result;
				},
			);
			try {
				await f.api().decide(ada, press(card));
				await f.drain();
			} finally {
				spy.mockRestore();
			}
			expect(waited).toBe(true);
			expect(await h.remote()).toBe(h.before);
		});
	}
});
