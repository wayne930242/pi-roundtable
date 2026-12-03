import type { PiWorkerReady } from "./pi-protocol.ts";
import { isRecord } from "./protocol.ts";

type Capabilities = NonNullable<PiWorkerReady["capabilities"]>;
const FLAGS = ["privateTo", "readerRecords", "shell"] as const;

/**
 * What the worker image declared in its ready handshake, and whether the channel needs privacy.
 * A missing flag means an older image; every check fails closed on it.
 */
export class PiWorkerCapabilities {
	#declared: Capabilities = {};
	#announced = false;
	#requiresPrivacy = false;

	constructor(
		/** The configured image, named in failures so the operator can rebuild it. */
		readonly image: string | undefined,
		/** Whether the host asked for a shell, which no private exchange may share. */
		readonly shell: boolean,
	) {}

	get requiresPrivacy(): boolean {
		return this.#requiresPrivacy;
	}

	/** Private memory, history or a tool result is in this channel from now on. */
	requirePrivacy(): void {
		this.#requiresPrivacy = true;
	}

	/** Reads a `/worker/ready` body; throws on a malformed one, leaving the last declaration. */
	announce(value: unknown): void {
		if (
			!isRecord(value) ||
			(value.privateHistory !== undefined &&
				typeof value.privateHistory !== "boolean")
		)
			throw new Error("Invalid ready handshake");
		const caps = value.capabilities;
		if (
			caps !== undefined &&
			(!isRecord(caps) ||
				FLAGS.some(
					(flag) => caps[flag] !== undefined && typeof caps[flag] !== "boolean",
				))
		)
			throw new Error("Invalid capabilities");
		this.#declared = isRecord(caps)
			? Object.fromEntries(FLAGS.map((flag) => [flag, caps[flag] === true]))
			: {};
		this.#announced = true;
		if (value.privateHistory === true) this.#requiresPrivacy = true;
	}

	/** Why the worker may not run a turn or call out now; undefined when it may. */
	problem(privacy = this.#requiresPrivacy): string | undefined {
		const image = this.image ?? "(configured image)";
		// Before its first handshake a starting worker only connects MCP servers, which reveal nothing.
		if (this.#announced && this.shell !== (this.#declared.shell === true))
			return this.shell
				? `Sandbox worker image ${image} lacks shell; rebuild this image with the installed core and sandbox packages`
				: `Sandbox worker image ${image} started a shell the host did not enable`;
		if (this.shell && privacy)
			return "A sandbox shell channel cannot carry private memory, private history or private tool results; use shared memory and a workspace that never held private history";
		if (!privacy) return undefined;
		const missing = (["privateTo", "readerRecords"] as const).filter(
			(name) => this.#declared[name] !== true,
		);
		return missing.length === 0
			? undefined
			: `Sandbox worker image ${image} lacks ${missing.join(", ")}; rebuild this image with the installed core and sandbox packages`;
	}
}
