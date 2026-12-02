import { describe, expect, test } from "bun:test";
import { attachFileExtension } from "../shared/attach-file-tool.ts";
import {
	findWorkspaceFile,
	readWorkspaceFile,
	WorkspaceFileError,
	writeWorkspaceFile,
} from "../shared/workspace-files.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import { callRegisteredTool, registeredTools } from "../testing/run-tool.ts";
import { runnerBinding, runnerRoots } from "./runner-session.ts";
import { runnerSettings } from "./settings.ts";

const WS = "/roundtable-runner/ws/web_c1";

function roots() {
	const runner = new FakeRunner();
	const binding = runnerBinding(
		{
			settings: runnerSettings({ driver: "socket", socket: "/s/runner.sock" }),
			port: () => runner,
		},
		"web:c1",
	);
	return { runner, roots: runnerRoots(binding) };
}

const refused = (promise: Promise<unknown>) =>
	promise.then(
		() => undefined,
		(error: unknown) => error,
	);

describe("a session's files in the runner", () => {
	test("are found relative to the workspace and read through the runner", async () => {
		const { runner, roots: at } = roots();
		runner.files.set(`${WS}/out/report.csv`, Buffer.from("a,b\n"));
		const file = await findWorkspaceFile("out/report.csv", at);
		expect(file).toMatchObject({
			path: "out/report.csv",
			realPath: `${WS}/out/report.csv`,
			name: "report.csv",
			size: 4,
		});
		expect(Buffer.from(await readWorkspaceFile(file, 100)).toString()).toBe(
			"a,b\n",
		);
		expect(runner.calls.map((c) => c.op)).toEqual(["stat", "read"]);
	});

	test("a path outside the workspace is refused before the runner is asked", async () => {
		const { runner, roots: at } = roots();
		for (const path of ["/etc/hosts", "../web_c2/x", "/roundtable-runner/ws"]) {
			const error = await refused(findWorkspaceFile(path, at));
			expect(error).toBeInstanceOf(WorkspaceFileError);
			expect((error as Error).message).toContain("outside the workspace");
		}
		expect(runner.calls).toEqual([]);
	});

	test("a symlink to a host path is refused as the runner judges it, so it cannot be sent", async () => {
		const { runner, roots: at } = roots();
		runner.links.set(`${WS}/passwd`, "/etc/passwd");
		const error = await refused(findWorkspaceFile("passwd", at));
		expect(error).toBeInstanceOf(WorkspaceFileError);
		expect((error as Error).message).toBe(
			"passwd is outside the workspace; only files inside it can be sent.",
		);
		expect(runner.calls.map((c) => c.op)).toEqual(["stat"]);
	});

	test("a missing file and a directory are refused with what the model can fix", async () => {
		const { runner, roots: at } = roots();
		runner.files.set(`${WS}/dir/x`, Buffer.from("x"));
		expect(
			((await refused(findWorkspaceFile("nope.txt", at))) as Error).message,
		).toBe("nope.txt does not exist.");
		expect(
			((await refused(findWorkspaceFile("dir", at))) as Error).message,
		).toBe("dir is not a file.");
	});

	test("a new file is written through the runner, its directory made first", async () => {
		const { runner, roots: at } = roots();
		await writeWorkspaceFile(
			`${WS}/.tmp/drawings/a.png`,
			Buffer.from("png"),
			at,
		);
		expect(runner.files.get(`${WS}/.tmp/drawings/a.png`)?.toString()).toBe(
			"png",
		);
		expect(runner.calls.map((c) => `${c.op} ${c.path}`)).toEqual([
			`mkdir ${WS}/.tmp/drawings`,
			`write ${WS}/.tmp/drawings/a.png`,
		]);
	});

	test("attach_file sends a file from the runner, and refuses a symlink to the host", async () => {
		const { runner, roots: at } = roots();
		runner.files.set(`${WS}/chart.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		runner.links.set(`${WS}/hosts`, "/etc/hosts");
		const [tool] = await registeredTools(attachFileExtension(at));
		if (!tool) throw new Error("attach_file was not registered");
		const sent = await callRegisteredTool(tool, { path: "chart.png" }, true);
		expect(sent.text).toBe("chart.png (4 bytes) will appear with your reply.");
		expect(sent.files.map((file) => file.name)).toEqual(["chart.png"]);
		const link = await callRegisteredTool(tool, { path: "hosts" }, true);
		expect(link.text).toBe(
			"Not attached: hosts is outside the workspace; only files inside it can be sent.",
		);
		expect(link.files).toEqual([]);
	});
});
