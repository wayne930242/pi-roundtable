import type { TransactionSQL } from "bun";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type {
	ManagedAdmission,
	ManagedApprovals,
	ManagedCall,
	ManagedOccasion,
} from "../plugin-api/managed-approvals.ts";
import { InvalidOperation } from "./approval-record.ts";

type Adapter = Parameters<ManagedApprovals["adapter"]>;
type Verify = Parameters<ManagedApprovals["occasion"]>[1];

export function validOccasion(value: ManagedOccasion) {
	return (
		(value?.kind === "schedule" || value?.kind === "standing") &&
		typeof value.proof === "string" &&
		!!value.proof.trim()
	);
}

/** Issuance is proven by a trusted adapter, not a structurally compatible object.
 * A proof acquired under lock can still veto delivery or effect after COMMIT. */
export class ManagedProofs {
	readonly #adapters = new Map<
		string,
		{ issued: Adapter[1]; lifetime: Adapter[2] }
	>();
	readonly #occasions = new Map<ManagedOccasion["kind"], Verify>();
	adapter = (...[surface, issued, lifetime]: Adapter) => {
		if (
			!surface?.trim() ||
			typeof issued !== "function" ||
			(lifetime !== undefined &&
				(typeof lifetime?.recheck !== "function" ||
					typeof lifetime?.retain !== "function")) ||
			this.#adapters.has(surface)
		)
			throw new InvalidOperation();
		this.#adapters.set(surface, { issued, lifetime });
	};
	lifetime(admission: ManagedAdmission) {
		return this.#adapters.get(admission.surface)?.lifetime;
	}
	occasion = (kind: ManagedOccasion["kind"], verify: Verify) => {
		if (
			(kind !== "schedule" && kind !== "standing") ||
			typeof verify !== "function" ||
			this.#occasions.has(kind)
		)
			throw new InvalidOperation();
		this.#occasions.set(kind, verify);
	};
	current(session: ManagedAdmission) {
		try {
			if (
				!session ||
				typeof session !== "object" ||
				!Object.isFrozen(session) ||
				!["principalId", "identity", "surface"].every(
					(key) =>
						typeof Object.getOwnPropertyDescriptor(session, key)?.value ===
						"string",
				) ||
				this.#adapters.get(session.surface)?.issued(session) !== true
			)
				return false;
			const { principalId, identity } = session;
			return (
				!!principalId.trim() &&
				principalId.trim() !== SYSTEM_PRINCIPAL &&
				!!identity.trim() &&
				session.current() === true
			);
		} catch {
			return false;
		}
	}
	async witness(
		tx: TransactionSQL,
		call: ManagedCall,
		purpose: Parameters<Verify>[2],
	) {
		if (!call.occasion) return () => true;
		const proof = await this.#occasions.get(call.occasion.kind)?.(
			tx,
			structuredClone(call),
			purpose,
		);
		if (proof?.current() !== true) return;
		return () => proof.current() === true;
	}
}
