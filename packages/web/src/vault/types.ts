export type VaultState =
	| { ready: true }
	| {
			ready: false;
			reason: "not-set-up" | "unreadable" | "too-open" | "malformed";
	  };

export interface VaultDestination {
	host: string | null;
	place: "bearer" | "header";
	header: string | null;
	write: boolean;
}

export interface VaultView extends VaultDestination {
	state: "ready" | "locked" | "revoked" | "erasing";
	contentVersion: number;
	length: number;
	lines: number;
	checks: VaultCheck[];
	sealedAt: string;
}

export interface VaultPlace extends VaultDestination {
	owner: string;
	note: string;
	contentVersion: number;
}

export interface VaultSeal {
	keyId: string;
	nonce: Buffer;
	sealed: Buffer;
}

export type VaultCheck =
	| "single-line"
	| "no-edge-space"
	| "printable-ascii"
	| "digits"
	| "hex"
	| "base64url"
	| "uuid"
	| "jwt"
	| "pem"
	| "https-url"
	| "email"
	| "sendable";

export interface VaultOperation {
	method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
	path: string;
	body?: string | null;
	contentType?: string | null;
}

export type VaultAnswer =
	| {
			state: "answered";
			status: number;
			headers: Record<string, string>;
			text: string;
	  }
	| {
			state: "withheld";
			status: number;
			why: "too-large" | "not-text" | "sensitive";
	  };

export type VaultResult = VaultAnswer | { state: "failed" | "unknown" };

export type VaultUseState =
	| VaultResult["state"]
	| "waiting"
	| "sending"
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

/** Messages are fixed codes only: neither the service nor the key file supplies error text. */
export class VaultError extends Error {
	constructor(
		code: "locked" | "invalid-content" | "destination" | "unreachable",
	) {
		super(code);
	}
}
