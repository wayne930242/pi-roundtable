import {
	ConfigError,
	definePlugin,
	type RoundtablePlugin,
	serviceKey,
} from "pi-roundtable";
import { DISCORD } from "pi-roundtable/discord";
import type { VirtualServer } from "pi-roundtable/kit";
import { connectorCommands } from "./connector-commands.ts";
import { authFrom } from "./connector-input.ts";
import {
	type Connector,
	type ConnectorProfileSource,
	ConnectorRegistry,
	DEFAULT_MAX_TOOL_NAME,
	DEFAULT_SERVER_PREFIX,
	type Resynced,
	type ResyncOutcome,
} from "./connector-registry.ts";
import {
	CONNECTOR_ADD_REQUESTS,
	connectorHoldRule,
	connectorTools,
} from "./connector-tools.ts";
import {
	ContextForgeAdmin,
	contextForgeToken,
	resolveVirtualServer,
} from "./contextforge.ts";
import { RemovalPlans } from "./managed-removal.ts";
import { type ConnectorMessages, connectorMessages } from "./messages.ts";
import { toolHintsHoldRule } from "./tool-hints.ts";

/** One token per process, valid for a year; every restart mints a fresh one. */
const TOKEN_TTL_SECONDS = 365 * 24 * 3600;

export interface ContextForgeOptions {
	/** The gateway's base URL, such as `http://localhost:4444`. */
	url: string;
	/** The secret ContextForge signs and verifies its JWTs with. */
	jwtSecret: string;
	/** The admin user the plugin acts as, an email address such as `admin@example.com`. */
	user: string;
}

export interface McpConnectorsOptions {
	contextForge: ContextForgeOptions;
	/** Opt in to binding connector_remove. Attest that both immutable, non-reused IDs
	 * belong to this connector. Return a non-secret generation for the live provider,
	 * account, grants and upstream credential; rotate on any change. Return undefined
	 * when unproven. Never read a credential to construct this evidence. */
	managedRemoval?: (
		instance: Readonly<Pick<Connector, "name" | "gatewayId" | "serverId">>,
	) => string | undefined;
	/** The start of every connector's virtual server name in ContextForge; default `roundtable-conn-`. */
	serverPrefix?: string;
	/** Tools whose names are longer are left out of a connector's server; default 45. */
	maxToolName?: number;
	/**
	 * The least time in milliseconds between two admin requests of a resync, which makes five per
	 * connector; default 1200 (50 a minute, half of ContextForge's limit of 100, which locks the admin
	 * account for 15 minutes when exceeded). A resync that meets a 429 (or a 401, 403 or 423) stops there, does not retry, and asks nothing more for `resyncLockoutMs`.
	 */
	resyncIntervalMs?: number;
	/**
	 * How long in milliseconds resyncs are refused, without a request, after the gateway answered 429,
	 * 401, 403 or 423; default 15 minutes, the time its lock on the admin account lasts.
	 */
	resyncLockoutMs?: number;
	/** The Discord text and the registry's refusals, in your wording; English by default. */
	messages?: Partial<ConnectorMessages>;
}

/** What a host reads to give its agents the owner's connectors. */
export interface Connectors {
	/** Changes on every add, description change, and removal, so a host knows its tool sets are stale. */
	readonly version: number;
	list(): Connector[];
	/** Virtual servers of the connectors whose tools are known. */
	servers(): VirtualServer[];
	/** Each connector as the profile source a host builds a per-agent MCP profile from. */
	profileSources(): ConnectorProfileSource[];
	/** The bearer token that ContextForge's virtual server URLs expect; one per process. */
	readonly token: string;
	/** Reads a virtual server's endpoint and tools by name, for the servers a host manages itself. */
	resolve(serverName: string): Promise<VirtualServer>;
	/** What ContextForge holds, upstream gateways and virtual servers, for a host's status view. */
	readonly admin: Pick<ContextForgeAdmin, "gateways" | "servers">;
	/**
	 * Adds a connector as `/<root> connector add` does. No token is no authentication, a token alone
	 * is sent as `Authorization: Bearer`, and a header name sends the token in that header. The
	 * token goes to ContextForge only; nothing returned holds it. A refusal is a `ConnectorError`.
	 */
	add(
		input: ConnectorInput,
	): Promise<{ connector: Connector; skipped: string[] }>;
	/** Changes a connector's purpose; a refusal is a `ConnectorError`. */
	describe(name: string, description: string): Promise<Connector>;
	/** Deletes a connector, its virtual server, and its upstream server with its token. */
	remove(name: string): Promise<void>;
	/**
	 * Has ContextForge read a connector's upstream server again and makes its virtual server serve the
	 * tools it has now, with their hints, as `/<root> connector resync <name>` does (a tool that keeps its
	 * name keeps the hints the gateway first stored); the connector, its
	 * token, and its virtual server stay. The host does this for every connector at start. A refusal
	 * is a `ConnectorError`; one before the gateway read the upstream leaves the connector as it was, and
	 * one after it may leave the virtual server with fewer tools until the next resync. A refused admin
	 * account (429, 401, 403, 423) is a `ConnectorRateLimited`, and resyncs send nothing for a while after.
	 */
	resync(name: string): Promise<Resynced>;
	/** Resyncs every connector in turn; one that fails is reported in its outcome, and a refused admin account ends the run with the rest reported as not resynced. */
	resyncAll(): Promise<ResyncOutcome[]>;
}

/** A new connector as the owner gives it; `header` and `token` are optional. */
export interface ConnectorInput {
	name: string;
	url: string;
	description: string;
	header?: string;
	token?: string;
}

