import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { activeToolsExtension } from "pi-roundtable/kit";
import {
	readyCapabilities,
	SHELL_TOOLS,
	shellMode,
	shellPrompt,
	startShell,
	workerToolNames,
} from "./pi-shell.ts";
import { outboxFiles } from "./pi-tools.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const stop of cleanup.splice(0)) stop();
});

function restoreEnv(): void {
	const saved = { ...process.env };
	cleanup.push(() => {
		for (const key of Object.keys(process.env))
			if (!(key in saved)) delete process.env[key];
		Object.assign(process.env, saved);
	});
}

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "sbx-shell-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("the shell is on only when the host set SANDBOX_SHELL=1, and network only with SANDBOX_NETWORK=1", () => {
	expect(shellMode({})).toBeUndefined();
	expect(shellMode({ SANDBOX_SHELL: "0" })).toBeUndefined();
	expect(shellMode({ SANDBOX_NETWORK: "1" })).toBeUndefined();
	expect(shellMode({ SANDBOX_SHELL: "1" })).toEqual({ network: false });
	expect(shellMode({ SANDBOX_SHELL: "1", SANDBOX_NETWORK: "1" })).toEqual({
		network: true,
	});
});

test("the worker's tools gain bash, read, edit and write only with a shell", () => {
	const content = {
		model: { provider: "p", id: "m" },
		skillsDir: "/skills",
		toolNames: ["extra"],
	};
	expect(workerToolNames(content, false)).toEqual([
		"read_attachment",
		"read_skill",
		"extra",
	]);
	expect(SHELL_TOOLS).toEqual(["bash", "read", "edit", "write"]);
	expect(workerToolNames(content, true)).toEqual([
		"read_attachment",
		"read_skill",
		"extra",
		"bash",
		"read",
		"edit",
		"write",
	]);
});

test("the ready handshake reports a shell only when one is running", () => {
	expect(readyCapabilities(false)).toEqual({
		privateTo: true,
		readerRecords: true,
	});
	expect(readyCapabilities(true)).toEqual({
		privateTo: true,
		readerRecords: true,
		shell: true,
	});
});

test("user-level installs of pip, uv, npm and bun land in the workspace and their bins come first on PATH", () => {
	const workspace = tempDir();
	const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin" };
	startShell({ network: true }, workspace, env, () => null);
	expect(env).toMatchObject({
		PYTHONUSERBASE: `${workspace}/.local`,
		PIP_BREAK_SYSTEM_PACKAGES: "1",
		npm_config_prefix: `${workspace}/.local`,
		npm_config_cache: `${workspace}/.cache/npm`,
		BUN_INSTALL: `${workspace}/.bun`,
		BUN_INSTALL_CACHE_DIR: `${workspace}/.cache/bun`,
		UV_CACHE_DIR: `${workspace}/.cache/uv`,
		UV_TOOL_DIR: `${workspace}/.local/share/uv/tools`,
		UV_TOOL_BIN_DIR: `${workspace}/.local/bin`,
		UV_PYTHON_INSTALL_DIR: `${workspace}/.local/share/uv/python`,
		XDG_CACHE_HOME: `${workspace}/.cache`,
		XDG_DATA_HOME: `${workspace}/.local/share`,
		PATH: `${workspace}/.local/bin:${workspace}/.bun/bin:/usr/bin:/bin`,
	});
	for (const dir of [".local/bin", ".bun/bin", ".cache"])
		expect(existsSync(join(workspace, dir))).toBe(true);
	// A second start (the worker restarting in the same process image) does not stack PATH entries.
	startShell({ network: true }, workspace, env, () => null);
	expect(env.PATH).toBe(
		`${workspace}/.local/bin:${workspace}/.bun/bin:/usr/bin:/bin`,
	);
});

test("the shell prompt tells the model where files are, how to handle office files, installs and the network", () => {
	const online = shellPrompt({
		workspace: "/workspace",
		attachments: "/workspace/attachments",
		network: true,
		runtimes: ["python3", "pip", "uv", "node", "npm", "bun"],
	});
	for (const phrase of [
		"bash",
		"/workspace",
		"/workspace/attachments",
		"$SANDBOX_OUTBOX",
		"xlsx",
		"docx",
		"pptx",
		"csv",
		"pdf",
		"python3, pip, uv, node, npm, bun",
		"pip install",
		"npm install -g",
		"bun add -g",
		"no root",
		"public internet",
		"no host files",
	])
		expect(online).toContain(phrase);
	const offline = shellPrompt({
		workspace: "/workspace",
		attachments: "/workspace/attachments",
		network: false,
		runtimes: [],
	});
	expect(offline).toContain("no network");
	expect(offline).not.toContain("public internet");
});

