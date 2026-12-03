import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { silentLogger } from "pi-roundtable/testing";
import { PiSandboxBroker } from "./pi-broker.ts";
import {
	type PiContainerDriver,
	type PiContainerSpec,
	PiDockerContainerDriver,
	piContainerCreateBody,
} from "./pi-container-driver.ts";
import type { PiTurnRequest } from "./pi-protocol.ts";
import {
	PiSandboxRuntime,
	type PiSandboxRuntimeOptions,
} from "./pi-runtime.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

const spec: PiContainerSpec = {
	name: "sandbox-test",
	image: "sandbox:test",
	channel: "discord:party",
	profile: "profile",
	runDir: "/srv/c/run",
	workspaceDir: "/srv/c/workspace",
	uid: 1000,
	gid: 1000,
};

/** The sealed container exactly as 0.54.1 created it; neither option may change it when unset. */
const SEALED = {
	Image: "sandbox:test",
	User: "1000:1000",
	Env: [
		"SANDBOX_PROFILE=profile",
		"TZ=UTC",
		"ANTHROPIC_BASE_URL=http://127.0.0.1:8080/anthropic",
		"CLAUDE_CODE_OAUTH_TOKEN=sandbox-dummy-token",
		"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
		"SANDBOX_CONTENT=/app/worker/content.ts",
		"HOME=/tmp/home",
		"PI_CODING_AGENT_DIR=/tmp/pi-agent",
		"CLAUDE_CONFIG_DIR=/workspace/claude",
	],
	Labels: {
		"roundtable.sandbox.channel": "discord:party",
		"roundtable.sandbox.profile": "profile",
	},
	HostConfig: {
		NetworkMode: "none",
		ReadonlyRootfs: true,
		Tmpfs: { "/tmp": "rw,nosuid,nodev,size=512m,mode=1777" },
		MemorySwap: 1610612736,
		Ulimits: [{ Name: "nofile", Soft: 256, Hard: 256 }],
		CapDrop: ["ALL"],
		SecurityOpt: ["no-new-privileges"],
		Memory: 1610612736,
		NanoCpus: 1000000000,
		PidsLimit: 256,
		Binds: ["/srv/c/run:/run/sandbox:ro", "/srv/c/workspace:/workspace"],
		RestartPolicy: { Name: "unless-stopped" },
		LogConfig: { Type: "journald", Config: { tag: "sandbox/discord:party" } },
	},
};

type Body = Omit<typeof SEALED, "Labels"> & {
	Labels: Record<string, string>;
};

test("with neither option the container is byte-for-byte the sealed one", () => {
	expect(JSON.stringify(piContainerCreateBody(spec))).toBe(
		JSON.stringify(SEALED),
	);
	expect(
		JSON.stringify(
			piContainerCreateBody({ ...spec, shell: false, network: "none" }),
		),
	).toBe(JSON.stringify(SEALED));
});

test("a named network replaces only the network mode and records itself in a label", () => {
	const body = piContainerCreateBody({ ...spec, network: "party-net" }) as Body;
	expect(body.HostConfig).toEqual({
		...SEALED.HostConfig,
		NetworkMode: "party-net",
	});
	expect(body.Labels).toEqual({
		...SEALED.Labels,
		"roundtable.sandbox.access": "network=party-net",
	});
	expect(body.Env).toEqual([...SEALED.Env, "SANDBOX_NETWORK=1"]);
});

test("the network name is refused when it would leave the container's own namespace", () => {
	for (const network of [
		"host",
		"HOST",
		"container:abc",
		"",
		"-x",
		"a b",
		"x".repeat(129),
		"net\nwork",
	])
		expect(() => piContainerCreateBody({ ...spec, network })).toThrow(
			/network/i,
		);
});

test("a shell keeps every hardening setting and adds only its flag", () => {
	const body = piContainerCreateBody({
		...spec,
		shell: true,
		network: "party-net",
	}) as Body;
	expect(body.HostConfig).toEqual({
		...SEALED.HostConfig,
		NetworkMode: "party-net",
	});
	expect(body.User).toBe("1000:1000");
	expect(body.Env).toEqual([
		...SEALED.Env,
		"SANDBOX_SHELL=1",
		"SANDBOX_NETWORK=1",
	]);
	expect(body.Labels["roundtable.sandbox.access"]).toBe(
		"shell,network=party-net",
	);
	expect(
		(piContainerCreateBody({ ...spec, shell: true }) as Body).HostConfig
			.NetworkMode,
	).toBe("none");
});

