// The live desk and the note's history read the same receipt. Only a waiting card has an operation.
export type VaultUseState =
	| "waiting"
	| "sending"
	| "answered"
	| "withheld"
	| "failed"
	| "unknown"
	| "declined"
	| "expired"
	| "dropped";
export interface VaultUse {
	id: string;
	note: string;
	noteTitle: string;
	agent: string;
	work: { kind: "direct" } | { kind: "task"; id: string; title: string };
	host: string;
	method: string;
	state: VaultUseState;
	why: string | null;
	httpStatus: number | null;
	createdAt: string;
	expiresAt: string;
	ask?: {
		path: string;
		body: string | null;
		contentType: string | null;
		purpose: string;
		digest: string;
	};
	previousWithheld?: true;
	consent?: {
		requests: {
			id: string;
			method: string;
			path?: string;
			state: VaultUseState;
		}[];
	};
}
export interface VaultUsesPage {
	uses: VaultUse[];
	next: string | null;
}
