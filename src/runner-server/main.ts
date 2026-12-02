#!/usr/bin/env bun
import { dirname, join } from "node:path";
import {
	RUNNER_SOCKET,
	RUNNER_TOKEN_FILE,
	RUNNER_WORKSPACES,
} from "../core/runner/protocol.ts";
import { setprivHost } from "./host.ts";
import { RunnerServer } from "./server.ts";
import { lockSharedDirs } from "./shared-dirs.ts";
import {
	listenSocket,
	prepareSocketDir,
	relayStdio,
	writeBootToken,
} from "./transports.ts";

const USAGE = `usage:
  roundtable-runner serve [--socket <path>] [--workspaces <dir>]
      Runs the runner server on a unix socket (default ${RUNNER_SOCKET}), writing a per-boot token
      beside it. Runs as root inside the runner container.
  roundtable-runner serve --stdio [--socket <path>]
      Relays one client on stdin and stdout to the running server (for docker exec -i).`;

function parse(argv: string[]) {
	const [command, ...rest] = argv;
	if (command !== "serve") return undefined;
	const options = {
		stdio: false,
		socket: RUNNER_SOCKET,
		workspaces: RUNNER_WORKSPACES,
	};
	for (let i = 0; i < rest.length; i++) {
		const flag = rest[i];
		if (flag === "--stdio") options.stdio = true;
		else if (flag === "--socket" || flag === "--workspaces") {
			const value = rest[++i];
			if (value === undefined) return undefined;
			options[flag === "--socket" ? "socket" : "workspaces"] = value;
		} else return undefined;
	}
	return options;
}

async function serve(socket: string, workspaces: string): Promise<void> {
	if (process.platform !== "linux" || process.getuid?.() !== 0)
		throw new Error(
			"the runner server runs as root on Linux, inside its container",
		);
	// Whatever a command or the file helper creates is private to its uid unless it says otherwise.
	process.umask(0o077);
	// No directory every uid may write, where one conversation could leave something for another.
	lockSharedDirs();
	const dir = dirname(socket);
	const owner = await prepareSocketDir(dir);
	const token = await writeBootToken(dir, owner);
	const server = await RunnerServer.open({
		workspaces,
		host: setprivHost(),
		token,
		// A conversation running as the socket directory's owner could read the token beside it.
		reservedUids: [owner],
	});
	const listener = await listenSocket(server, socket, owner);
	process.stderr.write(`roundtable-runner listening on ${socket}\n`);
	const stop = () => listener.close(() => process.exit(0));
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
}

const options = parse(process.argv.slice(2));
if (options === undefined) {
	process.stderr.write(`${USAGE}\n`);
	process.exit(2);
}
try {
	if (options.stdio) {
		await relayStdio({
			socket: options.socket,
			tokenFile: join(dirname(options.socket), RUNNER_TOKEN_FILE),
			input: process.stdin,
			output: process.stdout,
		});
		process.exit(0);
	} else await serve(options.socket, options.workspaces);
} catch (error) {
	process.stderr.write(`roundtable-runner: ${(error as Error).message}\n`);
	process.exit(1);
}
