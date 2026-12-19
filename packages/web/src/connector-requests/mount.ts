import type { SQL } from "bun";
import type { Logger, Services } from "pi-roundtable";
import type { ConnectorManagement } from "../features.ts";
import type { ResolvedOptions } from "../options.ts";
import {
	CONNECTOR_ADD_REQUESTS,
	ConnectorAddRequests,
	type FollowUpSurface,
} from "./requests.ts";
import { ConnectorAddRequestStore } from "./store.ts";

/** Makes the connector add requests of a console with the app, and provides them to pi-roundtable-mcp's `connector_add`. */
export function mountConnectorRequests(parts: {
	database: SQL;
	services: Pick<Services, "provide">;
	manage: ConnectorManagement | undefined;
	surface: () => FollowUpSurface | undefined;
	settings: Pick<
		ResolvedOptions,
		"surface" | "origin" | "mount" | "routing" | "openCoordinator" | "panes"
	>;
	changed(): void;
	logger: Logger;
}) {
	const { surface, origin, mount, routing, openCoordinator, panes } =
		parts.settings;
	const store = new ConnectorAddRequestStore(parts.database);
	const cards = openCoordinator && panes.includes("connectors") && parts.manage;
	const requests = new ConnectorAddRequests({
		store,
		...(cards && { cardsChanged: parts.changed }),
		manage: parts.manage,
		surface: parts.surface,
		surfaceName: surface,
		link: (id) =>
			`${origin}${mount}/${routing === "path" ? "" : "#/"}connectors?add=${encodeURIComponent(id)}`,
		logger: parts.logger,
	});
	parts.services.provide(CONNECTOR_ADD_REQUESTS, {
		minutes: requests.minutes,
		create: (request) => requests.create(request),
	});
	return {
		connectorRequests: requests,
		connectorCards: cards ? store : undefined,
	};
}
