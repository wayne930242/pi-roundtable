import type { ApprovalDelivery } from "../push/sender.ts";
import type { PushSubscriptions, Subscription } from "../push/subscriptions.ts";
import type { OwnerDesk } from "./desk.ts";
import { cardLogin } from "./socket-cards.ts";
import { viewerOfSocket } from "./socket-options.ts";
import type { AppSocket, Sockets } from "./sockets.ts";

/** The subscription chooses delivery, not the actor. Without an independently
 * authenticated connection, or at an external sender, keep the old room push. */
export function approvalLocator(
	desk: OwnerDesk,
	sockets: Sockets,
	subscriptions: PushSubscriptions,
	prompt: string,
) {
	const web = desk.managed,
		api = web?.runtime,
		live = desk.liveApprovals;
	if (!web || !api?.delivery || !live) return;
	const entry = web.cards.get(prompt);
	if (!entry && !live.owns(prompt)) return;
	const ref = entry?.key.ref ?? prompt;
	return (target: Subscription): ApprovalDelivery => ({
		ref,
		async authorize(post) {
			const id = target.principalId;
			const socketsForOwner: AppSocket[] = [];
			sockets.each(
				(c) =>
					!!c.started &&
					!c.gated &&
					c.principal.id === id &&
					c.tier === "owner",
				(c) => socketsForOwner.push(c),
			);
			const currentDevice = async () =>
				(await subscriptions.of(id)).some(
					(row) =>
						row.endpoint === target.endpoint &&
						row.p256dh === target.p256dh &&
						row.auth === target.auth &&
						row.createdAt.getTime() === target.createdAt.getTime(),
				);
			for (const connection of socketsForOwner) {
				const login = {
					who: { ...viewerOfSocket(connection), actor: connection.actor },
					...cardLogin(connection),
				};
				let sent = false;
				await web.withAdmission(login, async (proof) => {
					const send = () => {
						if (
							!proof.current() ||
							proof.principalId !== id ||
							sockets.anyVisible(id) ||
							web.runtime !== api
						)
							return;
						sent = true;
						post();
					};
					if (entry) {
						const card = await api.read(proof, ref);
						if (
							card?.phase === "open" &&
							card.prompt === prompt &&
							card.generation === entry.key.generation &&
							(await currentDevice()) &&
							web.cards.get(prompt) === entry &&
							api.delivery?.(proof, card)
						)
							send();
					} else if (await currentDevice())
						await live.notify(
							{ ...login, veto: () => !proof.current() },
							ref,
							send,
						);
				});
				if (sent) return;
			}
		},
	});
}
