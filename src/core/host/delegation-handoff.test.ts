import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { BackgroundTurn } from "../contract/channels.ts";
import type { ChannelKey, SessionContext } from "../domain/sessions.ts";
import { silentLogger } from "../kernel/log.ts";
import { WebResearchWorker } from "../modules/delegation/web-research-worker.ts";
import { DELEGATION } from "../plugin-api/services.ts";
import {
	ANN,
	context,
	contextOf,
	GROUP,
	HOME,
	OUTSIDE,
	privateTo,
	registered,
	seat,
} from "../testing/module-sessions.ts";
import { setUpModules } from "../testing/modules.ts";
import { type DefineOverrides, defineRoundtable } from "./define-roundtable.ts";

const DM: ChannelKey = "discord:ann-dm";
const asker = { ...ANN, id: "ann-here" };
const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

/** Take the real modules plugin from the host assembly. No model or surface connects. */
async function assembled(
	overrides: DefineOverrides,
	direct: ChannelKey | Promise<ChannelKey> = DM,
) {
	const dataDir = mkdtempSync(join(tmpdir(), "roundtable-delegation-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dataDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const { plugins } = await defineRoundtable(
		{
			access: { owners: [{ name: "Ada", principal: "primary" }] },
			database: { url: "postgres://localhost/unused" },
			dataDir,
			model: "test/worker",
		},
		{ ...overrides, logger: silentLogger(), modelRuntime },
	);
	const plugin = plugins.find(({ name }) => name === "modules");
	if (!plugin) throw new Error("missing built-in modules");
	const worker = spyOn(WebResearchWorker.prototype, "run").mockResolvedValue(
		"found it",
	);
	cleanup.push(() => worker.mockRestore());
	const setup = await setUpModules({
		plugin,
		direct: { [asker.principalId]: direct },
	});
	const jobs = setup.services.get(DELEGATION);
	const delegate = async (session: SessionContext) => {
		const [tool] = await registered(setup, session, "delegate");
		if (tool?.name !== "delegate_task")
			throw new Error("missing delegate_task");
		return tool;
	};
	return { delegate, jobs, worker, record: setup.record };
}

function checkReport(turn: BackgroundTurn | undefined, channel: ChannelKey) {
	expect(turn).toMatchObject({
		channel,
		target: "owner",
		author: { id: asker.id, name: asker.name, principalId: asker.principalId },
		tier: asker.tier,
		report: true,
	});
	expect(turn).not.toHaveProperty("approval");
	expect(turn?.text).not.toContain("handoff");
}

test("by default even a handoff delegates without reading or marking the origin", async () => {
	const { delegate, jobs, record } = await assembled({});
	let reads = 0;
	const tool = await delegate({
		...contextOf(asker, HOME),
		provenance: () => {
			reads++;
			return "handoff";
		},
	});
	await tool.execute("1", { title: "check", task: "look it up" });
	await jobs.idle();
	expect(reads).toBe(0);
	checkReport(record.reportTurns[0], HOME);
	expect(record.reportTurns[0]).not.toHaveProperty("provenance");
});

test("opting in does not change a named agent's group seat or a session without a provenance reader", async () => {
	const { delegate, jobs, record } = await assembled({
		delegationHandoff: true,
	});
	const agent = await delegate({
		...context(seat),
		provenance: () => "handoff",
	});
	const legacy = await delegate(contextOf(asker, HOME));
	for (const tool of [agent, legacy]) {
		await tool.execute("1", {
			title: "check",
			task: "look it up",
			provenance: "handoff",
		});
		await jobs.idle();
	}
	expect(record.threadOrigins).toEqual([GROUP, HOME]);
	expect(record.reportChannels).toEqual([HOME, HOME]);
	for (const turn of record.reportTurns)
		expect(turn).not.toHaveProperty("provenance");
});

test("a direct fallback keeps the invoking turn's handoff through lookup and a second delegation there", async () => {
	const lookup = Promise.withResolvers<ChannelKey>();
	const { delegate, jobs, worker, record } = await assembled(
		{ delegationHandoff: true },
		lookup.promise,
	);
	let source: BackgroundTurn["provenance"];
	const tool = await delegate({
		...privateTo(contextOf(asker, OUTSIDE), asker.principalId),
		provenance: () => source,
	});
	source = "handoff";
	const started = tool.execute("1", {
		title: "first",
		task: "research",
		provenance: "local",
	});
	source = undefined;
	expect(record.directAsked).toEqual([asker.principalId]);
	expect(worker).not.toHaveBeenCalled();
	lookup.resolve(DM);
	expect((await started).content[0]?.text).toContain("Ann's direct messages");
	await jobs.idle();
	const [first] = record.reportTurns;
	if (!first) throw new Error("missing first report");
	checkReport(first, DM);
	expect(first.text).toContain("### Report\nfound it");
	expect(first.provenance).toBe("handoff");
	const followUp = await delegate({
		...contextOf(asker, first.channel),
		provenance: () => first.provenance,
	});
	worker.mockRejectedValueOnce(new Error("no source"));
	await followUp.execute("2", { title: "again", task: "verify" });
	await jobs.idle();
	expect(worker.mock.calls.map(([task]) => task)).toEqual([
		"research",
		"verify",
	]);
	expect(record.threadOrigins).toEqual([OUTSIDE, DM]);
	expect(record.reportChannels).toEqual([DM, DM]);
	const second = record.reportTurns[1];
	checkReport(second, DM);
	expect(second?.text).toContain("failed: no source");
	expect(second?.provenance).toBe("handoff");
});

test("overlapping calls on one session keep their own provenance on both failure and success", async () => {
	const { delegate, jobs, record, worker } = await assembled({
		delegationHandoff: true,
	});
	let source: BackgroundTurn["provenance"];
	const tool = await delegate({
		...contextOf(asker, HOME),
		provenance: () => source,
	});
	const delayed = Promise.withResolvers<string>();
	worker.mockImplementationOnce(() => delayed.promise);
	source = "handoff";
	await tool.execute("1", { title: "slow", task: "check one" });
	source = undefined;
	await tool.execute("2", {
		title: "fast",
		task: "check two",
		provenance: "handoff",
	});
	delayed.reject(new Error("unavailable"));
	await jobs.idle();
	expect(record.reportChannels).toEqual([HOME, HOME]);
	const [fast, slow] = record.reportTurns;
	checkReport(fast, HOME);
	expect(fast?.text).toContain("### Task\ncheck two");
	expect(fast).not.toHaveProperty("provenance");
	checkReport(slow, HOME);
	expect(slow?.text).toContain("failed: unavailable");
	expect(slow?.provenance).toBe("handoff");
});
