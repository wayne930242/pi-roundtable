import { readdirSync, readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { FrameTrials } from "../../frame/trial-server.ts";
import type { CheckJob } from "../types.ts";

const TYPES: Record<string, string> = {
	".js": "text/javascript;charset=utf-8",
	".css": "text/css;charset=utf-8",
	".html": "text/html;charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};
/** What of the job's folder is the runner's own. */
const OWN: ReadonlySet<string> = new Set(["run.mjs", "measure.js", "job.json"]);
const TRIAL =
	/^api\/spaces\/frame-test(?:\/([0-9a-f-]{36})(?:\/([0-9a-f-]{36})(\/arrived)?)?)?$/;
const FRAME = /^api\/spaces\/[0-9a-f-]{36}\/frame\/([0-9a-f]{64})$/;

/**
 * Serves the page of the check to the browser beside it, on this machine alone: the built files, the
 * documents of the parts with the headers a host gives them, and the test whether a frame holds.
 */
export async function serve(dir: string, job: CheckJob): Promise<string> {
	const files = new Set(readdirSync(dir).filter((name) => !OWN.has(name)));
	const trials = new FrameTrials();
	const answer = (
		response: ServerResponse,
		body: string | Uint8Array,
		headers: Record<string, string>,
	) => {
		response.writeHead(200, headers);
		response.end(body);
	};
	const json = (response: ServerResponse, value: unknown) =>
		answer(response, JSON.stringify(value), {
			"content-type": TYPES[".json"] ?? "",
		});
	const missing = (response: ServerResponse) => {
		response.writeHead(404, { "content-type": TYPES[".json"] });
		response.end("{}");
	};
	const trial = (
		method: string | undefined,
		[, test, number, arrived]: RegExpExecArray,
		response: ServerResponse,
	) => {
		if (test === undefined) {
			const started = method === "POST" && trials.start("check");
			return started ? json(response, started) : missing(response);
		}
		if (number === undefined) {
			const told = method === "DELETE" && trials.finish("check", test);
			return told ? json(response, told) : missing(response);
		}
		if (arrived) {
			trials.arrived(number);
			return missing(response);
		}
		const page = trials.page("check", test, number);
		return page ? answer(response, page.body, page.headers) : missing(response);
	};
	const server = createServer(({ method, url }, response) => {
		const { pathname } = new URL(url ?? "/", "http://check");
		const path = pathname.slice(1) || "index.html";
		const asked = TRIAL.exec(path);
		if (asked) return trial(method, asked, response);
		const frame = job.frames[FRAME.exec(path)?.[1] ?? ""];
		if (frame) return answer(response, frame.body, frame.headers);
		if (path === "job.json") return json(response, job.space);
		if (!files.has(path)) return missing(response);
		answer(response, readFileSync(join(dir, path)), {
			...(path === "index.html" && job.headers),
			"content-type": TYPES[extname(path)] ?? "application/octet-stream",
			"x-content-type-options": "nosniff",
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const address = server.address();
	if (typeof address !== "object" || !address) throw new Error("no address");
	return `http://127.0.0.1:${address.port}`;
}