test("the docker driver recreates a running container whose shell or network differs", async () => {
	const dir = mkdtempSync("/tmp/pi-shell-docker-");
	const socket = join(dir, "docker.sock");
	const calls: string[] = [];
	let access: string | undefined;
	const server = Bun.serve({
		unix: socket,
		async fetch(request) {
			const url = new URL(request.url);
			calls.push(`${request.method} ${url.pathname}`);
			if (url.pathname.endsWith("/json"))
				return Response.json({
					State: { Running: true },
					Config: {
						Image: "sandbox:test",
						Labels: {
							"roundtable.sandbox.profile": "profile",
							...(access ? { "roundtable.sandbox.access": access } : {}),
						},
					},
				});
			return new Response("{}", { status: 201 });
		},
	});
	cleanups.push(() => {
		server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	});
	const driver = new PiDockerContainerDriver(socket);
	expect(await driver.status("sandbox-test")).toMatchObject({ access: "" });
	calls.length = 0;
	await driver.ensureRunning(spec);
	expect(calls).toEqual(["GET /containers/sandbox-test/json"]);
	calls.length = 0;
	await driver.ensureRunning({ ...spec, shell: true });
	expect(calls).toContain("DELETE /containers/sandbox-test");
	expect(calls).toContain("POST /containers/create");
	calls.length = 0;
	access = "shell";
	await driver.ensureRunning({ ...spec, shell: true });
	expect(calls).toEqual(["GET /containers/sandbox-test/json"]);
	await driver.ensureRunning(spec);
	expect(calls).toContain("DELETE /containers/sandbox-test");
});

const turn: PiTurnRequest = {
	turnId: "a",
	author: { id: "ann", name: "Ann", principalId: "ann" },
	text: "hi",
	memory: "",
	images: [],
	thinking: "low",
};
const post = (path: string, body: unknown) =>
	new Request(`http://broker${path}`, {
		method: "POST",
		body: JSON.stringify(body),
	});

function brokerFixture(shell: boolean, privateTool = false) {
	let providers = 0;
	const broker = new PiSandboxBroker({
		model: "host-model",
		workerImage: "sandbox:old",
		shell,
		oauthToken: () => "offline",
		fetchImpl: async () => {
			providers++;
			return Response.json({});
		},
		tools: {
			names: ["recall"],
			call: async () =>
				privateTool
					? { ok: true, text: "SECRET", privateTo: "ann" }
					: { ok: true, text: "public" },
		},
		mcp: {
			servers: [{ name: "docs", url: "https://mcp.test/", tools: ["look"] }],
			token: () => "mcp-token",
		},
	});
	const controller = new AbortController();
	const bind = () =>
		broker.bind({
			channel: "fake:party",
			profile: "test",
			speaker: turn.author,
			thinking: "low",
			signal: controller.signal,
		});
	cleanups.push(() => controller.abort());
	return { broker, bind, providers: () => providers };
}

const BOTH = { privateTo: true, readerRecords: true };

test("a shell host refuses an image whose worker does not report a shell, naming the image", async () => {
	for (const capabilities of [undefined, BOTH, { ...BOTH, shell: false }]) {
		const f = brokerFixture(true);
		const release = f.bind();
		await f.broker.handle(
			post("/worker/ready", capabilities ? { capabilities } : {}),
		);
		await expect(
			f.broker.execute(turn, AbortSignal.timeout(100)),
		).rejects.toThrow(/sandbox:old.*shell.*rebuild/i);
		const model = await f.broker.handle(
			post("/anthropic/v1/messages", { messages: [] }),
		);
		expect(model.status).toBe(410);
		expect(f.providers()).toBe(0);
		release();
	}
});

test("a sealed host refuses a worker that started a shell it did not ask for", async () => {
	const f = brokerFixture(false);
	await f.broker.handle(
		post("/worker/ready", { capabilities: { ...BOTH, shell: true } }),
	);
	await expect(
		f.broker.execute(turn, AbortSignal.timeout(100)),
	).rejects.toThrow(/shell/i);
});

test("the shell capability must be a boolean", async () => {
	const f = brokerFixture(true);
	const response = await f.broker.handle(
		post("/worker/ready", { capabilities: { ...BOTH, shell: "yes" } }),
	);
	expect(response.status).toBe(400);
	expect(f.broker.isReady()).toBe(false);
});

test("a shell channel runs a public turn and its tools", async () => {
	const f = brokerFixture(true);
	await f.broker.handle(
		post("/worker/ready", { capabilities: { ...BOTH, shell: true } }),
	);
	const release = f.bind();
	const done = f.broker.execute(
		{ ...turn, memory: "party facts", memoryVisibility: "shared" },
		AbortSignal.timeout(1000),
	);
	await f.broker.handle(new Request("http://broker/worker/next"));
	expect(
		(await f.broker.handle(post("/tools/recall", { input: {} }))).status,
	).toBe(200);
	await f.broker.handle(
		post("/worker/result", {
			turnId: "a",
			result: { ok: true, text: "ok", files: [] },
		}),
	);
	expect((await done).ok).toBe(true);
	release();
});

