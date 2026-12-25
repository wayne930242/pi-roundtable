// Who is offered to share a Space with, from what the host knows of its people alone.
import { expect, test } from "bun:test";
import { IdentityError } from "pi-roundtable";
import { whoSignsIn } from "./people.ts";

interface Known {
	id: string;
	disabled?: true;
	/** The kind of login he has; none for one without any. */
	provider?: string;
	/** What he would come in as; undefined where the rules alone do not tell. */
	tier?: "owner" | "member";
	/** What his lasting roles give; refused without. */
	lasting?: "owner" | "member";
}

const offered = async (known: Known[]) => {
	const of = (id: string) => known.find((one) => one.id === id);
	const host = {
		admission: "access",
		surface: "app",
		identity: {
			owners: async () => [],
			list: async () =>
				known.map(({ id, disabled = false }) => ({
					id,
					displayName: id,
					disabled,
				})),
			identities: async (id: string) => {
				const provider = of(id)?.provider;
				return provider ? [{ provider, subject: id }] : [];
			},
			peek: async ({ subject }: { subject: string }) => {
				const tier = of(subject)?.tier;
				return tier && { tier };
			},
			speakerFor: async (id: string) => {
				const tier = of(id)?.lasting;
				if (!tier) throw new IdentityError("holds no tier");
				return { tier };
			},
		},
	} as unknown as Parameters<typeof whoSignsIn>[0];
	const login = { identity: { provider: "app", subject: "me" } } as Parameters<
		typeof whoSignsIn
	>[1];
	return (await whoSignsIn(host, login)).map(({ id }) => id);
};

test("nobody is offered who is disabled, though his login still stands", async () => {
	const one = { provider: "app", tier: "member" } as const;
	expect(
		await offered([
			{ id: "here", ...one },
			{ id: "away", disabled: true, ...one },
		]),
	).toEqual(["here"]);
});

test("nobody is offered who signs in some other way than here, or no way at all", async () => {
	expect(
		await offered([
			{ id: "elsewhere", provider: "chat", tier: "member" },
			{ id: "nowhere", tier: "member" },
			{ id: "here", provider: "app", tier: "member" },
		]),
	).toEqual(["here"]);
});

test("nobody is offered who would come in as an owner, or whom the rules let in no more", async () => {
	expect(
		await offered([
			{ id: "by a rule", provider: "app", tier: "owner" },
			{ id: "by a role", provider: "app", lasting: "owner" },
			{ id: "refused", provider: "app" },
			{ id: "member", provider: "app", lasting: "member" },
		]),
	).toEqual(["member"]);
});