/** The registry's management, with the header and token rules of the Discord form. */
export function connectorManagement(
	registry: Pick<
		ConnectorRegistry,
		"add" | "describe" | "remove" | "resync" | "resyncAll"
	>,
	text: ConnectorMessages,
): Pick<Connectors, "add" | "describe" | "remove" | "resync" | "resyncAll"> {
	return {
		add: async (input) =>
			registry.add({
				name: input.name.trim(),
				url: input.url.trim(),
				description: input.description.trim(),
				auth: authFrom(
					input.header?.trim() ?? "",
					input.token?.trim() ?? "",
					text,
				),
			}),
		describe: (name, description) => registry.describe(name, description),
		remove: (name) => registry.remove(name),
		resync: (name) => registry.resync(name),
		resyncAll: () => registry.resyncAll(),
	};
}

export const CONNECTORS = serviceKey<Connectors>(
	"pi-roundtable-mcp.connectors",
);

export function gatewayOptions(contextForge: ContextForgeOptions) {
	const base = URL.parse(contextForge.url);
	if (base?.protocol !== "http:" && base?.protocol !== "https:")
		throw new ConfigError(
			"mcp-connectors: contextForge.url must be an http(s) URL",
		);
	if (!contextForge.jwtSecret)
		throw new ConfigError("mcp-connectors: contextForge.jwtSecret is empty");
	if (!contextForge.user)
		throw new ConfigError("mcp-connectors: contextForge.user is empty");
	return {
		contextForge: {
			...contextForge,
			url: contextForge.url.replace(/\/+$/, ""),
		},
	};
}

/**
 * The owner's MCP connectors: ContextForge holds each upstream server and its token, a table
 * holds what the host needs to route to it, and `/<root> connector` adds, resyncs and removes them.
 * Provides `CONNECTORS`. Holds a call to a tool its server marks `destructiveHint: true` or
 * `readOnlyHint: false` (rule `mcp-hints`, which yolo mode never approves); a tool that declares
 * neither runs unasked. Gives the agents `connector_list`, `connector_add` (a one-time link to the
 * web console's add form, where the owner pastes the URL; on a host without it, the owner is sent
 * to `/<root> connector add`) and `connector_remove`, held under rule `connector`, which yolo mode
 * never approves. No tool takes or shows a connector's URL.
 */
export function mcpConnectors(options: McpConnectorsOptions): RoundtablePlugin {
	const { url } = gatewayOptions(options.contextForge).contextForge;
	const text = connectorMessages(options.messages);
	let load: (() => Promise<void>) | undefined;
	return definePlugin({
		name: "mcp-connectors",
		provides: [CONNECTORS],
		migrations: [ConnectorRegistry.migration],
		// The stored connectors are read, and their servers resolved, before any service starts, so
		// Discord takes no command or turn that sees an empty list; `Roundtable.check()` never runs it.
		preflight: () => load?.(),
		setup: ({ database, services, logger }) => {
			const { jwtSecret, user } = options.contextForge;
			const token = contextForgeToken(jwtSecret, user, TOKEN_TTL_SECONDS);
			const admin = new ContextForgeAdmin(url, token, fetch, text);
			const resolve = (name: string) =>
				resolveVirtualServer(url, token, name, fetch, text);
			// The servers a host resolves itself, latest by name; the registry's are its own.
			const resolved = new Map<string, VirtualServer>();
			const resolveForHost = async (name: string) => {
				const server = await resolve(name);
				resolved.set(server.name, server);
				return server;
			};
			const { managedRemoval } = options;
			const prefix = options.serverPrefix ?? DEFAULT_SERVER_PREFIX;
			const removals = managedRemoval
				? new RemovalPlans(
						url,
						prefix,
						admin.deleteBound.bind(admin),
						logger,
						(instance) =>
							options.managedRemoval === managedRemoval
								? managedRemoval(instance)
								: undefined,
					)
				: undefined;
			const registry = ConnectorRegistry.attach(database(), {
				admin,
				removals,
				resolve,
				logger,
				serverPrefix: prefix,
				maxToolName: options.maxToolName ?? DEFAULT_MAX_TOOL_NAME,
				...(options.resyncIntervalMs === undefined
					? {}
					: { resyncIntervalMs: options.resyncIntervalMs }),
				...(options.resyncLockoutMs === undefined
					? {}
					: { resyncLockoutMs: options.resyncLockoutMs }),
				messages: text,
			});
			// Without Discord the connectors are managed through CONNECTORS alone.
			const discord = services.find(DISCORD);
			discord?.commands.add(connectorCommands(discord.guard, registry, text));
			services.provide(CONNECTORS, {
				get version() {
					return registry.version;
				},
				list: () => registry.list(),
				servers: () => registry.servers(),
				profileSources: () => registry.profileSources(),
				token,
				resolve: resolveForHost,
				admin: {
					gateways: () => admin.gateways(),
					servers: () => admin.servers(),
				},
				...connectorManagement(registry, text),
			});
			// Nothing is added but what preflight reads. Each connector is then read from ContextForge again,
			// so a tool its upstream renamed since the connector was added is attached; a failure is logged.
			load = async () => {
				await registry.load();
				await registry.resyncAll();
			};
			const connectors = () => registry.list();
			return {
				tools: connectorTools({
					connectors,
					removals,
					remove: (name, effect) => registry.remove(name, effect),
					// Read at each call: the web console sets up after this plugin, or not at all.
					requests: () => services.find(CONNECTOR_ADD_REQUESTS),
					command: () =>
						discord ? `/${discord.guard.root} connector add` : undefined,
					text,
				}),
				holdRules: [
					connectorHoldRule({ connectors, text, removals }),
					toolHintsHoldRule({
						servers: () => [...registry.servers(), ...resolved.values()],
						messages: text,
					}),
				],
			};
		},
	});
}
