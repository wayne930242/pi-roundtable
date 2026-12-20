import {
	APPROVAL_PRINCIPAL,
	type ApprovalDetail,
	type StopReceipt,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";
import { bodyOf } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { ApprovalProjection } from "./approval-projection.ts";
import { cardViewer, sameCardViewer } from "./card-viewer.ts";
import type { OwnerDesk } from "./desk.ts";
import type { LiveAdmission } from "./live-approvals.ts";

const uuid = (value: unknown): value is string =>
	typeof value === "string" &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
		value,
	);
const unavailable = () => json({ error: "unavailable" }, 404);

/** The actor comes only from the console login. The header can reject a stale
 * page after a cookie switch; it cannot select a principal or a source. */
export async function approvalRoute(
	host: OwnerAppOptions,
	desk: OwnerDesk,
	request: Request,
	rest: string,
	admission: Authenticated,
): Promise<Response> {
	try {
		const web = desk.managed,
			api = web?.runtime;
		const { visitor, actor, session, expiresAt, watchSession } = admission;
		const viewer = cardViewer(visitor);
		if (
			!web ||
			!api?.delivery ||
			!actor ||
			request.headers.get(APPROVAL_PRINCIPAL) !==
				encodeURIComponent(viewer.principalId) ||
			new URL(request.url).search
		)
			return unavailable();
		const login: LiveAdmission = {
			who: { ...viewer, actor },
			session,
			expiresAt,
			watchSession,
			veto: () =>
				web.runtime !== api ||
				admission.actor !== actor ||
				admission.session !== session ||
				visitor.principal.disabled ||
				!sameCardViewer(viewer, viewerOf(admission.visitor)),
		};
		const result = await web.withAdmission(login, async (proof) => {
			const projection = new ApprovalProjection(web, api, proof, web.ledger);
			if (rest === "api/approvals" && request.method === "GET")
				return projection.list(desk, login, (snapshot) => json(snapshot));
			const [, , ref, action] = rest.split("/");
			if (!uuid(ref)) return;
			if (request.method === "GET" && rest === `api/approvals/${ref}`)
				return detail(desk, login, projection, ref);
			if (
				request.method !== "POST" ||
				(action !== "decision" && action !== "stop") ||
				rest !== `api/approvals/${ref}/${action}` ||
				request.headers.get("origin") !== host.origin ||
				request.headers
					.get("content-type")
					?.split(";")[0]
					?.trim()
					.toLowerCase() !== "application/json"
			)
				return;
			const body = await bodyOf(request, 1024);
			const { requestId, generation, choice, target, revision } = body;
			if (!proof.current() || !uuid(requestId) || !uuid(generation)) return;
			const size = Object.keys(body).length;
			if (action === "stop") {
				if (!uuid(target) || size !== 3) return;
				const stop = await api.stop(proof, {
					ref,
					generation,
					requestId,
					target,
				});
				if (stop?.stoppedAt === undefined || !proof.current()) return;
				return json({
					ref,
					generation,
					phase: stop.phase,
					stoppedAt: new Date(stop.stoppedAt).toISOString(),
				} satisfies StopReceipt);
			}
			if (choice !== "approve" && choice !== "decline") return;
			const answer = { ref, generation, requestId, choice } as const;
			if (desk.liveApprovals?.owns(ref)) {
				if (revision !== 1 || size !== 4) return;
				const receipt = await desk.liveApprovals.decide(
					{ ...login, veto: () => !proof.current() },
					{ ...answer, revision },
				);
				if (
					!receipt ||
					(receipt.outcome !== "approved" && receipt.outcome !== "declined")
				)
					return;
			} else {
				if (size !== 3) return;
				const prior = (await projection.read(ref))?.();
				if (prior) {
					if (prior.generation !== generation) return;
					if (prior.decision) return json(prior);
					if (prior.phase !== "open") return;
					await api.decide(proof, answer);
				}
				// A native claim can retire our open read before delivery. Only a
				// separately authorized receipt can resolve the race; never press again.
				return winner(projection, ref, generation);
			}
			return detail(desk, login, projection, ref);
		});
		return result ?? unavailable();
	} catch {
		// A failed read or uncertain commit is not a decline or a reason to retry.
		return unavailable();
	}
}

/** A read can lose its Stop target at each forward phase transition. Allow
 * one fresh lookup after each of queued, dispatched and stopping. */
async function winner(
	projection: ApprovalProjection,
	ref: string,
	generation: string,
) {
	for (let i = 0; i < 4 && projection.proof.current(); i++) {
		const card = (await projection.read(ref))?.();
		if (!card) continue;
		if (card.generation === generation && card.decision) return json(card);
		return;
	}
}

async function detail(
	desk: OwnerDesk,
	login: LiveAdmission,
	projection: ApprovalProjection,
	ref: string,
) {
	const live = desk.liveApprovals;
	if (!live?.owns(ref)) {
		const card = (await projection.read(ref))?.();
		if (card) return json(card);
		return;
	}
	const value = await live.read(
		{ ...login, veto: () => !projection.proof.current() },
		ref,
	);
	if (!value || !projection.proof.current()) return;
	if (value.revision === 2) {
		const { generation, revision, outcome, closedAt, by } = value;
		return json({
			kind: "live",
			ref,
			generation,
			revision,
			outcome,
			closedAt,
			...(by && { by }),
		} satisfies ApprovalDetail);
	}
	const room = desk.roomOf(ref);
	if (room && value.frame.at)
		return json({
			...value,
			kind: "live",
			room,
			at: value.frame.at,
		} satisfies ApprovalDetail);
}