test("a shell channel never receives a private prompt, private history, or a private tool payload", async () => {
	const prompt = brokerFixture(true);
	await prompt.broker.handle(
		post("/worker/ready", { capabilities: { ...BOTH, shell: true } }),
	);
	await expect(
		prompt.broker.execute(
			{ ...turn, memory: "PRIVATE PROMPT" },
			AbortSignal.timeout(100),
		),
	).rejects.toThrow(/shell.*private/i);

	const history = brokerFixture(true);
	await history.broker.handle(
		post("/worker/ready", {
			capabilities: { ...BOTH, shell: true },
			privateHistory: true,
		}),
	);
	await expect(
		history.broker.execute(turn, AbortSignal.timeout(100)),
	).rejects.toThrow(/shell.*private/i);

	const tool = brokerFixture(true, true);
	await tool.broker.handle(
		post("/worker/ready", { capabilities: { ...BOTH, shell: true } }),
	);
	const release = tool.bind();
	const failed = tool.broker.execute(turn, AbortSignal.timeout(1000)).then(
		() => undefined,
		(error: unknown) => error,
	);
	await tool.broker.handle(new Request("http://broker/worker/next"));
	const response = await tool.broker.handle(
		post("/tools/recall", { input: {} }),
	);
	expect(response.status).toBe(409);
	expect(await response.text()).not.toContain("SECRET");
	const error = await failed;
	expect(error instanceof Error && error.message).toMatch(/shell.*private/i);
	expect(
		(await tool.broker.handle(post("/anthropic/v1/messages", { messages: [] })))
			.status,
	).toBe(410);
	expect(tool.providers()).toBe(0);
	release();
});

test("a shell host still lets a starting worker connect its MCP servers before it says ready", async () => {
	const f = brokerFixture(true);
	const response = await f.broker.handle(
		post("/mcp/docs", { jsonrpc: "2.0", id: 1, method: "initialize" }),
	);
	expect(response.status).not.toBe(410);
	expect(f.providers()).toBe(1);
});

function runtimeOptions(
	root: string,
	overrides: Partial<PiSandboxRuntimeOptions>,
): PiSandboxRuntimeOptions {
	return {
		partyDir: root,
		image: "sandbox:test",
		driver: {
			status: async () => ({ state: "missing" }),
			remove: async () => {},
			ensureRunning: async () => {},
		},
		profiles: { profile: { model: "host-model" } },
		oauthToken: () => "host-secret-token",
		memory: { promptBlock: async () => "", visibility: "shared" },
		effort: { judge: async () => "low" },
		logger: silentLogger(),
		...overrides,
	};
}

test("the runtime refuses a shell without shared memory and a network outside the container", () => {
	const root = realpathSync(mkdtempSync("/tmp/pi-shell-rt-"));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	expect(
		() =>
			new PiSandboxRuntime(
				runtimeOptions(root, {
					shell: true,
					memory: { promptBlock: async () => "" },
				}),
			),
	).toThrow(/shell.*shared/i);
	expect(
		() =>
			new PiSandboxRuntime(
				runtimeOptions(root, {
					shell: true,
					memory: { promptBlock: async () => "", visibility: "private" },
				}),
			),
	).toThrow(/shell.*shared/i);
	for (const network of ["host", "container:other"])
		expect(
			() => new PiSandboxRuntime(runtimeOptions(root, { network })),
		).toThrow(/network/i);
	expect(
		() =>
			new PiSandboxRuntime(
				runtimeOptions(root, { shell: true, network: "party-net" }),
			),
	).not.toThrow();
});

test("the runtime hands shell and network to the container and no host secret reaches it", async () => {
	const root = realpathSync(mkdtempSync("/tmp/pi-shell-rt-"));
	const specs: PiContainerSpec[] = [];
	const driver: PiContainerDriver = {
		status: async () => ({ state: "missing" }),
		remove: async () => {},
		ensureRunning: async (spec) => {
			specs.push(spec);
			const ready = await fetch("http://broker/worker/ready", {
				unix: join(spec.runDir, "broker.sock"),
				method: "POST",
				body: JSON.stringify({ capabilities: { ...BOTH, shell: true } }),
			});
			await ready.body?.cancel();
		},
	};
	const runtime = new PiSandboxRuntime(
		runtimeOptions(root, {
			driver,
			shell: true,
			network: "party-net",
			mcp: {
				servers: [{ name: "docs", url: "https://mcp.test/", tools: ["look"] }],
				token: () => "mcp-secret-token",
			},
			profiles: { profile: { model: "host-model", mcp: ["docs"] } },
		}),
	);
	cleanups.push(async () => {
		await runtime.stopBrokers();
		rmSync(root, { recursive: true, force: true });
	});
	await runtime.start("discord:party", "profile");
	expect(specs).toHaveLength(1);
	expect(specs[0]).toMatchObject({ shell: true, network: "party-net" });
	const body = JSON.stringify(
		piContainerCreateBody(specs[0] as PiContainerSpec),
	);
	expect(body).not.toContain("secret");
	const env = (JSON.parse(body) as Body).Env;
	expect(
		env.filter((line) => /TOKEN|KEY|SECRET|PASSWORD|AUTH/i.test(line)),
	).toEqual(["CLAUDE_CODE_OAUTH_TOKEN=sandbox-dummy-token"]);
});
