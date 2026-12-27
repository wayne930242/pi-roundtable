import { type VaultCheck, VaultError } from "./types.ts";

export function checkContent(value: string): void {
	if (!value.isWellFormed() || Buffer.byteLength(value) > 16 * 1024)
		throw new VaultError("invalid-content");
}

function jwt(value: string): boolean {
	const parts = value.split(".");
	if (parts.length !== 3 || parts.some((part) => !/^[\w-]+$/.test(part)))
		return false;
	try {
		const header = JSON.parse(
			Buffer.from(parts[0] ?? "", "base64url").toString("utf8"),
		);
		return typeof header?.alg === "string" && header.alg.length > 0;
	} catch {
		return false;
	}
}

function https(value: string): boolean {
	if (!/^https:\/\/[^\s/]/i.test(value) || /\s/.test(value)) return false;
	return URL.canParse(value);
}

export function sendable(value: string): boolean {
	return (
		value.length >= 8 &&
		value.length <= 4096 &&
		/^[ -~]+$/.test(value) &&
		value.trim() === value
	);
}

/** No supplied pattern, sample, digest or partial match ever enters this list. */
export function vaultChecks(content: string) {
	checkContent(content);
	const checks: VaultCheck[] = [];
	const lines = content.split(/\r\n|[\r\n\u2028\u2029]/).length;
	if (lines === 1) checks.push("single-line");
	if (content.trim() === content) checks.push("no-edge-space");
	if (/^[ -~]+$/.test(content)) checks.push("printable-ascii");
	if (/^\d+$/.test(content)) checks.push("digits");
	if (/^[\da-f]+$/i.test(content)) checks.push("hex");
	if (/^[\w-]+$/.test(content) && content.length % 4 !== 1)
		checks.push("base64url");
	if (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(content))
		checks.push("uuid");
	if (jwt(content)) checks.push("jwt");
	if (
		/^-----BEGIN ([A-Z0-9 -]+)-----\r?\n(?:[a-zA-Z0-9+/]+=*\r?\n)+-----END \1-----(?:\r?\n)?$/.test(
			content,
		)
	)
		checks.push("pem");
	if (https(content)) checks.push("https-url");
	if (/^[^\s@]+@[^\s@]+\.[^\s@.]+$/.test(content)) checks.push("email");
	if (sendable(content)) checks.push("sendable");
	return { length: Array.from(content).length, lines, checks };
}
