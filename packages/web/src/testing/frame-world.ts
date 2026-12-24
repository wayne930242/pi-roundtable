import { FrameTrials } from "../space/frame/trial-server.ts";

/** How the browser of a made-up world treats a frame that wants to move. */
export interface FrameWorld {
	/** Whether it ends the connections of a document with the header. */
	honours?: boolean;
	/** Which frames never get anywhere, header or not. */
	stuck?: readonly string[];
	/** Which frames make no request but say that they moved. */
	lost?: readonly string[];
	/** Answers instead of the server. */
	answer?: (method: string, path: string) => Response | undefined;
}
interface Frame {
	src: string;
	attributes: Record<string, string>;
	loads: Set<() => void>;
	there: boolean;
}

/**
 * A page with a document that can hold frames, before the real server's side of the test. Install
 * it, run what uses it, and call what it answers with.
 */
export function frameWorld(world: FrameWorld = {}) {
	const trials = new FrameTrials();
	const seen = { frames: [] as Frame[], asked: [] as string[] };
	const load = (frame: Frame) => {
		if (frame.there) for (const listener of [...frame.loads]) listener();
	};
	const parts = (path: string) => path.split("/").slice(3);

	async function stand(frame: Frame) {
		const [test = "", name = ""] = parts(frame.src);
		await Bun.sleep(1);
		const page = trials.page("owner", test, name);
		load(frame);
		if (!page || world.stuck?.includes(name)) return;
		await Bun.sleep(1);
		const held =
			world.honours !== false && page.headers["connection-allowlist"] === "()";
		if (!held && !world.lost?.includes(name))
			trials.arrived("owner", test, name);
		load(frame);
	}
	const before = {
		document: Object.getOwnPropertyDescriptor(globalThis, "document"),
		fetch: globalThis.fetch,
	};
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: {
			body: {
				append(frame: Frame) {
					frame.there = true;
					stand(frame);
				},
			},
			createElement() {
				const frame = {
					src: "",
					attributes: {} as Record<string, string>,
					loads: new Set<() => void>(),
					there: false,
					setAttribute(name: string, value: string) {
						frame.attributes[name] = value;
					},
					addEventListener: (_type: string, listener: () => void) =>
						frame.loads.add(listener),
					remove() {
						frame.there = false;
					},
				};
				seen.frames.push(frame);
				return frame;
			},
		},
	});
	globalThis.fetch = (async (path: string, init: RequestInit = {}) => {
		const method = init.method ?? "GET";
		seen.asked.push(`${method} ${path}`);
		const other = world.answer?.(method, path);
		if (other) return other;
		const [test = ""] = parts(path);
		const said =
			method === "POST" ? trials.start("owner") : trials.finish("owner", test);
		return Response.json(said ?? {}, { status: said ? 200 : 404 });
	}) as unknown as typeof fetch;
	return {
		trials,
		seen,
		leave() {
			globalThis.fetch = before.fetch;
			if (before.document)
				Object.defineProperty(globalThis, "document", before.document);
			else Reflect.deleteProperty(globalThis, "document");
		},
	};
}
