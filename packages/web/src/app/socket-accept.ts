import type { WebSocketAccept } from "pi-roundtable";
import {
	APP_PROTOCOL,
	APPROVAL_PROTOCOL,
	POCKET_PROTOCOL,
	SPACE_PROTOCOL,
} from "../api-types.ts";
import type { SocketRouteOptions } from "./socket-options.ts";
import type { AppSocket } from "./sockets.ts";

export async function acceptSocket(
	options: SocketRouteOptions,
	request: Request,
): Promise<WebSocketAccept<AppSocket>> {
	if (URL.parse(request.url)?.pathname !== options.path)
		return new Response("Not Found", { status: 404 });
	const offered = (request.headers.get("sec-websocket-protocol") ?? "")
		.split(",")
		.map((value) => value.trim());
	if (!offered.includes(APP_PROTOCOL))
		return new Response(`Offer the ${APP_PROTOCOL} subprotocol`, {
			status: 400,
		});
	const admission = await options.authenticator.authenticate(request);
	if ("refusal" in admission) {
		options.logger.info(
			{ refusal: admission.refusal },
			"an app socket was refused",
		);
		return new Response(
			admission.status === 401 ? "Unauthorized" : "Forbidden",
			{ status: admission.status },
		);
	}
	const { visitor } = admission;
	const { principal } = visitor;
	return {
		data: {
			principal: { id: principal.id, name: principal.displayName },
			actor: admission.actor,
			expiresAt: admission.expiresAt,
			tier: visitor.tier,
			speakerId: visitor.speakerId,
			roles: visitor.roles,
			gated: false,
			...(options.pocket &&
				offered.includes(POCKET_PROTOCOL) && {
					pocketAccess: options.pocket.login(request, admission),
					page: crypto.randomUUID(),
				}),
			...(options.spaces &&
				offered.includes(SPACE_PROTOCOL) && {
					spaceAccess: options.spaces.login(request, admission),
				}),
			...(options.desk.managed &&
				offered.includes(APPROVAL_PROTOCOL) && {
					approvalEvents: true as const,
				}),
			session: admission.session,
			watchSession: admission.watchSession,
			visible: false,
			focus: undefined,
			subscriptions: new Set<string>(),
		},
		headers: { "Sec-WebSocket-Protocol": APP_PROTOCOL },
	};
}
