import { type JWTVerifyGetKey, jwtVerify } from "jose";
import { PROVIDER_TIMEOUT_MS } from "./oidc-support.ts";

interface Exchange {
	settings: { issuer: string; clientId: string };
	metadata: { tokenEndpoint: string };
	origin: string;
	mount: string;
	clientSecret?: string;
	fetch?: typeof fetch;
}

/** Verify the provider's reply before either entry applies its own admission rules. */
export async function exchange(
	options: Exchange,
	keys: JWTVerifyGetKey,
	code: string,
	pending: { v: string; n: string },
): Promise<Record<string, unknown>> {
	const { settings, metadata, origin, mount, clientSecret } = options;
	const form = new URLSearchParams({
		grant_type: "authorization_code",
		code,
		redirect_uri: `${origin}${mount}/auth/callback`,
		client_id: settings.clientId,
		code_verifier: pending.v,
	});
	if (clientSecret) form.set("client_secret", clientSecret);
	let idToken: unknown;
	try {
		const response = await (options.fetch ?? fetch)(metadata.tokenEndpoint, {
			method: "POST",
			redirect: "error",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: form,
			signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error("the token endpoint refused the code");
		idToken = ((await response.json()) as { id_token?: unknown }).id_token;
	} catch (cause) {
		throw cause instanceof Error &&
			cause.message === "the token endpoint refused the code"
			? cause
			: new Error("the token endpoint could not be reached");
	}
	if (typeof idToken !== "string" || idToken.length > 16_384)
		throw new Error("the token response has no id_token");
	let payload: Record<string, unknown>;
	try {
		({ payload } = await jwtVerify(idToken, keys, {
			issuer: settings.issuer,
			audience: settings.clientId,
			algorithms: ["RS256", "ES256"],
		}));
	} catch {
		throw new Error("the id_token was not accepted");
	}
	if (typeof payload.nonce !== "string" || payload.nonce !== pending.n)
		throw new Error("the id_token's nonce does not match");
	return payload;
}
