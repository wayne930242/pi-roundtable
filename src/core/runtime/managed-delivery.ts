import { isDeepStrictEqual } from "node:util";
import type {
	ManagedAdmission,
	ManagedApprovals,
	ManagedCall,
	ManagedCard,
} from "../plugin-api/managed-approvals.ts";

type Delivery = NonNullable<ManagedApprovals["delivery"]>;

/** Read guards stay off the serializable card. They die with the object or
 * the login, and can only veto a snapshot, not refresh or spend it. */
export class ManagedDelivery {
	readonly #reads = new WeakMap<ManagedCard, Delivery>();
	track(
		proof: ManagedAdmission,
		call: ManagedCall,
		view: () => ManagedCard | undefined,
	) {
		const card = view();
		if (card) {
			const { turnId, occasion } = call;
			this.#reads.set(card, (current, seen) => {
				if (current === proof && isDeepStrictEqual(view(), seen))
					return {
						turnId,
						...(occasion?.kind === "schedule" && { scheduled: true as const }),
					};
			});
		}
		return card;
	}
	readonly current: Delivery = (proof, card) =>
		this.#reads.get(card)?.(proof, card);
}
