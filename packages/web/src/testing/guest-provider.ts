import { spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const issuer = "https://accounts.google.com";
const base = "https://provider.example.test";
/** Signs only made-up claims. Nothing addressed to the provider leaves this process. */
export async function pretendGoogle(clientId: string) {
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
	const fixture = {
		discoveries: 0,
		exchanges: 0,
		wrongNonce: false,
		down: false,
		proof: false,
	};
	const codes = new Map<
		string,
		{ url: URL; claims: Record<string, unknown> }
	>();
	const real = globalThis.fetch;
	const handle = async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		if (url.startsWith(issuer)) {
			fixture.discoveries++;
			if (fixture.down) return new Response(null, { status: 503 });
			return Response.json({
				issuer,
				authorization_endpoint: `${base}/authorize`,
				token_endpoint: `${base}/exchange`,
				jwks_uri: `${base}/keys`,
			});
		}
		if (url === `${base}/keys`) return Response.json({ keys: [jwk] });
		if (url !== `${base}/exchange`) return real(input, init);
		fixture.exchanges++;
		const form = new URLSearchParams(String(init?.body));
		const authorization = codes.get(form.get("code") ?? "");
		if (!authorization) return new Response(null, { status: 400 });
		const params = authorization.url.searchParams;
		fixture.proof =
			params.get("code_challenge") ===
				createHash("sha256")
					.update(form.get("code_verifier") ?? "")
					.digest("base64url") &&
			form.get("redirect_uri") === params.get("redirect_uri") &&
			form.get("client_id") === clientId &&
			!!form.get("client_secret");
		if (!fixture.proof) return new Response(null, { status: 400 });
		const token = await new SignJWT({
			...authorization.claims,
			nonce: fixture.wrongNonce ? "wrong" : params.get("nonce"),
		})
			.setProtectedHeader({ alg: "RS256", kid: "test" })
			.setIssuer(issuer)
			.setAudience(clientId)
			.setIssuedAt()
			.setExpirationTime("10m")
			.sign(privateKey);
		return Response.json({ id_token: token });
	};
	const mock = spyOn(globalThis, "fetch").mockImplementation(
		handle as typeof fetch,
	);
	return {
		fixture,
		stop: () => mock.mockRestore(),
		authorize: (response: Response, claims: Record<string, unknown>) => {
			const url = new URL(response.headers.get("location") ?? base);
			const code = crypto.randomUUID();
			codes.set(code, { url, claims });
			return {
				url,
				path: `/auth/callback?state=${url.searchParams.get("state")}&code=${code}`,
				cookie: cookies(response),
			};
		},
	};
}
export const cookies = (response: Response) =>
	response.headers
		.getSetCookie()
		.map((line) => line.split(";")[0] ?? "")
		.filter((pair) => !pair.endsWith("="))
		.join("; ");
