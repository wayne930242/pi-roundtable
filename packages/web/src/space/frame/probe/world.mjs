import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createListener } from "node:net";

/**
 * Everything the browser can reach: the page's own origin, and one listener that stands for the
 * whole rest of the world. Both write down who came.
 */
export async function buildWorld({
	cases,
	assets,
	trials,
	pagePort,
	outsidePort,
}) {
	const requests = [];
	/** The server's side of the test of frames, and what a case makes of it. */
	const trial = (test, frame, action, mode) => {
		if (!test) return trials.start("probe");
		if (!frame) {
			const seen = trials.finish("probe", test);
			return mode === "told" ? { guarded: false, control: true } : seen;
		}
		if (action) {
			trials.arrived("probe", test, frame);
			return undefined;
		}
		const page = trials.page("probe", test, frame);
		if (page && mode === "bare") delete page.headers["connection-allowlist"];
		if (page && mode === "held") page.headers["connection-allowlist"] = "()";
		return page;
	};
	const pages = createServer((request, response) => {
		const { pathname, search } = new URL(request.url, "http://page");
		const known = /(^|; )secret=/.test(request.headers.cookie ?? "");
		requests.push({ path: pathname + search, known });
		const [, name, kind, id, ...rest] = pathname.split("/");
		const one = cases.find((one) => one.name === name);
		const answer = (type, body, headers = {}) => {
			response.writeHead(200, { "content-type": type, ...headers });
			response.end(body);
		};
		const frame = one?.frames.find((frame) => frame.id === id);
		if (one && kind === "api" && id === "spaces") {
			const [, test, inside, action] = rest;
			const said = known && trial(test, inside, action, one.trial);
			// As the real route: nobody without the login, and the same answer for all that is not there.
			if (!said) {
				response.writeHead(404);
				response.end();
			} else if (said.body) {
				response.writeHead(200, said.headers);
				response.end(said.body);
			} else answer("application/json", JSON.stringify(said));
		} else if (pathname === "/arrived")
			answer("text/plain", tellArrived(arrived));
		else if (one && kind === "")
			answer("text/html;charset=utf-8", assets["page.html"], {
				...one.pageHeaders,
				"set-cookie": "secret=the-page's; Path=/; Max-Age=600",
			});
		else if (one && kind === "plan.json")
			answer(
				"application/json",
				JSON.stringify({
					frames: one.frames.map(({ body, headers, ...plan }) => ({
						src: `frame/${plan.id}`,
						...plan,
					})),
				}),
			);
		else if (one && kind === "page.js")
			answer("text/javascript", assets["page.js"]);
		else if (one && kind === "frame" && frame) {
			response.writeHead(200, frame.headers);
			response.end(frame.body);
		} else {
			response.writeHead(404);
			response.end();
		}
	});

	const arrived = [];
	/** The names in the first bytes: a request's own host, or the one a TLS hello asks for. */
	const namesIn = (text) =>
		[
			...text.matchAll(
				// From a letter on: the byte before the name in a hello is its length.
				/([a-z][a-z0-9-]*)\.([a-z0-9-]+)\.out\.(?:example|localhost)/g,
			),
		]
			.map(([, way, name]) => `${name}/${way}`)
			.concat(
				[...text.matchAll(/[ /]by-address\/([a-z0-9-]+)\/([a-z0-9-]+)/g)].map(
					([, name, way]) => `${name}/${way}`,
				),
			);
	const outside = createListener((socket) => {
		const entry = { names: [], first: "" };
		arrived.push(entry);
		socket.on("data", (chunk) => {
			const text = chunk.toString("latin1");
			entry.names.push(...namesIn(text));
			entry.first ||= text.slice(0, 80).replace(/[^\x20-\x7e]/g, ".");
			// Enough for a browser to send what it would send, were this a real place.
			if (/^(GET|POST|HEAD|PUT|OPTIONS) /.test(text))
				socket.end(
					"HTTP/1.1 200 OK\r\naccess-control-allow-origin: *\r\ncontent-type: text/plain\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok",
				);
			else socket.end();
		});
		socket.on("error", () => undefined);
	});
	const datagrams = createSocket("udp4");
	datagrams.on("message", (data) =>
		arrived.push({
			names: ["udp"],
			first: data.toString("latin1").slice(0, 20),
		}),
	);
	const host = "127.0.0.1";
	await Promise.all([
		new Promise((resolve) => pages.listen(pagePort, host, resolve)),
		new Promise((resolve) => outside.listen(outsidePort, host, resolve)),
		new Promise((resolve) => datagrams.bind(outsidePort, host, resolve)),
	]);
	return { requests, arrived };
}

const tellArrived = (arrived) =>
	arrived
		.map(
			({ names, first }) => `${names.join(", ") || "without a name"}  ${first}`,
		)
		.join("\n") || "Nobody came.";

/** The host names Chromium looked up, or tried to, from its own network log. */
export function lookupsIn(file, pattern) {
	const lines = readFileSync(file, "utf8").split("\n");
	const { logEventTypes } = JSON.parse(
		`${lines[0].replace(/,\s*$/, "")}}`,
	).constants;
	const names = new Map(
		Object.entries(logEventTypes).map(([name, id]) => [id, name]),
	);
	const found = new Set();
	for (const line of lines.slice(2)) {
		let event;
		try {
			event = JSON.parse(line.replace(/[,\]}\s]*$/, "}").replace(/^\s*,/, ""));
		} catch {
			continue;
		}
		if (!/HOST_RESOLVER|^DNS_/.test(names.get(event.type) ?? "")) continue;
		for (const [name] of line.matchAll(pattern)) found.add(name);
	}
	return [...found].sort();
}
