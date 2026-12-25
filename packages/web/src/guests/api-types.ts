import type { PageLook } from "../page-colors.ts";

/** GET /api/me. No principal, role, provider subject or other guest. */
export interface GuestMe {
	id: string;
	name: string;
	address: string;
	ownerName: string;
	timeZone: string;
	locale: string;
	look: PageLook;
	/** ISO, fixed at sign-in. */
	expiresAt: string;
}

/** 401. Only the first request with a revoked session hears `ended`. */
export type GuestSignedOut =
	| { code: "expired" | "signed_out" }
	| {
			code: "ended";
			id: string;
			ownerName: string;
			locale?: string;
			look?: PageLook;
	  };

/** POST /auth/logout (no body, exact Origin), only this session. */
export interface GuestSignedOutHere {
	signedOut: true;
}