test("startShell names the runtimes found on the new PATH", () => {
	const workspace = tempDir();
	const env: Record<string, string | undefined> = { PATH: "/usr/bin" };
	const prompt = startShell({ network: false }, workspace, env, (name, path) =>
		["python3", "node"].includes(name) && path?.startsWith(workspace)
			? `/usr/bin/${name}`
			: null,
	);
	expect(prompt).toContain("python3, node");
});

async function session(
	tools: readonly string[],
	seen: TranscriptContext[],
	command = "echo shell:$PYTHONUSERBASE",
) {
	const dir = tempDir();
	const core = createFauxCore({
		provider: "faux",
		models: [{ id: "worker", contextWindow: 1_000_000 }],
	});
	core.setResponses([
		fauxAssistantMessage(fauxToolCall("bash", { command }), {
			stopReason: "toolUse",
		}),
		(context: TranscriptContext) => {
			seen.push(context);
			return fauxAssistantMessage("done");
		},
	]);
	const agentDir = join(dir, "agent");
	const modelRuntime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const loader = new DefaultResourceLoader({
		cwd: dir,
		agentDir,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
		extensionFactories: [
			{
				name: "faux",
				factory: (pi) =>
					pi.registerProvider("faux", {
						api: core.api,
						apiKey: "offline",
						baseUrl: "http://faux.invalid",
						streamSimple: core.streamSimple,
						models: core.models,
					}),
			},
			{ name: "active-tools", factory: activeToolsExtension(() => tools) },
		],
	});
	await loader.reload();
	const created = await createAgentSession({
		cwd: dir,
		agentDir,
		modelRuntime,
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(dir),
		noTools: "builtin",
	});
	cleanup.push(() => created.session.dispose());
	const model = modelRuntime.getModel("faux", "worker");
	if (!model) throw new Error("missing faux model");
	await created.session.setModel(model);
	created.session.setThinkingLevel("off");
	return created.session;
}

test("a real Pi session runs bash with the install environment only when the shell is on", async () => {
	const workspace = tempDir();
	restoreEnv();
	startShell({ network: false }, workspace, process.env, () => null);
	const content = {};
	const result = (seen: TranscriptContext[]) =>
		JSON.stringify(seen[0]?.messages.at(-1));

	const sealedSeen: TranscriptContext[] = [];
	const sealed = await session(workerToolNames(content, false), sealedSeen);
	await sealed.prompt("run it");
	expect(sealed.getActiveToolNames()).not.toContain("bash");
	expect(result(sealedSeen)).not.toContain(`shell:${workspace}/.local`);

	const shellSeen: TranscriptContext[] = [];
	const shell = await session(workerToolNames(content, true), shellSeen);
	await shell.prompt("run it");
	expect(shell.getActiveToolNames()).toEqual(
		expect.arrayContaining(["bash", "read", "edit", "write"]),
	);
	expect(result(shellSeen)).toContain(`shell:${workspace}/.local`);
});

test("a file bash edits from an attachment into $SANDBOX_OUTBOX comes back as a reply file", async () => {
	const workspace = tempDir();
	restoreEnv();
	startShell({ network: false }, workspace, process.env, () => null);
	const attachments = join(workspace, "attachments");
	const outbox = join(workspace, "outbox", "turn-1");
	mkdirSync(attachments, { recursive: true });
	mkdirSync(outbox, { recursive: true });
	writeFileSync(join(attachments, "plates.xlsx"), "original");
	process.env.SANDBOX_OUTBOX = outbox;
	const seen: TranscriptContext[] = [];
	const shell = await session(
		workerToolNames({}, true),
		seen,
		`cd "${attachments}" && { cat plates.xlsx; printf ' edited'; } > "$SANDBOX_OUTBOX/plates.xlsx"`,
	);
	await shell.prompt("edit it and send it back");
	expect(outboxFiles(outbox)).toEqual([
		{
			name: "plates.xlsx",
			data: Buffer.from("original edited").toString("base64"),
		},
	]);
});
