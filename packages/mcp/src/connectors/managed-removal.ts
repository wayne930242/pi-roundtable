import { createHash, randomUUID } from "node:crypto";
import type { SQL } from "bun";
import type { Logger, ManagedTool, ToolTurn } from "pi-roundtable";
import type { Connector } from "./connector-results.ts";
import type { McpConnectorsOptions } from "./connectors-plugin.ts";

type RemoveResource = (
	kind: "gateways" | "servers",
	id: string,
) => Promise<unknown>;

export interface Row {
	name: string;
	url: string;
	description: string;
	gateway_id: string;
	server_id: string;
	created_at: Date;
	revision: string;
	location: string;
}

interface Instance {
	readonly name: string;
	readonly gatewayId: string;
	readonly serverId: string;
	readonly revision: string;
	readonly location: string;
	readonly id: string;
}

type Effect = NonNullable<ToolTurn["managed"]>;
const digest = (...parts: string[]) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function fromRow(row: Row, plans?: RemovalPlans): Connector {
	const connector = {
		name: row.name,
		url: row.url,
		description: row.description,
		gatewayId: row.gateway_id,
		serverId: row.server_id,
		createdAt: row.created_at,
	};
	plans?.attach(connector, row);
	return connector;
}

/** Never derive a credential generation from a URL or read the upstream token.
 * The process instance pins its own admin client. The host must also attest
 * the live provider, grant and immutable IDs of this exact pair. */
export class RemovalPlans {
	readonly #instances = new WeakMap<Connector, Instance>();
	readonly #created = new WeakMap<Connector, number>();
	readonly #client = randomUUID();
	readonly #base: string;
	readonly #prefix: string;
	readonly #remove: RemoveResource;
	readonly #logger: Logger;
	readonly #generation: NonNullable<McpConnectorsOptions["managedRemoval"]>;
	constructor(
		base: string,
		prefix: string,
		remove: RemoveResource,
		logger: Logger,
		generation: NonNullable<McpConnectorsOptions["managedRemoval"]>,
	) {
		this.#base = base;
		this.#prefix = prefix;
		this.#remove = remove;
		this.#logger = logger;
		this.#generation = generation;
	}
	/** The service exposes the cached object. An assignment to its URL invalidates
	 * this instance until reload, without a binder ever inspecting the URL. */
	attach(connector: Connector, row: Row) {
		this.#created.set(connector, row.created_at.getTime());
		let url = row.url;
		Object.defineProperty(connector, "url", {
			configurable: false,
			enumerable: true,
			get: () => url,
			set: (next: string) => {
				this.#created.delete(connector);
				url = next;
			},
		});
		this.remember(connector, row);
	}
	remember(
		connector: Connector,
		row: Pick<
			Row,
			"name" | "gateway_id" | "server_id" | "revision" | "location"
		>,
	) {
		const {
			name,
			gateway_id: gatewayId,
			server_id: serverId,
			revision,
			location,
		} = row;
		this.#instances.set(connector, {
			name,
			gatewayId,
			serverId,
			revision,
			location,
			id: randomUUID(),
		});
	}

	label(connector: Connector) {
		return this.#instances.get(connector)?.id.slice(0, 8) ?? "?";
	}

	#binding(connector: Connector, instance: Instance) {
		const { name, gatewayId, serverId, id, revision, location } = instance;
		if (
			!revision ||
			!location ||
			!/^[a-z][a-z0-9-]{0,11}$/.test(name) ||
			![gatewayId, serverId].every((key) => /^[a-zA-Z0-9_-]+$/.test(key)) ||
			this.#created.get(connector) !== connector.createdAt.getTime() ||
			connector.name !== name ||
			connector.gatewayId !== gatewayId ||
			connector.serverId !== serverId ||
			connector.server?.name !== `${this.#prefix}${name}` ||
			connector.server.url !== `${this.#base}/servers/${serverId}/mcp`
		)
			return;
		const generation = this.#generation({ name, gatewayId, serverId });
		if (typeof generation !== "string" || !generation.trim()) return;
		return {
			target: digest(id, name, gatewayId, serverId, revision, location),
			provider: digest(this.#client, generation),
		};
	}

	tool(holdRule: string, connectors: () => readonly Connector[]): ManagedTool {
		return {
			version: 1,
			holdRule,
			bind: ({ input }) => {
				if (typeof input.name !== "string" || Object.keys(input).length !== 1)
					return;
				const matches = connectors().filter((c) => c.name === input.name);
				const connector = matches[0];
				if (!connector || matches.length !== 1) return;
				const row = this.#instances.get(connector);
				if (!row) return;
				try {
					return this.#binding(connector, row);
				} catch {
					return;
				}
			},
		};
	}

	/** Lock the exact tuple, not just the name. Recheck after lock and DELETE
	 * waits; a veto rolls back. Never hold a database lock across admin I/O. */
	async remove(
		sql: SQL,
		connector: Connector,
		effect: Effect,
		forget: () => void,
	) {
		const instance = this.#instances.get(connector);
		if (!instance) throw new Error("Unknown connector instance");
		const { name, gatewayId, serverId, revision, location } = instance;
		const assertCurrent = () => {
			const bound = this.#binding(connector, instance);
			if (
				!bound ||
				bound.target !== effect.target ||
				bound.provider !== effect.provider ||
				this.#instances.get(connector) !== instance ||
				!effect.current()
			)
				throw new Error("Stale connector");
		};
		await sql.begin(async (tx) => {
			const locked =
				await tx`SELECT name FROM owner_connectors WHERE name=${name} AND gateway_id=${gatewayId} AND server_id=${serverId}
				AND xmin::text=${revision} AND ctid::text=${location} FOR UPDATE`;
			if (locked.length !== 1 || !(await effect.verify()))
				throw new Error("Connector unavailable");
			assertCurrent();
			const removed =
				await tx`DELETE FROM owner_connectors WHERE name=${name} AND gateway_id=${gatewayId} AND server_id=${serverId}
				AND xmin::text=${revision} AND ctid::text=${location} RETURNING name`;
			if (removed.length !== 1 || !(await effect.verify()))
				throw new Error("Removal refused");
			assertCurrent();
		});
		const pending = ["server", "gateway"];
		try {
			// A committed row deletion is not proof of successful gateway cleanup.
			// Check for a replacement before either request and before claiming success.
			for (const resource of ["servers", "gateways", "done"] as const) {
				const replacement =
					await sql`SELECT name FROM owner_connectors WHERE name=${name}`;
				if (replacement.length || !(await effect.verify()))
					throw new Error("Connector changed during removal");
				assertCurrent();
				if (resource === "done") break;
				const result = await this.#remove(
					resource,
					resource === "servers" ? serverId : gatewayId,
				);
				if (
					result !== undefined &&
					(typeof result !== "object" ||
						!result ||
						Array.isArray(result) ||
						("success" in result && result.success !== true) ||
						("error" in result && result.error))
				)
					throw new Error("Removal not confirmed");
				pending.shift();
			}
		} catch (error) {
			// Include only the attested IDs. Provider errors can echo an upstream URL.
			this.#logger.error(
				{ connector: name, gatewayId, serverId, pending },
				"connector row removed; verify admin cleanup",
			);
			throw error;
		} finally {
			forget();
		}
		this.#logger.info({ connector: name }, "connector removed");
	}
}
