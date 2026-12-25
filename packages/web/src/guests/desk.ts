import type { GuestMe, GuestSignedOut } from "./api-types.ts";

/** The only things the guest listener can ask of a Space. Never an app URL or an owner operation. */
export type GuestAsk =
	| { kind: "shelf" }
	| { kind: "view" | "data" | "add"; id: string }
	| { kind: "frame"; id: string; hash: string }
	| { kind: "start" }
	| { kind: "finish"; test: string }
	| { kind: "trial"; test: string; frame: string };

export interface GuestSeat
	extends Pick<GuestMe, "id" | "name" | "address" | "expiresAt"> {
	readonly hash: string;
	readonly team: string;
}
export interface GuestDesk {
	arrived(frame: string): void;
	signIn(
		claims: Readonly<Record<string, unknown>>,
		hash: string,
		previous?: string,
	): Promise<boolean>;
	session(
		hash: string,
		consume: boolean,
		named?: string | null,
	): Promise<GuestSeat | GuestSignedOut>;
	logout(seat: GuestSeat): Promise<void>;
	serve(seat: GuestSeat, ask: GuestAsk, request: Request): Promise<Response>;
}
