import { expect, spyOn, test } from "bun:test";
import type {
	ExtensionAPI,
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { THE_SPEAKER } from "pi-roundtable";
import { OWNER_SPEAKER, testPlugin } from "pi-roundtable/testing";
import { type CodingPresentation, coding } from "./coding-plugin.ts";
import { type ChangeReport, RepoShelf, reportPost } from "./repo-shelf.ts";
import { gate, surface } from "./testing/coding-fixture.ts";

function report(repo: string): ChangeReport {
	return {
		repo,
		branch: "main",
		sha: "a".repeat(40),
		commits: ["aaaaaaaaaaaa Example"],
		diffstat: "1 file changed",
		target: "example",
	};
}

const options = { shelfDir: "unused", model: "faux/worker" };
const owner = { speaker: OWNER_SPEAKER };
const name = "repo_change_report";

// runTool has no named agent, so use the same registration with an agent scope.
async function namedReport(harness: Awaited<ReturnType<typeof testPlugin>>) {
	const tool = harness.contribution.tools?.find((item) => item.name === name);
	if (!tool?.agent) throw new Error("missing agent report tool");
	const channel = "test:room";
	const factory = tool.session.snapshot().factory({
		kind: "agent",
		homeChannel: channel,
		turnChannel: channel,
		agent: { name: "example", home: channel, session: channel },
		compaction: { wrap: (item) => item },
		conversation: { visibility: "shared" },
		addressee: THE_SPEAKER,
		memory: "speaker",
		speaker: () => OWNER_SPEAKER,
		provenance: () => "handoff",
		runTask: async () => "",
	});
	let registered: Pick<ToolDefinition, "execute"> | undefined;
	await factory?.({
		registerTool: (definition) => {
			registered = definition;
		},
	} as ExtensionAPI);
	if (!registered) throw new Error("report tool not registered");
	const answer = await registered.execute(
		"call",
		{ repo: "sample/named" },
		undefined,
		undefined,
		{} as ExtensionToolContext,
	);
	return answer.content;
}

test("each registered report presents only its own turn's handoff and agent flags", async () => {
	const entered = gate<void>();
	const release = gate<void>();
	const seen = new Map<string, unknown>();
	const posts: string[] = [];
	const harness = await testPlugin(
		coding({
			...options,
			ownerRepos: ["sample/external"],
			presentation: {
				changeReport: ({ repo }, direct, defaults, context) => {
					seen.set(repo, context);
					expect(direct).toBe(repo === "sample/external");
					expect(defaults.post).toBe(reportPost(report(repo), direct));
					return { post: `record:${repo}`, result: `guide:${repo}` };
				},
			},
			postChangeReport: async (_turn, text) => {
				posts.push(text);
			},
		}),
	);
	using _shelf = spyOn(RepoShelf.prototype, "report").mockImplementation(
		async (repo) => {
			if (repo === "sample/external") {
				entered.resolve();
				await release.promise;
			}
			return report(repo);
		},
	);
	const external = harness.runTool(
		name,
		{ repo: "sample/external" },
		{
			...owner,
			provenance: "handoff",
		},
	);
	try {
		await entered.promise;
		expect(
			await harness.runTool(
				name,
				{ repo: "sample/local", provenance: "handoff", hasAgent: true },
				owner,
			),
		).toBe("guide:sample/local");
		expect(await namedReport(harness)).toEqual([
			{ type: "text", text: "guide:sample/named" },
		]);
		release.resolve();
		expect(await external).toBe("guide:sample/external");
		expect(posts).toEqual([
			"record:sample/local",
			"record:sample/named",
			"record:sample/external",
		]);
		expect(seen.get("sample/external")).toStrictEqual({
			provenance: "handoff",
			hasAgent: false,
		});
		expect(seen.get("sample/local")).toStrictEqual({ hasAgent: false });
		expect(seen.get("sample/named")).toStrictEqual({
			provenance: "handoff",
			hasAgent: true,
		});
		await harness.runTool(name, { repo: "sample/repeat" }, owner);
		expect(seen.get("sample/repeat")).not.toBe(seen.get("sample/local"));
	} finally {
		release.resolve();
		await external;
		await harness.stop();
	}
});

test("three-argument report hooks and callers still work, and no hook keeps the default pair", async () => {
	const repo = "sample/project";
	const standard = reportPost(report(repo));
	const legacy: CodingPresentation = {
		changeReport: (_report, _direct, defaults) => ({
			...defaults,
			result: "legacy",
		}),
	};
	const pair = { post: standard, result: standard };
	expect(legacy.changeReport?.(report(repo), false, pair).result).toBe(
		"legacy",
	);
	using _shelf = spyOn(RepoShelf.prototype, "report").mockImplementation(
		async (repo) => report(repo),
	);
	for (const presentation of [legacy, undefined]) {
		const chat = surface();
		const harness = await testPlugin(coding({ ...options, presentation }), {
			surfaces: [chat],
		});
		try {
			const result = await harness.runTool(
				name,
				{ repo },
				{ ...owner, channel: "test:room", provenance: "handoff" },
			);
			expect(result).toBe(presentation ? "legacy" : standard);
			expect(chat.posts).toEqual([standard]);
		} finally {
			await harness.stop();
		}
	}
});
