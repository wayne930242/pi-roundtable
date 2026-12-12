# pi-roundtable-webchat

A WebSocket chat adapter for [pi-roundtable][roundtable].
People an OpenID Connect provider signs in chat with the assistant from a web page or a browser extension, each in private conversations of their own.
A turn's text and tools show as it runs, and a held tool call asks the person on an approval card.
Source lives in [`packages/webchat`][source] in the pi-roundtable repository and releases in lockstep with the core.

[roundtable]: https://www.npmjs.com/package/pi-roundtable
[source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/webchat

The plugin adds five things to a host:

- a chat surface whose conversations have keys `web:<conversation>`;
- the claim that runs each message as a turn of its conversation's persona, through `context.turns` and the host's runtime;
- a REST API and a WebSocket under one path of the host's HTTP listener;
- a durable private inbox for `notify`, with live `notice` frames and an authenticated REST inbox;
- file uploads to a conversation (screenshots, a JSON recording, a PDF), which a message then references; see [Attachments](#attachments).

It needs no Discord: a host whose `roundtable.config.ts` has no `discord` key and lists this plugin is a web-only assistant.
`roundtable init --adapter web` creates such a project.

## Requirements

- Bun 1.4.4 or later, and pi-roundtable `>=0.58.0 <0.59.0` as a peer dependency. Uploading files needs `context.attachments`, which pi-roundtable added in 0.9.2: the plugin refuses to set up on an earlier core and names the version to install.
- An HTTP listener on the host (`http` in the configuration), behind a reverse proxy that serves it over HTTPS.
- An OpenID Connect provider that issues access tokens for this API, with signing keys published as a JWKS.

## Install

```sh
bun add pi-roundtable-webchat
```

```ts
import { readFileSync } from "node:fs";
import type { RoundtableConfig } from "pi-roundtable";
import { oidcJwtVerifier, webChat } from "pi-roundtable-webchat";

export default {
	access: {
		owners: [{ principal: "operator", name: "Ada" }],
		admins: { roles: ["web:role:Helpdesk.Admin"] },
		members: { roles: ["web:role:Helpdesk.User"] },
	},
	database: { url: process.env.DATABASE_URL ?? "" },
	dataDir: "./data",
	model: "anthropic/claude-sonnet-5-5",
	http: { port: 3000, hostname: "127.0.0.1" },
	plugins: [
		webChat({
			verifier: oidcJwtVerifier({
				jwksUrl: "https://login.example.com/keys",
				issuers: ["https://login.example.com/"],
				audiences: ["api://helpdesk"],
			}),
			origins: ["https://chat.example.com"],
			personas: [
				{
					kind: "helpdesk",
					label: "Helpdesk",
					prompt: () => readFileSync("./persona/helpdesk.md", "utf8"),
				},
			],
		}),
	],
} satisfies RoundtableConfig;
```

Every mistake in these options throws when the configuration loads, so `roundtable doctor` names it before the host starts.

## Options

| Option | What it sets |
|---|---|
| `verifier` | Checks each bearer token and names the person: `oidcJwtVerifier({ ... })`, or your own `TokenVerifier`. |
| `personas` | The conversation kinds a person may open (`WebPersona`). |
| `origins` | Required. The browser origins allowed to open the socket and call the API, each exactly `scheme://host[:port]`, such as `https://chat.example.com` or `chrome-extension://<id>`. `"any"` admits every origin, for clients that are not browsers; never use it where a browser holds the token. |
| `listener` | The configured listener the route attaches to; default `public`, the one `http` names. |
| `path` | Where the API and the socket live; default `/chat`. |
| `surface` | The key prefix of the conversations; default `web`. Two web chats on one host need two prefixes, and two paths. |
| `blocks` | The pi-better-show block kinds every client of this chat draws, such as `["table", "options"]`. By default the chat converts all blocks to text. |
| `formatting` | Guidance the host adds to the system prompt after the persona. The default describes full Markdown and the block kinds listed in `blocks`. A string replaces that guidance and `false` omits it. The host still tells the model which interactive kinds the client cannot draw. |
| `limits` | Overrides of the limits below. |

### Display and interactive blocks

If every client renders all [pi-better-show](https://www.npmjs.com/package/pi-better-show) blocks, import `DISPLAY_KINDS` and `INTERACTIVE_KINDS` from `pi-better-show` and set `blocks: [...DISPLAY_KINDS, ...INTERACTIVE_KINDS]` in `webChat`.
Otherwise list only the kinds all clients support.
The chat keeps those blocks in `reply.text`, assistant messages from `GET <path>/conversations/<conversation>/messages`, and new inbox notices.
With a nonempty list, the built-in runtime returns whole assistant replies in history so that a preview cannot cut a fence in two.
A custom runtime must honor `recentTranscript`'s `fullReplies` option for the same result.

For an interactive block, send the person's answer as an ordinary message in the same conversation, for example `{ type: "send", id: "pick-1", conversation, text: "I choose Save" }`.
The answer starts the next turn; `answer` and `answers` are for pending tool prompts.
The client decides whether to disable the controls after submission.

### Personas

A `WebPersona` is `{ kind, label?, prompt?, minTier?, selection? }`.
`prompt()` is the system prompt of its conversations, contributed by this plugin; leave it out when another plugin contributes the persona of that kind.
`minTier` (default `member`) is the lowest tier that may see and open it; a person whose tier falls below it later can no longer write in its conversations.
`selection` (`{ tools, groups }`) names the tools its turns get; without it a turn gets the plugins' `agentSelection`, which grows with every plugin you add, so name the tools.
Schedules and delegated reports can run in the person's private web conversation, even after reconnect or restart.
Include their tools in `selection` only where intended: scheduling and delegation default to admin tier, and `notify` defaults to owner tier; top-level `toolTiers` can lower them deliberately.
Leave out `web_search` and `fetch_content` unless people may make the server fetch any address, internal ones included: they are member-tier tools, and a plugin that loads pi-web-access adds them to `agentSelection`.
The kinds `owner` and `agent` belong to the host and are refused.

### Access

The core [Migrating to 0.9](../../docs/migration-0.9.md) guide covers the removed access option, backfill, memory isolation, prompt differences, and rollback.
Use matching lockstep core and package releases; these principal contracts do not imply isolated per-person model credentials.

Use the host's top-level `access`, not a `webChat` option.
The removed `webChat({ access })` option fails at configuration load with migration guidance; `WebAccessMap` and `webAccess` are removed too.
Token roles become `web:role:<role>` (or `<surface>:role:<role>` for a custom surface), and identities are written as `oidcSpeakerId(issuer, subject)`.
Replace old `users` rules with `identities`, and old web owners with `access.owners: [{ name, principal?, identities: [oidcSpeakerId(...)] }]`.
Replace the old webchat `everyone: true` with `everyone: ["<surface>"]`, substituting this chat's configured surface (default `"web"`).
Core `everyone: true` opens every surface, including Discord, rather than only people this web verifier accepts.
No IdP role can create an owner.
A person the core policy gives no tier is not admitted: no ticket, no socket, no conversation, no turn.

Each successful contact resolves through `IDENTITY`.
An admitted new person gets an opaque `p_` principal; existing M1 users claim their backfilled OIDC principal and keep their private conversations without rewriting them.
Ownership, limits, tickets, approvals and connection groups use `principalId`, not the external actor id.
Link another identity with `roundtable principal link <principal> <identity>` to share memory across Discord and web; the CLI reports the host's cache delay.
A fresh token may name another linked actor of the same principal, but a changed principal closes the socket with 4403.

### `oidcJwtVerifier`

| Option | What it sets |
|---|---|
| `jwksUrl` | The provider's signing keys (`jwks_uri`): https, or http on a loopback address. Fetched when first needed, cached for `cacheMaxAgeMs` (10 minutes), and fetched again for a key id it lacks at most every `refetchCooldownMs` (30 seconds). |
| `issuers` | The accepted `iss` values. |
| `audiences` | The accepted `aud` values. |
| `speakerIssuer` | The issuer speaker ids are made from; required when `issuers` lists several issuers of one provider, so one person keeps one id. |
| `subjectClaim` | The claim naming the person; default `sub`. Use a claim that stays the same across your app registrations, such as Entra's `oid`; see [provider settings](#provider-settings). |
| `nameClaim` | The claim to show them by; default `name`, then `preferred_username`, then the subject. |
| `rolesClaim` | The claim holding their roles or groups, an array of strings; default `roles`. |
| `algorithms` | Accepted signature algorithms; default `RS256` and `ES256`. Symmetric algorithms and `none` are refused. |
| `clockSkewSeconds` | How far `exp` and `nbf` may be off the local clock; default 60. |
| `check` | A further check on the verified claims, such as a tenant claim; `false` refuses the token. |
| `requireScopeOrRoles` | Refuse a token without a scope (`scp` or `scope`) or app roles (`roles`), the marks of an access token; default `true`, so an ID token cannot pass for an access token. Set `false` only for a provider whose access tokens carry neither. |
| `rejectAppOnly` | Refuse an app-only token, which names a service rather than a person (`idtyp: "app"`); default `true`. |

It checks the signature, `iss`, `aud`, `exp` (required), and `nbf`, then a scope or roles and no app-only token, then the subject claim and `check`.
A refused token throws `TokenRefused`, whose `reason` goes to the host's log and never to the client.
The speaker id of a person is `oidc:<base64url(issuer)>:<subject>`: `oidcSpeakerId(issuer, subject)` makes it, and `parseOidcSpeakerId(id)` turns it back into the pair.
Use it in the host's `access.owners[].identities` or with `roundtable principal link`.
The verifier also reports `ActorFacts` with the canonical OIDC provider, subject, name, prefixed roles and legacy id.
A custom verifier may supply `WebIdentity.actor` only with a provider beginning `oidc:` or equal to this chat's configured surface; `token`, `discord`, or another surface's provider is refused with `TokenRefused` before core identity resolution.
Otherwise the chat derives these facts from its id.

### Provider settings

The verifier is generic; what makes it safe is how you point it at your provider.
Microsoft Entra ID is the example below, and the same questions apply to any provider.

- **Name people by a claim that is stable across app registrations.** Many providers make `sub` pairwise: it differs for each application, so a web page and a browser extension registered as two apps would give one person two speaker ids, and two memories. Entra's `oid` is the same for a person in every app of the tenant: set `subjectClaim: "oid"`.
- **Pin the tenant in `check`.** An object id is unique only within its tenant, and a multi-tenant app takes tokens from every tenant. With Entra, check `claims.tid` against your tenant id.
- **Accept access tokens only.** `requireScopeOrRoles` refuses a token with no scope or app roles, as an ID token is. An Entra ID token may still carry `roles` when you assign app roles, so also require the delegated scope in `check` (`entraV2Check` does, or test `claims.scp` yourself); where you can, register the API apart from the web page's sign-in app, so a page's ID token never has the API's audience.
- **Refuse app-only tokens.** `rejectAppOnly` refuses `idtyp: "app"`. Entra writes `idtyp` only when the app asks for that optional claim; requiring `scp` refuses app-only tokens either way, since they carry roles and no scope.
- **Merge issuers of one tenant only.** `speakerIssuer` makes one person's id the same whichever listed issuer signed the token, such as Entra's v1 `https://sts.windows.net/<tenant>/` and v2 `https://login.microsoftonline.com/<tenant>/v2.0`. Never list issuers of different tenants or providers together: their subjects are separate namespaces, and two people could get one id.
- **Mind who `everyone` admits.** `everyone: ["<surface>"]` admits every person the verifier accepts on that surface, guest accounts of your tenant included; core `everyone: true` also admits people on every other surface. Prefer roles assigned to the users and groups who should chat; with Entra, the optional `acct` claim (`0` for a member of the tenant, `1` for a guest) lets `check` refuse guests.

`entraV2Check` does the tenant, version, scope and guest checks for Entra ID v2 access tokens:

```ts
import { entraV2Check, oidcJwtVerifier } from "pi-roundtable-webchat";

const tenant = process.env.ENTRA_TENANT_ID ?? "";
const verifier = oidcJwtVerifier({
	jwksUrl: `https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`,
	issuers: [`https://login.microsoftonline.com/${tenant}/v2.0`],
	audiences: [process.env.ENTRA_API_CLIENT_ID ?? ""],
	subjectClaim: "oid",
	check: entraV2Check({ tenant, scope: "access_as_user" }),
});
```

It requires `tid` to equal `tenant`, `ver` to be `"2.0"`, `scp` to list `scope`, and `acct` to be `0` or `"0"`, so a guest or a token without `acct` is refused; `guests: true` also admits `acct` `1`.

### Testing a host that verifies tokens

`pi-roundtable-webchat/testing` exports `testIssuer`, a self-made OpenID provider on a local port with RS256 and ES256 keys:

```ts
import { testIssuer } from "pi-roundtable-webchat/testing";

const idp = await testIssuer();
const token = await idp.sign({ claims: { scp: "access_as_user" } });
// idp.jwksUrl, idp.issuer and idp.audience go into oidcJwtVerifier.
await idp.close();
```

`sign({ claims, omit, alg, unknownKey })` signs over the issuer's defaults, and `rotate()` publishes a fresh key set.

## Connecting

The token is never read from a URL.

- **A browser** asks for a one-time ticket with `POST <path>/tickets` and `Authorization: Bearer <token>`, then opens `<path>/socket` offering two subprotocols: `roundtable.webchat.v1` and `ticket.<ticket>`.
  A ticket is spent by the first upgrade, lasts 30 seconds, and never outlives its token.
  A person holds at most `connectionsPerPrincipal` unspent tickets; asking for one more drops their own oldest, never anyone else's.
- **Another client**, such as a service, sends `Authorization: Bearer <token>` on the upgrade and offers `roundtable.webchat.v1`.

The server echoes `roundtable.webchat.v1`.
The `Origin` an accepted upgrade carried is kept on the connection, trimmed and lower-cased, and each message's turn passes it to the core as `origin`, so a tool reads it as `turn.origin` (for example to write where an issue was filed from).
It is read from the transport only, never from a frame or the message text.
A client that sent none, which only a route with `origins: "any"` admits, or a header that is not a serialized `scheme://host[:port]`, leaves `turn.origin` undefined; a tool that needs it should fail closed then.
An upgrade from an origin not in `origins`, or without one, is refused with 403; without a valid ticket or token with 401; for a person the core policy does not admit with 403; past the person's connection limit with 429.

```js
const { ticket } = await (
	await fetch("/chat/tickets", { method: "POST", headers: { authorization: `Bearer ${token}` } })
).json();
const socket = new WebSocket("wss://chat.example.com/chat/socket", [
	"roundtable.webchat.v1",
	`ticket.${ticket}`,
]);
socket.onmessage = (event) => console.log(JSON.parse(event.data));
socket.onopen = () =>
	socket.send(JSON.stringify({ type: "send", id: "1", persona: "helpdesk", text: "Hello" }));
```

## Protocol, version 1

Each WebSocket message is one JSON object with a `type`.
`WEBCHAT_PROTOCOL` and `WEBCHAT_PROTOCOL_VERSION` name the version; an incompatible change gets a new subprotocol name.
The TypeScript types are `ClientFrame` and `ServerFrame`.

### Client frames

| Frame | Meaning |
|---|---|
| `{ type: "send", id, persona, text }` | Opens a new conversation of `persona` with this message. `id` is your reference, echoed by `accepted` or `error`. |
| `{ type: "send", id, conversation, text, attachments? }` | A message in one of your conversations. `attachments` lists files you [uploaded](#attachments) to this conversation, by the `file` each upload returned. |
| `{ type: "stop", conversation }` | Stops the conversation's running turn. |
| `{ type: "approval", prompt, approved }` | Approves or declines an approval prompt. |
| `{ type: "answer", prompt, choices, text? }` | Answers a question prompt: the chosen options' labels, and your own text where the question allows it. |
| `{ type: "answers", prompt, answers, note? }` | Answers a `questionnaire` prompt: `answers` has one entry per question in order, each `{ choices, text? }` as for `answer`, or `null` for a question left blank (at least one answer or a `note` is needed); `note` is a note on the whole set. See [Questionnaires](#questionnaires). |
| `{ type: "prompt_features", ask }` | Declares what this connection can show of a questionnaire: `ask` is `{ questions, previews, note }` (`questions` 1 to 4). Send it only after a `ready` that has `prompts`; a server before 0.20 would refuse it as `bad_frame`. A connection that never declares is never sent a `questionnaire` prompt. |
| `{ type: "auth", token }` | A fresh token for the same person, sent after `reauth`. |
| `{ type: "client_hello", version: 1, tools }` | Declares the functions this connection can run for the assistant's tools, such as reading the page the person has open: up to 64 names, each lowercase words joined by underscores. Send it after each `ready`. See [Client calls](#client-calls). |
| `{ type: "client_result", call, ok: true, value, parts? }` or `{ type: "client_result", call, ok: false, code, message? }` | The answer to a `client_call`: the JSON `value` and how many binary `parts` were uploaded first, or a failure `code` (`refused`, `failed`, `timeout`, or `stopped`) with a short `message`. |

### Server frames

| Frame | Meaning |
|---|---|
| `{ type: "ready", protocol, speaker, personas, attachments, clientCalls, prompts?, expiresAt }` | Sent first, and again after a fresh token: who you are (`{ id, name, tier, principalId }`), the personas you may open (`{ kind, label }`), what an upload may be (`attachments`: `{ maxBytes, perMessage, types }`), what a client call may take (`clientCalls`, below; absent from a server before 0.9.11, which never sends calls), what questionnaires it can send (`prompts`: `{ ask: { questions, previews, note } }`; absent from a server before 0.20, so send no `prompt_features` then), and when the token expires. Open prompts follow it; a `questionnaire` follows only to a connection that already declared (on a reauth `ready`), and a fresh connection gets it after its `prompt_features`. |
| `{ type: "accepted", id, conversation }` | Your message `id` was taken into `conversation`, a new one when you named none. |
| `{ type: "typing", conversation, on }` | The assistant is, or is no longer, working in the conversation. |
| `{ type: "stoppable", conversation, on }` | A stop applies, or no longer applies. |
| `{ type: "progress", conversation, event }` | What the running turn writes and which tools it runs: `{ type: "text", delta }`, `{ type: "tool_start", id, tool, preview? }`, or `{ type: "tool_end", id, tool, ok, refused? }`. Never the thinking, never a tool's full arguments. A `tool_end` that a hold refused (not a real failure) has `ok: false` and `refused`: `declined` (turned down on its approval card), `expired` (a card was shown and went unanswered; the call is held for the next message), `pending` (the card is still open), `withdrawn` (the plugin that held the call took it back) or `held` (no card could be shown: the person's tier is below the call's, or it could not be posted; the call is held for the next message). `refused` is absent for a success and for a real failure. |
| `{ type: "reply", conversation, text, thinking?, files? }` | The turn's answer in full markdown, with its files inline as `{ name, data }` (base64). |
| `{ type: "failed", conversation, stopped }` | The turn ended without an answer: it failed, the host refused it before it ran (for example when its conversation could not be recorded), or it was stopped. The cause stays in the host's log. |
| `{ type: "prompt", conversation, prompt }` | The turn asks you: `{ id, kind: "approval", title, message, approval? }`, `{ id, kind: "ask", title, question, options, multi, allowOther }`, or `{ id, kind: "questionnaire", title, questions }` (only to connections that declared `prompt_features`; see [Questionnaires](#questionnaires)). |
| `{ type: "prompt_closed", conversation, prompt, outcome, note? }` | The prompt closed: `approved`, `declined`, `answered`, `expired`, `cancelled` (the turn stopped), or `withdrawn` (the plugin that asked took the approval back; `note` may carry its reason in a few words). |
| `{ type: "notice", notice: { id, text, createdAt, readAt } }` | A durable private inbox entry; `readAt` is `null` until read. Fetch the REST inbox to recover entries missed while offline. |
| `{ type: "reauth", expiresAt }` | Your token expires soon: send `auth` with a fresh one. |
| `{ type: "client_call", conversation, send, call, name, args, timeoutMs, approval? }` | The assistant asks this connection, and no other, to run the function `name` it declared and to answer with `client_result` within `timeoutMs`. `send` is the `id` of the `send` frame whose turn made the call, as `accepted` echoed it (absent from a server before 0.56.0). `approval` (`{ prompt }`) is present only when the tool that made the call named the approval it acts on: `prompt` is the `id` of the `prompt` frame (an approval card) the person approved. See [Client calls](#client-calls). |
| `{ type: "client_cancel", call, reason }` | The call is no longer wanted (`turn_stopped`, `timeout`, or `turn_ended`): stop running it. Late answers to any of this connection's last 64 settled calls are ignored. |
| `{ type: "error", code, ref? }` | A frame was refused. `ref` is the `send` id, prompt id or call id it was about. |

An approval prompt's `message` is the card as markdown, as it always was, and its long input values are cut there (each marked with its length). `approval`, when present, is the same approval as data, so a client need not read it back out of the markdown:

```ts
approval?: {
  action: string; // what the call would do, in plain words
  tool: string; // the tool's name
  input: Record<string, unknown>; // the call's whole input, unless truncated is true (below)
  files?: { path: string; bytes?: number }[]; // files it sends by path; bytes is absent when unreadable
  truncated?: true; // present only when input was cut to keep the frame within 256 KiB
}
```

`action` is worded in the host's locale (it is the same text as the card's bold line, and it carries what a hold that looks things up fetched before the card was posted); `tool`, `input` and `files` are not. A client that knows `approval` shows it and may fall back to `message`; one that does not keeps showing `title` and `message`. A prompt sent again on reconnect carries the same `approval`.

The frame's size is bounded: when `approval` serialized as UTF-8 JSON would pass 256 KiB (`APPROVAL_MAX_BYTES` in `protocol.ts`), every string value of `input` longer than what fits is cut to its start plus `… [N chars]` (N counts code points; a cut never splits a surrogate pair) and `approval.truncated` is `true`. Then `input` is no longer whole: show `message`, or tell the person it is cut. If even the shortest cut cannot fit, `input` is `{}` and `files` are left out.

Error codes: `bad_frame` (it does not parse, its text is blank or too long, or an `answer` or `answers` the question does not allow), `unknown_conversation`, `forbidden` (someone else's conversation or prompt, or an approval above your tier), `unknown_persona` (none of that kind you may open), `unknown_prompt`, `too_many_conversations` (you hold `unusedConversationsPerPrincipal` conversations you have not written in, or opened `newConversationsPerHour` in the last hour), `unknown_attachment` (a `send` named a file that is not waiting for you in that conversation: never uploaded, uploaded to another conversation, already used by a message, or deleted after its time; the whole message is refused and nothing is run), `attachment_quota` (the files would take what your messages keep past `usedAttachmentBytesPerPrincipal`; the whole message is refused and the files stay waiting), `unknown_call` (a `client_result` named neither an open call nor one of the last 64 calls settled on this connection), and `busy` (you have `turnsPerPrincipal` turns running or queued, or the conversation already has a turn queued behind its running one; the message was not taken, so send it again once a turn ends).

Close codes: `4401` when the token expired without a fresh `auth`, or a fresh one was refused; `4403` when the person is no longer admitted, or a fresh token names someone else.
The host's own limits close with `1008` (too many frames), `1009` (a frame too big), and `1006` (a client that stopped reading).

## REST API

Every call sends `Authorization: Bearer <token>`; a missing or refused token gets 401 with `WWW-Authenticate: Bearer`, and a person the core policy does not admit 403.
A request from a browser origin not in `origins` gets 403; an allowed origin gets CORS headers and its preflight is answered.

| Call | Answer |
|---|---|
| `POST <path>/tickets` | 201 `{ ticket, expiresAt }`. |
| `GET <path>/conversations` | `{ conversations: [{ conversation, persona, title?, createdAt, lastActiveAt }] }`: your own, the most recently active first. |
| `POST <path>/conversations` with `{ persona, title? }` | 201 `{ conversation, persona }`: a new conversation to write in. 429 `too_many_conversations` past either conversation limit. |
| `POST <path>/conversations/<conversation>/files?name=<file name>` with the file's bytes as the body and its type as `Content-Type` | 201 `{ file, name, contentType, size }`: the file waits for your next message that names `file`. 400 `bad_request` (no name, or a name over 255 characters), 403 (not your conversation), 404 (unknown conversation), 413 `payload_too_large`, 415 `unsupported_media_type`, 429 `too_many_uploads`. See [Attachments](#attachments). |
| `PUT <path>/conversations/<conversation>/client-calls/<call>/parts/<n>` with the part's bytes as the body and an image type as `Content-Type` | 201 `{ part: n }`: part `n` (0-based) of the answer to an open [client call](#client-calls). 400 `bad_request` (`n` is not below `maxParts`), 403 (not your conversation), 404 `unknown_call` (not open, not yours, or not in that conversation), 409 `duplicate_part`, 413 `payload_too_large`, 415 `unsupported_media_type` (not `image/jpeg`, `image/png` or `image/webp`, or bytes that are not the type). |
| `GET <path>/conversations/<conversation>/messages?limit=50` | `{ messages: [{ role, text }] }`: its last messages, at most 500. Someone else's conversation is 403. |
| `GET <path>/notices?limit=50&before=<id>` | `{ notices: [{ id, text, createdAt, readAt }] }`: only your principal's entries on this surface, newest first, at most 100. Omit `before` for the first page; use its last id to fetch the next. |
| `POST <path>/notices/<id>/read` | `{ notice }` with `readAt` set. Idempotent; unknown ids or another principal's notice return 404. |

Inbox text is truncated with `…` to at most 4096 UTF-16 units, or `messageChars` if smaller.
The cap is reduced further for a small `maxBufferedBytes`, reserving 256 bytes for the notice frame and allowing six JSON bytes per text unit; configurations below 262 bytes are refused.
Each principal retains only its newest 100 notices per surface, pruning oldest entries atomically with each insert (including concurrent deliveries).
List, read acknowledgements, pagination cursors and retention are isolated by surface as well as principal.
Offline inbox discovery requires a private conversation on this surface or a linked identity whose provider equals this surface; a generic `oidc:` link alone does not establish membership in every webchat inbox.
A REST notice page therefore contains at most 100 bounded entries, less than 2.5 MiB at the default text cap.

## Attachments

A person sends a file in two steps, because the socket carries JSON text only: they upload it over REST to a conversation they own, then name it in a `send` frame.
Open the conversation first (`POST <path>/conversations`, or an earlier message), since a message that opens a conversation cannot reference files that have no conversation to wait in.
`ready.attachments` tells the client the limits (`maxBytes`, `perMessage`, `types`) before it shows an upload control.

```js
const open = await fetch("/chat/conversations", {
	method: "POST",
	headers: { authorization: `Bearer ${token}` },
	body: JSON.stringify({ persona: "helpdesk" }),
});
const { conversation } = await open.json();
const response = await fetch(`/chat/conversations/${conversation}/files?name=${encodeURIComponent(file.name)}`, {
	method: "POST",
	headers: { authorization: `Bearer ${token}`, "content-type": file.type },
	body: file,
});
const { file: id } = await response.json();
socket.send(JSON.stringify({ type: "send", id: "2", conversation, text: "Why did this fail?", attachments: [id] }));
```

What the server checks, in this order: the conversation is the caller's (403, 404); the file name is present and at most 255 characters, with control characters, line and paragraph separators and bidi controls replaced and quotes made apostrophes so a name cannot add lines to the model's prompt (400); the `Content-Type` is a plain `type/subtype` and one of `limits.attachmentTypes` (415); the person has not made `uploadsPerHour` uploads in the last hour (429); the file is within `attachmentBytes`, by `Content-Length` and again while the body streams, so a body that lies about its length is cut off (413); the person's uploads waiting for a message stay within `unsentUploadBytesPerPrincipal` (429), the bytes of uploads still arriving counted too, so a person who starts many at once cannot pass it (an upload declares its `Content-Length` to keep the room it needs small); and for PNG, JPEG, GIF, WebP and PDF the first bytes match the type (415), whatever the file name says.
JSON, plain text and other types have no such check, since any bytes may be labelled so.
The default types are `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/json`, `text/plain` and `application/pdf`; an entry ending in `/*` admits every type under it.
An rrweb recording is an ordinary `application/json` file.

A `send` that names files runs the turn with them: the core moves each file into the conversation's attachment directory, shows up to `limits.modelImagesPerMessage` images to the model (0–4, default 4), lists every file under `## Attachments` in the turn's prompt, and lets the model read text, JSON and PDF files, and images, with `read_attachment`.
Set `limits.modelImagesPerMessage: 0` when only a tool should process new uploads: their image parts never enter the conversation history, though the file listing does.
Changing the limit does not remove images from messages already in history.
A plugin's tool passes a file on with `turn.attachment(file)`, which returns the bytes (see the core's [plugin guide](https://github.com/wayne930242/pi-roundtable/blob/master/docs/plugins.md)).
A message may name at most `attachmentsPerMessage` files, a file belongs to one message, and a message that names a file that is not waiting for the person is refused whole with `unknown_attachment`.
A message that would take the files its person's messages keep, across all their conversations, past `usedAttachmentBytesPerPrincipal` is refused whole with `attachment_quota` and its files stay waiting.

An upload no message used is deleted after `unsentUploadTtlMs` (24 hours): the plugin sweeps every ten minutes, and once when the host starts.
Files a message used stay with their conversation, in the host's data directory, as long as the conversation does: when the conversation is deleted, the core removes them, the uploads waiting for it, and their share of the person's allowance.
This plugin has no way to delete a conversation itself; a host surface that deletes one does it through the core.

**Privacy: removing used files after a period.** A host that must not keep uploads sets the core's `attachments.retention` (`{ maxAgeMs, sweepEveryMs? }` in the host configuration; see the core's [plugin guide](https://github.com/wayne930242/pi-roundtable/blob/master/docs/plugins.md)), for example `{ maxAgeMs: 7 * 24 * 60 * 60_000 }` to keep no upload longer than seven days after the message that used it.
The host then deletes the files and their records, and takes their bytes off the person's `usedAttachmentBytesPerPrincipal` allowance, so a person who sends files for months is not refused with `attachment_quota` for good.
A model or tool that asks for a removed file is told it was removed after its retention period.
The transcript is a separate record: this removes the files, not the messages that named them or what the model said about them. Uploads that no message used are deleted after `unsentUploadTtlMs` as before, whatever the retention.
This needs a pi-roundtable release that has `attachments.retention`; on an earlier core the plugin keeps working and files simply live as long as their conversation.

Uploads are as private as the transcript: files sit in the host's data directory under the private conversation, where the owner and the operator can read them, as they can the transcript.
Only the person who uploaded a file can use it, and only in the conversation it was uploaded to; a shared conversation (one recorded for no one in particular) takes no uploads.

## Questionnaires

A turn may ask up to four related questions on one card. The protocol name and `ready.protocol` stay `roundtable.webchat.v1`; the change is additive:

1. A server from 0.20 adds `prompts: { ask: { questions: 4, previews: true, note: true } }` to `ready`. A client that sees it may send `prompt_features` with what it can show. A client that does not see it sends nothing new.
2. The server sends a `prompt` with `kind: "questionnaire"`, `title`, and `questions` (each `{ question, header?, options, multi, allowOther }`, an option being `{ label, description?, preview? }`), **only to connections that declared support covering it**. A client that never declared never receives one, while connected, after a reconnect, or beside a tab that did declare. On a reconnect the open questionnaire is sent after the declaration, not with the other open prompts.
3. What the assistant may ask is the least of the person's declaring tabs. When no tab declared, the assistant asks one question at a time through the `ask` prompt, as before.
4. The client answers with `answers`. `bad_frame` for a frame that does not parse or an answer the questions do not allow, `forbidden` from someone other than the conversation's person.
5. A questionnaire that no open connection can show settles `expired` (a `prompt_closed` to the connections it was sent to) after 60 seconds without a covering declaration: it settles unanswered, the model is told, and if it asks again it gets the one-at-a-time fallback.

A client must ignore a prompt `kind` it does not know.

## Client calls

A tool may need something only the person's own client can do, such as a browser extension reading the page they have open.
A client that can says so, and the assistant's tools then call it:

1. After `ready`, the client sends `client_hello` with the names of the functions it can run (`ready.clientCalls` says the server supports calls; a server before 0.9.11 omits it, so show no such feature then). A connection that declares none is never asked anything, and its turns carry no client: `turn.client` is undefined for a tool, which should fail closed.
2. A message sent on that connection starts a turn whose tools read `turn.client` (`ClientPort`: `names` and `call(name, args, { timeoutMs?, maxValueBytes? })`). A call becomes a `client_call` frame **on the connection that sent the message, and on no other connection of the person**; an old client that never sent `client_hello` is unaffected.
3. The client runs the function and answers with `client_result` on the same connection. A binary result, such as a screenshot, does not fit a frame: it `PUT`s each part to `<path>/conversations/<conversation>/client-calls/<call>/parts/<n>` first (see the [REST API](#rest-api)), then names the count in `parts`.
4. The tool gets `{ ok: true, value, parts }`, or `{ ok: false, error }`: `refused` or `failed` as the client reported, `timeout` (no answer in time; the client gets `client_cancel`), `cancelled` (the turn was stopped, or the client reported `stopped`; the client gets `client_cancel`), `disconnected` (the connection closed first), `too_large` (the `value` passed `maxValueBytes`), `busy` (a call is already open on this connection, or the connection was asked `perMinute` calls in the last minute), `no_client`, or `failed` for a bad argument or a part that did not arrive.

For a call the server sent, `result.callId` is the `call` id from the `client_call` frame, whether the call succeeded or failed.
Read it directly for the audit record; it is not included when a tool serializes the result as JSON. A call refused before dispatch has no `callId`.

Every call carries `send`: the `id` of the `send` frame whose turn made it, the same id `accepted` echoed. A turn of a person's earlier message can still be running when a later message is accepted (`turnsPerPrincipal` above 1), so a client binds a call to the message it is waiting on by `send`, not by the order of frames, and refuses a call whose `send` is not that message's id. A server before 0.56.0 sends no `send`; a client that has seen it on a connection can refuse a call without it there, since a server stamps every call or none.

A call may carry `approval: { prompt }`: a tool that acts on something the person approved on an approval card (`turn.approvedPrompt` in the core) passes that card's id, and the server writes it into the frame unchanged, after checking only that it is a text of 1 to 128 characters (otherwise the tool's call fails). The client, not the server, decides what it is worth: it compares `prompt` with the `prompt` frames it showed and the `approval` frames it sent, and refuses a function that needs an approval when the id is absent or is not one it sent as approved. A call whose tool names none has no `approval` field.

This is the opposite of an approval card: a card goes to every connection of the person and survives a reconnect, a call goes to one connection, ends when it closes, and is never sent again after a reconnect. Only the connection a call was sent to may answer it, and only as the same person; an answer from another connection, even the same person's, gets `error` `unknown_call`. A part is accepted for an open call of that person and conversation, whose id only the right connection received.
The `value`, the parts and the `message` come from the client, so the tool treats them as untrusted data; the server accepts only JSON of at most `maxValueBytes`, images of the three types whose bytes match, and a message cut to one plain line of 300 characters.
Stopping the conversation, or the turn ending, cancels the call in flight.

Client calls need pi-roundtable 0.9.11 or later: the source of this package uses types that release adds, so type-check both together and upgrade them together.

`ready.clientCalls` is `{ timeoutMs, maxTimeoutMs, maxArgsBytes, maxValueBytes, maxParts, maxPartBytes }`; `limits.clientCalls` sets them and `perMinute` (below).
Servers before 0.53.6 omit `maxArgsBytes` and use a fixed 16 KiB limit. The package exports that default as `DEFAULT_MAX_ARGS_BYTES`.

## Security model

- **Private conversations.** A conversation belongs to the person who opened it.
  The host's conversation registry records its principal before runtime use, including transcript reads, and the claim checks that record inside the conversation's queue before every turn; only that person may list it, read it, write in it, stop it, or answer its prompts.
  Conversation ids are random UUIDs, and the claim runs only messages this plugin accepted from a verified socket.
  The owner can still read every conversation through the owner console, pi-roundtable-web, and the operator through the database and the data directory.
- **Tokens.** Tokens are checked on every REST call, every upgrade, and every `auth` frame, and never read from a URL.
  By default only a person's access token passes: one without a scope or app roles, or an app-only one, is refused.
  A socket is closed when its token expires.
  Every valid client frame rechecks the stored verified facts against core identity: revoked admission or a changed principal closes with 4403, and approvals use the current tier, subject to the core's identity-cache delay.
- **Origins.** `origins` is required and checked on every upgrade and every browser request, so another site cannot open a socket or call the API with a browser's credentials.
- **Limits.** Each person holds at most `connectionsPerPrincipal` sockets, and the route at most `maxConnections`; frames are limited in size and rate.
  Each person has at most `turnsPerPrincipal` interactive turns running or queued at once, however many conversations or sockets they use, and a conversation at most its running interactive turn and one queued behind it; a browser message over either limit is refused with `busy` and never queued.
  Personal schedules and delegated reports use the core runtime's conversation queue separately from this interactive admission budget, so a busy browser cannot discard them; runtime stop and shutdown still apply.
  Each person opens at most `newConversationsPerHour` conversations an hour, over the socket or the REST API alike.
- **Uploads.** Only a conversation's own person may upload to it, a file waits for that person and conversation alone, and a message names it by an id nobody can guess.
  Type, size, rate and the waiting total are limited per person, and the bytes of an image or PDF are checked against the type.
  See [Attachments](#attachments).
- **Client calls.** A call goes only to the connection that started the turn and is answered only by that same connection and person, so another tab, another device, or another person cannot answer it or add a part. Each connection has one call open at a time and `perMinute` calls a minute; an answer is bounded in bytes and a part's bytes are checked against its image type. A connection that declared nothing is never asked.
- **Approvals.** A held call's card goes to the conversation's person only, and needs the tier the call needs.
  A card whose tier the person lacks is never shown: its prompt resolves `unavailable` (no frame is sent), without owner escalation.
- **Owner.** Nobody becomes the owner through a token's claims; grant owner in core configuration or the principal CLI.
  Owner-tier tools stay out of web turns unless an owner is chatting.

## Limits

| Limit | Default |
|---|---|
| `connectionsPerPrincipal` | 5 sockets per person |
| `unusedConversationsPerPrincipal` | 20 conversations opened but not written in |
| `newConversationsPerHour` | 60 conversations opened per person in any hour |
| `turnsPerPrincipal` | 2 turns running or queued per person, across conversations; a conversation holds its running turn and one queued |
| `messageChars` | 32 000 characters per message |
| `promptTimeoutMs` | 30 minutes before a prompt expires |
| `reauthLeadMs` | `reauth` 60 seconds before the token expires |
| `maxConnections` | 256 sockets on the route |
| `maxMessageBytes` | 64 KiB per client frame |
| `rate` | 120 frames a minute per socket |
| `clientCalls.timeoutMs` | 30 seconds a [client call](#client-calls) waits for its answer unless the tool names a time |
| `clientCalls.maxTimeoutMs` | 60 seconds, the longest any call waits |
| `clientCalls.maxArgsBytes` | 16 KiB (16,384 bytes) of UTF-8 JSON in a call's `args`; must be a positive integer strictly below `maxMessageBytes` or startup fails |
| `clientCalls.maxValueBytes` | 48 KiB of JSON in an answer's `value`, under `maxMessageBytes` |
| `clientCalls.maxParts` | 2 binary parts per answer (at most 16) |
| `clientCalls.maxPartBytes` | 2 MiB per part (at most 16 MiB) |
| `clientCalls.perMinute` | 60 calls a minute per connection; it must be under the `rate` frame rate, since each answer is a frame |
| `maxBufferedBytes` | 4 MiB waiting for a slow client |
| `ticketTtlMs` | 30 seconds |
| `attachmentBytes` | 10 MiB per uploaded file; never above the core's 25 MiB |
| `attachmentsPerMessage` | 8 files named by one message |
| `modelImagesPerMessage` | 4 uploaded images shown to the model per message; 0 keeps only the file listing in the prompt |
| `uploadsPerHour` | 60 uploads per person in any hour |
| `unsentUploadBytesPerPrincipal` | 64 MiB per person uploaded and not yet used by a message; uploads arriving together are counted per web chat plugin instance, so two web chats on one host each hold a person to it separately |
| `usedAttachmentBytesPerPrincipal` | 1 GiB per person kept by their messages across all conversations until a conversation is deleted or the host's `attachments.retention` removes the files; needs pi-roundtable 0.9.3 to be enforced |
| `attachmentTypes` | `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/json`, `text/plain`, `application/pdf` |
| `unsentUploadTtlMs` | 24 hours before an unused upload is deleted |

## What it does not do yet

- System error reports into a person's web conversation: the background claim accepts only `PERSONAL_TARGET` turns checked by core, whose author principal is the private conversation's principal.
  The claim declares `takesSystemReports: false`: configuring `ops.conversation` on this surface (for example, `web:ops`) fails at startup with core `ConfigError`, rather than silently skipping every report.
  Use a shared conversation on another surface, such as a Discord channel, or `ops.agent`.
- Agent teams: the web chat has no agent rooms.

## Testing

`pi-roundtable/testing`'s `describeSurfaceContract` runs the chat surface contract on this surface in this package's tests, and the end-to-end test runs a host with a self-made JWKS and a scripted model.
