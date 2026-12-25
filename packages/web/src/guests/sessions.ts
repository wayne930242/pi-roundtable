import { randomBytes } from "node:crypto";
import { cookieValue, sha256 } from "../auth/oidc-support.ts";

export const GUEST_COOKIE = "__Host-rt_guest";
export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (token: string) => sha256(token).toString("hex");
export function sessionHash(request: Request) {
	const token = cookieValue(request.headers.get("cookie"), GUEST_COOKIE);
	return token && /^[a-zA-Z0-9_-]{43}$/.test(token)
		? tokenHash(token)
		: undefined;
}
export const cookie = (name: string, value: string, seconds: number) =>
	`${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
/** The final week identifies the expired session only. Access ends after 30 days. */
export const sessionCookie = (value = "") =>
	cookie(GUEST_COOKIE, value, value ? 37 * 86400 : 0);
