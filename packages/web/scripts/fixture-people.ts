import { admitAs, refuse } from "../src/verifier.ts";

// Who signs in to the fixture app. One owner, Ada, comes in by the console's `none`. With
// FIXTURE_OWNERS=2 or FIXTURE_MEMBERS=1 there are more people, and the `fixture_owner` cookie names
// which of them a browser is; without it she is Ada.

interface Person {
	name: string;
	subject: string;
}
const OWNERS: Person[] = [
	{ name: "Ada", subject: "100000000000000001" },
	{ name: "Bob", subject: "300000000000000003" },
];
/** Two who are no owners, for the sheet of who sees a Space. */
const MEMBERS: Person[] = [
	{ name: "Mel", subject: "300000000000000013" },
	{ name: "Noa", subject: "300000000000000014" },
];
const identityOf = ({ subject }: Person) => `discord:${subject}`;

export const withMembers = process.env.FIXTURE_MEMBERS === "1";
export const asMember = process.env.FIXTURE_TIER === "member";
const owners = process.env.FIXTURE_OWNERS === "2" ? OWNERS : OWNERS.slice(0, 1);
const members = withMembers ? MEMBERS : asMember ? MEMBERS.slice(0, 1) : [];
const everyone = [...owners, ...members];
const many = everyone.length > 1;

/** The host's `access`, where it is more than the one owner of a test host. */
export const fixtureAccess = () =>
	many
		? {
				access: {
					owners: owners.map((one) => ({
						name: one.name,
						principal: one.subject,
						identities: [identityOf(one)],
					})),
					...(members.length && {
						members: { identities: members.map(identityOf) },
					}),
				},
			}
		: {};

/** How the app knows who asks. With FIXTURE_TIER=member every request is Mel's. */
export const fixtureLogin = () =>
	many
		? {
				verifier(request: Request) {
					const chosen = /(?:^|;\s*)fixture_owner=(\w+)/.exec(
						request.headers.get("cookie") ?? "",
					)?.[1];
					const person = asMember
						? members[0]
						: (everyone.find(({ name }) => name.toLowerCase() === chosen) ??
							owners[0]);
					return person
						? admitAs({
								provider: "discord",
								subject: person.subject,
								name: person.name,
							})
						: refuse("nobody");
				},
				...(members.length && { admission: "access" as const }),
			}
		: { auth: { mode: "none" as const } };

/** Each member comes in once: the host knows a person from the first time on. */
export async function meetMembers(origin: string): Promise<void> {
	if (!withMembers) return;
	for (const { name } of members) {
		const response = await fetch(`${origin}/console/api/config`, {
			headers: { origin, cookie: `fixture_owner=${name.toLowerCase()}` },
		});
		if (!response.ok) throw new Error(`${name}: ${response.status}`);
	}
}
