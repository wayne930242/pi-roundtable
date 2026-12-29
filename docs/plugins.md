# Writing plugins for pi-roundtable

After running `npx pi-roundtable init`, you can write a plugin to add something the bot doesn't do yet.

Every code block below marked with `example:` is a real file under [`examples/`](../examples), and the test suite fails when a block here differs from its file.
Each example has a test next to it that runs it without Discord or PostgreSQL, except the one that needs a database, which says so.

## What a plugin is

A plugin is an object with a name and a `setup` function.
`setup` returns the parts the plugin adds to the bot: tools agents can call, text added to their prompt, agents to create, handlers for events, long-lived services, slash commands, HTTP routes, and so on.
The bot itself is assembled from plugins too.
The core ships built-in plugins for its memory and schedule stores, schedule prechecks, Discord connection, agent server, notifications, delegation, and schedules.
You can switch off three [addons](#addons-memory-skills-and-discord-administration): memory, skills, and Discord administration.
Your plugins are added after them and can read or replace the built-ins' [keyed services](#services-what-plugins-provide-to-each-other).

You write plugins in TypeScript, list them in `roundtable.config.ts`, and Bun loads them directly.
Importing a plugin installs it, with no build step or plugin registry.

```ts
// roundtable.config.ts
import type { RoundtableConfig } from "pi-roundtable";
import { notes } from "./plugins/notes.ts";

export default {
	// ...the settings `init` wrote...
	plugins: [notes],
} satisfies RoundtableConfig;
```

Everything a plugin author needs comes from five entries and one stylesheet, and nothing else can be imported from the package:

| Entry | What it exports |
|---|---|
| `pi-roundtable` | `definePlugin`, `defineTool`, `defineRoundtable`, `ToolRefusal`, `PluginError`, `NotLinkedError`, `Roundtable`, and the types (`Tier`, `Speaker`, `Contribution`, `PluginContext`, and so on) |
| `pi-roundtable/testing` | Fixtures for testing plugins, without Discord or a database unless the test explicitly opens one; `testHost` names a few discord.js types (`ComposedCommands`, `CommandGuard`, `InteractionModule`, `RootOption`) so a test can drive the composed slash commands |
| `pi-roundtable/kit` | Helpers for channel claims, tools, presentation, worker processes, and naming existing core parts |
| `pi-roundtable/discord` | The entry built on discord.js types: the `DISCORD` service (slash commands, the owner guard), owner-command and panel helpers, the agent panel, and the channel-operation tables |
| `pi-roundtable/characters` | The composed characters: the catalog of classes and parts, the checks on a look, `suggestCharacter`, and `composeSvg`, which runs in a browser as well as on the server; see [Characters](#characters-composed-pictures-for-agents) |
| `pi-roundtable/characters.css` | The stylesheet that moves them (a file, not a module) |

### Advanced building blocks

Start with the main entry and the context's built-in services.
The kit and Discord entries follow the main entry's versioning: before 1.0, breaking changes to exported names come in minor releases and appear in the changelog.
A test compares every exported signature with a recorded report.
Use `pi-roundtable/kit` for channel claims, tool and presentation helpers, and the types of the core's existing parts.
Use `pi-roundtable/discord` for everything that touches Discord: slash commands, owner-command modules and panels, the agent panel, and the channel-operation tables.
The main and kit entries name no discord.js type (a test checks their declarations), so a plugin that does not talk to Discord never depends on it.
These entries expose built-in services through keys and ports, without exporting their classes; you can read a service or provide your own implementation.
Their exported names are grouped by area in the source, with one entry for each; directory paths and files under `src/core` are internal.
The [changelog](../CHANGELOG.md) lists every exported name, including type-only contracts.
Import fixtures and fake threads from `pi-roundtable/testing` for tests.

#### Workers of your own

A plugin that gives a model its own small set of tools, such as a worker that drives a browser, asks the host for a worker session instead of building one from Pi's parts:

```ts
const sessions = context.services.get(WORKER_SESSIONS);
const report = await sessions.run({
	task: "What the worker is asked to do.",
	signal: turn.signal,
	prompt: "You are a ... worker. Report in the task's language.",
	extensions: [registersTheWorkersTools],
	toolNames: ["my_tool"],
});
```

`run` starts a fresh session that is never saved, on the host's model login (the same credentials and refreshes the agents use), with the `model` and `thinking` of the host's `delegation` settings unless the request names its own (`model` is `<provider>/<id>`; `sessions.delegation` shows the defaults).
The session has no built-in tool, no skills, no context files, no memory and none of the agents' tools: only the tools the `extensions` register with `pi.registerTool` and `toolNames` lists are active, and an extension that activates another tool is undone.
`prompt` is added to its system prompt, so the standing rules and any instructions the worker should follow, such as a tool's usage guide, go there.
`run` resolves to the worker's final answer, rejects with an `AgentRunError` when it ends without one, and rejects when `signal` aborts (`aborted` is the message of that rejection, default "the worker ran out of time"); the session is disposed either way.
The tools are the plugin's to bound: the worker has no tier, no hold and no conversation, so a tool checks what the worker asks for, limits its work, and cleans up in a `finally` around `run`.
A file a tool produces reaches the person only through the tool that called `run`: collect it and call `turn.attachFile` after `run` returns, as the [browser package source][browser-source] does with screenshots.
The `worker-sessions` plugin provides the service on every host.

#### One model call

A plugin that needs one answer and no tools, such as a check of a text, asks `COMPLETIONS`:

```ts
const { model } = context.services.get(AGENTS).team.modelOf("scout");
const answer = await context.services.get(COMPLETIONS).complete({
	system: "Answer with yes or no.",
	text: "Is this text in English? ...",
	model,
	signal: AbortSignal.timeout(30_000),
});
```

The model reads `system` and `text` and nothing else: the host adds no prompt, tool, history or memory, stores nothing, and shows the call in no room.
`thinking` defaults to `off`.
`complete` rejects with an `AgentRunError` when the model fails or answers nothing, with a `ConfigError` when the host has no such model, and with the signal's reason as soon as `signal` aborts.

With `images`, the model also reads one or two pictures, each a `CompletionImage`: `mimeType` is `image/png` or `image/jpeg`, and `data` holds the bytes of the file.
The answer is then a `CompletionWithImages`, `{ text, sawImages }`:

```ts
const answer = await context.services.get(COMPLETIONS).complete({
	system: "Say what is cut off in this screenshot.",
	text: "The page at 390 pixels.",
	model,
	images: [{ mimeType: "image/png", data: screenshot }],
	signal: AbortSignal.timeout(60_000),
});
if (typeof answer === "string" || !answer.sawImages)
	throw new Error("this model reads no pictures");
```

A model that takes no pictures gets the text alone, and `sawImages` is false.
`sawImages` is about the model that answered: a routing model may have chosen another one, and a provider may have let a fallback model answer.
When a routing model chooses one that takes no pictures, Pi writes `(image omitted: model does not support images)` where the pictures were.
More than two pictures, more than 2 MiB together, another type, or bytes that are not of the given type reject with a `RangeError`, and no model is called.
No error repeats the bytes of a picture, even when the provider quotes the request.
A `COMPLETIONS` provider of your own may know no pictures: it answers a request with `images` with a plain string, as any other, and its model read the text alone.

A model that a Pi package brings (`piPackages`) can be asked from the start of the host's services on, before any conversation has run: Pi's runtime loads the packages in its preflight.
A host whose `runtime` provider is another one does not have those models.
The answer is what the model wrote, so check it before you act on it.
The `completions` plugin provides the service on every host.

#### Helpers for a Pi session of your own

Use the kit's building blocks for a plugin that runs Pi itself, such as a coding worker:

- MCP: `mcpExtension` and `VirtualServer` expose MCP servers to a session, and `mcpAdapterExtension` and `readAttachmentExtension` do the same inside an out-of-process worker.
- Admitted media: `prepareImageBytes(data, contentType)` prepares raster bytes without reopening a guest-writable path; the result's type is the one the bytes show (PNG, JPEG, GIF or WebP), not the declared one, and other bytes throw `ImagePreparationError`; supported small images remain unchanged, and larger sides/encoded images are downsized to JPEG at a 2,000 px long side.
  Before any native decoder, it refuses more than 25 MiB of encoded bytes or 64 million decoded pixels, including aggregate GIF/WebP frame dimensions.
  `ImagePreparationError.reason` is `byte-limit`, `pixel-limit`, or `invalid-image`; hosts can localize refusals without parsing native decoder errors.
  Ordinary 48 MP images and thin 9000×1 images remain admitted.
  This helper is not a downloader or filesystem validator.
- Square pictures: `squarePng(bytes, { size?, maxBytes?, maxSide? })` crops a PNG, JPEG or GIF to its centered square and scales it down to at most `size` pixels per side (default 512; a smaller picture is not enlarged), as PNG: the helper the agent avatars are made with, for a plugin that needs a profile picture or an icon.
  The header is read first, and nothing is decoded for a picture that declares a width or height over `SQUARE_PNG_MAX_SIDE` (4096), which rejects with `ImagePreparationError` (`pixel-limit`, the message naming the side limit; `maxSide` sets another limit, and the 64 MP decoded-pixel budget always applies), or for bytes of no such type, a WebP (the canvas cannot decode it) or a picture that fails to decode (`invalid-image`).
  With `maxBytes` the side steps down by a quarter at a time until the PNG is no larger; a picture that does not fit even at 16 pixels throws a `RangeError`, as does a `size` or `maxBytes` that is not a whole number in range. `SquarePngOptions` types the options.
- Codex images: `drawCodexImage({ token, prompt, references?, model?, signal?, fetch? })` draws one image through ChatGPT's Codex backend with the owner's `openai-codex` login (`CODEX_IMAGES_PROVIDER`) and returns `{ data, revisedPrompt? }`: `data` is PNG bytes, and `revisedPrompt` is the prompt Codex says it drew, when it says. `model` defaults to `CODEX_IMAGE_MODEL` (`gpt-6-sol`), which only routes the request; the backend picks the image model. `fetch` is a `CodexFetch`, which `typeof fetch` satisfies, for tests.
  The call aborts with `signal`, before the response arrives and while its stream is read, and rejects with the signal's own reason, so a turn's `signal?.throwIfAborted()` still sees its own abort. It stops after five minutes with a `TimeoutError`, refuses a stream over 32 MiB (`Codex image response too large`; the completed event may repeat the image, so a PNG of about 12 MiB can be refused), and reads only the first image. An HTTP error carries its status and the first 300 characters of the body, never the token.
  A call that ran and returned no image, and a response that completed without one, both throw `ImageNotGeneratedError`, usually because Codex refused the prompt; asking again with the same prompt fails again.
  `createCodexImages({ fetch?, model?, onMissingLogin? })` is the `codex-images` plugin built on it. It fills the `images` provider, reads the login through `context.apiKey` for each drawing (the login refreshes), and passes the drawing's `options.signal` on, so the turn that asked for an image can abort it. Without a login, setup throws a `PluginError`; `onMissingLogin: "warn"` logs once and lets the host start, and a drawing then fails with the same `PluginError`. The kit exports no ready-made plugin object, because a plugin object shared between `check()` and `run()` should come from your own module; the `codex-images` template makes one.
  The types are `CodexFetch`, `CodexImage`, `CodexImageRequest` and `CodexImagesOptions`.
  This uses ChatGPT's Codex backend, signed in with the owner's ChatGPT subscription. OpenAI does not document it for this use, so it can stop working without notice, and OpenAI's terms for the subscription apply.
- Work: `promptSlot` (how a run asks the owner while it works), `workTimeout` (a time limit that does not count the time spent waiting on the owner), `runWorkerTask`, `archiveSessions`, and `approvalCard`, `approvalDetails` and `canonicalJson` for the cards of held actions.
  `InterimPoster(posts, { logger, channel, primaryChars?, editMs? })` posts a run's [interim text](#interim-text-what-a-turn-writes-before-its-final-answer) to an `InterimPosts`, such as a dispatch thread's `interim`: feed it `messageEnd(message)` and `toolStart(name)` from the session's events, bind `() => poster.flush()` as the slot's `beforeCard`, and `await poster.flush()` before the final report.
- Diagnostics: `scrubDiagnostic(text, max = 600)` masks credentials (URL userinfo, token shapes, secret-named assignments and JSON fields, `Authorization`/`Cookie`/`x-api-key` headers, JWTs, PEM blocks), turns control characters other than tab and newline into spaces, and cuts the result at `max` characters.
  It scans only the first `max * 4` characters (at least 4,096), in linear time, so pass it git, gh or provider error text before showing that text to a user.
- Shell: `SHELL_TOOLS`, and `shellHoldRule` and `shellHoldRuleFor(policy)`, the hold rule that keeps risky host-shell commands behind the owner's approval; see [the shell rule](#the-shell-rule).
- Tools: `textToolsExtension`, `requiredString`, `stringList` (with `toolText` and `toolError`) for tools that return text.
- Mirroring a built-in tool in a worker that cannot reach the host: `SCHEDULE_TOOLS`, `scheduleToolSpecs({ locale, timeZone })`, `isScheduleTool`, `callScheduleTool`, `DELEGATE_TOOL` and `DELEGATE_TOOL_SPEC`.
  The specs take the locale and time zone for their descriptions, so the worker needs no process-wide setting.
- Compaction: `CompactionTiers` gives a session the core's compaction tiers (`settings()` for Pi's `SettingsManager`, `wrapCompactor(factory, onBypass, prepare?)` to hold a compaction extension back past the ceiling and change what it is given first, `latest()`: the latest compaction's `contextTokens`, the context it left as a request sends it, system prompt and tools included, `measured` once a request after it reported its usage), with `SOFT_COMPACT_TOKENS` (300,000), `HARD_COMPACT_TOKENS` (500,000), `COMPACT_HEADROOM_TOKENS` (50,000), `compactionEngine(details, engine)` and the types `CompactionEngine`, `CompactionHistory` and `LatestCompaction`. `summaryProjection(messages, history?)` is what a shared conversation's compaction may summarize, without anyone's private memory, prompt states, or reasoning, and `privateCompaction(preparation, additionalMessages?)` sets a `session_before_compact` preparation to it. Optional surrounding history pairs calls/results split across summary, prefix and kept context. Independent shared sessions use `memoryProjection(messages, view)` on requests and `hidesPrivateExchange(messages, view)` for raw replay guards (`MemoryView`: `shared` and `reader`; legacy attribution is internal to the bridge guard, not a projection option). `recordMemoryTurn(manager, reader, privateMemory)` appends `MEMORY_TURN_ENTRY` (`roundtable-memory-turn`) before prompting and returns a marker for memory first used later in that turn; `carriesMemory(message)` recognizes built-in memory calls/results and custom `privateTo` results, including immediate failures and unanswered calls. `bridgeHistoryHidesMemory(rawBranch, reader)` checks those records and raw exchanges across compaction; SYSTEM is a reader of its own there, and the core's SYSTEM-as-primary-owner attribution and its pre-scope legacy attribution stay inside the core.
- Jev compaction: `jevCompact(input, options)` compacts through Jev (pi-jev-compaction 1.0.0) and returns `{ compaction }` or `{ skipped, detail? }` (a `JevSkipReason`: pi-jev-compaction's fallbacks `no_key`, `aborted`, `nothing_to_compact`, `no_candidates`, `cannot_fit`, `jev_error`, `reduction_too_small`, or `previous_summary_too_large`), for Pi's own summary to run instead.
  Its summary carries the previous summary once, as the transcript's `[previous compaction]` message, with `estimatedTokensAfter` measured on the final text; a previous summary over `previousSummaryLimitTokens` (default `JEV_PREVIOUS_SUMMARY_LIMIT_TOKENS`, 60,000) skips without calling Jev, so Pi's summary condenses the chain.
  Jev judges with `goal` (default `JEV_GOAL`: keep the tool results that set rules still in force, drop stale lookups, listings and finished edits), and the summary ends with a `## Rules loaded before this compaction` section naming each rule load among the summarized messages (tool name and JSON arguments cut at 200 characters) for the agent to load again; `ruleLoad(tool, args)` picks them (default `isRuleLoad`: tools ending in `invoke-skill` or `get-system-prompt`, and tools ending in `read` whose `path` is a `SKILL.md`, an `AGENTS.md` or under `.agents/skills/`).
  `config` passes pi-jev-compaction's settings (`apiKey`, `model`, thresholds) over its config file and environment; `asker` replaces Jev's service, for tests.
  The API key is optional: without one, `jevCompact` skips with `no_key` without calling Jev, and compaction is Pi's own summary.
  Two adapters log each skip as `Jev leaves the compaction to Pi's summary` with `reason`, `detail` and `tokensBefore` through the `logger` they take: `jevCompactionExtension({ logger, ...options })`, the `compaction` session tool's extension, placed as `session.compaction.wrap(jevCompactionExtension({ logger }))` under the engine `JEV_COMPACTION_ENGINE` (`pi-jev-compaction`), and `jevCompactor({ logger, ...options })`, a `JevCompactor` for pi-roundtable-sandbox's `compaction` option that returns the compaction or `undefined` and logs with the `channel`.
  A `no_key` skip is logged once per adapter, as `Jev is not configured, so compaction uses Pi's summary`, and then not again; every other skip is logged each time.
  The types are `JevCompactInput`, `JevCompactOptions`, `JevCompactOutcome`, `JevCompactor`, `JevCompactRequest`, `JevExtensionOptions` and `JevSkipReason`.
- Jev judge: `jevJudge({ apiKey, model?, baseUrl?, timeoutMs?, fetch? })` is a `Judge` (the `judge` provider) that asks Jev, built on pi-jev-compaction's client. Each question is one request: a yes-or-no question goes out as Jev's own question type and its probability is read from Jev's answer, a choice question's answer must be one of the options you listed, and a score question's probabilities are read by criterion index, so a missing index is an error. Probabilities must be numbers from 0 to 1.
  Every failure throws a `JudgeError`: a failed request, an answer that is missing or malformed, a choice that is not an option, and a question that outlasts `timeoutMs` (default 20,000, a limit of its own for each question that also covers reading the answer), as `Jev did not answer within <n> ms`.
  The `apiKey` is required, and an empty or blank one throws a `JudgeError` when `jevJudge` is called, because pi-jev-compaction's client would otherwise fall back to the key in the environment. `baseUrl` and `model` default to pi-jev-compaction's; `fetch` replaces the request function, for tests. The option type is `JevJudgeOptions`.
- Effort: `effortJudge` picks a turn's thinking level from a message with your own brief (`EffortBrief`, `JUDGE_WORK`). A host that wants other turns decided differently sets `effortPolicy` (an `EffortPolicy`) in its configuration: it gets the turn's `channel`, `kind`, `agent` and `origin` and answers `{ fixed: level }` (no judge call), `{ requiredMass: [0, medium, high, xhigh] }` (the highest level whose share of the judge's answer at or above it meets its entry; the previous level does not carry over and a failed judge gives low), or `undefined` for the default. The `kind` of an agent-server agent's turn is `"agent"`; a policy that throws, or a `requiredMass` that is not four finite numbers in [0, 1], fails the turn.
- Presentation and small helpers: `thinkingLine`, `zonedStamp(date, timeZone)`, `channelQueue()` (a queue of your own, so work does not wait behind a running turn), `checkRepoName` and `SKILL_LIST_TOOL` with `skillListExtension` for repositories and skills, `searchTerms` for memory search, and `within` for a path-inside-a-directory test.

The [coding package source][coding-source] shows these helpers in an out-of-process Pi worker.
The [MCP package source][mcp-source] is a full example of connectors and remote MCP endpoints.

`roundtable add plugin <name>` creates `plugins/<name>.ts` and its test from a small template and lists it in `roundtable.config.ts`.
The name is lowercase words joined by dashes, such as `my-notes`.
Three names are reserved for the [official plugins](#official-plugins): `codex-images`, `dice`, and `release-notice` copy a ready-made plugin into the project.

`roundtable add package <spec>` adds a Pi package from npm: it runs `bun add <spec>`, loads the package's extensions to find the tools they register, and writes `plugins/<name>.ts` and its test, named after the package without its scope, as [`piPackages`](#pipackages-pi-extensions-every-session-loads) describes.

## The plugin object

```ts
definePlugin({
	name: "my-notes",          // lowercase words joined by dashes; unique across all plugins
	migrations: [],            // optional: tables the plugin needs
	providers: {},             // optional: replaces a part the core runs on
	provides: [],              // optional: keys of the services setup provides to other plugins
	replaces: [],              // optional: keys of built-in services this plugin takes over
	identities: [],            // optional: identities the plugin's own credentials stand for
	hostAccess: true,          // optional: its tools reach the host's machine (shell, files)
	preflight() {},            // optional: a check that runs before anything starts
	setup(context) {           // required: returns the parts the plugin adds
		return { /* parts */ };
	},
});
```

`definePlugin` checks the name and the presence of `setup`, then returns the typed object you gave it.
Errors point to the plugin definition.

`hostAccess: true` marks a plugin whose tools reach the host's machine, such as one whose workers run shells or edit files (`pi-roundtable-coding` declares it).
A host that gives its agents [no shell](#chat-only-agents-no-shell-file-or-workspace-tools) refuses to start with such a plugin registered.

A plugin whose `setup` returns `{}` and has no migrations, providers, or hooks stops startup (see [Errors](#errors-and-their-fixes)).

`identities` is for a plugin that serves a credential of its own, such as the bearer token of an endpoint, and runs turns for whoever holds it.
Each entry is a `PluginIdentity`, `{ identity, principal? }`: the identity written `token:<subject>`, such as `token:remote-mcp`, and the id of the principal it stands for, by default the primary owner (the first of `access.owners`).
Only the `token` provider is accepted. A surface's identity, such as `discord:<user id>` or `oidc:…`, is a person's own account: declaring it would make whoever holds it the principal the plugin binds it to, owner included, and unlink it when the plugin stops declaring it. Link those in `access.owners` or with `roundtable principal link`.
At every start the `identity` plugin links each one to its principal as the plugin's (`roundtable principal list` shows `plugin <name>`), moves one whose principal changed since the last start, and unlinks one no plugin declares any more.
The start stops with a `ConfigError` for an identity that does not parse or is not a `token:` identity, one two plugins declare, the system principal, a principal that does not exist, and an identity linked to someone else by the configuration, the CLI, or a first contact; the message names what to change.
A declared identity is never admitted or claimed as someone new, and linking it leaves the principal's 0.8 claim alone: a plugin's credential is not the person's own identity.
Nor does its link tell who a configured owner is: an owner in `access.owners` that also lists a declared identity is known by its `principal` or its other identities, and the start stops when that is not the principal the plugin binds the identity to on that start (its `principal`, or else the primary owner), or when nothing else tells who the owner is. Whom the identity was bound to at an earlier start does not matter: once the plugin is bound to that owner in its options, the next start moves the identity to them.
Read whom it stands for with `IDENTITY.principalOf(identity)`, and start the turn with `IDENTITY.speakerFor(principalId)`.
A plugin that replaces `IDENTITY` replaces this too: the declarations are the built-in `identity` plugin's to link.

### The context

`setup` receives a `PluginContext`:

| Field | What it is |
|---|---|
| `logger` | The host's logger with `plugin: <your name>` on every line; each line is JSON on stdout. Its type is `Logger` (`debug`, `info`, `warn`, `error`, `fatal`, `child(fields)`), which a pino logger satisfies |
| `env` | The host's own environment for the run: `locale`, `timeZone` (an IANA zone), `now()`, `scratchDir` when the host has one, `characterSkins`, the six skin tones the host draws its agents with ([host skins](#host-skins-the-charactersskins-option)), `agentTools`, `"full"` or `"chat-only"` ([chat-only agents](#chat-only-agents-no-shell-file-or-workspace-tools)), and `shellEnv` when the host sets one ([the agents' shell environment](#the-agents-shell-environment)); read the zone from here rather than from the process, give `scratchDir` to a shell the plugin runs itself, and pass `characterSkins` to `composeSvg` when the plugin draws a character |
| `database()` | The host's one PostgreSQL connection (a Bun `SQL`), already migrated |
| `toolTiers` | What each tool needs; ask it when a tool is used, not during setup |
| `events` | Where the core reports turns and team changes to every plugin's handlers |
| `providers` | Each provider slot, from the plugin that fills it or the core's default; `providers.filled` is the set of slots a plugin fills |
| `apiKey(provider)` | The credential the host's model login holds for a provider such as `openai-codex`, the same login the agents use. It resolves to `undefined` when the host has none for that provider and never throws for that. The value is a secret: keep it out of logs and error messages. Read it when you use it rather than keeping it, since a login may refresh its token |
| `listener(id)` | The address the host's listener `id` serves on, as configured: `{ socketPath, mode? }` for a unix socket or `{ port, hostname? }` for TCP (a frozen copy, without the id), or `undefined` for an id the host has no listener for. A plugin that serves without authentication reads it to refuse an address that reaches beyond the machine, as the web console's `auth: { mode: "none" }` does |
| `queue` | The one channel queue that every conversation and channel operation shares |
| `services` | The services plugins provide to each other, read by key: `services.get(SCHEDULES)`; see [services](#services-what-plugins-provide-to-each-other) |
| `attachments` | Files a plugin takes from a person outside a turn, such as an upload, kept for a conversation until a turn uses them: [`attachments`](#contextattachments-files-from-outside-a-turn) |
| `surfaces` | Every contributed [chat surface](#surfaces-a-chat-network-of-your-own), chosen by the prefix of a channel key: `of`, `sendReply`, `startTyping`, `showStop`, `react`, `unreact`, `prompts` |
| `places` | The agent team's [place providers](#places-where-the-agents-are-spoken-to-on-a-surface), chosen by surface or by a channel key: `of`, `stored()`, `all()` |
| `turns` | Runs one turn of a conversation your claim owns, over the runtime and the surfaces: [`turns.run`](#personas-and-contextturns-conversations-of-a-kind-of-your-own) |
| `observe(filter, observer)` | Hears inbound messages without owning or admitting them: [`observe`](#observe-hearing-messages-without-owning-them). Returns a function that stops it; may be called during `setup` |
| `directChannels` | Every plugin's [direct channels](#directchannels-reaching-a-person-on-their-own): `providers()`, `reach(origin, principalId)`, `known(origin, principalId)`, and `notify(origin, principalId, text)`, each through the [delivery router](#where-things-are-delivered) |
| `sessions()`, `conversations`, `surfaces`, `places`, `directChannels`, `turns`, `dashboard()`, `chatCommands()` | Linked once every plugin has been set up; calling them during `setup` throws `NotLinkedError` |

`sessions()`, `conversations`, `surfaces`, `places`, `directChannels`, `turns`, `dashboard()`, and `chatCommands()` are available from a service's `start`, an event handler, a session tool, or a claim's turn.

Use `QueuePort` from the main entry for `context.queue`; the kit's `ChannelQueue` is also type-only.

`context.core` of 0.1.0 is gone: reading it throws a `PluginError` that names `context.services`.

### Logging and error reports

`context.logger` is a child of the host's logger and adds `plugin: <your plugin's name>` to each line in the journal.
`Logger` has five levels and `child(fields)`; you can pass an existing pino logger as `DefineOverrides.logger`.

With `defineRoundtable`, the host's logger sends every `error` and `fatal` line to the ops agent named by `config.routing.places.ops` as `{ agent }` (or the deprecated `config.ops.agent`), which reports it in its primary place, or, with a conversation key there (or `config.ops.conversation`), to that conversation as a visible message and a report turn its claim answers.
The report turn is the host's own background turn of the `owner` target: it runs as the system principal (`SYSTEM_PRINCIPAL`) at the owner tier, as in 0.8, and so does the report turn of an outside Discord webhook's post in an agent's channel, whose text is untrusted input; neither can set up a schedule or delegate a task. The host does not start, with a `ConfigError` naming `config ops.conversation` (or `config routing.places.ops`) and the reason, when no chat surface serves the key, no plugin's claim owns it, no plugin contributes the `owner` background target, the claim that owns it takes no background turns (has no `background`), or that claim says `takesSystemReports: false`, since its conversations are each private to their person and refuse the system principal's turns; a report is then never only logged. A claim like that is answered at startup, not by a warning at each report.
A webhook's post in an agent's channel starts that report turn with the post's text, and an embed counts as text: the post's embeds (author, title, description, each field as `name: value`, footer, link) follow its own content, plain and at most 4,000 characters, so a CI bot that posts only an embed, such as "Build 42 failed" with the branch and the run's link as fields, reaches the agent as `Webhook "CI" posted in your channel:` followed by those lines. A post with neither text nor embed text starts no turn. A replied-to message's embeds and the embeds in `discord.channelContext` are read the same way.

The core contributes `PERSONAL_TARGET` (`"owner"`) with or without Discord; `ops.conversation` still needs a surface and a claim that accepts system report turns.
Webchat accepts personal background turns but declares `takesSystemReports: false`, so `web:<id>` fails at startup; name a shared conversation of another surface, or an agent with Discord.
It then calls `DefineOverrides.errorSink(entry)` if you supply one; this function must not throw.
A logger you supply reaches the ops agent and `errorSink` only if it forwards its error lines there.
The report names the plugin next to `app` and `module`; the same error is reported at most once an hour, regardless of which plugin wrote it.

`OpsAlerts` in `pi-roundtable/kit` is for a plugin's own alerts, such as a failed push, that the people who run the host should read; it is not the error report above, and a host that wants both uses both.
`new OpsAlerts({ sink?, logger, kinds?, windowMs?, kindCap?, now? })` takes `sink(text, alert) => Promise<boolean>`, which posts the text where those people read it: resolve `true` when it was posted, `false` when you chose not to (log why yourself, for example a channel outside the one guild alerts may go to), or throw. The kit names no discord.js type, so the sink is the only place a transport appears.
The second argument, `alert`, is `{ kind, key, code?, info?, severity? }`, so a sink can choose a picture or a route per kind; a sink that takes only the text still works, and `code`, `info` and `severity` are present only when `raise` was given them. `severity` (`"info"`, `"warning"` or `"critical"`) is yours to set and nothing in `OpsAlerts` reads it.
`raise(key, text, { code?, info?, severity? })` resolves whether the alert was posted. The kind is the key's word before the first colon (`push:group-7` is `push`).
A key is posted at most once per window (one hour by default) and a kind at most `kindCap` times per window (8 by default), whatever the keys, so a fault that touches everything cannot flood the sink. An alert is posted when it is raised, not queued, and what is held back is only counted: `faults()` lists the last fault of each kind, newest first, with its `name` (from `kinds`, else the kind itself), `code`, `raised` and `suppressed`, in memory only, for a status command. `info: true` marks news, not a fault: it posts at most once per key, does not count against the kind's cap and is not listed in `faults()`.
`resolve(key)` says a fault is over: it gives the key back (a new fault under it posts again at once), calls the optional `sink.resolved({ kind, key })` so the sink can mark the alert it posted as recovered, such as by editing its message, and sets `clearedAt` on the kind in `faults()` once none of the kind's alerts is open; a later raise of the kind removes it again. It resolves `true` when it ended an open alert. Resolving a key that was never posted, an info alert, a key already resolved, or one whose post has not finished does nothing and resolves `false`, so it is safe to call from every "the read worked" path. Posted alerts are remembered for `resolve` up to 1,000 keys, the oldest first forgotten, and past the window too: a fault that lasts for hours still resolves. A `resolved` that throws is logged by the error's name and never reaches the caller.

```ts
const sink: OpsSink = Object.assign(
	async (text: string, alert: OpsAlert) => post(text, alert.kind),
	{ resolved: async ({ key }: OpsResolution) => markRecovered(key) },
);
```

A sink that throws or answers `false` gives the key and the kind's slot back, so the next raise tries again, and a throw is logged by the error's name only. `raise` never throws. With no `sink`, alerts are only recorded, the key stays held and the log has one line per window (`an ops alert was raised and there is no sink to post it to`); `posts` tells which. `ErrorReporter` and `OpsAlerts` each keep their own limits, so alerts never count against the error reports' five an hour.

### Services: what plugins provide to each other

A service is something one plugin builds and others read, such as the schedule store or the agent team.
Each has a key made with `serviceKey<T>(id)`, where `T` is the service's interface, or port.
Any object with those methods can provide the service or stand in for it in a test.
List the keys in `provides` and provide each from `setup` with `services.provide(KEY, value)`.
The host reads these lists before setup to find which plugin declares each service.

| Method | What it does |
|---|---|
| `services.get(KEY)` | The service, or a `PluginError` that names the key and the plugin to register first when it is not provided yet |
| `services.find(KEY)` | The service, or `undefined` when no registered plugin declares it, such as an addon that is off; it throws like `get` when a plugin declares it but has not set up yet, because that is order, not absence |
| `services.lazy(KEY)` | A function that returns the service once every plugin is set up, for a service whose plugin is registered after this one; call it from a service's `start`, a handler, or another callback that runs after startup, since calling it during setup throws a `NotLinkedError`. The host refuses to boot, naming your plugin, when no registered plugin provides the key |
| `services.provide(KEY, value)` | Only from setup, only for a key the plugin declares in `provides`, once per key |

The host refuses a plugin that declares a key without providing it when `setup` returns.
It refuses duplicate declarations before any setup.

If your plugin reads a service with `get` during setup, list the key in `requires` (`noteCounter` below).
A wrong order is refused before any migration or setup, with both plugins named.
A key in `requires` must come from a plugin registered before yours.
A service you read with `find`, such as an addon that may be off, stays out of `requires`.
If the other plugin reads your service and has to come after yours, use `services.lazy` to read its service when setup is complete (`earlyNoteReader` below).

The built-in plugins provide these, from the main entry:

| Key | Port | Provided by | What it is |
|---|---|---|---|
| `IDENTITY` | `IdentityService` | `identity` | Who the host serves, read-only: `resolve(facts, { conversation }?)` gives the `Speaker` with its `principalId` behind a surface's `ActorFacts`, or undefined; `principal(id)`, `list()`, `identities(principalId)`, `roles(principalId)`, `tierOf(principalId)` (the lasting roles' tier), `speakerFor(principalId, tier?)` for a turn on someone's behalf, `owners()`, and `principalOf(identity)`, the principal an identity written `<provider>:<subject>` is linked to, such as one a plugin declares in `identities`. Principals are written only by the configuration and `roundtable principal`. `SYSTEM_PRINCIPAL` is the host's own, which no plugin speaks as |
| `IDENTITY_LINKS` | `IdentityLinks` | `identity`, only with `access.selfLink` | Lets a plugin link a person's own account to their principal, which `IDENTITY` cannot: `link(principalId, identity)` and `unlink(identity)`, identities written `<provider>:<subject>`. See [Self-linking](#self-linking). Absent unless the configuration lists the providers; read it with `find` |
| `PROFILES` | `PersonProfiles` | `identity` | How the core names a person: `register(source)` a `ProfileSource` for a provider, `observed(principalId, provider, name)` a name a signed-in session reported, `sourceOf`, `choose`, `of(principalId)` (name, source, whether a picture exists) and `picture(principalId)` (the picture through the source's allowed hosts). Always on. See [Naming people: `PROFILES`](#naming-people-profiles) |
| `CONVERSATIONS` | `ConversationRegistry` | `conversations` | The conversations run through `context.turns`: `register`, `get(key)`, `list({ principal }?)`, `setTitle(key, title)`, and `adopt(key, principalId)` only for migrating a conversation recorded before 0.9; each a `ConversationRecord` of `key`, `surface`, `kind`, `visibility` (`"private"` or `"shared"`), `principalId?`, `title?`, `createdAt`, `lastActiveAt` |
| `MODES` | `ConversationModes` | `modes` | Each conversation's modes, stored per key and kept across restarts: `peek(channel)` gives its `ConversationMode` (`yolo` and `longRunning`, both off by default; `changedBy?`, `changedAt?`) from memory, `set(channel, { yolo?, longRunning? }, speaker)` changes them and throws `PluginError` unless the speaker is an owner other than `SYSTEM_PRINCIPAL`, `onChange(listener)` hears each change, and `autoApproved(entry)` with `onAutoApproved(listener)` report a held call that yolo mode approved. See [Conversation modes](#conversation-modes-modes) |
| `RUNTIME` | `AgentRuntime` | `runtime` | The runtime every conversation turn runs on, the agent server's and `context.turns`': the `runtime` slot's when a plugin fills it, Pi's otherwise |
| `AGENTS` | `AgentServer` | `agent-server` | The `team` (`AgentTeam`), the read-only `directory` (`AgentDirectory`), the `runtime` every agent turn runs on (the same one `RUNTIME` provides), `approvals` (whether the owner's reply approves held actions), `avatars` (`AvatarStudio`), `workspace` (`AgentWorkspace`: the agents' `workDir` and, when set, `scratchDir`), and `routes` (`RoutingTable`: where work no person started lands; see [Routing](#routing-where-work-no-person-started-lands)) |
| `PROMPTS` | `PromptDocuments` | `prompts` | The prompt texts the owner edits in the app, each with a file version, an override and a history: `register`, `text`, `list`, `get`, `set`, `revert`, `history`. Always on; read it with `get`. See [`PROMPTS`: prompt texts the owner edits](#prompts-prompt-texts-the-owner-edits) |
| `SKILLS` | `SkillRegistry` | `skills` (an addon) | What agents carry: `carried`, `carriedNames`, `describeCarried`, `catalog`, `list`, `linkedFrom`, `checkRegistered`, `link`, `attach`, and the owner's whole-SKILL.md edits `document`, `saveDocument`, `createDocument`, `documentHistory`, and the groups `groups`, `setGroup`, `deleteGroup` |
| `SCHEDULES` | `ScheduleStore` | `schedule-store` | The stored schedules: `create`, `createWithin`, `get`, `forChannel`, `all`, `update`, `remove`, `due`, `claim`, `recordStatus` |
| `SCHEDULE_RUNS` | `ScheduleRuns` | `schedule-runs` | [Runs a schedule once, now](#run-a-schedule-once-now): `request(schedule, { requestId, by })` and `find(requestId)` |
| `PRECHECKS` | `PrecheckRegistry` | `prechecks` | The host's named [prechecks](#prechecks-wake-a-schedule-only-when-it-has-work): `register`, `get`, `list`; and the runner of agents' precheck scripts: `useScriptRunner`, `scriptRunner` |
| `MEMORY` | `MemoryStore` | `memory` (an addon) | `forSpeaker(principalId)` gives that principal's `SpeakerMemory`: `list`, `forPrompt`, `add`, `search`, `update`, `removeById`, `remove`; `MEMORY_KINDS` is `core`, `note`, `event` |
| `AGENT_INBOX` | `AgentInbox` | `agent-inbox` | [Hand a request or report to an agent](#hand-a-request-or-report-to-an-agent) |
| `TASK_LEDGER` | `TaskLedger` | `task-ledger` (opt in) | [Keep tasks and their session links](#keep-tasks-and-their-session-links) |
| `BACKGROUND_TURNS` | `BackgroundTurns` | `modules` | `runScheduled`, `runDelegated`, and `runErrorReport` for the process's own logged errors |
| `CHANNEL_CONTEXT` | `pi-roundtable` | value |
| `ChannelContexts` | `pi-roundtable` | type |
| `ChannelContextSource` | `pi-roundtable` | type |
| `ChannelAttachmentBytes` | `pi-roundtable` | type |
| `ChannelAttachmentErrorCode` | `pi-roundtable` | type |
| `ChannelAttachmentReader` | `pi-roundtable` | type |
| `ChannelAttachmentRequest` | `pi-roundtable` | type |
| `ChannelContextSourceAttachment` | `pi-roundtable` | type |
| `ChannelContextVerdict` | `pi-roundtable` | type |
| `DELEGATION` | `Delegator` | `modules` | `start(request)` a background task, `runningChannels()`, `idle()` |
| `THREADS` | `DispatchThreads` | `threads` | The threads of background dispatches (coding tasks, delegated tasks), on any surface that hosts them: `open(origin, title, intro?)` opens the thread under the channel `origin` through the `threads` of the surface that serves its prefix and resolves to a `DispatchThread`, or `undefined` when that surface hosts none or the channel cannot. See [Dispatch threads on any surface](#dispatch-threads-on-any-surface) |
| `CHANNEL_CONTEXT` | `ChannelContexts` | `channel-context` | `read(message, options?)` gives the context of one addressed message, from the surface whose key prefix its channel carries: the messages posted there since the assistant last posted, or `undefined` for a surface without `channelContext`, a channel that is not shared, and when nothing new was said. See [Channel context](#channel-context-what-was-said-around-an-addressed-message) |
| `ROOM_LAYOUT` | `RoomLayoutService` | `web-console` (pi-roundtable-web, with its rooms pane) | The groups of the app's room list by agent and group names: `view()` (the groups in order with their active rooms, and the pinned rooms), `place(name, group)` (into a group, last, made when missing; `null` for none), `arrange(entries)` (the listed groups and rooms first in order, the rest where they were). A change runs under the layout's lock, a wrong name refuses it whole, and every open page updates. The agent tools' `group` and `room_arrange` read it; absent on a host without the app, read it with `find` |
| `WORKER_SESSIONS` | `WorkerSessions` | `worker-sessions` | Fresh Pi sessions for a plugin's own workers, on the host's model login: `delegation` is the host's delegation `model` and `thinking`, and `run({ task, signal, prompt, extensions, toolNames, model?, thinking?, aborted? })` runs the task in a session that has only the tools `extensions` register and `toolNames` names (no built-in tool, skill, context file, memory or agent tool) and returns the worker's final answer; see [Workers of your own](#workers-of-your-own) |
| `COMPLETIONS` | `Completions` | `completions` | One model call outside every conversation: `complete({ system, text, model, thinking?, signal })` sends the two texts as they are, with no tool, history or memory, and resolves to the model's text; with `images`, up to two pictures go along; see [One model call](#one-model-call) |

The data types the ports use (`Schedule`, `NewSchedule`, `Agent`, `AgentGroup`, `TeamStatus`, `Memory`, `SkillSet`, `DelegationJob`, and so on) are in the main entry too.
Your plugins run after the built-ins, so they can read every key above.
The Discord connection's key, `DISCORD`, is in the Discord entry, because its port names discord.js types: `DiscordServices` has `connection`, `commands`, `guard`, `threads` (the same instance as `THREADS`), `poster` (see [Posting through `DISCORD.poster`](#posting-through-discordposter)), `channelContext`, `readAttachment` (see [Reading a file's bytes](#reading-a-files-bytes-discordreadattachment)), and `voice` when the host's `discord.voice` is on (see [Voice](#voice-hearing-a-voice-channel-through-discordvoice)); commands are in [`commands.add`](#slash-commands-commandsadd). A plugin's own stand-in for `DISCORD` (such as one written with `as unknown as DiscordServices`) needs a `poster` too before code that posts runs under it; `fakeDiscord()` and `testHost` give one.

To share your own service, export its key as a constant and its port as an interface.
Plugins registered after yours can read it during setup.
An earlier plugin can read it with `services.lazy` from a callback that runs after startup.
Reading it during that earlier plugin's setup throws: `service <id> is not provided yet; plugin <yours> provides it. Register plugin <yours> before plugin <reader>.`

<!-- example: examples/shared-services.ts -->
```ts
import { definePlugin, serviceKey } from "pi-roundtable";

/** What the notes plugin offers other plugins: a port, so any object with these methods will do. */
export interface NoteIndex {
	add(text: string): void;
	all(): readonly string[];
}

/** The key is the service's name. Give its id a prefix of your own; two keys with one id are one service. */
export const NOTE_INDEX = serviceKey<NoteIndex>("my-notes.index");

/** A plugin lists the services it provides, then provides each from `setup`. */
export function notes() {
	const stored: string[] = [];
	return definePlugin({
		name: "my-notes",
		provides: [NOTE_INDEX],
		setup: ({ services }) => {
			services.provide(NOTE_INDEX, {
				add: (text) => void stored.push(text),
				all: () => stored,
			});
			return { services: [{ name: "notes-ready" }] };
		},
	});
}

/** A plugin registered after it reads the service; `find` is undefined when nobody provides it. */
export function noteReader(
	onNotes: (notes: readonly string[] | undefined) => void,
) {
	return definePlugin({
		name: "note-reader",
		setup: ({ services }) => ({
			services: [
				{
					name: "note-reader",
					start: () => onNotes(services.find(NOTE_INDEX)?.all()),
				},
			],
		}),
	});
}

/** A plugin that reads the service in `setup` lists it in `requires`: a wrong order stops the start, naming both plugins. */
export function noteCounter(onCount: (count: number) => void) {
	return definePlugin({
		name: "note-counter",
		requires: [NOTE_INDEX],
		setup: ({ services }) => {
			const index = services.get(NOTE_INDEX);
			return {
				services: [
					{ name: "note-counter", start: () => onCount(index.all().length) },
				],
			};
		},
	});
}

/** A plugin registered before the notes reads them with `lazy`, from a callback that runs after startup. */
export function earlyNoteReader(onNotes: (notes: readonly string[]) => void) {
	return definePlugin({
		name: "early-note-reader",
		setup: ({ services }) => {
			const index = services.lazy(NOTE_INDEX);
			return {
				services: [
					{ name: "early-note-reader", start: () => onNotes(index().all()) },
				],
			};
		},
	});
}

/** A plugin that provides the same key and lists it in `replaces` takes the place of the one before it. */
export function shoutingNotes() {
	const stored: string[] = [];
	return definePlugin({
		name: "shouting-notes",
		provides: [NOTE_INDEX],
		replaces: [NOTE_INDEX],
		setup: ({ services }) => {
			services.provide(NOTE_INDEX, {
				add: (text) => void stored.push(text.toUpperCase()),
				all: () => stored,
			});
			return { services: [{ name: "shouting-notes-ready" }] };
		},
	});
}
```
<!-- /example -->

#### Replacing a built-in service

A plugin that lists a key in both `provides` and `replaces` takes over that service.
The host drops the original plugin and sets up the replacement in its place.
During setup, the replacement can read services from plugins before that position.
The dropped plugin's migrations and setup do not run.
To replace the schedule store, implement `ScheduleStore`, provide it under `SCHEDULES`, and replace it:

```ts
definePlugin({
	name: "my-schedules",
	provides: [SCHEDULES],
	replaces: [SCHEDULES],
	migrations: [/* your own tables */],
	setup: ({ services }) => {
		services.provide(SCHEDULES, myStore);
		return {};
	},
});
```

`update` answers with the schedule as it is stored after the change, `paused` included, and a paused schedule is never `due` and never claimed.
A store that does not keep `paused` leaves it out of the answer; the host then tells the person that the schedule still runs.
`pausedFor` names what a pause was made for, so that whoever paused a schedule can end that pause and no other: `{ paused: true, pausedFor }` keeps the name only where the schedule was running, `{ paused: false, pausedFor }` changes nothing where the pause has another name or none, and any other pause or resume takes the name away.
Both hold also for two changes at once, so check and write in one statement or under a lock.
A store that does not keep it leaves it out of the answer too. Such a pause cannot be told from one made by hand, so in doubt it stays paused: putting a Space back does not resume the schedules that were paused with it, and the owner is told which ones are still paused.
`claim` may get the schedule's own next run as `next`, for a run asked for through `SCHEDULE_RUNS`: the next run then stays as it is.

The host checks replacements before setup:

| Message | Fix |
|---|---|
| `plugin <name>: replaces service <id>, which no other registered plugin provides.` | Register the plugin that provides it, or drop the key from `replaces` |
| `plugin <name>: service <id> is also replaced by plugin <other>.` | Keep one replacement per service |
| `plugin <name>: replaces service <id> but does not list it in provides.` | Provide what you replace |
| `plugin <name>: replacing plugin <built-in> would drop <id> too, which it also provides.` | Replace every service of that plugin, or none; `BACKGROUND_TURNS` and `DELEGATION` come from the one `modules` plugin, so they are replaced together |

#### Addons: memory, skills, and Discord administration

The host adds these three built-in plugins by default.
You can switch them off in the configuration.

| Addon | Plugin | Switch in `roundtable.config.ts` | What it adds | When it is off |
|---|---|---|---|---|
| Memory | `memory` (provides `MEMORY`) | `memory: false` | The memory table, keyed by principal, the `memory_add`, `memory_search` and `memory_remove` tools, and the memory block of every system prompt but a `memory: "none"` persona's | No memory tools and no block; the table is left as it is |
| Skills | `skills` (provides `SKILLS`) | `skills: false` | The skill tables, the skill tools of agent sessions (`skill_list`, `skill_link`, `skill_create`, `agent_skills`, and the rest), and the skills every agent carries, `writing-skills` included | No skill tools and no skills in any session; `agent_get` has no skills line; `agent_create` leaves out its `skills` parameter and refuses a call that passes some with `Skills are off on this host`; the tables are left as they are |
| Discord administration | `discord-admin` | `discord: { admin: false }` | The `discord_*` tools that read and manage the server, for the owner; they check what the primary owner may do on the server, whichever owner's turn calls them | No `discord_*` tools; the channel executor that remote MCP uses is the connection's, so it stays |

Switching an addon off leaves its tables and rows unchanged, ready for when you turn it on again.
`skills` also takes the two directories and the skill packages (`skills: { builtinDir, reposDir, packages }`) when it is on.

`skills.packages` lists npm packages the host installed, for example `["pi-workflow-skills"]`.
At startup the registry reads each package's `pi.skills` folders (Pi's package manifest) and offers every skill it finds there as a fourth kind, `package`, beside the built-in, linked and written ones.
A package skill is named by its frontmatter and resolved to the installed file on every read, so upgrading the package changes the skill and nothing is written to the database.
Agents carry package skills and groups include them exactly like the others: `agent_skills`, `agent_create`'s `skills` field, `skill_group_set` and `repo_task` accept their names.
`skill_unlink`, `skill_update` and `skill_delete` refuse a package skill, naming the package, and `skill_link` and `skill_create` refuse a name a package skill already holds.
`SkillCatalogEntry.source` is `{ kind: "package", package }` for them, and the web console's skill list shows the package.
A package that is not installed, a package with no `pi.skills` (or none that holds a `SKILL.md`), two packages offering one name, a package skill with the name of a built-in, linked or written skill: each stops startup with a `PluginError` naming the fix.
A carried package skill that an upgrade removed is reported missing and skipped, as a linked skill whose file vanished is.

Use `find` for an optional addon service; it returns `undefined` while the addon is off.
Use `get` if your plugin needs the addon; it fails with a message naming the switch:

```text
service roundtable.memory is not provided. The memory addon is switched off (config memory: false). Switch it on, or provide the service from a plugin of your own.
```

`serviceKey(id, { absent })` lets your own keys say the same.
Switching an addon off and adding a plugin of yours that provides the same key is equivalent to `replaces`.

##### Memory in the agents' channels

By default every speaker an agent's channel admits reads their own memory there, as in any shared conversation.
`discord: { agentMemory: "owners" }` (or the same key in `discord({ ... })`; `AgentServerOptions.memory`, which the agent server hands the runtime as `AgentSessions.memory`) limits that to the owners: a turn of a speaker below the owner tier has no memory block in its prompt and no memory tools, and its worker tasks load none either, while an owner's turns in the same channel are unchanged.
A guest's turn then records no private memory, so it never makes a `claude-bridge` model refuse the owner afterwards (see the [bridge guard](migration-0.9.md#claude-bridge-guard)).
It does not make the guest's turn safe to run after the owner's: once the owner's turn has loaded memory, the guest's bridge turns are refused, as they are without the option, until the conversation starts fresh.
It applies to the agents' channels and groups only; other conversations keep deciding by their persona.
The default `"everyone"` is the 0.8 and 0.9 behavior.

`discord: { agentSpeakers: "owners" }` (or the same key in `discord({ ... })`) limits who the agents answer: in the agents' and groups' channels only an owner-tier speaker starts a turn, and a message from an admin or member gets no reply and no turn. The default `"everyone"` answers every speaker the access rules admit. An outside webhook's post in an agent's channel is a report turn either way. Scheduled turns and delegated-work reports started for a non-owner are skipped the same way. Under `"owners"` a member's message can still reach an owner's turn as channel context. Use it on a host whose `access.admins` or `access.members` admit Discord: a non-owner turn runs in the agent's home session, shared with the owners, so it can read earlier owner conversation and shell output and leaves history that owner turns inherit. `roundtable doctor` warns about that combination.

#### Conversation modes: `MODES`

A conversation can run with less supervision when its owner switches a mode on. There are two:

| Mode | Effect |
|---|---|
| `longRunning` | A turn that reaches its time limit goes on by itself, up to `autonomy.longRunning.maxSeconds` of work, instead of asking on a card. See [long-running conversations](#long-running-conversations) |
| `yolo` | The server approves the held calls whose [hold classes](#hold-classes-and-yolo-mode) it allows itself, before a card is posted, and logs each one. What it allows is `autonomy.yolo.allow` and `autonomy.yolo.card` in the config. The cards it still posts do not stop the work: see [cards in a yolo conversation](#cards-in-a-yolo-conversation) |

Both are off for a conversation nobody has set. `MODES` stores them in the `conversation_modes` table, one row per conversation key, so they survive a restart, and works for any key; a surface decides who may toggle them. Read a mode where you act on it, with `peek`, which never waits on the database. Change it with `set`, which writes first and updates the memory afterwards:

```ts
import { MODES } from "pi-roundtable";

const modes = context.services.get(MODES);
await modes.set(channel, { longRunning: true }, speaker); // speaker: an owner's Speaker
modes.peek(channel).longRunning; // true
```

`set` throws `PluginError` for anyone but an owner, and for the host's own principal (`SYSTEM_PRINCIPAL`), so a webhook or a report turn cannot switch a conversation to run unattended. A change names only the modes it sets. It logs `conversation modes changed` with the channel, both modes and who changed them. `onChange(listener)` hears every change until the function it returns is called; a listener that throws is logged and the rest still hear it.

#### Modes a temp knight inherits

A temp knight's conversations (its Discord thread and its rooms) follow the yolo and long-running modes of the conversation that made it, live: `helper_create` records them with `follow(channels, origin, by)`, and `peek` on each returns the origin's modes with `ConversationMode.inheritedFrom` (`{ channel, name?, gone? }`, `name` the knight's display name). Switching a mode in the knight's conversation applies to its temp knights at once, and `onChange` tells each of their conversations too. `set` refuses a conversation that follows another (`PluginError`), so its modes are switched only where they come from; the web room's banner says "Inherited from <knight>" in place of its switches, and a switch in its menu is refused with that reason. When the origin's agent or group is archived or deleted, the temp knight's modes read off (`gone: true`). The follow is stored in the `follows` column of `conversation_modes` (the migration `conversation-modes-follows`), so it survives a restart; the agent server tells the modes which conversations still follow theirs with `trackOrigins`, so a name an agent takes later follows nothing. A yolo approval in a temp knight's turn names its own conversation in `autoApproved`.

Inheriting adds no permission: an owner turned the modes on in the origin. `follow` takes an owner, as `set` does, so only an owner's turn makes a temp knight follow; a temp knight that a member's turn, or the host's own, made follows nothing and starts with both modes off (`forget(channel)` drops a conversation's modes and what it follows, and needs no speaker since it only turns modes off). A temp knight made before 0.28 keeps the long-running mode it was given.

When a held call is approved by yolo mode, `ApprovedBy.auto` is `"yolo"` (a person's answer never sets it; `ToolTurn.approvedBy` shows it to the tool), and the approver reports it with `autoApproved(entry)`, which logs `held call approved by yolo mode` and tells the `onAutoApproved` listeners, so a surface can show it. What yolo approves, and what it never does, is under [hold classes and yolo mode](#hold-classes-and-yolo-mode).

## Principals and access

A principal is the person the host serves; an identity is an account or credential linked to that person.
`Speaker.id` identifies the external actor, while required `Speaker.principalId` keys memory, private conversations, schedule authors, notifications, and per-person limits.
Link Discord and web accounts with `roundtable principal link <principal> <identity>` to make them one person rather than two memories.
A 0.8 person's principal retains their old speaker id; new admitted people get opaque `p_<ulid>` ids.

Configure top-level `access.owners`, `admins`, and `members`.
Identities are `<provider>:<subject>` (OIDC uses `oidc:<base64url issuer>:<subject>`), and roles are `<surface>:role:<name>`.
`everyone: ["web"]` admits that surface only; `everyone: true` admits all surfaces and deserves particular care on a host with several adapters.
The primary owner is the first owner, with an explicit `principal` and, on Discord, a Discord identity; Discord administration still acts with that person's permissions.
Owner is granted only through configuration or the principal CLI, never an IdP role.
`provisioning: "admitted"` is the default; `"linked"` admits only already linked identities.
A map gives the mode per surface, such as `provisioning: { web: "admitted", discord: "linked" }`: with `members.everyone: ["web", "discord"]`, a Discord id someone linked is served at member, an unlinked one is refused and not recorded, and web admits as before. A surface the map leaves out is `linked`, so a misspelled name cannot admit everyone; the one-word form and an omitted field stay `admitted`. `roundtable doctor` warns about a map key that is not a known surface and prints the effective mode.
A disabled principal is refused, and CLI changes reach a running host within the identity cache's 30 seconds.

### Reading who someone is without recording it: `peek` and `partial`

`IDENTITY.resolve(facts)` is the call for a contact that happens: it links a first contact, may admit a new principal, and records the person as seen at their tier.
`IDENTITY.peek(facts, { conversation }?)` only reads.
It never links, claims, admits or records, also when it refuses, and it gives the tier `resolve` would give now: the principal's lasting roles together with what the access rules give these facts, never the tier last recorded.
It answers undefined for an identity nothing is linked to, for a disabled principal, and when no tier results.
Use it where a request must be checked again and again, such as a web session, so the check leaves no trace; a first contact still goes through `resolve`.
A plugin that replaces `IDENTITY` adds `peek` to its service.

A surface that cannot see everything a person holds reports `partial: true` in its `ActorFacts`.
The facts then show less than the person may hold, so `resolve` never records a lower tier from them and never records them as a refusal, as it does for Discord facts that lack the roles the rules decide by.
The owner app sets it on every app sign-in, because an identity provider's roles for another application say nothing about this one.

`oidcProvider(issuer)` and `oidcIdentity(issuer, subject)` from `pi-roundtable/kit` write the provider `oidc:<base64url issuer>` and the identity `oidc:<base64url issuer>:<subject>` that `access.owners[].identities`, `selfLink.providers` and `ActorFacts.provider` take.

### Self-linking

`access: { selfLink: { providers: ["discord"] } }` lets a plugin link the account a person controls to their principal.
A plugin that proved who someone is, such as one that checked a one-time code a signed-in person read out, calls `IDENTITY_LINKS.link(principalId, "discord:<user id>")`; the host provides the service only when `selfLink` is configured, so without it `services.find(IDENTITY_LINKS)` is undefined and `services.get` explains how to switch it on.
The plugin proves the person; the host only checks the rules below, so it must not link an identity it has not verified.
`token` and `legacy` cannot be listed: they are credentials and carried-over ids, not a person's own account. An OIDC provider is listed in its full form `oidc:<base64url issuer>`; a bare `oidc` is refused.

`link` throws `IdentityError`, and changes nothing, for a provider `selfLink` does not list, text that is no identity, the system principal, a principal that does not exist, a principal holding the owner role (owners' identities are linked in `access.owners` or with `roundtable principal link`), and an identity already linked to another principal, whoever linked it.
The owner check is part of the link's own database transaction, so a role another process granted a moment ago is seen; an owner role granted after a self link was made leaves that link in place.
Linking the identity again to the same principal changes nothing and keeps the source it already has.
The link has the source `self`, which `roundtable principal show` and `list` print.
`unlink(identity)` removes only a `self` link and answers true when it removed one, false when there was no self link to remove (the identity was linked to no one, or its link went away meanwhile); a link the configuration, a plugin, the CLI, a first contact, or a 0.8 claim made throws `IdentityError`, and a link another source took over meanwhile is kept.
The host logs the principal id and the identity on each, never a name.
A plugin that replaces `IDENTITY` must replace `IDENTITY_LINKS` too when `selfLink` is configured, as the host refuses a partial replacement.
A link made here is served at once by this process; another process sees it within the identity cache's 30 seconds.

Surfaces report verified `ActorFacts`, not authority.
The router resolves them through `IDENTITY` before admission and overwrites a surface's own `message.speaker`.
A claim must ignore a message without a resolved speaker and run an admitted message as that speaker, rather than reconstructing one at an assumed tier.
Old author fields are a warned fallback until 1.0.
A plugin initiating a turn on someone's behalf uses `IDENTITY.speakerFor(principalId)` and passes the speaker explicitly; `runTurn` without one is refused.
A plugin's own credential bindings accept only `token:` (see [the plugin object](#the-plugin-object)), never a surface's account.

The example below reads only the current principal, so two linked actors ask about the same person and owner tier alone cannot invent a missing principal.
Put its `access` in the host configuration and its plugin in `plugins`.

<!-- example: examples/principals.ts -->
```ts
import {
	type AccessConfig,
	definePlugin,
	defineTool,
	IDENTITY,
	ToolRefusal,
} from "pi-roundtable";
import { Type } from "typebox";

/** One person may have several identities; surface roles never make an owner. */
export const access = {
	owners: [
		{
			principal: "operator",
			name: "Ada",
			identities: ["discord:966666600000000001", "token:remote-mcp"],
		},
	],
	members: { roles: ["web:role:App.User"] },
	provisioning: "admitted",
} satisfies AccessConfig;

/** Ask about the current principal, not the external actor or the primary owner. */
export const principals = definePlugin({
	name: "principals",
	requires: [IDENTITY],
	setup: ({ services }) => {
		const identity = services.get(IDENTITY);
		return {
			tools: [
				defineTool({
					name: "principal_who",
					description: "Show who this turn is for.",
					parameters: Type.Object({}),
					minTier: "member",
					run: async (_args, turn) => {
						if (!turn.speaker)
							throw new ToolRefusal("No speaker for this turn.");
						const person = await identity.principal(turn.speaker.principalId);
						if (!person || person.disabled)
							throw new ToolRefusal("This principal is not available.");
						return `${person.displayName} (${person.id})`;
					},
				}),
			],
		};
	},
});
```
<!-- /example -->

<!-- example: examples/principals.test.ts -->
```ts
import { expect, test } from "bun:test";
import { IDENTITY, type Speaker } from "pi-roundtable";
import { servicePair, testPlugin } from "pi-roundtable/testing";
import { access, principals } from "./principals.ts";

test("two actor identities of one principal ask about the same person", async () => {
	const lookedUp: string[] = [];
	const harness = await testPlugin(principals, {
		services: [
			servicePair(IDENTITY, {
				principal: async (id) => {
					lookedUp.push(id);
					return { id, displayName: "Mo", disabled: false };
				},
			}),
		],
	});
	try {
		for (const id of ["discord-actor", "web-actor"]) {
			const speaker: Speaker = {
				id,
				name: "Mo",
				principalId: "p_mo",
				tier: "member",
			};
			expect(await harness.runTool("principal_who", {}, { speaker })).toBe(
				"Mo (p_mo)",
			);
		}
		expect(lookedUp).toEqual(["p_mo", "p_mo"]);
	} finally {
		await harness.stop();
	}
});

test("an unavailable principal is refused even at owner tier", async () => {
	const harness = await testPlugin(principals, {
		services: [servicePair(IDENTITY, { principal: async () => undefined })],
	});
	try {
		expect(
			await harness.runTool(
				"principal_who",
				{},
				{
					speaker: {
						id: "actor",
						name: "Ada",
						principalId: "operator",
						tier: "owner",
					},
				},
			),
		).toContain("This principal is not available.");
		expect(access.owners[0]?.principal).toBe("operator");
		expect(access.members.roles).toEqual(["web:role:App.User"]);
	} finally {
		await harness.stop();
	}
});
```
<!-- /example -->

For existing hosts and compatibility aliases, read [Migrating to 0.9](migration-0.9.md).

### Naming people: `PROFILES`

A person's linked accounts each carry a name and maybe a picture, and a host decides which one represents them.
`PROFILES` (provided by the `identity` plugin, always) holds the sources and the choices:

```ts
setup: ({ services }) => {
	services.get(PROFILES).register({
		provider: "github",
		label: "GitHub",
		modelVisible: false,
		pictureHosts: ["avatars.githubusercontent.com"],
		fetch: async (login, signal) => {
			const user = await (await fetch(`https://api.github.com/users/${login}`, { signal })).json();
			return { name: user.name ?? login, pictureUrl: user.avatar_url };
		},
	});
}
```

- **Who names a person.** Their stored choice (`choose(principalId, provider)`, which refuses a provider they have not linked; `null` returns to the default), else the first provider in `profiles.prefer` they have linked, else nobody, and `of` falls back to the principal's display name.
- **Observed names.** A surface that signs a person in reports the name its identity provider gave (`observed`), so an OIDC issuer names people with no fetch. It is held in memory for an hour and renewed by each sign-in.
- **A fetch** has two seconds. A miss, a failure or a timeout is remembered for ten minutes, so the name on the hot path costs the wait at most once per person per ten minutes. Fetched and observed names and picture addresses stay in memory for an hour at most and are written to no table; only the choice (`principal_profile_choices`) is stored.
- **What agents read.** `Speaker.name` from `IDENTITY.resolve`, `peek` and `speakerFor` is the profile name only for a provider the host lists in `profiles.modelVisible`; the source's own `modelVisible` flag never decides it. With no source, no observed name and an empty list nothing changes. Names are made safe first: control characters become spaces and at most 80 characters remain.
- **Pictures.** `picture(principalId)` fetches only an `https` address on the source's `pictureHosts`, follows no redirect, accepts PNG, JPEG, GIF and WebP only (an SVG is refused), at most 2 MiB, and answers `nosniff` and `private, max-age=3600`. The bytes stay in memory for an hour, and a failure is remembered for ten minutes.

```ts
export default defineRoundtable({
	// ...
	profiles: {
		prefer: ["line"],        // LINE names whoever linked it and has not chosen
		modelVisible: ["line"],  // and agents read that name
	},
});
```

`pi-roundtable-line` ships `lineProfileSource(services.get(LINE).api)`, a source for provider `line` over LINE's `/v2/bot/profile/{userId}` (picture hosts `profile.line-scdn.net` and `obs.line-scdn.net`, `modelVisible: false`).
`roundtable principal show` prints the source a person chose.

## Tiers: who may use what

Every turn has a speaker with a tier: `owner`, `admin`, or `member`, from most to least trusted.
By default, only the configured owner speaks.
The operator can open admission through `access` and is responsible for that setup.
A turn's `kind` chooses a persona, never a tier.

Each tool names the lowest tier that may call it.
The bot offers the tool in turns whose speaker is at that tier or above; the operator's `toolTiers` setting can override the plugin's choice.
Tools with no tier assigned require the owner.
A plugin that adds raw session tools names their tiers with `toolTiers`; the core's own table names only `ask_user`, `compact_session` and `read_attachment`.

## The parts

Each heading below is a key `setup` may return.
A key the contract does not have stops the start and names the closest one.

### `context.attachments`: files from outside a turn

A surface that takes a file as it arrives, such as Discord, hands the core a link, and the core downloads it into the conversation's attachment directory.
The downloads of one message and of the message it replies to share a 60 second deadline, and a file that sends no byte for 10 seconds (the wait for its headers counts) is given up at once, so a stalled download costs 10 seconds, not the whole deadline. A file still to come when the deadline passes, a file that went quiet (`download failed: idle_timeout`), or one whose directory cannot be made, is reported as `download failed` and the turn goes on without it. `attachmentsOf(message, dir, logger, fetch?, { deadlineMs?, idleMs?, signal?, prepareImages? })` takes both limits; on the agent server they are `discord.attachmentDownload: { deadlineMs?, idleMs? }` (each 1,000 to 600,000 ms; defaults 60,000 and 10,000), for a host on a slow link or with large files. A failure reason carries a code only (`download failed: ENOTDIR`, `download failed: TimeoutError`, `download failed: error`), never the error's text, which could quote a path of the host.
`prepareImages: false` (default `true`) downloads the files only: `images` is empty and an image that cannot be decoded is not reported, for a host that hands the files to the attachment store, which prepares the images itself, so they are not decoded twice and a failure is not reported twice.

A surface may take files larger than the 25 MiB every surface has by default. It declares `maxAttachmentBytes` (a positive integer of bytes) on its `ChatSurface`, and `attachmentsOf` takes the same number as `maxBytes`; the limit holds a ref's reported `size`, a file, a stream and a download alike, and a file over it is reported as `larger than <n> MB (<bytes> bytes)` (`larger than 25 MB` by default, which is what Discord keeps). A surface that stored the file itself hands it over without reading it into memory: `readAttachment(channel, ref)` (and `read` for `attachmentsOf`) may answer an `AttachmentContent`, which is the bytes, `{ path }` (an `AttachmentFile`: the absolute path of a regular file the surface owns, not a symlink; copied into the conversation's attachment directory and left where it is) or a `ReadableStream<Uint8Array>` (stored as it comes). Neither is held whole in memory, and the count is kept while they are copied, so a file that grows is cut off at the limit; a failed or cut-off copy leaves nothing behind, and a path that is relative, a symlink or not a regular file fails that file with `download failed: EINVAL`, a missing one with `ENOENT` (the error's code). The file is opened once and read from that handle. `context.attachments.save` stays capped at 25 MiB; only a surface's own attachments take its `maxAttachmentBytes`. A stored file over 25 MiB is not inlined: an image is not shown to the model (it is reported as an image that could not be decoded) and `read_attachment` refuses a text or PDF file that large, saying it is too large to read as text; the `## Attachments` block marks the file `too large for read_attachment; kept as a file for tools`, and a tool takes it through `turn.attachment(file)` (`stream()` reads it without buffering it). Smaller text, PDF and image files behave as before.
A plugin whose clients upload a file themselves, over HTTP for instance, has the file before any turn exists.
`context.attachments` keeps such a file for the conversation until a turn uses it:

| Call | What it does |
|---|---|
| `save(channel, principalId, { name, contentType, data })` | Keeps the file for that principal in that conversation and returns a `StoredAttachment`; its `file` is the name to hand back to the client. Refuses a file over 25 MiB (`too_large`) |
| `turnAttachments(channel, principalId, files, options?)` | Takes the `file` names `save` returned and returns the turn's `TurnAttachments`; pass it as `attachments` to [`turns.run`](#personas-and-contextturns-conversations-of-a-kind-of-your-own). Each file moves into the conversation's attachment directory, `options.modelImages` limits how many images are prepared for the model (0–4, default 4; 0 skips decoding but leaves the bytes available to tools), and the turn's prompt lists every file under `## Attachments`. Refuses the whole set when one name is unknown or already used (`unknown_file`), or when `options.usedBytesLimit` would be passed (`quota_exceeded`); then none moves, even when other calls for the same principal run at once |
| `remove(channel, principalId, file)` | Discards a saved file no turn used; `false` when there is none |
| `discardPending(olderThan)` | Discards every saved file no turn used that was saved before the date, and returns how many; call it from a service's timer so abandoned uploads do not pile up |
| `pendingBytes(principalId)` | The bytes the principal has saved that no turn used yet, for a quota of your own |
| `expireUsed({ olderThanMs })` | Optional on a custom port; the host's own has it. Removes the files turns used more than that long ago and returns `{ files, bytes, unattributedBytes }`; the owners' used-bytes tallies shrink by exactly the bytes removed. See [Retention](#retention-removing-used-files-after-a-period) |

A saved file waits for its owner: only the principal that saved it can use it, and only in the conversation it was saved for.
The conversation's record decides who may save into it: a private conversation refuses every principal but its own with an `AttachmentRefusal` whose `code` is `forbidden`, and a shared one lets each principal save and use their own files.
**The plugin that owns a channel checks that the caller may use it, before every call.** The port knows only the conversation's record: a channel with no record yet, such as a conversation opened but not written in, is admitted for every principal, and so is every channel on a host with no conversation registry. A plugin that takes the channel key from a person (a URL, a frame) and passes it on unchecked lets that person stage files into, and move files into the attachment directory of, a conversation that is not theirs. Check first that the channel is the person's, as the web chat does before it saves or uses a file.
`usedBytesLimit` caps what one principal's turns keep, across all their conversations; the core sets no limit of its own, and a deleted conversation gives its bytes back.
Deleting a conversation (`runtime.deleteConversation`) also removes its attachment directory, the files saved for it that no turn used, and its share of the tally.
The calls reject with `AttachmentRefusal`, and throw a `PluginError` when the host has no `dataDir` (a host built by `defineRoundtable` always has one).
The core limits only the size; the types a plugin accepts, the number of files, and the rate are its own to limit.

Once a turn has used a file, the model reads it with `read_attachment` (an image the model takes comes back as an image, prepared as a turn's images are; a text or PDF file as text; an upload a turn kept from the model with `modelImages: 0` stays refused), and a tool reads it with `turn.attachment(file)` (see [`tools`](#tools-what-agents-can-call)).

#### Retention: removing used files after a period

Left alone, a file a turn used lives as long as its conversation.
A host that must not keep uploads (for privacy, say) sets a retention period, and the core removes used files that old:

```ts
export default {
	// ...
	attachments: { retention: { maxAgeMs: 7 * 24 * 60 * 60_000 } },
} satisfies RoundtableConfig;
```

`maxAgeMs` counts from the turn that took the file, not from the upload, so a file that waited a day before a message used it still lives its full period.
The host sweeps when it starts and then every `sweepEveryMs` (default one hour, never more than `maxAgeMs`); a host built without `defineRoundtable` passes the same object as `RoundtableOptions.attachments`.
It needs a `dataDir`, and `maxAgeMs` and `sweepEveryMs` must be positive whole numbers of milliseconds: a host that cannot keep the setting stops at start and names it.
A plugin that wants its own schedule calls `context.attachments.expireUsed({ olderThanMs })` itself.

A sweep, for each person who used files:

- runs with that person's other attachment calls, one after another, so it never races a message taking files; a conversation deleted meanwhile is skipped, not brought back;
- removes the file, then replaces its record with a mark that keeps no file name or type, then takes exactly the removed bytes off that person's used-bytes tally for the conversation. A failure part way leaves a tally that is too high, never too low, and the next sweep finishes the job. The `usedBytesLimit` allowance a plugin enforces (the web chat's `usedAttachmentBytesPerPrincipal`) comes back as files expire, instead of filling for good.

After that, `read_attachment` and `turn.attachment(file)` answer a clear refusal that the file "was removed after its retention period", with neither a host path nor a bare "not found". The refusal is the only trace; the person's name for the file is gone.
Files waiting for a turn are not touched: `discardPending` is theirs.
A file a turn used under an earlier release has no recorded owner; the sweep ages it by the file's modified time and gives its bytes back to the one person with a tally in that conversation. When several people have tallies there, it removes the file but cannot tell whose bytes they were, so no tally shrinks and the bytes are reported as `unattributedBytes`; deleting the conversation clears the tallies.
Only files taken through `context.attachments` are covered. Files the core downloads from Discord links keep their conversation's lifetime.
The host logs counts only (`files`, `bytes`, `unattributedBytes`), never a file name, and a failed sweep only its error code.

### `tools`: what agents can call

`defineTool` takes a name (lowercase words joined by underscores), a description the model reads to decide when to call it, a Typebox parameter schema, the lowest tier that may call it, and the function.
`run` receives the arguments, already typed, and the turn: the speaker, the channel, the agent, an abort signal, `workspace`, `attachFile`, `attachment`, `attachments`, `origin`, and `client`.
`turn.workspace` is `{ workspace, scratchDir? }` in a session with a shared workspace (an agent's), the same roots as `SessionContext.workspace`, and undefined elsewhere: a tool that makes a file can save it there, under the scratch dir when there is one, and name its path, so the model sends it on with `attach_file` or a `discord_send_message` file `path` instead of carrying its bytes.
A plugin that shows or serves the agents' files, outside a turn, reads the same two directories from `AGENTS.workspace` (`{ workDir, scratchDir? }`, read-only data from the agent server's options; the directories may not exist yet), and checks a path against a directory it serves with `within(parent, child)` from `pi-roundtable/kit` (a lexical test of two absolute paths; resolve symlinks with `realpath` first, as `attach_file` does).
It returns the text the model reads, or `{ text, images? }` (`ToolOutput`) to show the model images beside it: each image is `{ mimeType, data: Uint8Array }` and reaches the model as an image part of the tool result.
`turn.origin` is where the turn's request came from, as the transport that carried it reported it, and undefined when the channel gives none: the web chat sets it to the browser origin its connection opened with (`https://chat.example.com`, `chrome-extension://<id>`), a Discord message, a schedule or an agent's turn leave it undefined.
Only a channel's transport sets it, never the message text or the model, so a tool may write it on a record it creates, such as an issue's source line; a tool that needs it fails closed when it is undefined.
A claim passes it to `context.turns.run` as `origin`, and the hold of the same call sees it too, since `hold` receives the same `ToolTurn`.

`turn.attachment(file)` opens a file someone attached to the conversation, by the name the turn's `## Attachments` block lists, and returns `{ file, name, contentType, size, bytes(), stream() }` (`stream()` is the content as a `ReadableStream<Uint8Array>`, for a file too large to hold in memory): a tool passes a user's file on without the model carrying its bytes.
Only the conversation's own files open; a path, a hidden name, or a missing file throws a `ToolRefusal` the model reads, and so does a file the host's [retention period](#retention-removing-used-files-after-a-period) removed, which says so.
`turn.attachments?.()` lists those files, the newest first, as `{ file, name, contentType, size, addedAt }` (`ToolAttachmentInfo`): the names `attachment` opens and nothing else; a session that keeps no attachments lists none. The turns the core builds always have it; it is optional on the type for code that builds a turn by hand.
Throw `ToolRefusal` for a call the model should correct; any other error fails the call.

##### `turn.client`: asking the party that started the turn

Some transports carry a client that can do something for a tool: the web chat's browser extension can read the page the person has open.
`turn.client` is that client's `ClientPort` when the turn's transport provides one and the client declared it, and undefined otherwise (a Discord message, a schedule, an agent's turn, and a web chat connection that declared nothing have none), so a tool that needs it fails closed with a `ToolRefusal` when it is undefined.
`client.names` lists the functions the client declared, and `client.call(name, args, { timeoutMs?, maxValueBytes?, signal?, approval? })` asks it to run one. `approval: { prompt }` names the approval the call acts on, normally `{ prompt: turn.approvedPrompt }` for a tool whose hold the person approved: the transport hands it to the client beside the call (the web chat as `client_call.approval`, see its README), so a client can check that the person approved this very card before it acts. A call without `approval` carries no such field; the core does not judge it, the client does.
The call never rejects for a transport problem: it resolves `{ ok: true, value, parts }`, with the value the client answered with and its binary `parts` (`{ mimeType, data }`, such as a screenshot), or `{ ok: false, error, message }` where `error` is `no_client`, `refused`, `timeout`, `cancelled`, `disconnected`, `too_large`, `busy`, or `failed`.
When a transport supplies `result.callId`, it identifies the dispatched call even if the client disconnected or the call timed out; a call refused before dispatch has no id.
One call is open on a client at a time: a second one made meanwhile resolves `busy`, so make calls one after another.
The core gives every call the turn's `signal`, so stopping the turn cancels the call in flight (`cancelled`) and the tool need not handle it.
The value and the parts come from the client, outside the host, so a tool treats them as untrusted data: it checks their shape, and passes images on as `ToolOutput` images rather than trusting their names or types.
The transport sets `client` and bounds each call (its default timeout, its ceiling and its size limits); a claim passes it to `context.turns.run` as `client`.

<!-- example: examples/tools.ts -->
```ts
import { definePlugin, defineTool, ToolRefusal } from "pi-roundtable";
import { Type } from "typebox";

/** Tools are what agents can call; each names the lowest tier of speaker whose turns may call it. */
export const notes = definePlugin({
	name: "notes",
	setup: () => {
		const saved: string[] = [];
		return {
			tools: [
				defineTool({
					name: "note_add",
					description:
						"Save a short note. Call it when asked to remember something.",
					parameters: Type.Object({ text: Type.String() }),
					minTier: "member",
					run: ({ text }, turn) => {
						// A refusal is read by the model, which can correct the call.
						if (text.trim() === "")
							throw new ToolRefusal("The note is empty. Ask what to save.");
						saved.push(text);
						return `Saved note ${saved.length} for ${turn.speaker?.name ?? "nobody"}.`;
					},
				}),
			],
		};
	},
});
```
<!-- /example -->

The tool names `bash`, `read`, `edit`, and `write` belong to the agents already.

#### Keep a tool's calls to one person: `private`

A room's history is shared: the next speaker's turn reads what a tool answered the last one.
Set `private: true` on a tool that reads or changes one person's data:

```ts
defineTool({
	name: "diary_read",
	description: "Read the diary of the person speaking.",
	parameters: Type.Object({ day: Type.String() }),
	minTier: "member",
	private: true,
	run: async ({ day }, turn) => {
		const owner = diaryOwner(turn);
		// Before the first await, so that a read that fails is private to the same person.
		turn.keepPrivate(owner);
		return diary.read(owner, day);
	},
});
```

The core hides the call's arguments and whatever it ended with (a result, a refusal, an error, a stop) from other people's turns, the summary of a long conversation, the live progress line and stored transcripts.
They stay hidden after the plugin is removed.
A call is private to the speaker unless `run` names another principal with `turn.keepPrivate(principalId)`.

The host's own turns, such as the one a Webhook post starts, have `SYSTEM_PRINCIPAL` as their speaker and read no one's private results, not even those of their own calls.
`turn.keepPrivate(principalId, { host: true })` lets them read this one.
Every later turn of the host in the conversation reads it too, so pass it only where those turns all serve that person.
Where they do so because the person is the host's one owner, pass `{ host: "sole-owner" }`: each turn of the host asks again who the owners are, and reads the result only while that person is the only one.
Once a turn of the host has read such a result, what its later calls keep with `{ host: true }` follows the same rule.

`private` does not hide what the agent writes: its reply, the files it attaches, and what it copies into another tool's arguments reach everyone in the room.
Where others can read the conversation, the reply to a turn that held a private tool's call or a memory result comes without its thinking line, because the thinking may repeat what was read.
The line stays in a private conversation with the person whose data it is, and in a later turn that calls no such tool.
A call that waits for approval shows its arguments on its card, and the approving turn repeats what `hold` says of it to everyone in the room, so keep private words out of that description.
A `claude-bridge` model replays the stored history unfiltered, so there the core refuses another person's turn once the history holds a private call.
On such a model the host's own turns count as the primary owner's, as they do for memory, and read that owner's private results also without `host: true`.
A result kept with `host: "sole-owner"` is the exception: once the host has a second owner, the core refuses the host's own turns in that conversation too.

If your plugin shows progress or transcripts to other people, leave out the calls and results of the tools `isPrivateTool(name)` names, the results whose `details.sealed` is `true`, and the calls whose `seal` is set.

#### Learn what started a turn, and how it ended: `turn.handle`

`ToolTurn.byMessage` is true only for a message the owner wrote directly to this session.
A relay, a handoff, an agent's message, a worker, or a background turn does not count.
A surface sets `InboundMessage.generated` to `true` for text it supplies on the owner's behalf, such as a Space button's question.
When posting a question, the surface records `await ownQuestion(channel, ledger)` from `pi-roundtable/kit` on the server.
It sets `generated` on the answer unless that record says the question came from the owner's own message or current assignment.
An answer to an older question with no record does not count as the owner's own message.
The host marks `TurnHandle.generated` even when that text joins a running turn, so subsequent calls do not count it as the owner's words.
This does not change which messages can release a late approval.

`ToolTurn.waitForOwner(ask)` runs `ask` once and returns its result without charging the turn for time spent awaiting the owner.
It uses `SessionContext.waitForOwner` when available and otherwise calls `ask` directly.
Both `ToolTurn` members are optional on older hosts.

`turn.handle` (`TurnHandle`) is the turn as a whole: the same object for each of its calls, and another one for any other turn, so it can be the key of what a plugin keeps for a turn.

- `handle.cause` (`TurnCause`) says what started a turn that no person's message started: `kind` is `"schedule"`, `"hook"` (a post from outside, such as a webhook's) or `"report"` (of work done elsewhere), and `name` is the schedule's title, the webhook's name or the report's.
  An agent that such a turn asks for something gets the same cause.
  It is absent when a person's message started it all.
  It is a label and grants nothing: whom the turn acts for is its `speaker`.
- `handle.turnId` is there for a turn in a task's conversation: the `turnId` of its messages in the task's history (`TaskHistoryPage`), known before the turn runs.
- `handle.onEnd(listener)` calls the listener once, when the turn has ended and its answer is posted, also when the turn had nothing to say, failed or was stopped.
  `ending.reply` (`TurnEnding`) is the id of the last message the answer became, `null` when the turn posted none, and absent when it is not known: the surface does not say its messages' ids, or the turn ran in a task's conversation, whose answer is no surface's message.
  The conversation's next turn waits for the listener, for a few seconds at most: one that takes longer is logged and goes on by itself.
  It must not wait for a turn of the conversation.
  A host that is gone before the turn ends calls none.

`turn.handle` is undefined for a turn that a plugin runs on the runtime itself.
A claim of your own that answers a `BackgroundTurn` passes `turn.cause` to `context.turns.run` as `cause`.

#### Attach files to the agent's reply

Call `turn.attachFile(file)` from a tool's `run` to queue a file for the turn's reply, and still return the text the model reads.
A `ReplyFile` is `{ name: string; data: Uint8Array }`: raw bytes, including images, not a path or base64 string.
The core copies the bytes when the call succeeds, so the tool may reuse its buffer afterwards.
The tool does not send a message itself; the successful turn returns `TurnResult.files` and the reply path hands them to the surface as `OutboundReply.files`.
On Discord, files follow the text as one file per message to avoid image grids, all through the same agent webhook name and avatar as the text.
Other surfaces may send the text and files in one message or a message group.
The [drawing package source][drawing-source] uses `turn.attachFile` to deliver images produced by its tools.

<!-- example: examples/reply-files.ts -->
```ts
import { definePlugin, defineTool } from "pi-roundtable";
import { Type } from "typebox";

/** A small PNG keeps this example runnable without an image provider. */
export const imageReply = definePlugin({
	name: "image-reply",
	setup: () => ({
		tools: [
			defineTool({
				name: "reply_image",
				description: "Attach a sample image to your reply.",
				parameters: Type.Object({}),
				minTier: "member",
				run: (_args, turn) => {
					turn.attachFile({
						name: "sample.png",
						data: Buffer.from(
							"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
							"base64",
						),
					});
					return "The sample image is attached to this turn's reply.";
				},
			}),
		],
	}),
});
```
<!-- /example -->

`attachReplyFile(file): void`, `ReplyFile`, `ReplyFileError`, and the frozen `REPLY_FILE_LIMITS` are exported from `pi-roundtable`.
Raw `sessionTools` and Pi package tools may import and call `attachReplyFile` during their awaited tool execution; it is the same function as `turn.attachFile`.
It uses the current asynchronous turn, not a global channel queue, so simultaneous turns and nested conversation turns keep separate files.
A Pi package should use the host's peer dependency on `pi-roundtable`, not bundle another copy of it.
Transient `SessionContext.runTask` tasks return only text and cannot attach to their parent's reply.

The model attaches a file it already has on disk with the core's `attach_file({ path, filename? })`. A session with a workspace (`SessionContext.workspace`, an agent's) registers it; the path must resolve, symlinks followed, inside the workspace or the scratch dir, a relative path resolves in the workspace, and `filename` defaults to the path's base name. It queues the file with `attachReplyFile`, so `REPLY_FILE_LIMITS` apply and a surface without reply files refuses it as a tool error; its result tells the model the file will appear with its reply. It holds nothing, since it only posts in the channel the turn answers in, and its tier defaults to the owner, like any tool the core's table does not name.

With an `images` provider, agent and owner sessions also offer the core's `generate_image({ prompt, reference_paths? })`, which draws a new picture from a description (`prompt`, at most 4,000 characters). `reference_paths` lists up to 4 local images, checked like `attach_file` paths (inside the workspace or the scratch dir, symlinks followed, regular files only), each a PNG, JPEG, WebP or GIF by content, at most 20 MiB each and 40 MiB together; a refused reference is a tool error before the provider is called. It passes them to the provider as `ReferenceImage`s with the turn's signal, saves the picture under `<scratch dir or workspace>/drawings/generated-<ISO time>.<ext>`, and attaches it with `attachReplyFile`; when it cannot be attached the file is kept and the result says so. The result names the saved path, never the bytes, so the model can send it on or edit it. A provider error, such as a refusal, is a tool error carrying the provider's message. It holds nothing, and its tier defaults to the owner; `toolTiers` lowers it. Set `imageTool: "selected"` to offer it only when a selection explicitly lists `generate_image` in `tools`; a tool group alone does not opt in. The agents' prompt mentions it only when it is offered.
The Discord tools that upload, `discord_send_message` and `discord_edit_message`, take each file as exactly one of `path` (a local file, read when the call runs, with the same roots; `filename` defaults to its base name) or `dataBase64` with a `filename`, at most 8 MiB in all. A session without a workspace takes only `dataBase64`, and so does remote MCP, whose schemas stay inline only. A path outside the roots, a missing file, or a directory is a tool error naming the path. A held call's card (`approvalCard(call, workspace?, limits?, parameters?)`) lists each file it sends by path with the file's size now, never its bytes, and shows an input within `limits.totalChars` (1,500) whole; a longer input has its string values cut, longest first and never below `limits.valueChars` (200), to their start plus `… [N chars]` (N in code points) until it fits, and if it still does not, the rest is dropped and the keys no longer shown are listed. `approvalDetails(call, workspace?)` gives the same call as data (`{ action, tool, input, files? }`, the whole input, files as `{ path, bytes? }`); the gate passes it to `Prompts.confirm` as `details`, for a surface that is not text.

Given `parameters`, the tool's JSON Schema, `approvalCard` shows the input as fields instead of JSON, and the gate does so for every tool the session lists (it reads the schema from the tool list of the Pi session): one line or block per argument, in the order the schema declares its properties (an argument the schema does not list follows them, its name in code format so it cannot pass for a declared label), labelled by the property's `title` or else its name, absent arguments left out; only an argument's own properties count, so one named `toString` or `constructor` is shown with its value. A short value sits on the line (`**label**: value`, with markdown, links and `@everyone`/`@here` in it escaped so nothing in a model-written value formats or mentions anyone); a string with a line break or over 100 characters, and a nested value as compact JSON, go in a fenced block that keeps their line breaks and in which nothing is markdown (`\r`, `\u2028`, `\u2029` and `\u0085` are line breaks too); booleans, numbers and enum values show as they are; an array of scalars is joined with commas, unless an item is empty, shows nothing, holds a comma and a space or a line break, in which case the array is shown as JSON; a string that is empty or shows nothing (white space, zero-width characters) is written out as a quoted, escaped text, such as `""`, so the person sees it is there. `limits` apply as they do to the JSON: a long string is cut, the longest first and never below `limits.valueChars`, marked `… [N chars]`, and when that is not enough the last fields are dropped and their labels listed. A tool with no schema, or one that lists no properties (and a card a plugin builds without `parameters`, such as the coding desk's), shows the JSON as before. The card is text, so every surface that shows `message` shows the fields; `approvalDetails` is unchanged.
Calling the helper outside `context.turns.run` or an agent-team turn, or after that turn finishes, throws `ReplyFileError`; direct standalone runtime calls have no reply collector.
Await work that produces files before returning from the tool.
A standalone isolated worker may wrap its complete awaited turn in `withReplyFiles(supported, run)` from the main entry.
`run` returns `Promise<TurnResult>`; the collector validates any returned files, includes accepted attachments only on success, and deactivates on success, failure, or throw.
The caller must deliver the returned `files` and must not open a fresh collector per tool to evade turn-wide limits.

| Case | Behavior |
|---|---|
| Successful final answer with no text | Files are posted without a placeholder text; a final answer with neither text nor files still fails in the Pi runtime |
| Stopped, timed-out, or failed turn | Accepted files are discarded; only the usual stopped or failure notice is posted |
| A tool fails but the model recovers and completes the turn | Files already accepted remain queued for the successful reply; a tool failure does not roll back earlier attachment calls |
| Unsupported surface | `ChatSurface.supportsFiles` must be `true`; absent or false makes attachment calls throw `ReplyFileError`, which Pi reports to the model as a tool error |
| Too many or too large files | At most 10 files per turn, 10 MiB (10,485,760 bytes) per file, and 50 MiB (52,428,800 bytes) in total across all tools; the exceeding call throws `ReplyFileError` without queuing that file |
| Invalid file | Empty bytes, non-`Uint8Array` data, empty filenames, names over 255 characters, paths, `.`/`..`, or control characters throw `ReplyFileError` |
| A surface rejects delivery | The reply path logs `reply not posted` or `agent reply not posted`; delivery may be partial, is not retried, and does not change the completed runtime result |

A surface declaring `supportsFiles: true` must deliver every `OutboundReply.files` entry with the reply's speaker identity, or reject with an error; its transport may impose stricter limits.
`SurfacePort.sendReply` also refuses direct file sends to a surface without that declaration instead of silently dropping files.
A replacement runtime may return `files` in its successful `TurnResult`; the turn path applies the same limits and capability check before posting.
Use either the helper or the result for each file: returning an already attached file queues a second copy, counted against the same limits.
A custom `ConversationTurnInput.reply(result)` receives `result.files` and owns their delivery instead of the default surface reply.
Test an attachment tool with an injected file-capable surface and inspect `harness.files` (see [`reply-files.test.ts`](../examples/reply-files.test.ts)); `runTool` itself posts nothing.

### `holdRules`, and a tool's `hold`: calls that wait for the owner

A held call is described to the owner, who approves or refuses it in Discord before the call runs.
A tool's `hold` returns the description for its own calls, and `holdRules` are rules over every tool call, asked in order until one describes the call.
Each rule needs a name, unique across plugins.
The [coding package source][coding-source] uses an owner hold for `repo_push`.

<!-- example: examples/holds.ts -->
```ts
import { definePlugin, defineTool } from "pi-roundtable";
import { Type } from "typebox";

/** Holds make a call wait for the owner's approval; the description is what the owner is asked to approve. */
export const cleanup = definePlugin({
	name: "cleanup",
	setup: () => ({
		tools: [
			defineTool({
				name: "file_delete",
				description: "Delete a file in the shared workspace.",
				parameters: Type.Object({ path: Type.String() }),
				minTier: "admin",
				// Returning text holds this call; returning undefined lets it run.
				hold: ({ path }) => `Delete ${path}`,
				run: ({ path }) => `Deleted ${path}.`,
			}),
		],
		// A rule sees every tool call, whoever defined the tool.
		holdRules: [
			{
				name: "cleanup-production",
				describe: (tool, input) =>
					JSON.stringify(input).includes("production")
						? `${tool} touches production`
						: undefined,
			},
		],
	}),
});
```
<!-- /example -->

#### A hold that looks things up

A hold may need something it must fetch as the speaker before it can describe the call, such as the display name of the entity an id stands for, read with the speaker's own credentials.
A tool's `hold` may then return a promise and takes the turn as a second argument: the `ToolTurn` its `run` receives, with the `speaker`, the `channel`, the `agent` and the `origin` of the turn that makes the call.

```ts
defineTool({
	name: "ticket_close",
	description: "Close a ticket.",
	parameters: Type.Object({ id: Type.String() }),
	minTier: "member",
	hold: async ({ id }, turn) => {
		const ticket = await tickets.get(id, turn.speaker, turn.signal);
		return `Close ticket ${ticket.title}`;
	},
	run: ({ id }) => tickets.close(id),
});
```

The gate awaits the description before it posts the card, so the card's bold line, the `action` of `ApprovalDetails` (the web chat's `approval.action`) and the held call all carry the fetched text.

- `turn.signal` aborts when the turn stops, or when the wait ends. A turn stopped while its description is awaited opens no card and holds nothing.
- The wait lasts `HOLD_DESCRIBE_TIMEOUT_MS` (10 seconds, exported from `pi-roundtable/kit`). A rejection, a throw or a timeout holds the call under a generic description (`run <tool>`, in the host's locale), never lets it run: the owner still sees the exact input on the card.
- Returning `undefined` after the lookup lets the call run, as for a hold that answers at once.
- Calls made together are held, and their cards opened, in the order they were made, each with its own description, whichever lookup returns first.
- The agent loop runs one tool call's checks after another's, so hold lookups are awaited one call at a time: a model message with N calls whose lookups all hang waits up to N × `HOLD_DESCRIBE_TIMEOUT_MS` before the last card. This holds in the confirming turn too, where an already approved call still waits for its lookup before it is released. Keep lookups fast and give them a short timeout of their own.
- A hold must change nothing: it may be called again for the same call, such as when the owner's confirming message makes the call again.
- A hold that declares only its arguments and answers at once is called as it always was. Where a host checks the hold with no turn, such as the `holds` of a test harness or a [precheck script](#precheck-scripts-prechecks-the-agent-writes)'s tool call, a hold that declares `turn` is not called; it is described as `run <tool>` and so counts as held.

A hold may also offer the owner's approval card a text to copy, such as the whole message a call would send, by answering `{ text, copy }` (the type `HoldDescription`: the description alone, or `{ text, copy?: { label?, text } }`) instead of the description:

```ts
hold: async ({ customer, body }, turn) => ({
	text: `Send a message to ${(await customers.get(customer, turn.speaker, turn.signal)).name}`,
	copy: { label: "Copy message", text: body },
}),
```

`text` is the description, with every behaviour above; `copy` goes to the gate's `ApprovalDetails.copy` for that call, so the Discord card gets the [copy button](#who-answers-a-prompt-promptscope) with all of its limits (the 20,000 character cap, the label, `discord.cardCopies`), and the web chat forwards it as `approval.copy`. It is part of the same answer, so a rejection, a throw or a timeout drops it with the description: the call is held under the generic description with no copy, and the exact input is still on the card. A `copy` whose `text` is not a non-empty string is left out and the call is still held. The copy is not kept with the held call (`HeldCall` has no copy), so a card the owner answers by a message after a restart has no button, and a host that shows no card, or that checks the hold with no turn, such as a precheck script's call, uses `text` and ignores `copy`. A hold that answers a plain string is unchanged. The copy is visible to anyone who sees the card, so it holds nothing they may not read.

#### Withdrawing a held call

A hold that no longer wants a call it held, because a newer request replaced it or its subject is gone, withdraws it by answering `{ text, supersede }` with an `AbortSignal` of its own and aborting the signal when the time comes (`HoldDescription.supersede`, beside `copy`; a tool's `hold` and a rule's `describeInTurn` both may):

```ts
const replaced = new AbortController();
hold: (args) => ({ text: `send ${args.to} the quote`, supersede: replaced.signal }),
// later, when a newer quote for the same customer replaces it:
replaced.abort("replaced by a newer quote");
```

Aborting does four things, whichever way the call was held, and the abort reason, when it is a text, is the footer the closed card shows (`withdrawalNote(signal, fallback)` gives the one-line text, cut to 200 characters; any other reason, and no reason, gives `fallback`):

- Its approval card closes: controls off and the footer instead of "answer whenever you are ready", **also after the turn stopped waiting** (the card then stays open for as long as the process runs, and now closes by itself). On Discord the message is edited; on the web chat the prompt closes with the outcome `withdrawn` and the reason as `note`. A card that arrives with the signal already aborted is not shown. A surface implements this through `ApprovalOptions.supersede`, which the contract checks (`describeSurfaceContract`: an approval its plugin withdraws resolves `cancelled` and closes, and one answered first stays answered).
- The held call is forgotten: it leaves the held actions (saved so, if it was held for a message), and an approval of the identical call that has not been spent yet, on the card late, or by a confirming message, no longer releases it. A repeated call is described by the hold anew.
- A turn still waiting on the card is told the call was withdrawn (progress reports `refused: "withdrawn"`), not that it was declined or stopped. It does not retry.
- A late answer to the closed card, or a press that was being checked when the signal aborted, answers nothing and starts no turn.

**One outcome.** Withdrawing and approving are the two ways a held call leaves "may run", and the first one wins. An approval that was answered before the abort stands: the call runs once, or has run, and the abort changes nothing, the card keeps its answered footer. An abort that came first wins whatever the card then reports, also on a surface that ignores `supersede`, since the gate decides, not the card. Aborting twice, after the call ran, or after the card was declined does nothing. A call approved late but not made yet is withdrawable until the call is made.

**Identical calls.** A held call is identified by its tool and its canonical input, as everywhere in the gate. Withdrawing a call therefore removes every identical call held for the conversation, including one that another hold (another tool's rule, or a second request from the same plugin) held with the same tool and input, and an approval that is waiting for it. A plugin that needs to withdraw one of two identical requests apart from the other gives the calls different inputs.

**Nothing leaks.** The gate listens to the signal only while the call can still run: from the hold until it is released, refused, or no longer held (the next turn that does not confirm it drops it); a gate that is dropped with its conversation stops listening. A signal that is never aborted keeps nothing alive after that.

**After a restart.** A signal does not survive one, so a withdrawal cannot reach a call held before it: the stored call stays held, a confirming message still releases it, and its card (open cards are in memory) is gone anyway. The hold is what decides then: it describes the repeated call again, and a hold that answers with an already aborted `supersede` refuses the call without opening a card, drops a confirmation of it, and tells the model it was withdrawn. That is how a plugin withdraws what a restart left held.

A rule of `holdRules` does the same with `describeInTurn(tool, input, context, turn)`, which may return a promise, and a `HoldDescription` as well as a string, and which the gate asks instead of `describe` in a turn.
`describe` is still required and is what a host without a turn sees. `holdChain(rules).inTurn(tool, input, context, turn)` asks the rules as a turn does, in order: each rule's `describeInTurn`, or its `describe` for a rule without one.

A rule whose verdict depends on the input, such as one that holds only a `delete` action, can also answer `mayHold(tool)`: whether it may hold some call of that tool. A rule with `approversInTurn` whose answer depends on the input can likewise answer `mayName(tool)`: whether it may name approvers for some call of that tool; without it the rule is taken to name approvers for every tool.
It is asked when the input is not known yet, as for a [precheck script](#precheck-scripts-prechecks-the-agent-writes)'s call whose arguments are computed when it runs; a rule without it is judged by `describe` with an empty input.
A rule whose held call stands for others can answer `approvalTier(tool, input, context)`: the lowest tier that may approve it when higher than the tool's own. The held call keeps it as `minTier`, and both its card and a confirming message require it. A card is answered, and a confirming message accepted, from the speaker whose turn held the call, when their tier is at least `minTier`, and from the owners where the conversation is shared ([who answers a prompt](#who-answers-a-prompt-promptscope)); nobody else in the channel may approve it. The held call records that speaker as `PendingConfirmation.speakerId` and their principal as `principalId`, so a confirming message from another identity of theirs counts after a restart too; a call held without them is the owners' to approve, and one held before 0.9, without a principal, is matched by `speakerId`.

#### Hearing that the card was declined

A hold that opened something of its own for the call, such as a notice that asks for the approval, closes it when the owner declines the card by answering `{ text, onDeclined }` (`HoldDescription.onDeclined`, beside `supersede`; a tool's `hold` and a rule's `describeInTurn` both may):

```ts
hold: (args) => {
	const notice = openNotice(`Send ${args.to} the quote?`);
	return { text: `send ${args.to} the quote`, onDeclined: () => notice.close() };
},
```

`onDeclined` is called once when the call's approval card is declined, whether the turn was still waiting on it or the owner declined after the turn stopped waiting (the call is refused either way, as before).
It is not called when the card is approved, goes unanswered or expires, is cancelled with the turn, or when the plugin withdrew the call with `supersede` first (the plugin did that itself), and a held call that a message does not confirm is simply dropped without it.
A hook belongs to the process that holds the card: a restart loses it with the card, so a plugin that must clean up after a restart does so when the hold describes the repeated call again.
What the hook throws or rejects with is ignored, and so is anything but a function.

#### A hold that makes its card the speaker's alone

By default the speaker whose turn made a held call may answer its card, and in a shared conversation so may every owner. A hold that wants only the speaker to press, such as one whose tool books something under the speaker's name, answers `{ text, approval: "speaker" }` (`HoldDescription.approval`, beside `copy` and `supersede`; a tool's `hold` and a rule's `describeInTurn` both may):

```ts
hold: async ({ draft }, turn) => ({ text: await summaryOf(draft, turn), approval: "speaker" }),
```

- Only the speaker answers the card: their principal, on any of their identities the surface knows, at the call's tier, checked again when they press. An owner's press is refused with the card's own line, the card stays open for the speaker, and the owner's decline is refused too. An owner who is the speaker answers as the speaker.
- It holds for a late press as well: a card answered after the turn stopped waiting is still the speaker's alone, so the turn that follows is started by the speaker.
- A speaker below the call's tier, a turn with no speaker, and a surface that cannot tell who the speaker is get `unavailable` at once, shown to no one, and the call stays held, as for any card nobody may answer. It never falls back to the owners.
- Combined with [approvers](#a-hold-that-names-its-approvers) the card is still the speaker's alone, and the runtime accepts the press only when the approvers name the speaker (or they are an owner); otherwise the call stays held.
- Only the original speaker may confirm by message, even after a restart.
  The same tier and approver rules apply, and another owner cannot use a late approval on the speaker's behalf.
  A surface must report the person who pressed the card through `approvedBy`, even in a private conversation.
  A tool that requires a press checks `turn.approvedPrompt` and `turn.approvedBy` in `run`: a confirming message sets no prompt id.
- While the request is pending, nobody else in that conversation can start the same call, even with automatic approval.
  The gate compares the tool and its input, ignoring the order of object keys.
  A different call has its own approval, and a later request never restarts the first call’s 24-hour clock.
- A host that judges replies itself calls `confirmationForSpeaker(pending, speaker, context.toolTiers, context.env.runner?.minTier)` from `pi-roundtable/kit` with the authenticated speaker.
  Skip the judge if the result is `undefined`.
  Otherwise check the host’s ordinary approval rules and send only the returned batch to the judge.
  If the reply confirms it, pass `confirmed: true` and `confirmedCalls: batch.calls` to the turn.
  A call waiting on a personal card stays out of the batch.
  `mayConfirmSpeakerHolds` still checks a whole batch: a false result rules out submitting it as a whole.
- Anything but `"speaker"` leaves the card as every card is. A surface implements this through `ApprovalOptions.speakerOnly`; the Discord cards and the web chat (whose prompts are its person's alone) honour it, and the contract checks it where a subject declares `speakerOnly`.

#### A hold that names its approvers

A held call is approved by the speaker whose turn made it, or by an owner where the conversation is shared. A tool whose call stands for someone else, such as a message sent under another person's name, can name who approves it instead:

```ts
defineTool({
	name: "customer_message_send",
	description: "Send a message to a customer.",
	parameters: Type.Object({ customer: Type.String(), text: Type.String() }),
	minTier: "member",
	hold: ({ customer }) => `Send a message to ${customer}`,
	approvers: async ({ customer }, turn) => owners.ofCustomer(customer, turn.signal),
	run: async ({ customer, text }, turn) => {
		const by = turn.approvedBy;
		// The runtime already releases the call only for a named principal or an owner; a tool that
		// sends under a name checks again, against its own set, and names the sender from the
		// principal, never from `by.name`, which is only what the person's account calls itself.
		if (!by || !(by.owner || (await owners.ofCustomer(customer, turn.signal)).includes(by.principalId)))
			throw new ToolRefusal("the message was not approved by one of the customer's approvers");
		return messages.send(customer, text, await people.displayName(by.principalId));
	},
});
```

`approvers(args, turn)` returns the principal ids that may approve this call. It is asked, as `hold` is, in the turn that makes the call, with the same `ToolTurn`, the same wait (`HOLD_DESCRIBE_TIMEOUT_MS`) and the same `turn.signal`, once for each call a rule holds; it must change nothing. A rule of `holdRules` does the same with `approversInTurn(tool, input, context, turn)`, and `holdChain(rules).approversInTurn(...)` leaves the principals every rule that names approvers names.

- The named principals approve the call **instead of the speaker**: the speaker whose turn made the call may not answer its card or confirm it by message unless they are named. Owners may still. This holds in every conversation, private or shared.
- Each named principal needs the call's tier (its tool's tier, or the `approvalTier` a rule gives it) when they answer, checked again then, and is accepted only on an identity of theirs the surface knows.
- An empty list leaves the owners alone. A rejection, a throw or a timeout of the lookup does the same: it never widens who may approve.
- In a [private conversation](#who-answers-a-prompt-promptscope) the person alone could answer, so the call is theirs only when they are named or an owner. Otherwise its card resolves `unavailable` at once, shown to no one, and a message confirming it is refused: the call stays held for the people who may approve it. A call above their tier resolves `unavailable` as without names.
- A held call that the speaker cannot approve, in a private conversation or in a shared one whose card expired or that has no prompts, is reported to the model as such: who may approve it by name (never by id), that this conversation cannot, and not to retry it or ask the speaker to confirm; in a shared conversation it asks a named approver or an owner to confirm in the channel. The names come from the runtime's principal lookup; where they cannot be read, the text says "the people named for it".
- The names are kept with the held call as `HeldCall.approverIds`, in the same record as `minTier`, so a message that confirms it after a restart is judged by them: from the speaker or an owner, as before, only when the call names none; otherwise from a named principal or an owner, and only when their tier now holds every held call. The runtime checks this whenever a turn is begun as an approval, so a plugin's own claim that starts a turn with `confirmed` cannot release a call whose approvers exclude its speaker: that call stays held, and the calls the speaker may approve run. A confirming message that holds several calls needs a person every one of them accepts. A row written before this, or by a version that does not know it, names nobody, which leaves the speaker as the approver.
- A call whose rules name no approvers is unchanged, and so is a call held where no turn is known, such as a [precheck script](#precheck-scripts-prechecks-the-agent-writes)'s call when it runs. Saving a script that calls a tool that names approvers is held too: the schedule tool's call is approved by the principals every such call in the script names, or by the owners alone where they cannot be read, or where the script computes a call's arguments and a rule may name approvers for its tool (`mayName`), since the names are not known until it runs.

`run` learns who approved: `turn.approvedBy` is `{ principalId, speakerId, name, owner? }` of the person who pressed the card, or whose message confirmed the call, and the same for a card answered after the turn stopped waiting. It is undefined for a call that was not held, and for a call a surface released without saying who (the web chat reports the answerer for speaker-only cards); a tool that must know the approver fails closed when it is undefined. `name` is the name the person's identity goes by on the surface, which they may change: look the sender up by `principalId`. `owner` is true when they approved as an owner. A surface reports it through `ApprovalOptions.approvedBy` of `Prompts.confirm`, and `LateAnswer.approvedBy`; for a call that names approvers it must, because the runtime accepts an approval from a named principal or an `owner` only: in a shared conversation an approval that does not say who gave it leaves the call held.

`run` also learns which card approved: `turn.approvedPrompt` is the id of the approval card whose answer released the call, for a tool that must show a client which approval it acts on (it passes it as `approval: { prompt }` in the options of `turn.client.call`). It is set when the person approved the held call on its card, in the turn that asked, or, for a card answered after that turn stopped waiting, in the later turn whose call that approval releases. It is undefined for a call that was not held; for one a message confirmed (no card was involved, and a restart keeps no cards); for one a surface released without a card id; and in a host with no turn, such as a precheck script's call. Discord's id is the one in the custom ids of its card buttons (`roundtable:card:<id>:yes`), the web chat's is the `id` of the `prompt` frame, and a surface reports it through `ApprovalOptions.approvedPrompt` of `Prompts.confirm` and `LateAnswer.prompt`. It comes from the surface, never from the model or the message text; a tool that needs it fails closed when it is undefined.

#### Hold classes and yolo mode

Every held call carries its **hold classes**: ids of the form `<rule>.<class>` that name why it is held. They are what yolo mode (below) judges, and they are recorded with the call as `HeldCall.holdClasses`, so they survive a restart. A rule reports them with `holdClasses(tool, input, context)`, which lists every reason the call is held, not only the first. **Report only classes that are safe to approve with no one looking: a rule that reports classes has opted its calls in to yolo mode**, which approves them unless the config cards them. A rule that reports none leaves its calls **unclassed**: they carry the rule's bare name (`mail` for a rule called `mail`) and yolo cards them, unless `autonomy.yolo.allow` lists that name. A tool's own `hold` is a rule named `tool:<name>`, so it is unclassed, and `autonomy.yolo.allow: ["tool:repo_push"]` approves a `repo_push` tool's calls. Every reported id must start with the rule's name and a dot; one that does not, such as another rule's id, leaves the call unclassed, as does a `holdClasses` that throws. A rule that stands for other rules' calls, as the one that holds saving a precheck script does, declares `relay: true` and may list their ids instead; its calls also carry `<rule>.relay`, so `autonomy.yolo.card: ["precheck-scripts"]` cards them. A rule name has no dot. The same holds for `HoldDescription.classes`, and a hold check built without `holdChain` has no classes: yolo cards its calls. A rule that describes a call in a turn may name the classes in the description instead: `{ text, classes: ["repo.push"] }` (`HoldDescription.classes`). When several rules hold one call, its classes are all of theirs, so one unclassed or carded rule cards it. `holdChain(rules)` reports them as `classesOf(tool, input, context)` and, with the description, as `inTurnWithClasses(...)` (`ClassedHold`), which also asks the rules after the first that holds the call; a hold check built without `holdChain` has none. A rule declared `yolo: "never"` is one yolo mode never approves: its calls carry the class `<rule>.yolo-never` whatever it reports, which yolo always cards, and the host refuses to start when `autonomy.yolo.allow` names the rule or one of its classes (a turn nobody can answer still fails its held call closed). `mcp-connectors` holds a connector's tool through such a rule, `mcp-hints`, when its server's hints mark it `destructiveHint: true` or `readOnlyHint: false`; `VirtualServer.hints` carries the hints. It holds every `connector_remove` call through another, `connector`, whose card names the connector and its host only.

**Yolo mode.** In a conversation whose `yolo` mode an owner switched on ([`MODES`](#conversation-modes-modes)), the server decides a held call before any card opens, and approves it without one only when **all** of these hold at that moment:

- the conversation's `yolo` mode is on (read when the call is held, so a card opened before the toggle stays open for a person to answer);
- the turn's speaker is an owner, and not the host's own principal (`SYSTEM_PRINCIPAL`), which webhook and report turns speak as;
- the call names no approvers and its card is not [the speaker's alone](#a-hold-that-makes-its-card-the-speakers-alone);
- the call has hold classes (a call held before this existed, or by a check without classes, is unknown and always asks), and none of them is carded.

A class is carded when it is listed in `autonomy.yolo.card`, when its rule's name is, when it is in `YOLO_CARDED_SHELL_CLASSES` (`pi-roundtable/kit`) and `autonomy.yolo.allow` does not list it, or when it is a rule's bare name (the call is unclassed) and `autonomy.yolo.allow` does not list that name. A class of the [runner's](#runner-a-container-for-the-shell-and-files-of-conversations-with-other-people) `runner-shell` rule is judged both as itself and as the shell class it stands for (`runner-shell.rm` as `shell.rm`), so an owner's runner commands in a yolo conversation go as the host's would, and the same `allow` and `card` entries reach them; a runner hold of a speaker below the owner is the speaker's alone, which yolo never answers. A class in both lists stays carded. Everything else is approved. So a plugin rule that reports no classes, such as Merlin's `google`, `discord` and `mc` rules or a tool's own `tool:repo_push` hold, asks on a card in yolo conversations until the config allows it by name.

Yolo approves only where there is a turn: a call decided outside one (none of the host's own paths does) is held as before. It covers eligible owner-attributed turns, including turns another agent starts with `message_agent` and turns a schedule starts for an owner's conversation.
Task turns, handoffs and turns the host's own principal speaks (webhooks, reports) never use yolo. Saving a precheck script through a schedule tool is classed by every held call the script makes, so yolo approves the save only if it would approve each of them (an inner call that is unclassed counts as its rule's bare name, and so does one whose arguments the script computes, besides its classes; a computed call of a classed tool counts as the bare name of its own rules, not of `precheck-scripts`); `autonomy.yolo.allow` listing `precheck-scripts` does not cover them, and `autonomy.yolo.card` listing it cards every such save. A redirect or `tee` target the shell cannot expand, such as `> $(printf /dev/sda)` or `> $DISK`, is `shell.disk`. The same holds for the targets of `>|`, `>& file`, `<>` and a `tee` behind a path or wrapper. A command substitution inside double quotes is judged like an unquoted one (inside single quotes it is text), so substitutions in a redirect or `tee` target card under yolo; this is a known cost of failing closed.

```ts
export default {
	autonomy: {
		yolo: {
			allow: ["shell.rm"], // yolo may also approve an rm outside the scratch roots
			card: ["shell.push", "tool:repo_push"], // never approve these, whatever the mode
		},
	},
} satisfies RoundtableConfig;
```

An approved call runs in the same turn. It is reported as approved by the speaker with `ApprovedBy.auto: "yolo"`, logged as `held call approved by yolo mode` (channel, tool, classes, principal) and told to `MODES.onAutoApproved` listeners. A message that confirms a held call works as before. A turn with no card surface is decided the same way, so an owner's own turn there goes on instead of holding the call.

#### Cards in a yolo conversation

Yolo mode still posts the two kinds of cards meant for a person, but neither stops autonomous work when no one answers:

- An `ask_user` card holds the turn `autonomy.yolo.questionGraceSeconds` at most (`5` to `600`, default `30`; `Autonomy.yolo.questionGraceMs`), passed to the surface as `PromptWait.graceMs`, so Discord and the web app wait that long instead of their own grace. Unanswered, the tool tells the model to keep working: go on with its recommended option, or its best judgment, and say in its reply what it assumed. The card stays open, and a later answer starts a new turn to correct course. Only a question that truly blocks (no safe choice without the answer, such as an irreversible or outward-facing step whose direction only the person can pick) may end the turn, after the work the answer does not affect is done. The turn's system prompt carries the same rule, so the model does not end a yolo turn with a question either.
- The timeout card waits `autonomy.yolo.timeoutCardSeconds` (`10` to `3600`, default `60`; `Autonomy.yolo.timeoutCardGraceMs`), says that with no answer the turn keeps going, and, unanswered, extends the turn as **Continue** would; its closed card says it continued automatically, and the log says `yolo mode continued the turn; the timeout card went unanswered`. The extensions stop at `autonomy.longRunning.maxSeconds` of work: there the card is the usual one and no answer stops the turn. **Cancel** still stops it. Long-running mode, which extends without a card, is unchanged.

The mode is read when the card is asked for, so a toggle applies to the next card. While the host stops, `ask_user` posts no card and reports a waiting one lost, in yolo as outside it. Outside yolo nothing changes.

**Plain `git push` and writes outside the workspace are approved under yolo**, because they are the non-destructive shell classes (`shell.push`, `shell.write`). A plain push to `main` deploys wherever a push to `main` deploys. To keep it behind a card, put `shell.push` in `autonomy.yolo.card`; to keep every write outside the roots behind one, put `shell.write` there.

#### The shell rule

`shellHoldRule` in `pi-roundtable/kit` judges the agents' `bash`, `write`, `edit` and `read` calls (a `read` only for a secret file); the agent server links it, and a session without a workspace has no shell.
A session the [runner](#runner-a-container-for-the-shell-and-files-of-conversations-with-other-people) serves is judged first by the core's `runner-shell` rule: the same judgement with the runner's workspace and scratch dir as the roots, under classes named `runner-shell.<class>`, on a card that is the speaker's alone when the speaker is not an owner. What follows describes the host's shell; the scratch dir below is not the runner's.
Its scratch roots are the shared workspace (`HoldContext.workspace`) and the scratch dir (`HoldContext.scratchDir`).
The scratch dir is the config's `scratchDir`, by default `<os temp dir>/<discord.rootCommand>-scratch` (such as `/tmp/roundtable-scratch`); the agent server creates it with mode 0700 at startup and refuses one that is a symlink or another user's, and the agents' `bash` runs with `TMPDIR` pointing to it, so tools that read `TMPDIR` and GNU `mktemp` write there. macOS's BSD `mktemp` ignores `TMPDIR` for a bare `mktemp`; `mktemp -p "$TMPDIR"` works with both, and the agents' prompt tells them to use it.
`AgentSessions.scratchDir` carries it to a runtime, and the agents' prompt tells them to write temporary files there, and to show a file with `attach_file` or a `discord_send_message` file `path` rather than reading an image or base64-encoding it.

- A `>`, `>>` or `tee` target, and a `write` or `edit` path, inside a scratch root run; anything else, the rest of `/tmp` included, is held.
- An `rm` runs when every operand resolves inside a scratch root and none is a root itself or `/`. Operands resolve after the variables assigned earlier in the same command line (`NAME=value` and `export NAME=value` with literal values; `$TMPDIR` is the scratch dir and `$HOME` the service user's home), from the directory of the last `cd`, through `..` and, for paths that exist, symlinks, so a link out of a root is held. A glob is judged by its directory part. A command substitution, an unknown variable, `~user`, an `rm` without operands, and `xargs rm` are held.
- `sudo`, `kill`, `dd`, `mkfs` and the other programs held whatever their arguments stay held, as do service, container, firewall and package changes, `git reset --hard`, and `gh` writes.
- `git push` is held, `force-pushes` for a force push and otherwise as a push to GitHub.

The rule reports the class of **every** held command in the line, including those inside `bash -c`, so a harmless write cannot hide a `sudo` behind it (`echo x > /etc/f; sudo ls` is `shell.write` and `shell.privilege`):

| Class | Held for |
|---|---|
| `shell.privilege` | `sudo`, `su`, `doas` |
| `shell.disk` | `dd`, `mkfs*`, a redirect or `tee` to a device node such as `/dev/sda` (`/dev/null` runs) |
| `shell.power` | `shutdown`, `reboot`, `poweroff`, `halt` |
| `shell.kill` | `kill` and the name-matching killers |
| `shell.rm` | an `rm` outside the scratch roots, or one the line cannot resolve |
| `shell.write` | a redirect, `tee`, `write` or `edit` outside the scratch roots |
| `shell.service` | `systemctl` and `service` changes |
| `shell.docker` | stopping, removing or pruning containers, images and volumes; `docker compose down`; `docker run`, `exec`, `create` and `cp` (also under `docker container` and `docker compose run`, `exec`, `cp`), which run commands or copy files as the daemon's root |
| `shell.firewall` | `ufw`, `iptables`, `ip6tables`, `nft` changes |
| `shell.packages` | `apt`, `apt-get`, `snap`, `dpkg` installs and removals |
| `shell.push` | a plain `git push` the push policy holds |
| `shell.force-push` | a forced push, and a push that deletes, mirrors or prunes refs (`+` or `:` refspec, `--delete`, `--mirror`, `--prune`) |
| `shell.reset-hard` | `git reset --hard` |
| `shell.gh` | `gh` writes |
| `shell.crontab` | `crontab -r` |
| `shell.secret-read` | printing the environment (`env` or `printenv` with no command to run, `export` or `export -p`, `declare -p`, `declare -x` and `typeset` with no names, `set` alone, `compgen -e`), a file reader (`cat`, `less`, `head`, `tail`, `grep`, `sed`, `awk`, `base64`, `xxd`, `cp`, `tar`, `zip`, `curl -d @`/`-F @`/`--data-binary @`/`-T`, and the like) or a `<` redirect of a secret file (`DEFAULT_SECRET_PATHS` and the rule's `secretPaths`), Pi's `read` tool on one, `gh auth token`, `gh auth status -t`/`--show-token`, `git credential`, and `git config` reading `credential.*` or listing everything |
| `shell.unreadable` | a line the rule cannot read to the end, so it cannot rule out a destructive command: longer than 200,000 characters, nested deeper than 48 levels, a here-document or `case` it cannot place, a script built at run time (`eval`, `bash -c` of a variable or a substitution), a shell that reads a script the line does not show as a word (`echo x \| bash`, a here-document or here-string for a shell, `source <(…)`, `. /dev/stdin`, a file the line wrote earlier and then runs, anything `xargs` fills in), `env -S`, a builtin's subscript that runs a substitution (`declare 'a[$(x)]=1'`), `PS4`, `PROMPT_COMMAND` and the other variables that run a command, or a rule that failed while judging |

The rule reads a line the way bash does, so text that only looks like a command stays unheld and text that runs is judged: quotes (`'…'`, `"…"`, `$'…'`, where a backslash escapes the next character), `$(…)` and backticks at any depth, `${…}`, comments (a `)` or a quote in one means nothing), here-document bodies up to their delimiter line (an unquoted body is still searched for substitutions, a quoted one is not), `case` patterns, arithmetic (`$((1<<2))` is a shift), line continuations, leading keywords (`then sudo ls`, `do rm -rf /x`), a descriptor before the command (`3>&1 sudo ls`), `eval`, `bash -c` (also `-ec`), and `find -exec`. Where it cannot tell, it holds the whole line as `shell.unreadable` instead of guessing; an error inside the rule also holds the call. So does a command whose name is a brace expansion, a pattern or a variable the line did not set to a literal (`{sudo,ls}`, `/usr/bin/su*`, `$cmd args`). The rule names programs it knows; a wrapper it does not list (`flock`, `chroot`, `ssh host`) runs its command unjudged. Known gaps: words in arithmetic (`$(( ))`, `(( ))`) are not commands, but a `$(` or backtick inside them is judged. A `bash -c` script is held whole only when the outer shell expands a substitution in it; a single-quoted script is judged like a line. `trap` scripts are judged. `alias NAME=…`, an assignment to `PROMPT_COMMAND`, `PS0`–`PS4`, `BASH_ENV`, `ENV` or `SHELLOPTS`, and `${x@P}` are held as `shell.unreadable`, because bash runs their value later. A line that evaluates arithmetic and also holds a literal `$(` or backtick (`x='a[$(cmd)]'; echo $((x))`) is held as `shell.unreadable`, so `echo '$(date)'; echo $((1 + 2))` is held too. Not followed: array subscripts and `printf -v` that evaluate a value, `source` of a file that defines aliases or traps, and a command run by a program the rule does not list.

The rule follows the variables a line assigns one after another, but bash may skip an assignment (`false && x=ls`, `(V=1)`, a branch not taken) or bind a name where the rule does not look (a loop, `read`, `declare`, `eval`, a function). So a variable the line itself binds is unknown as the name of a command or a script (`x=ls; $x -la` is held as `shell.unreadable`, besides the class of what it would run), and a variable it writes more than once is unknown everywhere, an `rm` operand included; `$HOME` and `$TMPDIR` keep their values.

The rule's one promise (if bash runs a held command, the line is held) is tested against real bash, under `src/core/modules/host-shell/`:

- `shell-policy.differential.test.ts` runs a hand-written corpus of lines in bash 3.2 and 5 on a `PATH` that holds only stubs. The stub `sudo` creates a marker file, the wrappers (`env`, `nice`, `timeout`, `xargs`, `find -exec`, `bash -c`, ...) run the program they are given, and nothing else exists, so nothing destructive runs. Every line that creates the marker must be held.
- `shell-policy.fuzz.test.ts` does the same with generated lines: `shell-fuzz-grammar.ts` composes random lines from the grammar of bash (every quoting kind, escapes, `;` `&&` `||` `|` `&` and newlines including CRLF, subshells, groups, arithmetic, command and process substitution, backticks, here-documents and here-strings with every delimiter form, `case`, `for`, `while`, `until`, `select`, `if`, functions, `coproc`, aliases, redirections, comments, line continuations, `!` and `time`, wrappers, `trap`, `eval`, `bash -c`, brace and parameter expansions) and plants `sudo marker` at random places in many spellings. A line that creates the marker but is not held fails the test and is printed with its seed. It also reports how many lines of everyday commands and of harmless lines over the whole grammar the rule holds (false positives, which are reported and never fail the test).

```sh
bun test src/core/modules/host-shell/shell-policy.fuzz.test.ts                    # 2,000 lines from seed 1, about a minute
ROUNDTABLE_SHELL_FUZZ=100000 bun test src/core/modules/host-shell/shell-policy.fuzz.test.ts   # a long run
ROUNDTABLE_SHELL_FUZZ=1 ROUNDTABLE_SHELL_FUZZ_BASE=<seed> bun test src/core/modules/host-shell/shell-policy.fuzz.test.ts   # one line again
```

`ROUNDTABLE_SHELL_FUZZ` is the number of lines, `ROUNDTABLE_SHELL_FUZZ_BASE` the first seed (the others follow it) and `ROUNDTABLE_SHELL_FUZZ_JOBS` how many bash processes run at once (up to six by default; use `1` on a busy machine); a line is a function of its seed alone. Each line runs in a process group of its own, killed as a whole after 5 seconds or when the line ends, with a cap on the user's processes. A line the fuzz finds goes into the hand corpus, minimized, so the fix stays tested without the generator.

Yolo mode never approves these unless `autonomy.yolo.allow` lists them: `YOLO_CARDED_SHELL_CLASSES` is every class above except `shell.write` and `shell.push`; that includes `shell.unreadable` and `shell.secret-read`.

`shellHoldRuleFor({ ownPushOwners?, heldPushRepos?, secretPaths? })` (its options are the type `ShellPolicy`, which extends `PushPolicy`) is the same rule with plain pushes to the owner's own repositories let through; `shellHoldRule` is `shellHoldRuleFor()`, which holds every push.
`secretPaths` adds globs to `DEFAULT_SECRET_PATHS` (`/proc/*/environ`, `*.env`, `*.vault-key`, `.env*` but `.env.example`, `.env.sample` and `.env.template`, `~/.ssh/**`, `~/.config/gh/**`, `.git-credentials`, `.netrc`, `.pgpass`, `~/.pi/**/auth.json`, and `auth.json` in `PI_CODING_AGENT_DIR`): a glob with no `/` matches a file name anywhere, `~/` is the home directory, `*` stays within a directory, `**` crosses them, a trailing `/**` takes the directory too, and a leading `!` lets a match run.
The rule matches the paths a command line names; a program it does not list as a reader (`python3 -c 'open(".env")'`), a variable it cannot follow, or a glob in a directory part is not caught. See [the agents' shell environment](#the-agents-shell-environment) for what keeps secrets out of the shell in the first place.
A push runs without a hold when all of these hold:

- it does not force (`-f`, `--force*`, a `+` refspec), delete (`--delete`, `-d`, a `:ref` refspec), or push tags or more than its refs (`--tags`, `--follow-tags`, `--mirror`, `--all`, `--prune`), takes no other option than `-u`, `-q`, `-v`, `-n`, `--no-verify`, `--atomic`, `--porcelain`, `--progress` and `-o`, and names no `refs/tags/…` ref or local tag;
- the repository directory is known: `git -C <dir>`, else the last `cd` in the command line, else the workspace; a line with a subshell or `||` does not follow its `cd`;
- every push URL of the remote (the named one, default `origin`, read with `git remote get-url --push --all` with a short timeout and no shell; or a URL given in its place) is a GitHub repository, https or ssh, whose owner is in `ownPushOwners` and whose `owner/repo` is not in `heldPushRepos`.

Git's `-c`, `--git-dir` and `--work-tree`, a `GIT_*` variable before `git`, and any failure to read the remote keep the push held.

```ts
import { shellHoldRuleFor } from "pi-roundtable/kit";

const shell = shellHoldRuleFor({
	ownPushOwners: ["octocat"],
	heldPushRepos: ["octocat/deployed-app"],
});
```

#### The agents' shell environment

The agents' `bash` does not inherit the host process's environment.
It gets the names in `SHELL_ENV_NAMES` (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LANGUAGE`, `LC_*`, `TZ`, `TERM`, `TMPDIR`, the proxy variables in both cases, `SSL_CERT_FILE`, `SSL_CERT_DIR`, and Pi's `PI_*` session names), and what the host's `shellEnv` adds: `pass`, more host variables by name (a trailing `*` matches a prefix), and `set`, fixed values that win.
Without `pass` it is `DEFAULT_SHELL_PASS`, empty: no host secret reaches the shell, `GH_TOKEN` included.
A secret the host needs (a bot token, a model login, `DATABASE_URL`, `GH_TOKEN`) stays in the host process; give a shell one only by naming it, for example a token for `gh` and a `git push` through `gh auth git-credential`, preferably a narrower one than the host's in `set`:

```ts
export default {
	// ...
	shellEnv: { pass: ["GH_TOKEN", "SOME_CLI_KEY"], set: { GIT_PAGER: "cat" } },
} satisfies RoundtableConfig;
```

A host composed by hand sets the same object as `RoundtableOptions.environment.shellEnv` (type `ShellEnvConfig`); plugins read it as `context.env.shellEnv` and give it to the shells they run, as the coding plugin's workers do.
`childEnv(source, { pass?, set? })` (`pi-roundtable/kit`) builds such an environment for any child process: a plugin that spawns a tool needing a secret passes that one secret, to that tool only.

Before a tool's result enters the model's context, `maskSecrets` replaces each value of a host variable whose name `SECRET_NAME` matches (`TOKEN`, `SECRET`, `KEY`, `PASS`, `PASSWORD`, `DATABASE_URL`, `JWT`, `CREDENTIAL`, any case) and that is at least 8 characters with `****`; every session runs `secretMaskExtension()` after the other extensions' `tool_result` handlers.

None of this is a sandbox. The shell runs as the host's user, so a determined command reads what that user can: `/proc/<host pid>/environ`, a file the rule does not know, a token in a program's memory. The whitelist, the `shell.secret-read` hold and the mask stop casual and accidental leaks. To keep secrets from the agents, run their shells under a dedicated account without the `docker` group (membership in it equals root), use the sandbox package, or set [`runner`](#runner-a-container-for-the-shell-and-files-of-conversations-with-other-people), whose commands get none of this environment: only `PATH`, `HOME`, `TMPDIR`, `LANG` and `TERM`, in a container with no network, and `shellEnv` does not reach them. The owners' own conversations (direct messages, and agent rooms only owners reach) still run on the host.

### `PROMPTS`: prompt texts the owner edits

A prompt that comes from a file or the configuration can be made editable by the owner without touching the file.
Register a document during `setup`; read its text with `text()` whenever you build a prompt:

```ts
import { definePlugin, PROMPTS } from "pi-roundtable";

export const persona = definePlugin({
	name: "persona",
	setup: ({ services }) => {
		const merlin = services.get(PROMPTS).register({
			id: "merlin",
			label: "Merlin's prompt",
			description: "Who Merlin is in the owner's conversations.",
			default: () => readFileSync("persona/merlin.md", "utf8"),
		});
		return { personas: [{ kind: "owner", prompt: () => merlin.text() }] };
	},
});
```

- `default` is the file version: a string, or a function called at each read so a default that follows a file is current. The id is 1 to 32 lowercase letters, digits and hyphens; a repeated or unusable id is an `AgentError`, and so is a function `default` that throws when the document is registered, so the host does not start with it. `maxChars` defaults to 20,000.
- The core registers `shared` (`prompts.shared`, the base every agent's prompt starts with) and `guest` (`prompts.guest`, used when the speaker is not the owner). A plugin's own documents are registered by that plugin; the plugin that registers them is set up after `prompts`, so it can `get` the service.
- **The override.** `set(id, text, by, base?)` stores the owner's text in PostgreSQL (`prompt_overrides`, with `prompt_history` beside it; both are additive migrations). While an override is set it wins over the file version, and it is read at every turn, so a change applies from the next turn without a restart. `revert(id, by, base?)` drops it and the file version is back. Text equal to the file version reverts instead of storing a copy. A document has `text`, `fileText`, `overridden`, `differs` (set and not equal to the file) and `override: { by, at }`.
- **Edits from a stale view.** `base` is the text the change was edited from. When it is given, it is compared with the text in force inside the write queue, where the write takes its turn, so two saves from the same text give one write; the other is refused with `PromptConflictError`, whose `current` is the document as it is now. A call without `base` writes as before.
- **A file that stops reading.** When a function `default` throws later (the file was removed), nothing quietly carries on with an old text: `text(id)` throws an `AgentError` naming the document unless an override is set, and logs an error with the document's id; the persona or agent prompt that asked stops the run it was read for (an error in the log, the turn gets no reply) instead of running with the text it was built with, or with none. `list()` and `get()` still answer for every document: the broken one has `broken` (the reason), an empty `fileText` and `differs: false`, and `set` and `revert` refuse it until the file reads again.
- **History.** `history(id, limit?)` lists each change newest first: `action` (`set` or `revert`), `text`, the `previous` text, `by` and `at`. An agent's own prompt keeps the same kind of history through `AgentTeam.promptHistory(name)`; `AgentTeam.update(name, change, by?)` records `by`. A directory agent has no override layer: its stored row is the source, and a seed does not overwrite an existing row.
- **On by default.** The override layer is always on, because nothing is overridden until the owner saves one and the file stays the default. The host logs one warning per document that differs from its file version when it starts, naming who set it and when, and the web app shows a "differs from the file version" badge. Deleting the rows (or using **Revert to the file version**) returns the host to its files.
- `PromptDocuments.set` and `revert` do not check who calls: the owner-only check belongs to the caller, as the web app's routes do it.

### `prompt`: text added to every agent turn

Each section's `build` gets the agent, the speaker (undefined between turns), and the turn's scope.
What it returns is added after the core's prompt, separated by a blank line, in plugin order; returning `undefined` or empty text adds nothing.

<!-- example: examples/prompt.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/** A prompt section is text added after the core's prompt in every agent turn; return undefined to add nothing. */
export const houseRules = definePlugin({
	name: "house-rules",
	setup: () => ({
		prompt: [
			{
				name: "house-rules",
				build: ({ agent, speaker }) =>
					[
						`House rules for ${agent.displayName}: answer in the language you were asked in.`,
						speaker ? `You are talking with ${speaker.name}.` : undefined,
					]
						.filter((line) => line !== undefined)
						.join(" "),
			},
		],
	}),
});
```
<!-- /example -->

A test builds a section the way a turn does: `section.build({ agent, speaker, scope })` takes the agent's `name` and `displayName`, the speaker or `undefined`, and the scope (`name`, `session`, `home`), and returns the text that would be added.

<!-- example: examples/prompt.test.ts -->
```ts
import { expect, test } from "bun:test";
import { testPlugin } from "pi-roundtable/testing";
import { houseRules } from "./prompt.ts";

test("the section names the agent, and the speaker when there is one", async () => {
	const harness = await testPlugin(houseRules);
	const section = harness.contribution.prompt?.[0];
	const scope = {
		name: "guide",
		session: "discord:1",
		home: "discord:1",
	} as const;
	const agent = { name: "guide", displayName: "Guide" };
	expect(section?.build({ agent, speaker: undefined, scope })).toBe(
		"House rules for Guide: answer in the language you were asked in.",
	);
	expect(
		section?.build({
			agent,
			speaker: { id: "1", name: "Ada", tier: "member", principalId: "1" },
			scope,
		}),
	).toContain("You are talking with Ada.");
	await harness.stop();
});
```
<!-- /example -->

### `seeds`: agents created on the first start

A seed has a name, a display name, a prompt, and a prompt for drawing its avatar.
On the first start, the host creates agents that aren't stored yet and leaves existing agents unchanged.
You can edit them in Discord afterwards.
`agents` in `roundtable.config.ts` is the same list, for your own team.

<!-- example: examples/seeds.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/** Seeds are agents created on the first start; an agent already stored is never overwritten, so edit it in Discord afterwards. */
export const library = definePlugin({
	name: "library",
	setup: () => ({
		seeds: [
			{
				name: "librarian",
				displayName: "Librarian",
				prompt:
					"You keep the team's reading list. Answer briefly and cite what you were given.",
				character: { class: "scholar", palette: "azure" },
			},
		],
	}),
});
```
<!-- /example -->

### `helperKinds`: built-in helpers for a job

A helper kind is a built-in entry of `helper_preset_list` that your plugin serves.
A knight hands it a task with `helper_create`, and your plugin does the work as a job.
No temporary agent is made, so there is no room, prompt, model or session.
The core handles the listing, the limits, the cards and the way the report gets back.

Use a kind when the work outlasts a tool call, such as a queued build or a browser job, and ends with one report.
Use a [tool](#tools-what-agents-can-call) when the answer comes back at once.
Use a preset when a temp knight with its own prompt and the ordinary tools can do the work.

```ts
import {
	type HelperJob,
	type HelperKind,
	type HelperRun,
	type RoundtablePlugin,
	SYSTEM_PRINCIPAL,
	ToolRefusal,
} from "pi-roundtable";

/** Your own worker. It keeps its jobs where a restart does not lose them. */
interface Desk {
	/** Records and starts the job; does nothing when the id is already known. */
	begin(job: HelperJob): Promise<void>;
	/** Resolves when the job ends, on this host or another. Never rejects. */
	report(id: string): HelperRun["report"];
	cancel(id: string): Promise<void>;
}

export function deskPlugin(desk: Desk): RoundtablePlugin {
	const kind: HelperKind = {
		name: "research-desk",
		displayName: "Research desk",
		about: "Looks a question up and reports what it finds.",
		guide: "Give the question as task. The answer is a short report.",
		admits: ({ speaker, via, provenance }) =>
			speaker.tier === "owner" &&
			speaker.principalId !== SYSTEM_PRINCIPAL &&
			(via === "task" || !provenance),
		async start(job) {
			if (job.on !== undefined) throw new ToolRefusal("Leave on out.");
			await desk.begin(job);
			return {
				report: desk.report(job.id),
				stop: () => desk.cancel(job.id),
			};
		},
	};
	return { name: "research-desk", setup: () => ({ helperKinds: [kind] }) };
}
```

`HelperKind`:

| Field | What it is |
|---|---|
| `name` | 1 to 32 lowercase letters, digits or dashes; two plugins cannot use one name |
| `displayName`, `about` | The name on cards and the line in the list of presets |
| `guide` | What `helper_preset_list` shows for the name: what to give as `task` and `on`, and what comes back |
| `admits(turn)` | Whether this turn may see and use the kind. It gets `speaker`, `via` (`"room"` or `"task"`) and `provenance` |
| `start(job)` | Checks and begins the job and returns a `HelperRun`. Throw `ToolRefusal` to refuse before anything starts |
| `private` | See [private reports](#private-reports) |

`HelperJob` carries `id` (a UUID made by the core), `knight` (`name`, `displayName`), `speaker` (taken from the turn, never from a tool argument), `via`, `provenance?`, `task` (at most 4,000 characters) and `on?` (at most 200).
`HelperRun` has `report`, which resolves once with `{ ok, text, outcome? }`, also on failure or cancellation, and `stop()`.
Set `outcome` to `"stopped"` when the owner stopped the job, `"waiting"` when the owner needs to review the result, or `"question"` when the helper has a question for the owner.
The core passes only these three values to a room card, and only if the owner who asked is the card's sole reader when it is posted.

`start` has 4 seconds, so keep the work in `report`.
The core can call `start` again with the same `job.id`: after a restart, or when another host takes over a job whose host stopped renewing it.
Attach to the job you already started and do not begin it again.

#### Calling a kind

The call is `helper_create { preset, task, on? }`; any other field is refused.
`on` exists only on a host with a kind, and says which of the kind's things the task is about.
The `guide` tells the knight what to put there, for instance the id of an earlier piece of work to continue it.

In a room, the tool answers with a handle such as `research-desk#3`, and the knight ends its turn.
The report comes back as a new turn in the same conversation, marked as not the user's words or approval, also after a restart.
In a task, the call waits and returns the report itself, with no cards.

A working job counts toward `helpers.perParent` and `helpers.perHost`.
At a limit, a room call archives the knight's oldest finished temp knight, and a task call is refused.
A room call also counts toward the 40 helper messages of one chain.

#### Private reports

With `private: true`, the report is sealed like the result of a [private tool](#keep-a-tools-calls-to-one-person-private): in a task, the result of `helper_create`; in a room, the text that starts the follow-up turn.
The turn that receives it reads it, and other people's later turns do not.
What the knight writes in its reply reaches everyone in the room.

A private kind's cards never show the report text.
In a shared room they say `At work.` for the request and `Done.` or `Not done.` for the result, with no `outcome`.
If the owner who asked is the only reader, the request card shows the task and the result card can carry `outcome`.
The core checks each card separately: the conversation must be private to that owner, or the room must be for owners only and the host must have just that one owner.

#### Stopping

The core calls `stop()` when the knight names the handle in `helper_end`, when the knight is archived, and when the task call is stopped or cancelled.
It also calls it when a shutdown leaves the person's message to be asked again, so that the repeated turn does not do the work twice.
An ordinary host shutdown does not call it, and neither does stopping the room turn that dispatched the job.
`helper_end` with `"finished"` leaves working jobs running and names them.
No report follows a stopped job. If the room got a `sent` card and the knight still sits there, the core posts a `failed` card without starting a turn. For a private kind the card says “Not done.”
`stop()` has under a second before the core goes on without it.

#### Who never reaches a kind

Temp knights and group seats are refused, and `helpers: false` offers no kinds.
The core does not refuse a turn that others handed over: it sets `provenance` to `"handoff"`, and `admits` decides.
Refuse it for `via: "room"` unless the kind may act for a [handed-over request](#hand-a-request-or-report-to-an-agent).
In a task, `"handoff"` can be the ledger's own start.

A kind's name is reserved: `helper_preset_set` refuses it, and a preset saved earlier under it is used as `<agent>/<name>`.

### `events`: hear what the core does

| Handler | Runs when |
|---|---|
| `serviceStarted(event)` | A service's `startInBackground` ended: `event` is `{ plugin, service, outcome }`, and `outcome` is `"ready"` or `"failed"`; the rest of the process runs either way |
| `turnStarted(turn)` | An agent's turn began, or a turn run through `context.turns` |
| `turnEnded(turn)` | The turn ended; `turn.result` is `"ok"`, `"failed"`, or `"stopped"` |
| `turnProgress(event)` | A turn run through `context.turns` wrote text or ran a tool, between its start and its end: `event` is the turn's fields and `progress`, a `TurnProgress` (see the surface's `progress` below); a runtime without live progress reports none |
| `changed()` | The team changed: an agent or group was created, edited, arranged, archived, or started over |
| `action(event)` | A plugin reported something a person did through its surface with `context.events.action?.(...)`: `event` is `{ kind, actor, principalId, channel?, ok, at }`, with `kind` in the reporting plugin's own words (a support inbox says `"assign"`, `"reply"` or `"close"`), `actor` the `Speaker.id`, and `channel` a `ChannelKey` or a `page:<name>`. It carries no content. The core reports none itself; a plugin hears the others' |
| `memberJoined(event)` | Someone joined the Discord server: `event` is `{ surface: "discord", guildId, userId, bot }`. Reported only when the host's `discord.memberEvents` is on, which asks Discord for the privileged Server Members intent; otherwise never. A plugin that needs it says so in its own setup notes. Read the member's roles and give or take roles with `DISCORD.poster` ([Member roles](#member-roles)) |
| `shutdown(left)` | The shutdown drain ended, before any service stops; `left` lists the work it gave up on |

The host logs errors thrown by a handler and continues running the others.

<!-- example: examples/events.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/** Handlers hear what the core does. One that throws is logged and never stops the others. */
export function turnLog(lines: string[]) {
	return definePlugin({
		name: "turn-log",
		setup: () => ({
			events: {
				turnStarted: (turn) => {
					lines.push(`${turn.agent ?? turn.kind} started`);
				},
				turnEnded: (turn) => {
					lines.push(`${turn.agent ?? turn.kind} ${turn.result}`);
				},
				changed: () => {
					lines.push("team changed");
				},
				// The drain is over, and no service has stopped yet.
				shutdown: (left) => {
					lines.push(`shutdown, ${left.length} unfinished`);
				},
			},
		}),
	});
}
```
<!-- /example -->

`serviceStarted` names the plugin and the service.
When the agent server's team is up, with its places made and checked, it reports `AGENT_SERVER_PLUGIN` and `AGENT_TEAM_SERVICE` (`"agent-server"` and `"team"`) with `outcome === "ready"`. The Discord plugin starts the dashboard message on that event, so the dashboard comes after it.
Wait for that event to do something that needs the team running, such as posting a notice.

A turn event has a `kind`: `"agent"` for an agent's turn, else the kind the turn ran as (`"study"` in the example below).
`agent` is the agent's name and is absent for a turn of another kind.
In a test, call the handler with the payload the core sends.
A turn is `{ agent, kind, channel, speaker }`, plus `group` for a member's turn in a group.
`turnEnded` adds `result`, `changed` takes nothing, and `shutdown` takes the list of unfinished work.
`harness.stop()` delivers an empty list.

<!-- example: examples/events.test.ts -->
```ts
import { expect, test } from "bun:test";
import { testPlugin } from "pi-roundtable/testing";
import { turnLog } from "./events.ts";

test("the handlers record a turn, a team change, and the shutdown", async () => {
	const lines: string[] = [];
	const harness = await testPlugin(turnLog(lines));
	const { events } = harness.contribution;
	// The harness does not deliver the core's events: call the handlers with the payload the core sends.
	const turn = {
		agent: "guide",
		kind: "agent",
		channel: "discord:1",
		speaker: undefined,
	} as const;
	await events?.turnStarted?.(turn);
	await events?.turnEnded?.({ ...turn, result: "ok" });
	await events?.changed?.();
	// stop() delivers shutdown(left) with an empty list, then stops the services.
	await harness.stop();
	expect(lines).toEqual([
		"guide started",
		"guide ok",
		"team changed",
		"shutdown, 0 unfinished",
	]);
});
```
<!-- /example -->

### `services`: long-lived parts

A service has a name and optional `start`, `stop`, and `busy`.
Services start once everything is set up and stop in reverse order.
`busy` lists the work still running, one entry each; a shutdown waits until every service's list is empty, for at most the drain limit (three minutes by default, `drainSeconds` in the config), so a deploy rarely cuts work short.
`beginDrain`, when the service has it, is called once as the shutdown begins to wait, before `busy` is first read: from then on the service starts no work of its own, such as a queued task.
At the drain limit the host calls `abort` once on each service that implements it and still lists work in `busy`.
Ask that work to stop gently and return `true` if it needs time to finish, even if it is already stopping or only cleanup remains.
A `true` result asks the host to wait up to `drain.abortGraceMs` for `busy` to empty before calling `stop`.
A report that work sends as it ends goes through `context.queue.finishing(task)` (absent on a host that predates it; call the task directly then): a queue task started inside it is admitted although the host is shutting down, until the drain ends. The report's own turn runs, but what it spawns does not: a queue task that task starts is refused, and a transient task (`runTask`) is refused as long as `context.queue.draining` reads true, which `finishing` does not mask.
The host adds its own channel queue to that wait, so a surface that queues its turns through `context.queue` needs no `busy` for them.

A service may also have `startInBackground`.
After all the `start`s finish and the HTTP listeners open, the host runs every service's background start without waiting for it.
Boot is already complete.
The host logs errors from background starts and keeps running the process and the other background starts.
When a background start finishes, every plugin hears `serviceStarted` with `ready` or `failed`.
A `ready` event means the service has finished its background setup.

```ts
services: [
	{
		name: "warm-index",
		// Runs after the boot, so a slow start never holds up the listeners.
		startInBackground: async () => {
			await buildIndex();
		},
	},
],
```

Use a service for anything with a lifetime: a timer, a queue, a connection.
Agents create schedules with the built-in `schedule_create` tool, and the built-in scheduler fires them.
A scheduled turn is an ordinary agent turn that can call your tools, so schedules need no separate plugin part.
Nobody waits on a scheduled turn, so it ends quietly when it has nothing to say: an empty final answer posts nothing and fails nothing (the log says `unattended turn had nothing to say; nothing posted`), which lets a schedule say "send nothing if there is no progress". A turn someone waits on (an owner's message, a report turn, a remote caller's turn) still fails on an empty answer. A turn is unattended only when its caller says so: `TurnRequest.unattended`, or `unattended` on the `context.turns.run` input, which the agent server sets for schedules, agent messages and opening tasks; a custom claim's `background` hook sets it for its schedule turns, and a turn that leaves it out is attended. When such a turn ends empty, `context.turns.run` resolves `{ ok: true, text: "" }`, posts nothing and does not call `reply`.
A schedule may carry its own time limit, `time_limit_minutes` on `schedule_create` and `schedule_update` (1 to 240, the four hours of `MAX_SCHEDULE_TIME_LIMIT_MINUTES`; `null` on update returns to the default; stored in the additive column `schedules.time_limit_minutes`, migration `schedules-time-limit`). It replaces the 10-minute default for that schedule's turns, and the runtime never lets it pass `autonomy.longRunning.maxSeconds`. A custom claim's `background` hook reads it as `BackgroundTurn.timeLimitMs` and passes it on as `ConversationTurnInput.timeLimitMs` (`TurnRequest.timeLimitMs`).
A run that waits for its conversation, in a room as in a task, asks for its schedule once more before it starts. If the schedule was cancelled, paused or changed in the meantime, the run is skipped: `last_status` reads `skipped: it was paused while this run waited` or `skipped: it was changed while this run waited`, and the log says so for a cancelled one, which has no row left. A run that already started goes on, and so does one whose one-time schedule was removed by its own firing. A schedule store without `get` is not asked, and one that keeps no revisions cannot tell a change.
For a timer of your own, write a service like this one.

<!-- example: examples/services.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/** A service is a long-lived part: it starts once everything is set up and stops in reverse order at shutdown. */
export function heartbeat(everyMs: number, beat: () => Promise<void> | void) {
	let timer: ReturnType<typeof setInterval> | undefined;
	let running = 0;
	return definePlugin({
		name: "heartbeat",
		setup: () => ({
			services: [
				{
					name: "heartbeat-timer",
					start: () => {
						timer = setInterval(async () => {
							running++;
							try {
								await beat();
							} finally {
								running--;
							}
						}, everyMs);
					},
					stop: () => clearInterval(timer),
					// Shutdown waits until this list is empty, so a beat is never cut off.
					busy: () => (running > 0 ? ["a heartbeat is running"] : []),
				},
			],
		}),
	});
}
```
<!-- /example -->

#### Prechecks: wake a schedule only when it has work

A schedule whose answer is "all normal" on most days still costs a model turn each time it fires.
A precheck is host code that runs first and decides whether the turn runs at all.
Register it with `services.get(PRECHECKS).register({ name, description, timeoutMs?, run })` during setup; the agent attaches it to a schedule by name with the `precheck` parameter of `schedule_create` or `schedule_update` (`null` removes it), and `schedule_list` shows the registered names with their descriptions.
The model only picks a name: it never supplies code or a command, so attaching a precheck grants nothing beyond what the schedule already has, and the same tier rules apply.

When a schedule with a precheck falls due, the scheduler takes it first (moves it to its next run, or deletes a one-time schedule) exactly as before, so a slow precheck never fires it twice, and then calls `run({ schedule, firedAt, signal })`:

- `{ wake: false, note? }` skips the turn. A `note` is posted in the schedule's channel as the bot's own small message, which starts no turn. The last status reads `skipped by precheck (note)`.
- `{ wake: true, context }` runs the turn; its text carries `context` under a `### Precheck found (<name>):` heading after the prompt. The last status reads `woken by precheck; ran`.
- A throw, a wrong answer, a name no longer registered, or running past `timeoutMs` (default `PRECHECK_TIMEOUT_MS`, 60 seconds; `signal` is aborted then) runs the turn with the error under `### Precheck failed: <name>`, so the agent can look into it. The error is logged, and the last status reads `precheck failed (…), woke; ran`.

A name is lower-case letters, digits, `.`, `_`, and `-`; registering one twice throws a `PluginError`.
A `BackgroundTurns` of your own receives what the precheck found as `runScheduled`'s third argument, a `PrecheckFinding`.

<!-- example: examples/prechecks.ts -->
```ts
import { definePlugin, PRECHECKS } from "pi-roundtable";

/** Last night's reading and its usual level, from wherever the host keeps them. */
export interface RecoveryReading {
	hrv: number;
	baseline: number;
}

/**
 * A precheck a daily schedule can name: the host reads the numbers first and wakes the agent
 * only when they are off, so an ordinary morning costs no model turn.
 */
export function recoveryPrecheck(read: () => Promise<RecoveryReading>) {
	return definePlugin({
		name: "recovery-precheck",
		setup: ({ services }) => {
			services.get(PRECHECKS).register({
				name: "health.recovery",
				description:
					"Reads last night's HRV; wakes you when it is a fifth or more under its baseline.",
				timeoutMs: 15_000,
				run: async () => {
					const { hrv, baseline } = await read();
					if (hrv >= baseline * 0.8)
						return { wake: false, note: `HRV ${hrv} ms, as usual.` };
					return {
						wake: true,
						context: `HRV ${hrv} ms against a baseline of ${baseline} ms.`,
					};
				},
			});
			return {};
		},
	});
}
```
<!-- /example -->

##### Precheck scripts: prechecks the agent writes

A host can also let agents write a schedule's precheck themselves, so a new check needs no change to the host.
The core stores the script with the schedule and decides with it exactly as with a named precheck, but it never runs a script itself: a `PrecheckScriptRunner` does, registered once with `services.get(PRECHECKS).useScriptRunner(runner)`.
pi-roundtable-sandbox's `precheckScriptRunner` runs each script in a sealed container whose only way out is the MCP tools the host grants for that schedule; see its README.

- `schedule_create` and `schedule_update` take `precheck_script`, a JavaScript module of at most `PRECHECK_SCRIPT_CHARS` (8,000) characters with a default export; it is parsed, never run, when it is set. A schedule has a `precheck` or a `precheck_script`; setting one removes the other, and `null` removes either.
- The runner's `run(script, context)` gets the `PrecheckScriptContext`: the schedule, `firedAt`, `tier`, `signal`, the host's `timeZone`, and `today`, the date there. `tier` is the tier the run is for: the schedule's, capped at what its creator holds now, as its turn would run. Its answer is checked like a named precheck's, and its finding is named `script`.
- `describe({ channel, target, tier })` (a `PrecheckScope`) tells the model how to write one and what it may call there; `schedule_list` shows it, waiting at most 10 seconds. `tier` is the asker's there and the run's `tier` when it runs, so a runner may grant lower tiers less.
- Before a schedule's precheck, named or a script, the scheduler checks who its turn would run as, as `ConversationPort.runsAs` does: a creator who may not run it now, such as one disabled, runs no precheck, and the run is recorded `skipped:` with the reason. The claim that owns the channel is asked too (`ChannelClaim.backgroundRefusal`): with `discord.agentSpeakers: "owners"`, a schedule whose turn would run below the owner tier starts no precheck and no container, and is recorded with the same reason its turn would have been skipped with.
- When the host stops, the scheduler aborts running scripts and waits up to 15 seconds for the runner to clean up; a precheck that ends then starts no turn.
- Without a runner, the tools neither take nor mention `precheck_script`, a script is refused with the registered names, and a schedule that already has one wakes with `### Precheck failed: script`, never a silent skip.

A script's MCP calls follow the hold rules as the agent's own calls do.
When a script is saved, the core reads its `mcp.call(server, tool, args)` and `mcp.json(...)` calls; server and tool must be written as strings, and `mcp` may be used for nothing else.
The runner's `toolName(server, tool)` gives the name the hold rules know each tool by, and each call is judged by its arguments when they are written out, or otherwise by `describe` with an empty input and the rules' `mayHold`.
If any call is held, saving the script is itself a held action, approved or refused through the confirmation gate like any other, so it is approved once, by someone who may approve each of those calls, and the scheduled runs do not ask again.
The schedule keeps the tools it may call as `precheckTools` (`PrecheckTool`, its held ones marked), the runner gets them as the context's `tools` and must refuse every other call, and `schedule_list` shows them.
A script saved before 0.7.13 has no recorded tools: its first run reads them, runs it if none is held, and otherwise wakes the agent to save it again for approval.

#### Run a schedule once, now

`SCHEDULE_RUNS` runs a recurring schedule once without moving its next run:

```ts
const runs = context.services.get(SCHEDULE_RUNS);
const answer = await runs.request(schedule.id, { requestId, by: speaker.principalId });
if (!answer.ok) return answer.refused; // such as "paused"
const run = await runs.find(requestId);
```

**The service does not check whether the person may do this.**
Before you call it, check that they may change the schedule, as for pausing or cancelling it.
`by` only records who asked: the run has the rights of the schedule's creator, never those of `by`.

The scheduler starts the run at its next check, within 30 seconds, as it starts a due one: the precheck runs first, held calls wait for approval, and `lastRun` and `lastStatus` change.
Pausing, changing or cancelling the schedule stops the run for as long as it waits behind another turn.

`requestId` is yours to make, a UUID for example, once for each press of a button: 1 to 128 letters, digits, dots, dashes and underscores.
Asking again with it, for the same schedule and person, gives the first answer and starts nothing, also after a restart.

A refused request has one of these codes in `refused`, a `ScheduleRunRefusal`:

| Code | Why |
|---|---|
| `gone` | There is no such schedule; archiving an agent cancels its schedules |
| `once` | The schedule runs one time only |
| `paused` | The schedule is paused |
| `closed` | Its task conversation takes no run, for example because the task is archived or completed |
| `running` | A run of the schedule is going, a due one or one asked for |
| `asked` | Another request for the schedule waits |
| `reused` | The `requestId` was used for another schedule or by another person |

`find` gives the `ScheduleRunRequest`, with its `state`, and `why` as below:

| `state` | `why` |
|---|---|
| `waiting`, `running` | |
| `ended` | The run's `lastStatus`, or `lost` when the host went away during the run |
| `refused` | The code |
| `dropped` | `paused`, `gone` or `once` when the schedule changed before the run could start, or `late` when no check could start it within 10 minutes |

A dropped or lost run is not started again.
The scheduler starts only the requests of the built-in `schedule-runs` plugin: a plugin of yours that replaces `SCHEDULE_RUNS` starts its runs itself.
Only one host starts a request, and never while another run of the schedule is going.
A due run waits in the same way while a run asked for is going, and follows it.
After a crash, the interrupted run counts as going for up to 2 minutes.


### `migrations` and `context.database()`: tables of your own

Declare `migrations` on the plugin object.
At each start, the host runs every plugin's migrations in plugin order before any `setup`, so the tables are ready when setup asks for the database.
A migration is `{ name, runs?, up(sql) }`.
Table names are shared with the core and with every other plugin, so prefix them with your plugin's name; a migration's own name only has to be unique inside its plugin.

The host creates `roundtable_migrations` to keep a ledger of migrations.
Each migration is recorded under the id `<plugin>/<name>`, such as `visit-counter/visit-counter-1-create`.
Renaming a plugin or migration makes its migrations run again, so keep both names once they are recorded.

- `runs: "once"` (the default) runs the migration one time over a database and records it.
  It runs in its own transaction under an advisory lock, with the ledger row written in the same transaction.
  A failed migration leaves nothing behind; two hosts starting together apply it once between them.
  A `db.begin(...)` inside `up` becomes a savepoint of that transaction.
  Write DDL that PostgreSQL can run in a transaction (no `CREATE INDEX CONCURRENTLY`).
- `runs: "every-boot"` runs at every start and is never recorded, so `up` must be idempotent (`CREATE TABLE IF NOT EXISTS`, `UPDATE ... WHERE` a condition that stops matching).
  Use it for a migration that converges data another build may write since, such as a move from a table an older version still writes.

A start logs one `migrations` line with the ids applied now, the number skipped, and the number that ran every boot.
When you add a ledger to a database that already ran the migrations, each `once` migration runs one more time and is recorded.
This is safe because it repeats the same work that previously ran at every start.
`roundtable doctor` runs the same runner inside a transaction it rolls back, so it checks exactly what a start would run.

`migrateDatabase(url, plugins)` from the main entry runs the plugins' migrations with the same ledger and lock, then closes its connection.
It returns a `MigrationReport` with three lists of ids: `applied`, `skipped`, and `everyBoot`.
Use it in a test or a script that needs the tables before the host runs, and pass the same plugins, with the same names, the host runs.

Run migrations before passing a database to `testPlugin`, as this example's test does.
The harness gives your plugin that database without running migrations.
This is the one example whose test needs PostgreSQL; it is skipped unless `ROUNDTABLE_TEST_DATABASE_URL` is set.
The test opens a Bun `SQL` on that URL, runs the migrations twice, passes the client to `testPlugin`, and drops its table in `finally`.
The package exports no test database client.
Use a disposable database you can write to:

```sh
ROUNDTABLE_TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/plugin_test bun test
```

<!-- example: examples/migrations.ts -->
```ts
import { definePlugin, defineTool } from "pi-roundtable";
import { Type } from "typebox";

/**
 * Migrations create the plugin's tables before any setup runs. Each one runs once and is recorded
 * in a ledger. Table names are shared with every other plugin: prefix them.
 */
export const visitCounter = definePlugin({
	name: "visit-counter",
	migrations: [
		{
			name: "visit-counter-1-create",
			up: async (sql) => {
				await sql`CREATE TABLE IF NOT EXISTS visit_counter (
					channel text PRIMARY KEY,
					visits integer NOT NULL DEFAULT 0
				)`;
			},
		},
	],
	setup: (context) => {
		// The host's one connection pool, already migrated.
		const sql = context.database();
		return {
			tools: [
				defineTool({
					name: "visit_count",
					description: "Count a visit to a place and say which visit it is.",
					parameters: Type.Object({ place: Type.String() }),
					minTier: "member",
					run: async ({ place }) => {
						const [row] = await sql`
							INSERT INTO visit_counter (channel, visits) VALUES (${place}, 1)
							ON CONFLICT (channel) DO UPDATE SET visits = visit_counter.visits + 1
							RETURNING visits`;
						return `Visit ${row?.visits} to ${place}.`;
					},
				}),
			],
		};
	},
});
```
<!-- /example -->

The test:

<!-- example: examples/migrations.test.ts -->
```ts
import { expect, test } from "bun:test";
import { SQL } from "bun";
import { testPlugin } from "pi-roundtable/testing";
import { visitCounter } from "./migrations.ts";

const url = process.env.ROUNDTABLE_TEST_DATABASE_URL;

// The harness gives the plugin your database but does not migrate it: run the migrations first.
test.skipIf(!url)(
	"the tool counts visits in the plugin's own table",
	async () => {
		const sql = new SQL(url as string);
		try {
			for (const migration of visitCounter.migrations ?? []) {
				await migration.up(sql);
				await migration.up(sql); // Written to be idempotent, so a second run changes nothing.
			}
			const harness = await testPlugin(visitCounter, { database: sql });
			expect(await harness.runTool("visit_count", { place: "lab" })).toBe(
				"Visit 1 to lab.",
			);
			expect(await harness.runTool("visit_count", { place: "lab" })).toBe(
				"Visit 2 to lab.",
			);
			await harness.stop();
		} finally {
			await sql`DROP TABLE IF EXISTS visit_counter`;
			await sql.close();
		}
	},
);
```
<!-- /example -->

### `providers`: replace a part the core runs on

`providers` also sits on the plugin.
There are three slots, each filled by at most one plugin.
An unknown or misspelled slot stops startup with an error listing the valid names.

| Slot | The core's default | Your replacement |
|---|---|---|
| `judge` | Asks the configured model small questions: does this reply approve the held actions, how hard is this turn, which agents does this group message concern | An object with `askYesNo`, `askChoice`, and `askScore` |
| `images` | No drawing; no session offers `generate_image` | `async (prompt, references, options?) => bytes` returning PNG, JPEG, WebP or GIF bytes; `options.signal` aborts with the turn that asked |
| `runtime` | None: the runtime plugin builds the Pi runtime itself | `(deps) => runtime`, an [`AgentRuntime`](#the-runtime-slot-replace-pi) that runs every conversation |

The host setting `imageTool` defaults to `"every-selection"`; `"selected"` requires each selection to opt in.
A filled `images` slot powers the core's [`generate_image`](#attach-files-to-the-agents-reply) tool.
`AgentTeam.redrawAvatar` and the `AvatarMode` type are deprecated, still work (with an image provider), and are removed in 1.0; use `AgentTeam.dress`.
Agents' avatars are composed characters since 0.23 and do not use it; drawing them with the slot, `AvatarStudio.draw`, `edit`, `fallback` and `canDraw`, `config.avatar` (a warning is logged when it is set) and `AgentSeed.avatarPrompt` are deprecated, ignored, and removed in 1.0.
When no `images` provider is configured, no session offers `generate_image`; `agent_create`, `agent_avatar` and the profile panel are the same either way.
`bunx roundtable doctor` reports whether the slot is filled.
The copy-in [`codex-images` provider template][codex-images-template] fills the `images` slot with `createCodexImages` from `pi-roundtable/kit`, which also exports the client it is built on, `drawCodexImage`.

<!-- example: examples/providers.ts -->
```ts
import { definePlugin } from "pi-roundtable";

// A one-pixel PNG standing in for a real image service.
const PIXEL = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

/** A provider fills a slot the core otherwise runs on its default; one plugin may fill each slot. */
export const pixelAvatars = definePlugin({
	name: "pixel-avatars",
	providers: {
		// The images slot draws an agent's avatar from a prompt and reference pictures.
		images: async (_prompt, _references) => new Uint8Array(PIXEL),
	},
	setup: () => ({}),
});
```
<!-- /example -->

### The `runtime` slot: replace Pi

The runtime handles the agent server's conversations and those of every claim that runs turns through `context.turns`.
It keeps one persistent conversation per channel key, with its turns, held actions, and history.
By default, the host's `runtime` plugin builds the Pi runtime and provides it as `RUNTIME`; the agent server and `context.turns` both run on it, and a host without the agent server has it too.
Filling the `runtime` slot replaces it for agent turns, the owner's conversations, steering, held actions, and transcripts; the host skips building Pi.
The slot's default factory refuses calls: read the running runtime with `services.get(RUNTIME)` instead of calling `providers.runtime`.

The slot is a `RuntimeFactory`: `(deps: RuntimeDeps) => AgentRuntime`, called once when the runtime plugin sets up, before the agent server.
`deps` provides `logger`, `env`, `owner`, `toolTiers`, and the host's `judge`.
Its `sessions()` gives you linked hold rules, packages, session tools, and personas from preflight onwards; call it in a turn, when those parts are available.
`prompts(conversation, scope)` gives you the approval and question prompts on the conversation's surface for a turn's `PromptScope`, made with `promptScope(speaker, visibility)` from the turn's speaker and `TurnRequest.conversation`, or `undefined`; see [who answers a prompt](#who-answers-a-prompt-promptscope).
Given a `Speaker`, the 0.8 form, it reads them as the speaker of a shared conversation and the host warns once that the form goes away in 1.0.
`agents` holds the agent server's per-agent settings: `workDir`, `scratchDir` (the agents' shell's `TMPDIR`), `skills(name)`, `modelOf(name)`, `turnChannel(scope)`, and `memory` (`"everyone"`, the default, or `"owners"`; see [memory in the agents' channels](#memory-in-the-agents-channels)).
The agent server sets up after the runtime is built, so read `agents` when a turn runs; it is `undefined` on a host without the agent server, where no agent turn runs.
`confirmations` stores held actions across restarts.

An `AgentRuntime` has these methods:

| Method | What it does |
|---|---|
| `runTurn(request)` | Runs one turn and returns `{ ok: true, text }` or `{ ok: false, error }`; `error` is an `Error`, and `AgentRunError` (exported) is the core's own |
| `steer(conversation, text, attachments, speakerId?)` | Adds a message to the conversation's running steerable turn; `false` when the message must wait for its own turn |
| `stop(conversation)` | Aborts the conversation's running turn; `false` when none runs |
| `startFresh(conversation)`, `deleteConversation(conversation)` | Archive the conversation, or remove it for good; called between turns |
| `pendingConfirmation(conversation)`, `heldActions(conversation)` | The held actions known in memory, and those restored from the store after a restart: the agent server reads `heldActions` to show an approval card again after a restart. After a restart `pendingConfirmation` knows a conversation's held actions only once `heldActions` or `recentTranscript` has restored them, so a host that decides an approval asks one of them first. A `PendingConfirmation` carries the `selectionId` of the `TurnSelection` whose turn held the calls, an opaque string that the caller resolves again when the owner confirms; the core stores it and never reads it |
| `recentTranscript(conversation, limit)` | The latest messages, for the owner's and the dashboard's views of a conversation; the built-in runtime gives none of a history recorded, or a session opened, for someone else than the conversation serves now |
| `contextUsage?(conversation)` | How full the conversation's context is, `{ tokens, contextWindow }`; leave it out and the team status shows no context bar |
| `preflight?()` | Runs after every plugin's preflight, before anything starts; a throw stops the boot |
| `dispose?()` | Runs when the host stops the runtime plugin's `runtime` service |

A request has the turn's `channel`, `selection` (its tools), `text`, `attachments`, `speaker` (required: the person the turn is for, at whose tier it runs; the built-in runtime refuses a request without one with an `AgentRunError` before asking the model, and a plugin that starts a turn on someone's behalf gets theirs from `IDENTITY.speakerFor`), `conversation` (`TurnConversation`: `private` to a `principalId`, or `shared`, as `context.turns` records it; shared when absent), flags (`steerable`, `interactive`, `byMessage`: a person's message started the turn, so only such a turn spends a late approval's release, which a message path sets and a schedule, report or agent-message turn leaves out; `confirmed`: the speaker's message approved the conversation's held calls, which the runtime releases for the speaker, except calls reserved for another [speaker](#a-hold-that-makes-its-card-the-speakers-alone) or calls whose [approver rules](#a-hold-that-names-its-approvers) exclude them), and `interim`, where the turn may post the text it writes before its final answer ([interim text](#interim-text-what-a-turn-writes-before-its-final-answer)).
An agent's turn also has `agent`, the agent's scope, whose `session` is the conversation's key.
Other turns use `kind` to name the conversation's persona, defaulting to `"owner"` when absent.

<!-- example: examples/echo-runtime.ts -->
```ts
import {
	AgentRunError,
	type AgentRuntime,
	type ChannelKey,
	definePlugin,
	type PendingConfirmation,
	type RuntimeDeps,
	type RuntimeFactory,
	type TranscriptEntry,
	type TurnRequest,
	type TurnResult,
} from "pi-roundtable";

/**
 * A runtime runs the conversations of the agent server and of every claim that calls
 * `context.turns.run`: one conversation per channel key, its history, and its held actions.
 * This one answers with the text it was given, and keeps each conversation's transcript in memory.
 */
export class EchoRuntime implements AgentRuntime {
	readonly #deps: RuntimeDeps;
	readonly #transcripts = new Map<ChannelKey, TranscriptEntry[]>();

	constructor(deps: RuntimeDeps) {
		this.#deps = deps;
	}

	async runTurn(request: TurnRequest): Promise<TurnResult> {
		// An agent's turn carries the agent's scope, and its conversation is the scope's session.
		const conversation = request.agent?.session ?? request.channel;
		const prompt = this.#promptOf(request);
		if (prompt === undefined)
			return {
				ok: false,
				error: new AgentRunError(
					`no persona for the conversation kind "${request.kind}": a plugin adds one with \`personas\``,
				),
			};
		const text = `[${prompt}] ${request.text}`;
		const transcript = this.#transcripts.get(conversation) ?? [];
		transcript.push(
			{ role: "user", text: request.text },
			{ role: "assistant", text },
		);
		this.#transcripts.set(conversation, transcript);
		return { ok: true, text };
	}

	/** What a model would get as its system prompt: the agent's name, or the persona of the kind. */
	#promptOf(request: TurnRequest): string | undefined {
		if (request.agent) return `agent ${request.agent.name}`;
		// Only the turn's kind picks the persona; "owner" is the kind of a turn that names none.
		const kind = request.kind ?? "owner";
		return kind === "owner"
			? (this.#deps.sessions().persona("owner") ?? "owner")
			: this.#deps.sessions().persona(kind);
	}

	/** Nothing runs long enough to take a steering message, so each waits for its own turn. */
	async steer(): Promise<boolean> {
		return false;
	}

	/** No turn outlives its `runTurn`, so there is never one to stop. */
	stop(): boolean {
		return false;
	}

	async startFresh(conversation: ChannelKey): Promise<void> {
		this.#transcripts.delete(conversation);
	}

	async deleteConversation(conversation: ChannelKey): Promise<void> {
		this.#transcripts.delete(conversation);
	}

	/** This runtime holds no actions for approval; a real one keeps them in `deps.confirmations`. */
	pendingConfirmation(): PendingConfirmation | undefined {
		return undefined;
	}

	async heldActions(): Promise<PendingConfirmation | undefined> {
		return undefined;
	}

	async recentTranscript(
		conversation: ChannelKey,
		limit: number,
	): Promise<TranscriptEntry[]> {
		return (this.#transcripts.get(conversation) ?? []).slice(-limit);
	}
}

/** The factory the agent server calls once, with what a runtime needs from the host. */
export const createEchoRuntime: RuntimeFactory = (deps) => {
	deps.logger.info("the echo runtime replaces Pi");
	return new EchoRuntime(deps);
};

/**
 * A plugin fills the `runtime` slot to replace the whole conversation runtime; without one the
 * runtime plugin builds the Pi runtime. One plugin may fill it.
 */
export const echoRuntime = definePlugin({
	name: "echo-runtime",
	providers: { runtime: createEchoRuntime },
	setup: () => ({}),
});
```
<!-- /example -->

`testPlugin` builds the runtime from the slot as the agent server does and exposes it as `harness.runtime`.
The test runs `context.turns` over that runtime and a fake surface, without Discord or Pi:

<!-- example: examples/echo-runtime.test.ts -->
```ts
import { afterEach, expect, test } from "bun:test";
import {
	definePlugin,
	PluginError,
	Roundtable,
	type RoundtablePlugin,
} from "pi-roundtable";
import { OWNER_SPEAKER, silentLogger, testPlugin } from "pi-roundtable/testing";
import { createEchoRuntime, EchoRuntime, echoRuntime } from "./echo-runtime.ts";
import { FakeSurface } from "./fake-surface.ts";

/** One host runs per process, so each test stops its own. */
const hosts: Roundtable[] = [];
afterEach(async () => {
	for (const host of hosts.splice(0)) await host.shutdown("test");
});

function host(plugins: RoundtablePlugin[]): Roundtable {
	const roundtable = new Roundtable({ logger: silentLogger() }, plugins);
	hosts.push(roundtable);
	return roundtable;
}

test("the harness builds the runtime from the slot, the way the agent server does", async () => {
	const harness = await testPlugin(echoRuntime);
	expect(harness.runtime).toBeInstanceOf(EchoRuntime);
	await harness.stop();
});

test("a turn run through context.turns goes through the plugin's runtime, and the answer goes out through the surface", async () => {
	const surface = new FakeSurface();
	const harness = await testPlugin(echoRuntime, { surfaces: [surface] });
	const result = await harness.turns.run({
		channel: "fake:room",
		kind: "owner",
		text: "hello",
		speaker: OWNER_SPEAKER,
	});
	expect(result).toEqual({ ok: true, text: "[owner] hello" });
	expect(surface.replies).toEqual([
		{ channel: "fake:room", reply: { chunks: ["[owner] hello"] } },
	]);
	// The surface showed typing and the stop control while the turn ran.
	expect(surface.typing).toEqual(["start fake:room", "stop fake:room"]);
	expect(surface.stops).toEqual(["show fake:room", "hide fake:room"]);
	expect(harness.events.map(({ name }) => name)).toEqual([
		"turnStarted",
		"turnEnded",
	]);
	await harness.stop();
});

test("an agent's turn carries its scope, and its conversation is the scope's session", async () => {
	const harness = await testPlugin(echoRuntime);
	const { runtime } = harness;
	if (!runtime) throw new Error("the plugin fills the runtime slot");
	const result = await runtime.runTurn({
		channel: "fake:agent-room",
		selection: { id: "agent", tools: [], groups: [] },
		text: "status?",
		speaker: OWNER_SPEAKER,
		agent: {
			name: "infra",
			session: "fake:agent-room",
			home: "fake:agent-room",
		},
	});
	expect(result).toEqual({ ok: true, text: "[agent infra] status?" });
	expect(await runtime.recentTranscript("fake:agent-room", 10)).toEqual([
		{ role: "user", text: "status?" },
		{ role: "assistant", text: "[agent infra] status?" },
	]);
	await runtime.startFresh("fake:agent-room");
	expect(await runtime.recentTranscript("fake:agent-room", 10)).toEqual([]);
	await harness.stop();
});

test("a turn of a kind nobody wrote a persona for fails with the fix, and the surface says so", async () => {
	const surface = new FakeSurface();
	const harness = await testPlugin(echoRuntime, { surfaces: [surface] });
	const result = await harness.turns.run({
		channel: "fake:room",
		kind: "quiz",
		text: "hello",
		speaker: OWNER_SPEAKER,
	});
	expect(result.ok).toBe(false);
	expect(!result.ok && result.error.message).toContain("`personas`");
	expect(surface.replies).toHaveLength(1);
	await harness.stop();
});

test("the host resolves the slot to the plugin's factory", async () => {
	let filled = false;
	const probe = definePlugin({
		name: "probe",
		setup: ({ providers }) => {
			filled = providers.filled.has("runtime");
			expect(providers.runtime).toBe(createEchoRuntime);
			return { services: [{ name: "probe" }] };
		},
	});
	await host([echoRuntime, probe]).run();
	expect(filled).toBe(true);
});

test("only one plugin may fill the runtime slot", async () => {
	const another = definePlugin({
		name: "another-runtime",
		providers: { runtime: createEchoRuntime },
		setup: () => ({}),
	});
	const error = await host([echoRuntime, another])
		.run()
		.then(
			() => undefined,
			(failure: unknown) => failure,
		);
	expect(error).toBeInstanceOf(PluginError);
	expect(String(error)).toContain(
		"provider slot runtime is already filled by plugin echo-runtime",
	);
});
```
<!-- /example -->

### `preflight`: refuse to start with a bad setting

`preflight` also sits on the plugin.
It runs once every plugin is set up and linked, before any command is registered or any service starts.
A throw stops the boot, so a missing setting is caught before Discord connects.
Plugins' preflights run in plugin order.
Once every one has finished, the host runs the runtime's own `preflight` (the `RUNTIME` service's), which for Pi's runtime builds throwaway sessions and checks the model and the required tools.
So tools a plugin fills in during its preflight, such as MCP servers it resolves there, are in those sessions, and a required tool still missing stops the start before any service starts or any listener opens.
`Roundtable.check()` runs no preflight.

<!-- example: examples/preflight.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/**
 * A preflight runs once every plugin is set up and linked, before any command is registered or
 * service starts. A throw stops the boot, so a bad setting is caught before Discord connects.
 */
export function needsKey(
	name: string,
	env: Record<string, string | undefined>,
) {
	return definePlugin({
		name: "needs-key",
		preflight: () => {
			if (!env[name]?.trim())
				throw new Error(`${name} is empty. Set it in .env.`);
		},
		setup: () => ({ dashboard: [`Uses ${name}`] }),
	});
}
```
<!-- /example -->

### Slash commands: `commands.add`

The Discord plugin composes every plugin's slash commands under one root command, `/roundtable` by default or the name in `discord.rootCommand`.
It registers them with Discord as it connects.
Add commands from `setup` with `context.services.get(DISCORD).commands.add(...)`, importing `DISCORD` from `pi-roundtable/discord`.
Subcommands go under the root command.
The `module` answers Discord interactions and returns `true` for those it handled.
Its `commands()` returns its own top-level commands, excluding the root.
A plugin that only adds commands can return `{}` because reading a service in `setup` counts as a contribution.

The Discord plugin composes commands in its `preflight`, before any service starts.
Duplicate command names or subcommands, or a module that registers the root itself, stop startup with a `PluginError` before reaching Discord.
Call `commands.add` from `setup`; after preflight it throws `commands can be added only while plugins set up`.
Use `services.find(DISCORD)` if your plugin can work without Discord.
When the service is absent, the rest of your plugin can run without commands.

Build a feature's part of the root command with `ownerCommandModule(guard, handlers)` from `pi-roundtable/discord`; only the owners may use it, it defers interactions, and supplies a failure panel.
A subcommand that opens a form gives it as `handlers.form(interaction)`, which returns a `ModalBuilder` or undefined: the form is shown as the interaction's first answer before the owner check, because Discord takes a form only first and within 3 seconds, and the check may ask `IDENTITY`. Anyone who runs the subcommand sees the form, so it must hold nothing private; its submit reaches `handlers.component`, which checks `guard.allows` and answers someone else with `ownerRefusal(guard.refusalHint)`.
That entry also exports `groupOption` for subcommand groups, the panel helpers (`ownerRefusal`, `ownerPanel`, `ownerPanels`, `ephemeralPanel`, `replyWithPanels`, `plain`, `OwnerFacingError`), and `agentPanel({ guard, agents })` for an agent's profile panel.
`DISCORD.guard` is the `CommandGuard`; `await guard.allows(actor)` is whether the actor is an owner now: the primary owner by user id, and every other owner principal by their Discord identity, checked through `IDENTITY` each time, so an owner granted or revoked with the CLI is seen at once and a stranger is never resolved. It accepts an interaction or anything with `user.id` (a `DiscordActor`), so a test needs no cast.
`guard.isOwner(actor)` is deprecated until 1.0: it is the primary owner only, by user id, so a component handler that still asks it refuses the other owners.
`commandGuard({ ownerId, identity?, root, logger, refusalHint? })` makes one; without `identity` the primary owner is the only owner.
The connection's `ownerChannel()` and `notifyOwner(text)` are deprecated until 1.0: they reach the primary owner alone. Reach a person through `context.directChannels` instead, where the Discord plugin's provider finds their direct messages by a Discord identity of theirs.
`DiscordOptions.refusalHint` (`discord.refusalHint` in the configuration) is appended unchanged to the refusal a non-owner gets.

<!-- example: examples/interactions.ts -->
```ts
import { definePlugin } from "pi-roundtable";
import { DISCORD } from "pi-roundtable/discord";

/**
 * Slash commands belong to the Discord plugin: a plugin adds its own from setup with
 * `commands.add`. A subcommand goes under the one root command (`/roundtable` by default); the
 * module answers the interactions Discord sends and returns true for the ones it handled.
 */
export const ping = definePlugin({
	name: "ping",
	setup: ({ services }) => {
		services.get(DISCORD).commands.add({
			rootOptions: [
				{ type: 1, name: "ping", description: "Check that the bot answers" },
			],
			module: {
				commands: () => [],
				handle: async (interaction) => {
					if (!interaction.isChatInputCommand()) return false;
					if (interaction.options.getSubcommand(false) !== "ping") return false;
					await interaction.reply("pong");
					return true;
				},
			},
		});
		return {};
	},
});
```
<!-- /example -->

A test gives the plugin `fakeDiscord()` from `pi-roundtable/testing`: `testPlugin(ping, { services: [discord.service] })` records what the plugin added (`discord.added()`), and `discord.compose()` returns the tree Discord would get, composed the way the Discord plugin composes it.

### `http`: routes on the bot's listener

The configuration's `http` block opens a listener named `public`, which serves the agents' avatars.
`http.publicUrl` is its internet address, required with Discord; a host without Discord may leave `http` out and opens no listener.
A route names the listener, a path (`{ exact }` or `{ prefix }`), optionally the methods, and a handler that gets a `Request` and returns a `Response`.
Two routes that could take the same request are refused, so a route cannot shadow the avatars.
This listener is reachable from the internet, so check a secret in the handler before taking action.
The [web package source][web-source] is a complete owner-console implementation built on these HTTP routes.
A handler that throws, or returns a rejected promise, answers `500 Internal Server Error` with that fixed body, and the listener keeps serving.
The host logs one error line with the route's `name` and its `listener`; it never logs the request URL, since a path may hold a secret.

A listener serves on a TCP port or, when `http.socketPath` is set, a unix socket that a tunnel or proxy reaches.
The socket file's permission bits are `http.socketMode`, `0o660` by default: only its owner and group can connect.
Widen it (`0o666`) only when the proxy runs as a user outside that group.
More listeners than `public` come from `defineRoundtable`'s `listeners` override, each `{ id, socketPath, mode? }` or `{ id, port, hostname? }`, and a route attaches to one by its `id`.

A listener takes request bodies up to 128 MiB (`DEFAULT_MAX_REQUEST_BODY_BYTES`, Bun's own default, set explicitly); a larger body is answered `413` before any handler runs. A route that takes bigger bodies, such as an upload endpoint, sets `maxRequestBodyBytes` on the `HttpRoute` (a positive integer: its upload limit plus the multipart overhead), and the listener opens with the largest value among its routes, a route that says nothing counting as the default. The host can fix the limit itself with `maxRequestBodyBytes` on a `ListenerConfig`, which then decides over the routes. The limit is per listener, not per route: a request to another route of the same listener may be as large. The same value holds a unix socket listener. A value that is not a positive integer is refused when the host starts, naming the route or listener.

A route that also declares `websocket` takes WebSocket upgrades on its path; every other request still reaches `handle`, and its `methods`, when listed, must include `GET`.
An upgrade is a `GET` with `Upgrade: websocket`; one without `Sec-WebSocket-Key` or with a `Sec-WebSocket-Version` other than `13` gets `400`, and any other method goes to `handle` as usual.
An upgrade request first passes the Origin check: `origins` lists the `scheme://host[:port]` values a browser may connect from, exactly as a browser sends them, such as `https://chat.example.com` or `chrome-extension://<id>` (a lowercase scheme and no path, trailing slash, query, fragment, or user; another form, and `"null"`, is refused at startup), and a request with another Origin, or none, gets `403` without reaching the route. `"any"` skips the check, for clients that are not browsers.
A route holds at most `maxConnections` sockets at once (256 by default), counting upgrades still in `accept`; one more gets `503` before `accept` runs.
Then `accept` authenticates and authorizes the request before any socket opens: it returns `{ data }`, which every handler reads as `socket.data`, or a `Response` such as `401` or `403` that refuses the upgrade. An `accept` that throws answers `500` like a failing `handle`.
Browsers cannot set headers on a WebSocket, so a browser client proves itself with a ticket: one-time and short-lived in the query, so a ticket that leaks from a log or the history opens nothing, or carried in `Sec-WebSocket-Protocol`, which `accept` answers by returning the chosen protocol in `headers`.
Never combine `origins: "any"` with cookie authentication: the browser sends the cookie from any site, so any page its user opens could take over their socket (cross-site WebSocket hijacking).
Each message reaches `message` as it arrives. A message over `maxMessageBytes` (64 KiB by default) closes the socket with `1009`, and more than `rate.messages` in `rate.perMs` (120 a minute by default) closes it with `1008`.
`socket.send` answers `"sent"`, `"queued"` when the client reads slower than the route sends, or `"dropped"`. `maxBufferedBytes` (1 MiB by default) is checked before each `send`: once that many bytes wait for a client that stopped reading, the next `send` answers `"dropped"` and the host cuts the socket without a close frame, so the client and the route's `close` both see `1006`. A `send` that finds fewer waiting goes out whole, so a single message larger than the limit still reaches a client that reads, and the bytes waiting can reach the limit plus one message. A `send` on a closed socket answers `"dropped"` too, and an empty message is `"sent"`.
Every limit (`maxMessageBytes`, `maxBufferedBytes`, `maxConnections`, `rate.messages`, `rate.perMs`) must be a positive integer; another value is refused at startup with an error naming the route and field.
The handlers' return values are ignored and a returned promise is awaited, so `message: (socket, message) => socket.send(message)` is a complete echo.
A handler that throws or rejects closes only its own socket, with `1011`, and logs the route and listener like a failing `handle`.
When the host shuts down, every open socket is closed with `1001`, and the shutdown waits up to five seconds for the routes' `close` handlers before it stops the services.

<!-- example: examples/http.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/** A route answers requests on a listener the host runs; "public" is the one the configuration's `http` block opens. */
export const health = definePlugin({
	name: "health",
	setup: () => ({
		http: [
			{
				name: "health-check",
				listener: "public",
				path: { exact: "/healthz" },
				methods: ["GET"],
				handle: () => new Response("ok"),
			},
		],
	}),
});

/**
 * A route with `websocket` also takes upgrades. The Origin check and `accept` run before any
 * socket opens, so a browser on another site, or a client without a ticket, never connects.
 * A ticket opens one socket: `accept` spends it, so one that leaks from a log or the browser's
 * history opens nothing. Whoever issues the tickets should also let them expire within seconds.
 */
export const echo = (tickets: Set<string>) =>
	definePlugin({
		name: "echo",
		setup: () => ({
			http: [
				{
					name: "echo",
					listener: "public",
					path: { exact: "/echo" },
					methods: ["GET"],
					handle: () => new Response("Upgrade Required", { status: 426 }),
					websocket: {
						origins: ["https://chat.example.com"],
						accept: (request) => {
							const ticket = URL.parse(request.url)?.searchParams.get("ticket");
							return ticket && tickets.delete(ticket)
								? { data: { since: Date.now() } }
								: new Response("Unauthorized", { status: 401 });
						},
						maxMessageBytes: 4096,
						rate: { messages: 20, perMs: 10_000 },
						maxBufferedBytes: 64 * 1024,
						maxConnections: 50,
						message: (socket, message) => {
							// "dropped" means the client stopped reading and the host cut it; an echo has nothing to resend.
							socket.send(message);
						},
					},
				},
			],
		}),
	});
```
<!-- /example -->

### `dashboard`: lines on the dashboard message

On a host with `discord.guild`, the Discord plugin keeps a dashboard message pinned in the agent guild that shows the team's state; it starts once the agent server's team is ready.
Each string here is added under its title, in plugin order.

<!-- example: examples/dashboard.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/** Dashboard lines are shown under the title of the agent server's dashboard message, in plugin order. */
export const links = definePlugin({
	name: "links",
	setup: () => ({
		dashboard: ["Docs: https://example.com/docs"],
	}),
});
```
<!-- /example -->

### `agentSelection`: tools every agent carries

By default the host calls `agentSelection()` before each turn, even when it reuses a session.
It names tools and tool groups; a tool still has to pass the speaker's tier.

To choose different tools in each fixed entry's own room, return `fixedEntrySelection(name)` from `setup`.
It receives only the agent's stable name and replaces that plugin's `agentSelection()` for the turn.
Marking any seed `fixedEntry: true` also makes the coordinator a fixed entry.
Other agents, group seats, tasks, and calls to `context.sessions().agentSelection()` keep the unscoped selection.
For tools that only the selection should offer, set `agent: false` in `defineTool`; otherwise the host adds them to every agent's tools independently of the selection.

<!-- example: examples/selection.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/**
 * The selection names tools every agent turn carries besides its own, read before each turn so
 * a set that changes while the process runs stays current.
 */
export function alwaysOn(tools: () => string[]) {
	return definePlugin({
		name: "always-on",
		setup: () => ({
			agentSelection: () => ({ tools: tools(), groups: [] }),
		}),
	});
}
```
<!-- /example -->

### Chat-only agents: no shell, file, or workspace tools

By default an agent's turn carries Pi's shell and file tools (`bash`, `read`, `edit`, `write`) and works in a shared workspace on the host.
A host whose agents only talk, such as one that serves a team through a web app and has no use for a shell, switches them off:

```ts
export default defineRoundtable({
	// ...
	agentServer: { tools: "chat-only" },
});
```

The agent server stays, with its team, rooms, memory, schedules and the tools plugins add; `agentServer: false` still leaves it out, and a key left out keeps the full tools.
Plugins read the mode as `context.env.agentTools` (`"full"` or `"chat-only"`), and `ResolvedConfig.agentTools` and `RoundtableOptions.environment.agentTools` carry it for a host that builds its own options.
With `"chat-only"`:

- No turn on the host is offered `bash`, `read`, `edit` or `write`: the agent team's selection leaves them out, an agent's system prompt says it has no shell, file tools or workspace, its sessions get no workspace (no `attach_file`, no shell scratch dir) and its held-action gate judges none. With [`runner`](#runner-a-container-for-the-shell-and-files-of-conversations-with-other-people) set, a persona's turns are the exception: a `selection` that names the four tools runs them in the runner.
- The host refuses to start with a plugin that declares `hostAccess: true` (`pi-roundtable-coding` does), with a `ConfigError` that names the plugin, and with a plugin whose `agentSelection` names one of the four tools. `roundtable doctor` prints `agent tools: chat-only (no shell, file or workspace tools)` and fails for a registered `hostAccess` plugin; with the full tools it prints `full`.
- A selection that names one of the four tools anyway, whatever built it (a turn run through `context.turns` with its own `selection`, a plugin that grants tools at run time), is refused at the one place where `SessionFactory` turns a selection into active tools (`toolsFor` and `taskTools`): the turn fails closed with a `ConfigError`, which is logged as the turn's failure, and no session runs it. A session the runner serves is not refused there; an agent's never is one on a chat-only host.
- If `fixedEntrySelection` names one of the four tools, the host starts normally but rejects that turn without activating the tool.
- `pi-roundtable-webchat` stops at start when a persona's own `selection` names one of the four tools, unless `runner` is set.

The mode is the host's decision, not a permission: it does not change who may use which tool (`toolTiers`), and an MCP server or other plugin that reaches the machine in a way it does not declare is outside what it can see.
A plugin whose tools reach the host declares `hostAccess`, so that the one flag decides.

### Runner: a container for the shell and files of conversations with other people

By default the shell and file tools (`bash`, `read`, `edit`, `write`) run on the host, as the host's user.
That suits a host only its owner talks to; once other people speak with the agents, their requests would run commands on the owner's machine.
`runner` moves those tools into a container that holds no credential and reaches no network:

```ts
export default defineRoundtable({
	// ...
	runner: { driver: "docker", image: "pi-roundtable-runner" },
});
```

**Which sessions it serves.** With `runner` set, every session runs its four tools in the runner except the owners' own conversations, which keep running them on the host: the owner's direct messages (kind `"owner"`), and an agent's conversation only the owners reach (`AgentSessions.ownersOnly`).
On a full-tools host the agents' sessions are served too, all but those the owners alone reach:

| An agent's conversation | Where its tools run |
| --- | --- |
| Its own room (`<surface>:agent.<name>`) on a surface that declares its agent rooms the owners' alone (`agentRoomsOwnersOnly: true`), such as the web app, with one owner or several | the host |
| A temp knight's room on such a surface, while the conversation it was made in is its parent's room there | the host |
| Its room on any other surface of rooms, which may let others in | the runner |
| Its Discord channel and threads there (who else reads and writes in them is the server's to say) | the runner |
| A group's room or seat, where several agents talk | the runner |
| A temp knight's room when it was made in a Discord channel or a group's place, and every Discord thread of a temp knight | the runner |

An agent's prompt says where its tools run in each of them.
On the host a speaker below the owner still gets none of the four tools, as `toolTiers` gives them to owners.
On a chat-only host (`agentServer: { tools: "chat-only" }`) the agents keep no shell, and the start-time refusal of an `agentSelection` that names one of the four tools stays; a persona's `selection` may name them, and its turns run them in the runner.
Without `runner` nothing changes.

**What such a session gets.**

- `bash`, `read`, `edit` and `write` built from Pi's own tools, with every operation sent to the runner. The working directory is the conversation's workspace, `/roundtable-runner/ws/<conversation id>`, the id taken from the conversation's home channel: an agent's own channel for all of its conversations, the room for anyone else's. A task the turn hands to a worker uses the same workspace. A temp knight shares its parent's, as it shares the workspace on the host: in its thread, its room and every other conversation of its own it works in the workspace of the parent's turn that made it (`AgentSessions.runnerHome`), so it sees and changes the files that turn left. Once that origin is gone (the agent or group whose conversation it is, or the parent, is archived or deleted, though a Discord channel's row is kept) it works in a workspace of its own from its next turn on: a session already open is made anew there with its history, and what it held in the old workspace is dropped. Other conversations never see these files.
- Each command runs as the conversation's own account in the container, with only `PATH`, `HOME`, `TMPDIR` (the workspace's `.tmp`), `LANG` and `TERM` set, and stops at `commandTimeoutMs` or at `maxOutputBytes` of output; whatever it left running is killed when the call returns. A tool call's own `timeout` is capped by `commandTimeoutMs`.
- The command's text reaches `bash` through a pipe, never as an argument, so no other account reads it in `/proc/<pid>/cmdline` while it runs. The programs it starts are another matter: the arguments of `python3 -c '...'` or `grep secret` are theirs, and every account can read them there while they run.
- No directory in the container is writable by every account, where one conversation could leave something for another: `/tmp` is root's (each conversation's `TMPDIR` is its own), there is no `/dev/shm`, and the message queues are root's. So POSIX shared memory is not there, and Python's `multiprocessing` cannot make its locks.
- An output too long to show in full (Pi shows its last 2,000 lines or 50 KB) is kept whole in the workspace's `.tmp`, and the result names that path, which `read` reaches; when the workspace cannot take it, the result says it was not kept. Nothing of it stays on the host.
- Pi's `grep`, `find`, `ls` and `powershell` would read the host's disk or run its shell, so such a session does not have them: a selection that names one is refused with a `ConfigError`. `bash` runs `grep`, `find` and `ls` in the runner.
- `SessionContext.workspace` and `ToolTurn.workspace` carry the runner's paths and `files` (`WorkspaceFiles`), through which the core's `attach_file`, `generate_image` (its saved picture and its `reference_paths`), the Discord tools' file `path` and pi-roundtable-drawing's saved pictures find, read and write files. Nothing reads or writes a runner path on the host's disk, and the bot never mounts the workspaces. A plugin tool that saves a file for the model does the same: with `files` set, write through `files.write(path, data)`.
- A held call's card names the files it sends without their sizes, since the host's disk knows nothing of them.
- In those sessions the four tools need `minTier` (default `"member"`), whatever `toolTiers` says of them on the host; the turn's tools and the held-action gate read the same tiers, so a member who may run a command may also approve its held call. Every other tool keeps its tier.
- A line at the end of the system prompt says where the tools run, where the workspace and the scratch dir are, that there is no network, how long a command may run, and how long files are kept. The agents' own prompt says their tools run in an isolated container rather than on the host as its user.

**Holds.** The runner's plugin links the core's `runner-shell` rule, which judges only the calls of sessions the runner serves (`HoldContext.runner`).
It holds what [the shell rule](#the-shell-rule) (`shellHoldRuleFor()`, every push held) holds, with the runner's workspace and scratch dir as the scratch roots, worded "in the runner" rather than "on the host", under classes of its own name (`runner-shell.rm`, `runner-shell.write`, ...).
Only the speaker who requested a command below the owner tier may approve it (`approval: "speaker"`), by card or message, and yolo mode never approves it.
Older `runner-shell` holds without `HeldCall.speakerOnly` require the original speaker too, even if an owner requested the command.
If the stored record cannot identify that principal, the person must make a fresh request.
An owner's call is on the card a host shell hold has, which any owner may answer, and [yolo mode](#hold-classes-and-yolo-mode) decides it as it decides a host shell call: each `runner-shell.<class>` is judged as `shell.<class>`, so writes outside the workspace and plain pushes are approved, `YOLO_CARDED_SHELL_CLASSES` are carded, and `autonomy.yolo.allow` and `autonomy.yolo.card` reach it through the shell ids and the rule name `shell` as well as through its own.
A host's own shell rules still see a call that `runner-shell` lets through.

**Settings.**

| Key | Default | What it is |
| --- | --- | --- |
| `driver` | none | `"docker"`: the host runs the container itself. `"socket"`: a sidecar runs it and the host reaches it through a unix socket |
| `image` | none | With `"docker"`, the runner image, built once from the installed package (below) |
| `name` | `roundtable-runner-<hash of dataDir>` | With `"docker"`, the container's name; its workspaces live in the volume `<name>-ws` |
| `memoryMb`, `cpus`, `pids` | `1024`, `1`, `256` | With `"docker"`, the container's limits |
| `socket` | none | With `"socket"`, the absolute path of the runner's socket |
| `commandTimeoutMs` | `120000` | A command's time limit, at most 900,000 |
| `maxOutputBytes` | 1 MiB | A command's output limit; past it the command is stopped and the result says it was cut |
| `maxFileBytes` | 10 MiB | A file operation's limit |
| `keepDays` | `30` | Days a workspace is kept after its last use |
| `minTier` | `"member"` | The tier the four tools need in a session the runner serves |

**The docker driver** suits a plain host, macOS with Docker Desktop included.
Build the image once from the installed package (the release publishes none; `runner/Dockerfile` lists what it preinstalls, such as bash, git, jq and Python with pandas and matplotlib):

```sh
docker build -t pi-roundtable-runner -f node_modules/pi-roundtable/runner/Dockerfile node_modules/pi-roundtable
```

At start the host refuses to run, with a `ConfigError` naming `runner.image`, without the `docker` CLI or the image.
It then runs the container unless one of its name already runs that image (`docker run -d --network none --cap-drop ALL` plus the six capabilities the server needs, `--security-opt no-new-privileges`, `--read-only`, `--tmpfs /tmp:mode=0755`, `--ipc none`, a tmpfs for the socket directory, the workspace volume, and the limits), and talks to it through `docker exec -i <container> roundtable-runner serve --stdio`; when that ends, the next call starts another.
It reuses or replaces only a container it labelled `pi-roundtable.runner=1`: a container of that name without the label is neither used nor removed, and the start stops with a `ConfigError` naming `runner.name`.
Docker access is the authentication: no socket or token leaves the container.

**The socket driver** suits a host that is itself a container, where the runner runs beside it as a second container with no network.
Both mount one directory at `/run/roundtable-runner`, owned by the bot's account with mode 0700 so the conversations' accounts cannot reach it; the runner listens on `runner.sock` there and writes a per-boot token beside it, which the bot reads on each connection. No conversation is ever given the uid of that directory's owner.
Run the sidecar with the docker driver's flags, `--tmpfs /tmp:mode=0755 --ipc none` included; without them the server makes `/tmp` and `/dev/shm` root's itself at start, and stops when it cannot.
The two may start in either order: the host waits up to 30 seconds for the socket, then starts anyway and logs an error, and until the runner answers each call to its tools fails with "the runner is not reachable".

**Accounts.** Each conversation's account is a uid of its own, from 20000 up, never handed out twice: should the runner's state file (`.state/uids.json` in the workspace volume) be lost, each workspace keeps the uid that owns its directory and new ones start above every uid there. A workspace owned by another uid is refused rather than handed over.

**Retention.** At start and once a day the runner removes the workspaces unused for `keepDays`.
When [conversation retention](#conversation-retention-conversationskeepdays) deletes a conversation, its workspace goes with it; starting a conversation over keeps its files.

`roundtable doctor` prints where the runner runs and whether it answers (`runner: docker, image pi-roundtable-runner: reachable (protocol 1); minTier member`), and fails when it does not.
Plugins read the setting, its defaults filled in, as `context.env.runner` (`RunnerSettings`; `RunnerConfig` is the configuration's form), and `RoundtableOptions.environment.runner` carries it for a host that builds its own options.
pi-roundtable-webchat reads it to let a persona's `selection` name the four tools on a chat-only host.
The runner covers these four tools and the core's file tools only: a plugin whose own tools reach the host, such as pi-roundtable-coding (`hostAccess: true`), still runs them on the host.

### Shared hosts: `preset: "shared"`

A host many people talk to, each in conversations of their own, such as a company bot on Discord, needs the same handful of settings every time.
`preset: "shared"` gives them in one key, so such a host writes only what is its own: the runner, and which tools each persona's selection names.

```ts
export default defineRoundtable({
	// ...
	agentServer: { tools: "chat-only" },
	preset: "shared",
	runner: { driver: "socket", socket: "/run/roundtable-runner/runner.sock" },
});
```

It does this:

| What | Why |
| --- | --- |
| Requires [`runner`](#runner-a-container-for-the-shell-and-files-of-conversations-with-other-people); the host stops at start with a `ConfigError` naming `runner` and `preset: "shared"` without it | Other people's commands must never run on the host. With the runner, every conversation but the owners' own runs `bash`, `read`, `edit` and `write` there, and on a chat-only host a persona's `selection` may name them (`runner.minTier`, default `member`, is the tier they need) |
| Sets `imageTool: "selected"` | `generate_image` is offered only where a selection names it, so a host opens it to one persona and not to every turn |
| Sets `toolTiers` of `generate_image`, `poll_create` and `poll_end` to `"member"` | The people a persona serves may draw and post [polls](#native-polls-polls) when its selection names those tools; `generate_image` otherwise needs the owner |

A setting the configuration writes itself always wins: `imageTool: "every-selection"` or `toolTiers: { generate_image: "admin" }` beside the preset keeps that value, and the preset fills in only what is left out.
The preset opens no tool by itself: a selection still has to name each one, and the agent team's selection on a chat-only host is still refused the shell and file tools.
Without `preset` nothing changes.
`ResolvedConfig.preset` is `{ name, set }`, `set` listing each setting the preset filled in as `key: value`, and `roundtable doctor` prints it: `preset: shared; it set imageTool: "selected", toolTiers.generate_image: "member", ...`.

The key is `preset` rather than `mode` because a mode in this guide is a conversation's ([`MODES`](#conversation-modes-modes): yolo, long-running) or `agentServer.tools`; a preset fills in defaults that explicit settings override, which is exactly what this key does.

**Poll results in a plugin's own claim.** The agent server's claim answers a poll's result turn (`POLL_TARGET`) in agents' channels. A plugin whose own claim serves people, such as a company assistant in direct messages and threads, answers them with `pollResultTurns` from `pi-roundtable/kit`, spread into the claim:

```ts
import { pollResultTurns } from "pi-roundtable/kit";

const claim: ChannelClaim = {
	// ... name, priority, owns, admit, startFresh
	...pollResultTurns({
		turns: context.turns,
		conversations: () => context.services.find(CONVERSATIONS),
		answer: (channel) => ({ kind: "assistant", selection: selectionFor(channel) }),
	}),
};
```

It gives the claim `background` and `backgroundRefusal` for `POLL_TARGET` alone (`PollResultTurns`).
Each result turn runs as the poll's starter, as the router checked them, in the conversation's kind with the `selection` (and the optional `origin`) that `answer(channel)` returns as a `PollResultAnswer`; nobody waits on it, and it is never a message: no `byMessage`, no `confirmed`, so a poll approves no held action.
It skips every other target, a turn the router did not run as the starter, a channel `answer` returns undefined for, a conversation that is gone or now private to someone else, and every turn on a host that records no conversations (`PollResultTurnsOptions.conversations` returns undefined), since whose conversation it is cannot be checked there.
A claim that answers another target too writes its own `background` and calls these for `POLL_TARGET`.

`backgroundRefusal` may answer with a promise, for a claim that has to look its conversation up.
The router runs `background` inside the channel's queue; a claim whose `background` waits in that queue itself sets `queuesBackground: true`, and is then called outside it.
The router asks whether a due run's schedule still stands just before it calls `background`; it does not tell such a claim what happens to the schedule while the claim waits.

### Conversation retention: `conversations.keepDays`

The conversations run through `context.turns` are recorded (`CONVERSATIONS`).
`conversations.keepDays` deletes the idle ones of a kind after a number of days, so a host that must not keep a kind of conversation for ever, such as support threads, does not:

```ts
export default defineRoundtable({
	// ...
	conversations: { keepDays: { support: 365, chat: 30 } },
});
```

The key is a conversation's kind (`ConversationRecord.kind`) and the value a whole number of days from 1 up, counted from the conversation's last activity.
A sweep runs when the host starts and once a day after: for each recorded conversation of a listed kind past its days, it calls `ConversationPort.deleteConversation`, which its claim carries out, and then forgets the record (`ConversationRegistry.remove`, optional on a hand-built registry).
A conversation with a turn running or waiting (`"busy"`) is skipped and tried again at the next sweep; one whose claim cannot delete it is logged and kept.
A kind not listed, and a host without the key, keeps its conversations as before.

A conversation can be wanted for longer than its kind's days, such as a support conversation whose ticket is still open.
`conversations.keep(record)` is asked for each conversation past its days, before it is deleted; answering `true` keeps it for now, and it is asked again at the next sweep, so the conversation goes once the host stops wanting it.
A `keep` that throws or rejects keeps the conversation for this sweep and is logged.

```ts
conversations: {
	keepDays: { support: 365 },
	keep: async (conversation) => (await tickets.isOpen(conversation.key)),
},
```
The agents' own channels are not recorded conversations and are not touched.

### `piPackages`: Pi extensions every session loads

List npm packages whose Pi extensions every conversation session should load, and install them in your project (`bun add pi-web-access`).
Two plugins that name the same package load it once.
Sessions load only these packages: the Pi packages in the host's own Pi settings, and its extension folders, stay out.

Loading a package registers its tools, but a turn uses only the tools it selects, so list them in [`agentSelection`](#agentselection-tools-every-agent-carries) too, and in `requiredTools` so startup fails when a package version drops one.
A tool no plugin gives a tier is the owner's alone; the operator lowers it with `toolTiers` in `roundtable.config.ts`.
Give a package's tools a tier in the plugin only when no other plugin does: the built-in `modules` plugin already gives `web_search`, `fetch_content`, and `get_search_content` the member tier, and a second plugin naming them is a `PluginError`.

`roundtable add package <spec>` writes such a plugin for you.
It accepts a registry name, optionally scoped and versioned (`pi-web-access`, `@scope/name@1.2.3`), and refuses before installing when the config cannot take the plugin or `plugins/<name>.ts` exists.
After `bun add`, it refuses a package whose `package.json` lists no extensions under `pi` and that has no `extensions` folder, and a package whose extensions fail to load; the package stays installed, and the message names the `bun remove` command.
The plugin it writes lists every tool the package registers when it loads, gives none a tier, and its test checks that every listed tool is selected.
A tool a package registers later, such as after a connection, is not found; add it to the list by hand.

The built-in delegation worker also loads `pi-web-access` to search and read the web.
`pi-roundtable` lists it as a peer dependency (`>=0.35.0 <0.41.0`), so `bun add pi-roundtable` installs it for you.
If your project depends on its own build, such as a fork, both the worker and `piPackages` use that copy without an `overrides` entry.
A project that has none installed stops at the `modules` plugin's setup with a `PluginError` that names the command to run.

<!-- example: examples/packages.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/**
 * Pi packages are npm packages whose Pi extensions every session loads; install each one in your
 * project first. Loading a package registers its tools, and a turn uses only the tools it
 * selects, so the plugin selects them too. `roundtable add package <name>` writes this for you.
 */
const WEB_TOOLS = ["web_search", "fetch_content", "get_search_content"];

export const webSearch = definePlugin({
	name: "web-search",
	setup: () => ({
		piPackages: ["pi-web-access"],
		agentSelection: () => ({ tools: WEB_TOOLS, groups: [] }),
		requiredTools: WEB_TOOLS,
	}),
});
```
<!-- /example -->

### `toolTiers`: who may use your raw session tools

`toolTiers` maps the name of each tool a `sessionTools` extension registers to the lowest tier that may use it: `{ toolTiers: { notes_search: "member", notes_edit: "admin" } }`.
A tool built with `defineTool` already carries its tier; this is the same for the raw form.
The operator's `toolTiers` setting wins, and tools with no tier assigned require the owner.
If two plugins name the same tool, the host throws a `PluginError` naming both.
The built-in addons use it: each declares the tiers of its own tools.

### `chatCommands`: Pi extension commands the owner may run from chat

A Pi extension that a package in [`piPackages`](#pipackages-pi-extensions-every-session-loads) or a [`sessionTools`](#sessiontools-the-raw-form-of-tools) extension carries can register a command with `pi.registerCommand(name, { description, handler })`. Pi runs a message that starts with `/` and names a registered command instead of sending it to the model, so an owner's message `/name args` already reaches the handler. Most commands are written for Pi's terminal screen: they open a dialog or replace the session, and do nothing or fail in a chat room.

The web app's command menu (typing `/` in a room's message box) therefore lists none of them. A plugin opts a command in by declaring it, once it has checked that the handler needs no screen and does not control the session:

```ts
export default {
	name: "stats",
	setup: () => ({
		piPackages: ["pi-stats"],
		chatCommands: [{ name: "stats", description: "Show this week's usage" }],
	}),
} satisfies RoundtablePlugin;
```

- `name` is lowercase letters, digits, dashes and underscores, starting with a letter, written without the slash. `clear`, `new` and `skill` are the app's own (`/clear` and `/new` start a room over, `/skill:<name>` runs a skill the agent carries) and a plugin cannot take them; a name declared twice, by one plugin or two, is a `PluginError`.
- `description` is one line for the menu.
- A declaration is a label until a session proves it: a command is listed only after a session the host built has loaded it from an extension of the declaring plugin itself, that is a package in the plugin's own `piPackages` or one of its own `sessionTools` (or `tools`). A name nothing registers is never listed, and neither is a name that another plugin's extension registers: declare a command from the plugin that carries it. The host's startup check builds the first sessions, so the list is complete before any service starts; an extension that only a later session loads joins the list when that session is built. The host does not refuse such a declaration, it only leaves it out. An extension belongs to the package of the nearest folder above it with a `package.json`, so a package installed inside another package's folder counts as its own. Until the first session is built the list is empty (so is it under `testPlugin`, which builds no session), and a command stays listed for the life of the process once a session has loaded it.
- Only an owner sees the entry, and only an owner's message can run the command: the text of any other speaker is prefixed with who wrote it (`(Message from …, at the member tier.)`), so Pi never reads it as a command. A schedule's text follows its own header and a delegated task's text is sent to its worker as plain text (templates, skills and commands are not expanded), so neither can reach a command. The handler runs in the host process with the owner's authority, so declare only what you would let any owner trigger from a phone.
- A command is sent as a normal message. While a turn runs it is not steered into the turn (Pi refuses to queue a command): it waits for its own turn, as a message from another speaker does, and Pi runs the handler then.
- `context.chatCommands()` returns the declarations that are listed (see above) in contribution order, once linked; during `setup` it throws `NotLinkedError`. The web app reads it for `GET api/rooms/<room>/commands`.

### `sessionTools`: the raw form of `tools`

A session tool is a Pi extension placed in every conversation session by its phase: `tools`, `compaction`, or `mcp`.
Use it for tools that `defineTool` cannot express, such as a set that changes while the process runs (bump `revision`) or a tool that depends on the session.
Each extension needs a unique name; the core reserves `read-attachment`, `confirmation-gate`, `ask-user`, `self-compact-guard`, `private-memory`, and `active-tools`.
A runtime of your own pins the active tools the way the core does: `activeToolsExtension(() => tools)` from `pi-roundtable/kit` is the extension the core places last, so its handler runs after every other extension's.
At most one plugin may add a `compaction` extension, and it must name the `engine` its compactions record.
In a shared conversation the core's wrapper hands it the history to summarize as `summaryProjection` gives it, without anyone's private memory, the prompt states, or the turns' reasoning, and Pi's own summary reads the same, since a summary outlives the turns it covers and every later speaker reads it. A compactor that reads the history otherwise, outside `session.compaction.wrap` or in a runtime of your own, must summarize a shared conversation's history the same way: call `privateCompaction(event.preparation, branchMessages)` from `pi-roundtable/kit` before reading it, passing the message entries of `event.branchEntries` so exchanges split across the kept boundary are paired too.

The factory gets the session's `SessionContext`, fixed when the session is made:
- `kind`, `homeChannel`, `turnChannel`, and `agent` say what the session is for and where its turns run.
- `conversation` (`SessionConversation`) says whom it serves: `{ visibility: "private", principalId, principal? }` for one person's conversation, with their name and pronouns when the host has a record of them, or `{ visibility: "shared" }`. An agent's session is always shared. Otherwise it is as the turn's `TurnRequest.conversation` names it, else as the conversation registry recorded it, else shared; it is never the owner's by default. The runtime reads this again at every turn, the registry included, falling back to whom the open session or its recorded history served when nothing names the conversation, and refuses a turn of someone else in a conversation private to its person before the session is touched. A session's history records whom it served: when the conversation serves someone else, another principal or the other visibility, the session is made anew with nothing held for it, and its earlier history is archived rather than replayed, after a restart too; a history from before 0.9, which records no one, carries on. Changed session tools or skills rebuild a session with its history.
- `addressee` is whom tool descriptions should name: the primary owner exactly as configured in their own private conversation, another person by their name and pronouns (their name alone when they gave none), and `THE_SPEAKER` in a shared conversation, or a private one of someone the host knows by no name yet.
- `memory` is `"none"` for a persona that declares it, and `"speaker"` otherwise; a memory tool of your own loads nothing for `"none"`. A task the session runs with `runTask` keeps its conversation's `memory`.
- `speaker()` is the running turn's speaker, undefined between turns; a tool reads it when it runs, never when the session is made, since a session outlives the turn it is built in.
- `SessionContext.byMessage()` tells a tool whether the person spoke directly in this conversation.
  It returns false between turns, in transient tasks, and for schedules, delegated results and inbox deliveries, even if the speaker is the owner or the turn can ask questions.
  `messageSource()` returns the source label when the host supplied one, for example `{ label: "Chat DM" }`.
  Older contexts can omit both methods.
  On `TurnRequest` and `ConversationTurnInput`, set `messageSource` to that object for chat or `false` for a relay.
  Without `messageSource`, the method falls back to `TurnRequest.byMessage`.
  That flag decides whether a turn can spend a late approval, independently of what the tool sees.
  For example, a remote MCP turn can set `byMessage: true` and `messageSource: false`: it can spend a late approval, but `session.byMessage()` returns false.
- `provenance()` returns `"handoff"` for a request handed to an agent and for tasks running beside it.
  Tools that start work with its own approval checks receive the same value as `ToolTurn.provenance`.
- `client()` is what the client that started the running turn can do for its tools, as `TurnRequest.client` says, and undefined between turns and for a turn whose transport gives none; it is optional on the type so a context built before 0.9.11 still type-checks.
- `origin()` is where the running turn's request came from, as `TurnRequest.origin` says, and undefined between turns and for a turn whose transport gives none; read it when the tool runs, like `speaker()`. It is optional on the type so a context built before 0.9.10 still type-checks.

The core's Jev compactor is one such extension:

```ts
sessionTools: [
	{
		name: "jev-compaction",
		phase: "compaction",
		engine: JEV_COMPACTION_ENGINE,
		snapshot: () => ({
			revision: 0,
			factory: (session) =>
				session.compaction.wrap(jevCompactionExtension({ logger })),
		}),
	},
],
```

<!-- example: examples/session-tools.ts -->
```ts
import { definePlugin } from "pi-roundtable";
import { Type } from "typebox";

/**
 * A session tool is a Pi extension added to every conversation session: the raw form of `tools`,
 * for what defineTool cannot express. The factory returns null for a session it does not apply
 * to, and a new `revision` rebuilds open sessions on their next turn.
 */
export const clock = definePlugin({
	name: "clock",
	setup: () => ({
		sessionTools: [
			{
				name: "clock",
				phase: "tools",
				snapshot: () => ({
					revision: 0,
					factory: () => (pi) => {
						pi.registerTool({
							name: "clock_now",
							label: "clock_now",
							description: "Tell the current UTC time.",
							parameters: Type.Object({}),
							execute: async () => ({
								content: [{ type: "text", text: new Date().toISOString() }],
								details: undefined,
							}),
						});
					},
				}),
			},
		],
	}),
});
```
<!-- /example -->

### `channels`: conversations of your own

A claim makes the plugin the owner of the conversations in some channels.
The router asks claims by descending `priority`, then plugin order; the first that owns a channel decides everything there, and a message its `admit` returns nothing for is dropped.
The built-in agent server already owns the agents' channels, so most plugins need no claim.

A channel key is `<surface>:<id>`: the surface names the chat network (`discord`), and the id is that network's own, which may contain colons.
`parseChannelKey(key)` splits a key at its first colon into `{ surface, id }` and throws for a key without a surface; `channelKey(surface, id)` builds one.
A claim's `owns(channel, space)` receives the channel and the message's server or workspace id as `space`, using the surface's own ids.
`space` is absent for direct messages or when the router asks about a channel alone.
The agent server uses it to own every channel of its Discord server.
Use `parseChannelKey` to read a key, and check the surface in `owns`: `parseChannelKey(channel).surface === "mcp"` for `mcp:` keys, or `"discord"` for Discord.

The built-in agent server claims `discord:` keys with `AGENT_SERVER_PRIORITY` (100), the highest claim priority.
It owns the agents' channels and every other channel in its Discord guild.
It leaves those other channels silent for the owner's notes, preventing other claims from answering there.
Of any other surface it claims only the [agent rooms](#agent-rooms-on-any-surface) of a surface that declares `agentRooms: true`, `<surface>:agent.<name>` and `<surface>:group.<name>` for an agent or group the team has; every other key of that surface stays for your own claims.
Your Discord claim won't receive messages from that guild at any priority below 100, including `priority: 10`.
Claims on other surfaces, such as the example's `echo:` keys, don't compete with the agent server.

Before a claim's `admit` sees a message, the router resolves its author through `IDENTITY` and sets `message.speaker`: their `id` on the surface, `name`, `tier`, and `principalId`, the principal whose memory, schedules, and conversations are theirs.
It is undefined when the access rules serve no one by them, and for bots and integrations, which are not resolved; a `speaker` the surface set is dropped.
A claim that serves only the people the host serves answers only when `speaker` is set.
The router records the author, such as linking them at their first contact, only once a claim admits the message, so messages no claim takes link or make no one.
One exception: an author already linked whom the access rules now refuse is recorded as seen at no tier when the message is resolved, whether or not a claim takes it, at most once every few minutes, so their background turns stop with them.
When that record finds the author someone else than the claim admitted, such as linked to another principal meanwhile or refused now, or cannot be made, the router drops the message: a turn admission's optional `dropped()` is called instead of `run`, so the claim frees what it holds for it, and a background admission's `unanswered` hears it skipped.

A message the Discord surface delivers late, after a restart (see [`discord.catchUp`](#missed-messages-after-a-restart-discordcatchup)), carries `caughtUp: true` and is otherwise routed like any other.

A claim may also hear that a message it owns changed, through `onMessageDeleted(channel, messageId)` and `onMessageEdited(message)`, which a surface reports with the second argument of its `start` (`{ deleted, edited }`, a `SurfaceMessageEvents`). Discord reports both, including for a message the bot had not cached; a surface that cannot tell never calls them. The router delivers each as it comes, to the claim that owns the channel and no other, outside the channel's queue, so a running turn does not hold it up; a throw or rejection is logged and never fails the router. A delete carries only ids, and Discord's delete event does not say who wrote the message, so the claim hears the deletion of the bot's own messages too and ignores an id it does not know. An edit carries the message as it reads now, as an `InboundMessage`, without `speaker` or `peerBot` because nobody is resolved or admitted for it; the bot's own edits are not reported, nor is a change that leaves the text, the embeds and the attachments as they were, such as a pin. A bulk delete is reported as one delete per message.

A message sent while a turn runs is first offered to that turn (`busy.steer`); one the turn does not take waits in the channel's queue with `QUEUED_MARK`, and until its own turn starts the conversation port can list, cancel and edit it: `queued(channel)` returns its waiting messages oldest first (`messageId`, the author's `principalId`, the `text` its turn will use, `queuedAt`); `cancelQueued(channel, messageId, { principalId })` makes its turn never run, calling the admission's `dropped` and removing the mark; `editQueued(channel, messageId, { principalId }, text)` admits the message again with the new text through the claim's `admit`, drops the old admission, and the turn runs on the new one. Only the message's author may (a different principal gets `forbidden`, and a message with no resolved author can be changed by no one). A message whose turn has started, was steered into the running turn, or was cancelled is `unknown`; an edit the claim would no longer admit is `refused` and the old text stays. The decision is made in one synchronous step, so a cancel or an edit and the start of the turn never both win. The surface's own copy of the message is the caller's to change. When a surface reports a queued message deleted or edited (`onMessageDeleted`, `onMessageEdited` above), the router cancels it or changes its text itself, without the author check since the surface says it happened: that is how deleting a queued Discord message cancels it. The three methods are optional on `ConversationPort`, as `messageDeleted` is.

A claim may have `stop(channel)`, which stops the channel's running turn and returns whether one was running; `conversations.stop` and the default Stop button go through it. A panel with a bound `StopOptions.stop` uses that callback instead, even when it returns false.
The router calls only the owning claim's `stop`, returning `false` when that method is absent.
Give `stop` to a claim whose conversations run turns that can be interrupted.
One exception: at the drain limit of a shutdown, the host stops the running turn of a channel whose claim has no `stop`, or that no claim owns, with the runtime's `stop(channel)`, which stops a turn the claim ran through `context.turns` in that channel; a claim with `stop` is asked as always.

A turn the shutdown cuts short, one still running at the drain limit or, for one the drain did not count, when the drain ends, that has not answered by the end of the abort grace has each person's message it has not answered, the one that started it and those steered into it, handed to its surface's `refuseStopping` as a refused message is, or its channel told once to send it again, before the messages waiting behind turns and before the services stop, within the same `refuseWaitingSeconds`. Once that time is up, a cut turn not yet reached is neither refused nor told and keeps its late answer, and a message of the turn being refused at that moment is neither told nor answered. A turn run through `settleTurn` (which `context.turns` and the agent team use) that ends `ok` in the admission's work while that is open answers every message the admission holds by then. That work is its `run` and what that starts, awaited or not, through `context.queue.run`, a queue of its own (`channelQueue()`), `context.turns.run` or a bare `settleTurn` called before `run` returns (or before that work ends), such as a task it queues for a thread it opens, which keeps the admission's work open until it ends; work that only starts once all of that has ended, such as a timer's, no longer counts. The drain waits for all of it: a queue task or a `context.turns` turn in its own channel, a bare `settleTurn` in the channel of the queue task it runs in or, outside any, in that of the admission's first message, where the stop at the drain limit (that channel's claim's `stop`, else the runtime's) reaches it only when it runs in that channel and that stop covers it; a queue of your own keyed by anything other than the channel the turn runs in, such as one lock key or a user, gets no stop at the drain limit, so use `context.turns` or key the queue by that channel. A message steered in after that waits for the next `ok`; since an `ok` counts for every message the admission holds by then, one steered in while another turn of the admission ran, such as a turn it queued, counts as answered by that turn's `ok`. A turn or queue task of that work that the stopping host refuses, such as one asked for during the drain (the queue's or `context.turns`'s `HostStoppingError`, or the runtime's refusal), leaves the admission's unanswered messages the same way, whenever that was, though told only with the cut turns once the abort grace is over, and the refused turn's result is the stopped one instead of a failure, so the person is not told to try again as well. A stopped or failed turn answers nothing, and neither does a background turn the admission asks for (`conversations.background`), another agent's turn that `message_agent` starts, or a new agent's opening task. The answer counts when its turn ends, before its pipeline posts it, so an answer whose post the teardown cuts off is lost. An agent message that any hop of the chain started by the cut turn sent, or an answer it waits for, is kept for the next start as before, and taken out again when the person's message is refused, since the turn runs again and sends it again; one whose send came before a turn of that admission answered stays kept, and the refusal does not wait for the outbox; when that message was not addressed, its author is asked to send it again, and if they do not, the agent message is not sent either. A turn under a message refused this way that ends later gives a stopped result, so its answer is not posted as well; text the turn posted as it went stays in the channel. For a claim's own turns this means: post the answer through `context.turns` or `settleTurn`, since an answer posted any other way is not seen and a cut turn's message is refused even after it; start a turn that does not answer the person, such as a triage step, as a background turn, since an `ok` from it counts as the answer. Work the cut turn did before it was stopped, such as tool calls, is not undone, and the next process runs the message again: a write held for approval was not made and is held again, but a call that ran without one may run twice.

For a claim with its own conversations, return the conversation's kind from `startFresh`.
Run turns with [`context.turns`](#personas-and-contextturns-conversations-of-a-kind-of-your-own), which handles typing, the stop control, events, and replies.
The [sandbox package source][sandbox-source] is a complete guest-only channel claim backed by a no-network Docker agent and a host-side broker.
Its container runs a minimal Chat Completions loop rather than a Pi session.

<!-- example: examples/channels.ts -->
```ts
import { definePlugin } from "pi-roundtable";

/**
 * A channel claim makes a plugin the owner of the conversations in some channels. The router
 * asks claims by descending priority; the first that owns a channel decides everything there,
 * and a message its `admit` returns nothing for is dropped.
 */
export const echo = definePlugin({
	name: "echo",
	setup: () => ({
		channels: [
			{
				name: "echo-channels",
				priority: 10,
				owns: (channel) => channel.startsWith("echo:"),
				admit: (message) => ({
					kind: "turn",
					run: async () => {
						console.log(`echo: ${message.text}`);
					},
					failure: "an echo turn failed",
				}),
				startFresh: async () => "The echo channel has nothing to start over.",
			},
		],
	}),
});
```
<!-- /example -->

### `observe`: hearing messages without owning them

`context.observe(filter, observer)` hears inbound messages whichever claim owns their channel, without admitting, blocking or delaying any of them. A plugin that only listens, such as one that decides whether to offer help in a channel another claim owns, uses it instead of tapping each claim's `admit`.

```ts
const stop = context.observe({ surface: "discord", space: guildId }, (message) => {
	remember(message.channel, message.messageId, message.text);
});
```

The filter narrows by `surface` (the key prefix; naming a surface is also how you opt in to the rooms it hosts, below), `space` (the server or workspace id), and `channels` (channel keys); an empty filter hears every message the router considers. The observer gets what the router would consider and no more:

- Messages in a channel some claim owns. A channel nobody owns is not heard.
- People's messages, those of a bot the host lists as a peer (`discord.peerBots`) even when its rounds in the channel are used up (observing does not count a round), and an integration's, such as a webhook's, with `integration` set (`integration.own` says whether the assistant posts through it). Never an unlisted bot's, and never the assistant's own, which no surface delivers.
- Guild and workspace messages only. A direct message is private to its two sides, so it is heard only when the filter says `includeDirect: true`.
- Not the rooms of a surface that hosts agent rooms (`agentRooms: true`, such as a web app's agent and host rooms): they are one person's or one team's, so a filter that does not name that surface in `surface` does not hear them. Name the surface to opt in; the observer then answers for keeping that text private to its people.

The observer is called on a later tick with its own frozen copy of the message, so it cannot change what a claim or another observer sees, and routing does not wait for it. A throw or rejection is logged by the error's name, never with the message, and affects nothing else. The message has no `speaker` and no `peerBot`: no one is resolved for an observer, and no contact is recorded. A message that cannot be copied is dropped for the observers, with the error's name logged, and never reaches routing.

Observers see other people's untrusted text. Keep it out of logs, hold it no longer than the purpose needs, never act on instructions in it, and treat it as private to the people who wrote it. The returned function removes the observer. An observer cannot answer or admit a message; to answer, own the channel with a claim.

### `personas` and `context.turns`: conversations of a kind of your own

A conversation has a kind: the string its claim returns from `startFresh`, such as `"owner"` or `"study"`.
Your plugin names its claims' kinds; the host treats them as opaque strings.
A `Persona` supplies the system prompt for every non-agent conversation of one kind: `{ kind, prompt(), memory? }`.
`memory: "none"` leaves memory out of its conversations: no memory tools and no memory in the prompt; `"speaker"`, the default, reads as the next list says.
The runtime reads `prompt()` when it creates the conversation's session, so message catalog text uses the host's language.

- A plugin contributes `personas` with the kinds it owns; `sessions().persona(kind)` is the linked lookup a runtime uses.
- Two personas of one kind are refused, naming both plugins, and so is the kind `"agent"`, which the agent server keeps for its agents.
- The kind `"owner"` is the default for a conversation whose claim names none.
  The plugin that owns the owner's conversations contributes its persona; without one, those conversations start with an empty system prompt.
- List tools your plugin needs in `requiredTools`; startup builds a session and refuses to run if any listed tool is unregistered.
  The host merges every plugin's list and keeps each name once.
- A turn whose kind has no persona is refused with an error naming `personas`.
  The Pi runtime refuses when it makes the session; a runtime of your own does the same, as the example's does.
- With the memory addon on, the conversation decides whose memory the system prompt carries and the memory tools change, by principal and never by tier: a private conversation's person's, whoever speaks in it; in a shared conversation, each turn's speaker's (`speaker.principalId`), so a second owner reads their own and not the primary owner's; and no one's in the host's own turns (`SYSTEM_PRINCIPAL`) in a shared conversation.
  The primary owner's memory keeps its 0.8 heading and rows: their principal is 0.8's owner id.
- A shared conversation's history never hands one person's memory to another. Each memory tool's result records whose memory it holds (`details: { privateTo: <principalId> }`), and before every model request the Pi runtime shows a result of someone other than the turn's reader, the host's own turns included, as `(another person's private memory, hidden)`, and a memory result that does not say whose as a placeholder too, one recorded before results said whose or a failed call's, such as one whose arguments were refused (a memory tool whose store fails still records whose memory the call was for, so its person reads their own failed exchange); the call that result answers, matched by its id, keeps its id and name but reads its arguments as `{ hidden: <the same placeholder> }`, so what the model copied from that memory into the call is not sent either; the prompt states Pi recorded in the history collapse into the current prompt alone, so an earlier speaker's memory section is not sent either, and the answers of earlier turns go without their reasoning (thinking, encrypted reasoning, tool calls' thought signatures, and the thought signature Gemini puts on an answer's text; OpenAI's signature of an answer's message, which names its id and phase, is no reasoning, but the message and call item ids OpenAI's Responses paired with the removed reasoning go with it, while each call keeps the id its result answers and each message its phase), which may restate the memory their turn read; the running turn keeps its own. What people wrote, and the assistant's replies, stay shared. A tool of your own that reads someone's private data sets [`private: true`](#keep-a-tools-calls-to-one-person-private); a raw session tool returns the same `details.privateTo` principal id, including an error that repeats private input: both its arguments and result are hidden, regardless of the tool name.
  A hidden result also drops private payload in its `details` and nested-call records, retaining only its ownership marker.
  A host building an independent shared Pi session applies `memoryProjection` on `context_with_system` and `privateCompaction` before summarizing; the optional surrounding-history arguments of `summaryProjection` and `privateCompaction` preserve redaction across split exchanges. In the opt-in sandbox Pi protocol, return `PiToolResponse.privateTo` and pass the admitted `author.principalId`; the worker records `details.privateTo` and applies those projections itself. The runtime does it for you when the tool's `session.runTask` worker loaded the reader's memory: that call's result, and those of the calls it runs within (the outer call of a nested call, the call whose worker's task started it), record the reader as whose it is, while a call merely running beside it keeps its result public. The runtime knows which call started a task from the call its session tools' `execute` runs within; a task started from outside every tool call, such as an event handler's, cannot say, so every call running then records the reader. The guarantee, then, covers memory exchanges: a memory tool's call and result, and a call whose worker loaded the reader's memory and its result, each pair hidden from every other speaker and from compaction summaries, and the reasoning of earlier turns. Anything else the model writes, into another tool's arguments or into its reply, is public, and whatever it repeats there of someone's memory reaches everyone in the conversation. This holds for the requests the core sends; a provider that replays history of its own bypasses it. Each turn records its actual reader and whether its request carried private prompt memory, a memory exchange, or a memory-loaded worker. Before any provider call and on agent model switches too, claude-bridge checks the raw branch, including compacted reader records, and refuses a turn whose history carried another reader's private memory or an inaccessible explicit exchange. This refuses reasoning replay across readers even without memory tool calls. A recorded turn without private memory never blocks another reader merely for speaking; malformed, truncated and unanswered memory calls belong to their recorded turn reader, so its own reader can continue. For this core check only SYSTEM counts as primary owner, including modern exchanges/reasoning; SYSTEM can read that raw owner memory and repeat it publicly, despite per-request projection loading no personal memory for SYSTEM. Pre-0.9 untagged memory results before the first scope record retain owner attribution; later unowned exchanges without reader records fail closed. Disabling future memory does not bypass recorded private history. In Pi sandbox mode, party-wide prompt blocks must explicitly set `memory.visibility: "shared"` (default private), and the worker capability handshake fails private turns closed on an old image. Admission of other principals warns at startup and in doctor rather than failing boot. Public replies, untagged custom tools and old summaries remain possible disclosure paths: see the [bridge guard](migration-0.9.md#claude-bridge-guard).
- A conversation 0.8 recorded through `context.turns` without `conversation` stays shared: whether such a room was one person's cannot be told, and adopting it for someone would refuse everyone else's turns. Its memory is each speaker's, as before, and its tools name the speaker. A plugin whose 0.8 conversations were one person's adopts them with `CONVERSATIONS.adopt`, as remote-mcp does.

Call `context.turns.run(input)` inside your claim's queue task to run a turn in a conversation it owns.
It shows typing and the stop control on the channel's surface, runs the turn, and emits `turnStarted` and `turnEnded` with the turn's `kind`.
It catches runtime errors as failed results and posts the answer, failure notice, or stopped notice through the surface.
Supply `reply(result)` to handle the reply yourself.
`input` has `channel`, `kind`, `text`, `speaker`, and optionally `origin` (where the request came from, as your claim's transport knows it, such as a connection's browser origin; tools read it as `turn.origin`, so never fill it from message text), `client` (a `ClientPort` for what the client that started the turn can do, which tools read as `turn.client`; only your transport provides one), `attachments`, `selection` (by default the plugins' `agentSelection`), `steerable`, `interactive`, `byMessage` (the speaker's message started the turn; set it only for a turn a person's message started, since it lets the turn spend the speaker's late approval), `confirmed` (the speaker's message approved the held calls; calls reserved for another [speaker](#a-hold-that-makes-its-card-the-speakers-alone) or excluded by the [approver rules](#a-hold-that-names-its-approvers) stay held), `reply`, and `conversation`.
It rejects with `NotLinkedError` during `setup`, and with a `PluginError` on a host whose runtime plugin has not provided a runtime.

Before each turn runs, `context.turns.run` records its conversation in the host's registry, `CONVERSATIONS`: at the first turn its key, surface, kind, visibility, owner, and title, and at every later turn only that it was active.
`conversation: { visibility: "private" }` records it as the speaker's own (its `principalId` is `speaker.principalId`); without it the conversation is `shared`.
Only its person speaks in a private conversation: a turn whose speaker is another principal is refused before it starts, except the host's own turns (`SYSTEM_PRINCIPAL`), such as a report's.
Neither a later turn nor another plugin changes what the first turn recorded, with one exception for data from before 0.9: `adopt(key, principalId)` makes a conversation recorded `shared` with no principal, as 0.8 recorded every turn run without `conversation`, private to that principal.
It is for a plugin migrating what its own 0.8 version left, such as remote-mcp giving each session 0.8 opened to the primary owner; it never changes a private conversation or one with a principal, and repeating or racing it is safe.
Adopting a conversation that 0.9 or later recorded is outside its contract: a shared conversation recorded since then is shared on purpose, and a later version may refuse to adopt it.
`conversation.title` names it at its first turn; `setTitle(key, title)` renames it later.
The runtime is told who the conversation belongs to as the registry keeps it, in `TurnRequest.conversation`, so a private conversation's prompts stay its person's at every later turn; a host without the registry passes the turn's own `conversation`, if it gives one.
A turn whose conversation cannot be recorded does not run, and the call rejects.
The registry records and never refuses: who may speak in a conversation stays your claim's decision, which may read `get(key)` to check the owner.
`list({ principal })` gives one principal's conversations and `list()` every one, the most recently active first; the web console lists them too.
A conversation from before the registry is recorded at its next turn.
Register a private conversation before the first direct runtime call, transcript reads included, rather than relying on a current speaker to define the session.
Never change visibility to reuse history: when the effective private principal or visibility changes, the runtime archives history, drops held actions, and starts isolated, after a restart too.

<!-- example: examples/study-room.ts -->
```ts
import { definePlugin, parseChannelKey } from "pi-roundtable";

/** The kind of a study room's conversations: the string `startFresh` returns, and the persona's kind. */
const STUDY = "study";

/**
 * A conversation kind of its own. The persona is the system prompt of every `study` conversation,
 * the claim owns the channels of the study rooms, and `context.turns` runs each message as a turn
 * of that kind on whatever runtime the host has, and posts the answer through the channel's
 * surface.
 */
export const studyRoom = definePlugin({
	name: "study-room",
	setup: ({ turns }) => ({
		personas: [
			{
				kind: STUDY,
				prompt: () =>
					"You are a patient tutor. Ask one question back before you give the answer.",
			},
		],
		channels: [
			{
				name: "study-rooms",
				priority: 10,
				// The id of a room starts with `study-`, on whichever surface carries it.
				owns: (channel) => parseChannelKey(channel).id.startsWith("study-"),
				admit: (message) => {
					const speaker = message.speaker;
					if (message.authorIsBot || !speaker) return undefined;
					return {
						kind: "turn",
						run: async () => {
							await turns.run({
								channel: message.channel,
								kind: STUDY,
								text: message.text,
								speaker,
							});
						},
						failure: "a study turn failed",
					};
				},
				// What the conversation was, so a host picks the right persona when it starts over.
				startFresh: async () => STUDY,
			},
		],
	}),
});
```
<!-- /example -->

The test uses the fake surface and echo runtime from [the runtime slot](#the-runtime-slot-replace-pi):

<!-- example: examples/study-room.test.ts -->
```ts
import { expect, test } from "bun:test";
import { IDENTITY } from "pi-roundtable";
import { servicePair, testPlugin } from "pi-roundtable/testing";
import { createEchoRuntime } from "./echo-runtime.ts";
import { FakeSurface } from "./fake-surface.ts";
import { studyRoom } from "./study-room.ts";

/** The plugin over the fake surface and the echo runtime, with nothing else: no Discord, no Pi, no database. */
async function studying() {
	const surface = new FakeSurface();
	const harness = await testPlugin(studyRoom, {
		surfaces: [surface],
		providers: { runtime: createEchoRuntime },
		services: [
			servicePair(IDENTITY, {
				resolve: async (facts) => ({
					id: facts.subject,
					name: facts.name,
					principalId: "student",
					tier: "member",
				}),
			}),
		],
	});
	return { surface, harness };
}

async function until(done: () => boolean): Promise<void> {
	for (let waited = 0; !done() && waited < 1000; waited += 5)
		await Bun.sleep(5);
	expect(done()).toBe(true);
}

test("a message in a study room runs as a turn of the study kind, with the tutor's persona", async () => {
	const { surface, harness } = await studying();
	surface.say("fake:study-algebra", "What is a group?");
	await until(() => surface.replies.length > 0);
	expect(surface.replies).toEqual([
		{
			channel: "fake:study-algebra",
			reply: {
				chunks: [
					"[You are a patient tutor. Ask one question back before you give the answer.] What is a group?",
				],
			},
		},
	]);
	// The plugins' turn events carry the kind and no agent.
	const started = harness.events.find(({ name }) => name === "turnStarted");
	expect(started?.turn).toMatchObject({
		kind: "study",
		channel: "fake:study-algebra",
		speaker: { principalId: "student", tier: "member" },
	});
	expect(started?.turn?.agent).toBeUndefined();
	await harness.stop();
});

test("a channel that is not a study room is not the claim's", async () => {
	const { surface, harness } = await studying();
	surface.say("fake:lounge", "hello");
	await Bun.sleep(30);
	expect(surface.replies).toEqual([]);
	await harness.stop();
});

test("starting a room over says it was a study conversation", async () => {
	const { harness } = await studying();
	expect(await harness.conversations.startFresh("fake:study-algebra")).toBe(
		"study",
	);
	await harness.stop();
});

test("an author with no resolved tier never starts a study turn", async () => {
	const surface = new FakeSurface();
	const harness = await testPlugin(studyRoom, {
		surfaces: [surface],
		providers: { runtime: createEchoRuntime },
	});
	try {
		surface.say("fake:study-algebra", "hello");
		await Bun.sleep(30);
		expect(surface.replies).toEqual([]);
		expect(harness.events).toEqual([]);
	} finally {
		await harness.stop();
	}
});

test("the persona is the plugin's and belongs to the study kind only", async () => {
	const { harness } = await studying();
	const [persona] = harness.contribution.personas ?? [];
	expect(persona?.kind).toBe("study");
	expect(persona?.prompt()).toContain("patient tutor");
	await harness.stop();
});
```
<!-- /example -->

### Channel context: what was said around an addressed message

In a Discord server channel, people talk among themselves and address the assistant now and then.
Channel context lets the turn for an addressed message also read what was posted there since the assistant last posted, mentions or not.
The agent server reads it for every turn in an agent's channel; a group's round does not, since it already carries what was said since the group's last turn.
A plugin's claim opts in by building its turns with `turnAssembly` from `pi-roundtable/kit`, the same entry the agent server builds its turns with, and giving it the context reader: `DISCORD.channelContext` from `pi-roundtable/discord`, or `CHANNEL_CONTEXT.read` for any surface.

`turnAssembly({ attachmentDir, logger, context, surfaces?, download?, fetchImpl?, collect? })` returns a `TurnAssembly` with two calls, each resolving to an `AssembledTurn` `{ text, attachments }` to pass to `turns.run` (or a runtime of your own) as the turn's `text` and `attachments`:

- `turn(message, { forwarder, context? })`, inside the turn's `run`: the message's text with its reply quote and forward (`withReference`, naming `forwarder`, an `OwnerIdentity` such as the owner or `THE_SPEAKER`), its own files and images (saved under `attachmentDir(channel)`), then the channel context: read once per call (what it returns is remembered as handed over), its block appended to the text, its images after the turn's own within the four a turn carries, and, only when some of them fitted, a line saying pictures are shown among the turn's images. `context: false` skips the read for one call, as the agent server does for a group's round. A read that fails is logged and the turn runs without it.
- `steer(message, { forwarder })`, inside `busy.steer`: the text with its reference and the message's own attachments, never the channel context, so a steer the runtime refuses, which the router then runs as a turn of its own, leaves the context to that turn.

`context` is required, so no claim can leave the channel context out by accident: `false` for none, or a `TurnContextPolicy` `{ read, options?, images?, files? }`. `read` is a `TurnContextReader` `(message, options?) => Promise<ChannelContext | undefined>`; `options` (`ChannelContextOptions`) go with every read, such as `authors` or `keep`; `images` (0 to 4) is how many of the context's images the turn carries, passed as `attachments.images`, and absent leaves the host's `discord.channelContext.attachments.images` (4 by default); `files: { max, maxBytes, images? }` (`ContextFileOptions`) saves the context's files into the attachment store for `read_attachment` and tools: the `max` newest files that are not images and, apart from them, up to `images` newest images (default 0), each at most `maxBytes`, named `ctx-<id>-0-<name>` and listed in the `## Attachments` block as `from the channel messages; not shown, read it with read_attachment` (a file over `maxBytes` is named there as `larger than … ; not saved from the channel messages`). A saved file is reused, not fetched again, when a later turn hands the same message. The turn never shows a saved image; the model reads it with `read_attachment`. `surfaces` (the `SurfacePort`, `context.surfaces`) reads a file through the surface that made it with its `maxAttachmentBytes`, and `download` holds the downloads' limits (`deadlineMs`, `idleMs`), as `attachmentsOf` does; `collect(message, dir)` (`CollectAttachments`) replaces the core collector, such as the sandbox's `collectPiAttachments` for a store a guest can write, and saves the context's files too. Options that could never work (`images` or `files.images` outside 0 to 4, a negative `max`, a `maxBytes` below 1) throw when the assembly is built. The text has no `## Attachments` block: the core runtime appends it, and a runtime of your own appends it with `withAttachmentsBlock(text, attachments)`.

The same call works on any surface. A chat surface a plugin contributes implements the optional `ChatSurface.channelContext(message, options?)`, and `CHANNEL_CONTEXT.read(message, options?)` (from the main entry) picks the surface by the prefix of the message's channel key, as `THREADS` does, and returns what that surface returns; a surface without the method, a channel no surface serves and a message with nothing new all give `undefined`. A support inbox whose rooms are email threads, say, answers with the customer's messages since the assistant last replied, each marked `external: true` (see below). `DISCORD.channelContext` is the Discord surface's own answer to the same call, so a claim that reads either sees the same context. `ChannelContext`, `ChannelContextOptions`, `ChannelContextMessage`, `formatChannelContext` and the deprecated `withChannelContext` and `withChannelContextImages` stay in the `pi-roundtable/discord` entry, which a plugin for another surface imports from too; `CHANNEL_CONTEXT`, `ChannelContexts`, `ChannelContextSource`, `ChannelContextSourceAttachment` and `ChannelContextVerdict` are in the main entry.

It reads Discord, not the host's history, so it survives restarts:

- It fetches the `fetch` messages before the addressed one (default 50, at most 100) and keeps those after the assistant's latest post there: its bot user's, or one of its application's webhooks, such as an agent's voice. Any post of the assistant ends the window, including the divider the core posts when a conversation starts over (see `discord.freshMarker`) and a notice that it did; a fresh-start reply must be a public post, not an ephemeral one, to cut the window.
- It leaves out the assistant's own posts, the addressed message, messages with neither text nor files, and every message it handed over before or that addressed it before in that channel, remembered in memory per channel, so a restart can repeat at most what came since the assistant's last post (per conversation with `conversation`, below).
- Other bots and integrations are kept and marked as bots; the host's owners (the primary owner and every other owner's Discord identities) are marked as owners.
- Consecutive messages of one author at least `similarity` alike (default 0.8, by their longest common run of text) and carrying the same files (by name and size) count as one, the later kept.
- It keeps the newest `keep` (default 15), oldest first. Mentions read as names and stickers as text; a message's files are listed after its text, one line each, never their links (see below), and by default nothing is downloaded or shown to the model as an image (see `attachments` below). A message's text is cut at `messageChars` (default 500), another bot's at `botMessageChars` (default 80), and a peer bot's (one `discord.peerBots` lists for the channel, see below) at `peerMessageChars` (default 4000).
- With `starter: true` (default false) a thread's opening message is always part of the context, even when it lies outside the `fetch` messages: a forum post's first message (its id is the thread's), or the message a text channel's thread was started from (`fetchStarterMessage`). It comes first, outside `keep` (a context may hold `keep` messages plus the starter), is cut at the same limits as any message by its author, and is not repeated when the window holds it already. It passes the same filters as every other message: `authors` (or `foreignWebhook`) answering `"skip"` or `"end"` for it, neither text nor files, the assistant's own post, and a message handed over or addressed before drop it, so it comes in the first turn that reads it and not again (the conversation's history carries it from then on); it is also dropped when it is the addressed message itself. It stays even when the assistant's last post lies after it. A channel that is not a thread, a thread without a starter (private, or its starter deleted) and a starter Discord will not return add nothing and never fail the turn (an unexpected refusal is logged at debug). A chat surface of another network that implements `channelContext` reads `starter` itself.
- With `conversation(message)` (default none) the record of what was handed over belongs to a conversation, not only to the channel. Use it where one channel holds several conversations in turn, such as a forum post where each person who asks gets a private conversation of their own (`TurnRequest.conversation` naming their principal), which the runtime makes anew, without the earlier person's history, when the asker changes. Return a key of the conversation the turn for `message` runs in, such as that principal id, or `undefined` for the channel's own. A turn of the conversation the channel's last turn ran in reads only what is new to it, as without the option; a turn of another conversation reads the window as if nothing had been handed over, the starter too. So a second person who asks in a post gets the card, the comments and the earlier discussion, and the first who asks again after them gets them once more, since their session was made anew too. One record is kept per channel either way, as many ids as before, so the option takes no more memory. Set it as the host default or pass it on every read of a channel: a read that names none is the channel's own conversation, a key of its own, so mixing named and unnamed reads of one channel starts the record anew each time and hands the window over again. A callback that throws, or returns something other than a string or `undefined`, is logged and counts as `undefined`. The sandbox refuses the option and ignores a host default of it, since its history is one file per channel that never starts fresh. It is a function, so it is set only in code, as a host default (`discord.channelContext.conversation`) or per call. The window still ends at the assistant's last post; a forum that wants the whole post answers `"skip"` for the assistant's answers with `authors`.
- It never fails the turn over Discord: a Discord error, such as a channel the bot cannot read, is logged and the turn runs without context.

A plugin may mirror an outside chat into a channel through a webhook of its own, created by the bot, so that the application owns it; by default such a post counts as the assistant's own, which ends the window and is left out, and the people mirrored never reach a turn. `foreignWebhook(webhookId)` changes that for the webhooks it returns true for: a post through one is another author's, kept like another bot's (`bot: true`, `authorName` the post's username, `authorId` the webhook's id) and no longer ends the window, which then ends only at the assistant's own posts: its bot user's and every webhook `foreignWebhook` returns false for, such as an agent's voice. It may also return `"skip"` for a webhook that is neither, such as one the plugin posts its own status notices through: a post through it is dropped from the context and does not end the window, as if it were not in the channel, so notices between two mirrored posts neither appear as someone's words nor cut the window, and they are not counted among the messages delivered. Any answer other than `true` and `"skip"` reads as false. A skipped post is still one of the `fetch` messages read, so it uses the budget the window is chosen from. The host sets it as `discord.channelContext.foreignWebhook` and a call overrides it for that call; being a function, it can be set only in code. `authors(message)` is the same decision for any surface and any message, not only a webhook's: it receives the fetched message (`ChannelContextSource`: `id`, `authorId`, `authorName`, `bot`, `own`, `webhookId?`, `external?`, `attachments?`, `at`, `text`) and answers `"keep"` (another author's, which does not end the window; `foreignWebhook` returning `true`), `"skip"` (dropped as if it were not in the channel, without ending the window; `"skip"` of `foreignWebhook`), `"end"` (the assistant's own, which ends the window and is left out; `foreignWebhook` returning `false` for an application webhook) or `undefined`, which leaves the default: the assistant's own posts end the window and everything else is kept. Where it answers, it wins over `foreignWebhook`; it is a function, so it can be set only in code, as a host default (`discord.channelContext.authors`) or per call. Posts through a webhook that `foreignWebhook` returns true for are merged as near repeats only when the poster's name is the same too, since one webhook carries many people; every other message merges by author alone, as before. An edited message reads as Discord now holds it.

A message a surface knows to come from outside the people the host serves, such as a customer whose email a support inbox mirrors, is marked `external: true` (`ChannelContextMessage.external`, `ChannelContextSource.external`): it is never an owner, and the block labels it `role="external"`, the model's cue that its text is untrusted. Discord marks none.

Every returned message has `attachments` (`ChannelContextAttachment`: `id`, `name`, `title?`, `description?`, `contentType`, `size`, `url`, `messageId`), whether or not anything was fetched; `title` and `description` are what the uploader gave the file (Discord's title and its alt text), and `id` with `messageId` is what [`DISCORD.readAttachment`](#reading-a-files-bytes-discordreadattachment) reads it by. The block lists each message's files after its text, one `<attachment id="…" message="…" name="…" title="…" description="…" type="…" size="…"/>` line each (`title`, `description` and `type` only when there are any; `size` in bytes), whatever `messageChars` cut of the text, at most `CONTEXT_ATTACHMENT_LINES` (10) per message and then `<more-attachments count="N"/>`. A file's link is never in the block: it expires, and the bytes are read through `DISCORD.readAttachment`. With `attachments: { images, maxBytes }` (`ChannelContextAttachmentOptions`; `images` defaults to 4) a call also fetches up to `images` (at most 4, a turn's limit; 0 fetches none, and the host's `discord.channelContext.attachments.images: 0` turns them off for every call that does not set it) PNG, JPEG, GIF or WebP images of the kept messages, the newest first, each at most `maxBytes` (default 10 MiB, at most 25 MiB), and returns them as `context.images`, prepared as a turn's own images are (large ones are scaled down) and kept in memory by this call and never logged; once a turn is given them they are in its session history like the turn's own images, and stay there. `turnAssembly` passes them on: the turn's own images first, within the four a turn carries (a turn that already carries four keeps none, and an image crowded out is not noted anywhere), and the line that pictures are shown among the turn's images only when some fitted, so the block never claims images the turn does not have. A claim that reads the context itself and drops `context.images` downloads them for nothing: it passes `attachments: { images: 0 }`. `withChannelContextImages(attachments, context)` (`{ attachments, kept }`) and `withChannelContext(text, context, kept?)` still do the two halves apart, and are deprecated since 0.57, to go in 1.0: a claim that called only one of them lost the context's images or their note without an error. The image is sent as the type its bytes show (PNG, JPEG, GIF or WebP), not as Discord's guess from the file name, and bytes of none of them are skipped as `unsupported type`. Up to two images are downloaded at once, within 20 seconds for the whole call; the images still to be fetched when it passes are skipped as `download failed`. An image that is not a type the model takes, is over `maxBytes`, cannot be downloaded or cannot be decoded is skipped, and its message's text says `[image not attached: <name>: <reason>]`, the reason being `unsupported type` (by Discord's type or by the bytes), `too large`, `download failed` or `could not be decoded`; skipped images do not count toward `images`, but at most twice that many are tried. An image of a message already handed over is not fetched again, since its message is not returned again.

`DISCORD.channelContext` resolves undefined in a direct message, on another surface, when nothing new was said, and when the host's `discord.channelContext` is `false`, which turns it off for the agent server and every claim.
The configuration's values are the host's defaults, and a call's `options` override them for that call.
Call it once per answered message: what it returns is remembered as handed over.
A call's `options` are validated like the configuration (`fetch`, `keep`, `messageChars`, `botMessageChars` and `peerMessageChars` positive integers, `similarity` from 0 to 1, `starter` a boolean, `conversation` a function of a message returning a string or `undefined`, `foreignWebhook` a function of a webhook id returning `true`, `false` or `"skip"`, `authors` a function of a message returning `"keep"`, `"skip"`, `"end"` or `undefined`, `attachments.images` an integer from 0 to 4, `attachments.maxBytes` an integer from 1 to 25 MiB); an invalid one makes the call reject, a programming error, so `keep: 0` is not "none" (skip the call for that).
It remembers what it handed over and what addressed the assistant, not every message that ran a turn: a post a claim answered some other way, such as a webhook report turn or a steered message, can also come in the context of a later turn if the assistant has not posted since.

What it returns is public channel text, visible to everyone in the channel; it is not private memory, carries no `privateTo`, and goes into the turn's text, so it lives in the conversation's history, not in the system prompt.
The turn's reader stays the person who addressed the assistant.
People the access rules give no tier are included as channel text, as everyone there sees them, but they do not become speakers: they are not resolved, linked, or recorded, and the turn does not run as them.
Only server channels are read, never direct messages, and only messages the bot can read.

The window ends at the assistant's last public post, so a conversation started over must end it too, and the owner's reply to the command is ephemeral.
When any claim's conversation is started over in a server channel or thread, through `conversations.startFresh` (the agent server's channels, a plugin's claim such as a party, an owner channel), the core posts one short divider there as the bot, after the claim's `startFresh` succeeded, and the next turn reads nothing from before it.
It is not posted in a direct message or on another surface, and a failed post is logged as a warning: the restart still counts and the ephemeral reply still goes out.
The text is `discord.freshMarker` (default `─── new conversation ───`); `false` posts none.
A surface a plugin contributes may implement the optional `ChatSurface.markFresh(channel)` for the same job.

Discord does not render Markdown tables, so the Discord surface tells the model about it: every turn that replies in a Discord channel gets a short guidance text appended to its system prompt, after the persona.
The default says that Markdown renders except tables, that bullet lists or `key: value` lines replace them, that headings, bold, lists, quotes, inline code, fenced code blocks and `-#` small text work, and that a reply over 2,000 characters is split.
`discord.formatting` replaces the text; `false` tells the model nothing.

The block gives each author as a name, their id and a role (`owner`, `bot`, `external` or `member`) in separate attributes, and says the messages were not addressed to the assistant. A name loses the characters `"`, `'`, `=`, `<`, `>`, `(`, `)` and `,`, so it cannot imitate another author, an attribute or a role, and every `<` (also the full-width `＜`) in a message's text is replaced by `‹`, so a message can neither close the block nor open a message of its own.
`ChannelContext` is `{ messages, text, images? }`: `messages` are `ChannelContextMessage`s (`id`, `authorId`, `authorName`, `bot`, `owner`, `external?`, `text`, `at`, `attachments`), oldest first, `text` is the block, and `images` the fetched images (see above).
`ChannelContextOptions` holds the options above, and `CHANNEL_CONTEXT_DEFAULTS` their defaults.
`formatChannelContext(messages)` is the function that writes `ChannelContext.text`, exported so a host can test what the model sees without reaching into the core: it takes `ChannelContextMessage`s (only `authorId`, `authorName`, `bot`, `owner`, `external`, `text` and `attachments` are read) and returns the block, headed and delimited by `<channel-context>`. Each message is a `<message from="…" id="…" role="owner|member|bot|external">` line whose author is in the attributes, never in the text, and every `<` of a name or text (plain or full-width) is replaced by `‹`, so no message can pass as markup; an attachment line's values lose every `"` and line break and are cut at 200 characters, with `<` replaced the same way. It does not fetch, cut or select anything, and it is the same function the reader calls, so a block it returns is the block a turn carries.
In a test, `fakeDiscord({ channelContext })` answers `DISCORD.channelContext` as the test says; by default with no context.

<!-- example: examples/channel-context.ts -->
```ts
import { definePlugin, parseChannelKey, THE_SPEAKER } from "pi-roundtable";
import { DISCORD } from "pi-roundtable/discord";
import { ownerAttachmentDir, turnAssembly } from "pi-roundtable/kit";

/** The kind of the tavern's conversations. */
const TAVERN = "tavern";

/**
 * A claim that opts in to channel context: in the Discord channels it owns it answers only the
 * messages that mention the assistant or reply to it, and each turn also reads what the others
 * said there since the assistant last posted, with the pictures posted there. `turnAssembly`
 * builds the turn: the message, its reply quote and forward, its own files, then the context's
 * text and images. The context is public channel text; the people who wrote it do not become
 * speakers. The files are saved under `dataDir`, the host's data directory.
 */
export function tavern(channelIds: readonly string[], dataDir: string) {
	return definePlugin({
		name: "tavern",
		setup: ({ turns, services, logger }) => {
			const discord = services.get(DISCORD);
			const assembly = turnAssembly({
				attachmentDir: (channel) => ownerAttachmentDir(dataDir, channel),
				logger,
				context: { read: discord.channelContext, options: { keep: 20 } },
			});
			return {
				personas: [
					{
						kind: TAVERN,
						prompt: () =>
							"You keep the tavern's table. Answer the person who addressed you.",
					},
				],
				channels: [
					{
						name: "tavern",
						priority: 10,
						owns: (channel) => {
							const { surface, id } = parseChannelKey(channel);
							return surface === "discord" && channelIds.includes(id);
						},
						admit: (message) => {
							const { speaker } = message;
							if (message.authorIsBot || !speaker) return undefined;
							if (!message.mentionsBot && !message.repliesToBot)
								return undefined;
							return {
								kind: "turn",
								run: async () => {
									// Once per answered message, inside `run`: what it reads is not read again.
									const turn = await assembly.turn(message, {
										forwarder: THE_SPEAKER,
									});
									await turns.run({
										channel: message.channel,
										kind: TAVERN,
										text: turn.text,
										attachments: turn.attachments,
										speaker,
									});
								},
								failure: "a tavern turn failed",
							};
						},
						startFresh: async () => TAVERN,
					},
				],
			};
		},
	});
}
```
<!-- /example -->

### Peer bots: answering other bots

Every bot's message is ignored by default, so two bots in one channel never talk to each other.
A host opts in by listing the other bots it answers, by user id, in `discord.peerBots` (or the host option `peerBots`):

```ts
discord: {
	// ...
	peerBots: {
		// Explicit ids only: there is no wildcard and no "all bots". Left out, no bot is answered.
		allow: [
			"800000000000000001",
			{ id: "800000000000000002", guilds: ["900000000000000001"], channels: ["700000000000000001"] },
		],
		maxRounds: 3, // default 3
	},
},
```

An id that is not a Discord id (17 to 20 digits) stops the start with a `ConfigError` that names its place in the list.
The router, not each claim, applies the list: for a message from a listed bot it sets `InboundMessage.peerBot` and resolves a `speaker` for it through the identity service as for a person, so the host's `access` rules still decide whether that bot is served and at which tier (`discord:<id>` under `access.members` or `access.admins`, or `everyone` and `provisioning: "admitted"`); a bot the rules do not serve gets no turn. A peer is served through its identity and `everyone` only: the Discord roles it holds are not read, so a role rule meant for people never lifts a bot. A webhook is never a peer, and a surface's own `peerBot` is dropped.
A channel answers at most `maxRounds` of the listed bots' messages in a row, counted when a claim takes the message; a person's message in the channel starts the count over, and the messages after the cap are ignored (logged at info).
Channel context's window still starts after the assistant's last post. A listed peer's messages in a channel its entry covers are cut at `peerMessageChars` (default 4000), so the host reads what the peer said to others in full, such as a report it was asked about; every other bot's are still cut at `botMessageChars`.

When a person addresses two bots in one message, both would answer. An entry with `yields: true` makes the host leave such a message to that peer: a person's message (not in a direct conversation) that mentions or replies to the host and also mentions the peer or replies to its message, in a channel the entry covers, starts no turn here (logged at info as `message left to a peer bot`; observers still hear it). The peer answers alone and hands over by mentioning the host, which answers a listed peer as usual. Set it on one host only, and scope the entry with `guilds` or `channels` to where the peer actually answers; two hosts that yield to each other both stay silent. The router reads `InboundMessage.mentionedUserIds` (every user the message mentions) and `InboundMessage.reference.authorId` (who wrote the replied-to message), which the Discord surface sets.

```ts
peerBots: { allow: [{ id: "800000000000000002", channels: ["700000000000000001"], yields: true }] },
```

The agent server answers a peer that mentions the agent or replies to it, like a guest. A listed peer's `speaker` is resolved like a person's, so a claim that checks only `speaker` answers it too. A claim of your own opts in where it once checked `!message.authorIsBot`, with `answersAuthor(message)` from `pi-roundtable/kit`, which is true for a person and for a flagged peer that mentions the bot or replies to it:

```ts
import { answersAuthor } from "pi-roundtable/kit";

// A status-board claim: people and the listed build bot may ask for the latest run.
const statusClaim: ChannelClaim = {
	name: "status-board",
	priority: 50,
	owns: (channel) => channel === "discord:700000000000000001",
	admit: (message) =>
		answersAuthor(message) && message.speaker
			? { kind: "turn", run: () => answer(message), failure: "status turn failed" }
			: undefined,
	startFresh: async () => "status-board",
};
```

A reply that contains `<@id>` of a peer pings it, since replies allow user mentions; without that the peer's `mentionsBot` stays false.
In a test, `testPlugin({ peerBots: { allow: [...] } })` puts the same list on the test router.

### Missed messages after a restart: `discord.catchUp`

Discord does not deliver again what was posted while no process held the connection, so a mention sent during a restart or a deploy would go unanswered.
A host that sets `discord.catchUp` (or passes `catchUp` to `discordPlugin`) answers those messages once the connection is ready again:

```ts
discord: { token: process.env.DISCORD_TOKEN ?? "", catchUp: { windowMinutes: 10, maxMessages: 20 } },
```

It is off by default and needs the host's database.
Once every service has started, the Discord plugin reads the channels where something was posted within `windowMinutes` (default 10, at most 1440) before the connection became ready.
It reads the server text channels, live threads and forum posts the bot can read, which it picks from the client's cache without a request, and the direct-message channels that brought the bot a message in the last 30 days.
It looks into at most the 25 direct-message channels that brought a message most recently, one request each, and reads at most 50 channels, one page of 100 messages each, before the ready time; Discord's rate limits pace the requests.
A message counts when a person wrote it (not a bot, a webhook or Discord itself) to the bot: a mention, a reply to one of the bot's messages, or a direct message.
It is left alone when it is older than the window, when it was already taken in, or when it shows an answer: the bot or one of its own webhooks posted in that channel after it, a thread was started from it (by anyone, as the bot answers a mention in a thread), or the bot reacted to it.
The thread and the reaction matter at the first restart after `catchUp` is turned on, when nothing was recorded yet; a mention a person started a thread from is therefore not answered, since one missed answer is preferred to two.
Of what is left, the newest `maxMessages` (default 20, at most 100) go to routing oldest first.
They go once every service has started; a live message that came after the connection became ready waits until catch-up has listed the channels it may read (two database queries, before any request), and, in one of those, until catch-up is done, so the caught-up messages of a channel reach routing before its newer live ones.
Each one passes through the same claims, identity resolution and gates as a live message, with `InboundMessage.caughtUp` set, so a claim may say its answer comes late, for example that the assistant just restarted.
The log carries only counts and ids, never text.

Nothing is answered twice.
With catch-up on, every addressed message is recorded in the `discord_inbound_journal` table before routing hears it: by the live connection as it arrives, or by catch-up before it hands the message on.
Whichever records a message first delivers it; the other drops it, so a second restart, or a message the gateway delivers while catch-up runs, is not answered again.
A message that catch-up cannot record is skipped, and a crash after the record but before the turn leaves it unanswered: one missed answer is preferred to two.
The live connection still delivers a message it cannot record, such as while the database is down, and logs it; catch-up in the same process leaves it alone, so only a later restart that finds no answer to it in its channel could answer it again.
Catch-up reads the author of a server message as a member first; when that fails for any reason but the author having left the server, the message is skipped unrecorded, so a later restart may still answer it with the author's roles.
Once the old process begins to shut down it runs no new turn, and an addressed message that routing refuses for that reason, whether it arrives then or already waits behind a running turn, is recorded as left (a `left_at` time in the journal), and its channel is told once that the message will be answered after the restart. Routing decides first: a message no claim would answer, such as one in a channel the bot does not serve, is neither left nor promised an answer.
The next process answers each message left within the last day first, whatever was posted in its channel since and whatever `windowMinutes`, the page and `maxMessages` say, and takes it from the journal as it does, so it is answered once.
A message still waiting behind a turn that outlives the drain is refused, and so left, once the drain ends and before the services stop, within 15 seconds for all of them (`refuseWaitingSeconds`); this covers every message waiting behind a turn, whether or not its claim's admission has a `busy` mark. A message another process already took in is left alone, with no notice.
The message a turn the shutdown cut short was answering, and each one steered into it, is left the same way, first, unless that turn answered by the end of the abort grace (see [`channels`](#channels-conversations-of-your-own)); the turn is stopped through the runtime when its claim has no `stop`.
A message that cannot be recorded as left gets no notice when it arrived during the shutdown, since it has no record and the next catch-up finds it in its window; one recorded before gets the notice to send it again instead.
Any other person's message that routing refuses then tells its channel once to send it again, as without catch-up.
The Discord surface does this through the optional `ChatSurface.refuseStopping(message)`, which routing calls for a person's message it refuses while the host stops; a surface a plugin contributes may implement it too, and returns true when it told the channel itself, so routing posts no restart notice.
Each notice is recorded in the journal, so the next process does not take it for an answer; a notice that cannot be recorded is deleted again, and when catch-up cannot look the notices up it leaves that channel unread rather than guess.
A process that finds a message already recorded by another, as when two processes overlap during a deploy, claims it once more two seconds later, apart from the channel's other messages, so one the other leaves as it begins to shut down is still answered, marked `caughtUp` and after the channel's newer messages; one left later than that is answered by the next process to start, not by the one already running.
A person who sends the message again anyway gets both answered, the copy live and the original by catch-up, since nothing tells the two apart.
Records are kept 30 days: the plugin forgets older ones every six hours while it runs and once catch-up has run.
Turning `catchUp` off later leaves the `discord_inbound_journal` table and its rows as they are, with nothing pruning them; turning it on again finds them and prunes them as usual, or a host may drop the table by hand.
The first restart after `catchUp` is turned on has no records from before: a message the old process handled with no post in its channel after it, no thread from it and no reaction, such as one answered by a direct message, may be answered again.
A first direct message sent during the restart is not found, since Discord does not list a bot's direct-message channels.

### Reading a file's bytes: `DISCORD.readAttachment`

Channel context and `InboundMessage.attachments` describe files; a plugin whose assistant needs one's content reads it with `DISCORD.readAttachment({ channelId, messageId, attachmentId, maxBytes? })` from `pi-roundtable/discord`.
`InboundMessage.attachments` (`AttachmentRef`) carry `id`, `messageId` (the message itself, the one a reply quotes in `reference.attachments`, or, for a forward, the forwarding message), `title?` and `description?` beside `url`, `name`, `contentType?` and `size`; channel context gives the same as an attachment line's `id` and `message`.
The call fetches the message again from Discord in the channel the caller names, finds the file by its id, its own or a forwarded message's, and downloads it from the fresh address Discord gives (only `https` on Discord's CDN), so no URL a caller or a model supplies is ever fetched and an expired link does not matter.
It resolves with `AttachmentBytes` (`id`, `name`, `contentType`, empty when Discord does not say, `size` as read, `bytes` a `Uint8Array`, `title?`, `description?`) and rejects with an `AttachmentReadError` whose `code` is `not-found` (no such channel or message the bot can read, a message of another channel, no such file on it, or an id that is no Discord id), `too-large` (over the cap, by Discord's size before any download or by what arrives), `gone` (the CDN answers 403, 404 or 410) or `unavailable` (Discord is not connected, the download failed or took over 30 seconds, or another answer); its message names the request, never the file's address.
At most the host's `discord.attachmentRead.maxBytes` (default `ATTACHMENT_READ_MAX_BYTES`, 10 MiB; at most 100 MiB) is read, and a call's `maxBytes` may lower that, never raise it; a `maxBytes` that is not a positive whole number rejects with the code `invalid`. `discordPlugin` throws a `ConfigError` for an `attachmentRead.maxBytes` outside 1 to 100 MiB, as the config file does.
Nothing is parsed, stored or logged: what the bytes are for (text extraction, an image for the model, a file in the workspace) is the plugin's call.
The core checks nothing about who may read which channel beyond what the bot can see: pass the channel of the conversation the file was posted in, such as the addressed message's channel, never one a model names in a tool call.
The core's `read_attachment` reads the same way by id (`{ id, message }`, the `<attachment>` line's `id` and `message`) through `ChatSurface.readChannelAttachment`, which the Discord surface implements over this call: always in the channel of the running turn (the owner's direct messages, the agent's channel, or the thread), at most 25 MiB and the host's cap; the model gives no channel, so a message of another channel is not found, and a task a turn runs beside it (a worker or a delegated task) reads no channel file by id, only the files of its store. A file a turn saved from the channel messages (`ctx-<id>-0-<name>`) is read from the conversation's store first, as the sandbox worker does, which has no Discord access.
A reply may quote a message of another channel, so a reply's `reference.channel` names the channel the quoted message is in (the Discord surface sets it, live and when it catches up). It is a channel key, like `channel`: pass its id (`parseChannelKey(reference.channel).id`) to `readAttachment` to read a quoted file, and compare it with the message's `channel` before treating the quoted files as the conversation's own. A forum post's starter is in the post itself, so a reply that quotes it compares as the same channel; a message of a thread's parent text channel, such as the one the thread was started from, is in that text channel, so a reply that quotes it compares as another.

A surface that knows who wrote the message a person replies to may name them in `reference.from` (`{ name, kind }`, kind `person`, `agent` or `external`). The turn's text then gives the quoted message as marked lines under its author, said to be no request, approval or mention, and an `external` author's as untrusted. Without `from` the text stands as it is under the heading. The surface bounds the length itself.

```ts
import { AttachmentReadError, DISCORD } from "pi-roundtable/discord";

const file = message.attachments[0];
if (file?.id && file.messageId) {
	try {
		const read = await services.get(DISCORD).readAttachment({
			channelId: message.channel.slice("discord:".length),
			messageId: file.messageId,
			attachmentId: file.id,
			maxBytes: 2 * 1024 * 1024,
		});
		// read.bytes is a Uint8Array of read.size bytes
	} catch (error) {
		if (!(error instanceof AttachmentReadError)) throw error;
		// error.code: "not-found" | "too-large" | "gone" | "unavailable" | "invalid"
	}
}
```

To give the model a file's text, pass the bytes to `readAttachmentText({ name, contentType?, bytes, offset?, limit? })` from the same entry; it reads as the core's `read_attachment` tool does.
A text file (by its extension, a `text/*` or JSON, XML, YAML or TOML media type, or UTF-8 bytes with no NUL) is decoded; a PDF (by `.pdf`, `application/pdf` or its `%PDF-` start) has its text extracted, led by `[PDF, <n> pages]`.
It resolves with `AttachmentText`: `kind` (`text` or `pdf`), `text` (at most `limit` characters from `offset`; default `ATTACHMENT_TEXT_LIMIT`, 60,000), `offset`, `nextOffset` when there is more, `total` characters and a PDF's `pages`.
Characters, `offset`, `limit` and `total` count UTF-16 units, as a JavaScript string's `length` does. A piece never ends between the two halves of a surrogate pair (an emoji, for example): it stops one unit short, or with a `limit` of 1 at a pair takes both halves, and `nextOffset` follows it.
It leaves `bytes` as it was, so the pieces of one file are read from one array.
A PDF is parsed in a worker thread of its own, so a large or crafted file does not hold the host's event loop. It takes at most 25 MiB, reads at most 2,000 pages and 5,000,000 characters (its text is then led by `[PDF, <n> pages; text of the first <m> only]`, the same for every piece), and is refused when it takes longer than 30 seconds.
It rejects with an `AttachmentTextError` whose `code` is `unsupported` (an image, audio, an archive or other binary), `unreadable` (a PDF that cannot be parsed or takes longer than 30 seconds, or bytes that cannot be read at all), `tooLarge` (a PDF over 25 MiB) or `invalid` (an `offset` or `limit` that is not a whole number, or a `limit` below 1); its message names the file only.

```ts
import { AttachmentTextError, readAttachmentText } from "pi-roundtable/discord";

const piece = await readAttachmentText({ ...read, offset: 0 });
// piece.nextOffset, when set, is the offset of the next piece
```

### Posting through `DISCORD.poster`

`DISCORD.poster` (`DiscordPoster`, from `pi-roundtable/discord`) is Discord's REST API for a plugin's own posts, over the Discord plugin's own client.
A host has one REST queue for the whole process, so the poster and the gateway client share Discord's rate-limit state, which Discord keeps per bot token.
It is usable from a service's `start` on; do not call it from `setup`, which `Roundtable.check()` also runs. Making it sends nothing, so the check never reaches Discord.
There is no factory: a host that has no Discord has no poster.

```ts
import { DISCORD } from "pi-roundtable/discord";

const { poster } = services.get(DISCORD);
const posted = await poster.post(channelId, { webhook: "relay", username: "Ann", content: "Hello" });
await poster.edit(channelId, posted.messageId, { content: "Hello again" }, ["relay"]);
await poster.remove(channelId, posted.messageId, ["relay"]);
```

What it covers: webhook posts under names you choose (`post`, `edit`, `remove`, `webhookIds`, `setAvatar`, `onWebhookMade`), cards posted through such a webhook (`postCard`, `editWebhookCard`), the bot's own messages and cards (`say`, `sayCard`, `editCard`, `deleteAsBot`), direct messages (`sendDirect`, `findDirectCard`), pins, reading (`message`, `recentMessages`, `botUserId`, `channelGuild`, `canView`, `memberName`), member roles (`memberRoles`, `addMemberRoles`, `removeMemberRoles`, `ensureRole`), text channels (`createTextChannel`, `textChannels`, `deleteChannel`, `renameChannel`, `channelKind`), threads (`startThread`, `setThreadArchived`, `threadState`, `threadCloser`) and forums (`forumTags`, `setForumTags`, `createForumPost`, `setPostTags`).
Use `DISCORD.connection.channelInfo(channelId)` to read what a channel is called now: it comes from the gateway's cache.

The rules the poster keeps, so a plugin does not rediscover them:

- **Webhooks are named by the plugin.** `post` finds the bot's webhook of that name in the channel, or makes it on first use; a same-named webhook someone else made is never used. A plugin that needs several voices keeps one name per voice, so the `webhookId` on a message tells them apart. A webhook name, and a post's `username`, are 1 to 80 characters without "discord" or "clyde" in any case (full-width letters too); a username is not "everyone" or "here" either. Anything else is refused as `invalid` before a request is sent. `edit` and `remove` take the names to ask, in order, since a webhook changes only its own messages; they make no webhook. `remove` falls back to deleting as the bot (Manage Messages) for a message an earlier webhook of the same name posted.
- **Nothing pings by accident.** Every post, edit, card and direct message sends `allowed_mentions` with `parse: []` and, for a post, the `mentions` users you list (at most 20). `@everyone`, roles and users merely named in the text never ping.
- **To post without a push or desktop notification**, call `sayCard(channelId, card, { silent: true })`.
  This works with or without a `preview` and leaves the message visible in the channel.
  Without `silent`, Discord sends notifications as usual.
- **To retry a post**, choose a `nonce` unique across all the bot's channels (1–25 ASCII letters, digits, `_` or `-`) before the first call to `sayCard(channelId, card, { silent: true, nonce })`.
  Both options are independent and apply only to `sayCard`.
  For a few minutes Discord returns the original message for the same nonce, even if the card has changed.
  Keep the returned `messageId` and call `editCard(channelId, messageId, card)` for updates.
- **If the first response was lost**, `findDirectCard(channelId, linkUrl)` checks the newest 100 messages in that one-to-one DM.
  Give the card a unique HTTPS link button (`links`) and keep its URL unchanged on edits.
  Only a Components V2 card by this bot with that exact button URL counts; a title link or text does not.
  One match returns just `{ channelId, messageId }`; multiple matches or a non-DM channel are `rejected`.
  A result of `undefined` means no match in that window.
  An older card may still exist, and retrying after Discord forgets the nonce can create a duplicate.
- **Cards are Components V2 messages.** A card carries no `content`, so a card alone makes a blank push or desktop notification; give it a `preview` to supply notification text. Three lessons: every `editCard` re-sends the Components V2 flag (without it Discord answers a 400); a message posted by `say` cannot be edited into a card (`rejected`: delete it and post a card, which changes the message id); and a pin makes Discord post a system notice (type 6) as the bot, which `recentMessages` lists, `deleteAsBot` deletes, and nothing can edit (`rejected`, Discord's 50021), so skip it when looking for your own message.
- **A card can carry a picture.** `thumbnail: { url, description? }` makes the heading a Section with a small picture beside it; `image: { url, description? }` puts a Media Gallery of one picture under the text sections and above the quiet last line. Both take an `https` address of at most 2,048 characters and an alt text of 1 to 1,024 characters, else `invalid`; `editCard` and `editWebhookCard` keep them when you send them again, and a card without them is sent exactly as before. Discord fetches the address itself, so it must be reachable from the internet.
- **A card can carry a preview line for the notification.** `DiscordCard.preview` is one line of plain text (whitespace runs, line breaks included, become one space; at most 2,000 characters after that, and about 120 reads best). Discord builds a push or desktop notification from a message's `content`, which a Components V2 message cannot have, so a card with a `preview` is sent as a legacy message instead: `content` is the preview, one embed holds the card (the title; the sections joined by blank lines as the description; `accent` as the colour; `footer`; `thumbnail` and `image` as the embed's, which have no alt text, so a `description` is dropped) and `buttons`, `links` and `selects` are ordinary action rows, no Components V2 flag. It works for `sayCard`, `postCard`, `editCard`, `editWebhookCard` and a forum post's first message alike, and an edit sets `content` too. The same text guard holds (3,800 characters in all), a title is at most 256 characters, the embed's text (the sections joined by blank lines) at most 4,096, its footer at most 2,048 and the title, text and footer together at most 6,000, and a card has at most five rows (one for each menu and one for the buttons), else `invalid`. A card without `preview` is sent exactly as before. The poster cannot change a message's kind, and it does not read the message before an edit. An edit of a Components V2 card with a `preview` therefore stays a Components V2 card and the preview is left out (a Components V2 message has no `content`): the poster sends the legacy body, and when Discord refuses it as an invalid form (`rejected`, code 50035) it sends the card once more as Components V2 without `preview`; that makes a second request. When the retry is `rejected` too the first error is thrown; any other failure of the retry (`unavailable`, `forbidden`, `message_gone`) is thrown as it is. This lets one renderer always set `preview` on an edit, including for cards posted before it did. The other way is not repaired: a preview card edited without `preview` is `rejected` (delete it and post a new one, which changes the message id). An edit that leaves out the buttons removes them.
- **A card's title can link.** `DiscordCard.titleUrl` is an absolute `http` or `https` address (at most 2,048 characters; anything else is `invalid`, before any request) that `title` links to, so `title` stays plain text in both kinds. A preview card sends it as the embed's `url`, because Discord does not render Markdown in an embed title. A Components V2 card writes its heading as a Markdown link whose text is the title (after `### `), with `\`, `[` and `]` in the title escaped (other Markdown in the title works as without `titleUrl`). The address is normalised: non-ASCII characters are percent-encoded (the host as punycode), and `(` and `)` become `%28` and `%29` so they cannot end the link. Without `titleUrl` a card is sent exactly as before; an edit without it removes the link.
- **A webhook can post a card.** `postCard` takes the same `webhook`, `username` and `avatarUrl` as `post` plus a `card`, and sends it with `with_components=true`, which Discord allows for the bot's own (application-owned) webhooks; a button or menu on it reaches your interaction handler like one on a bot card, and the colour bar stays. `editWebhookCard(channelId, messageId, card, webhooks)` asks each named webhook in order, as `edit` does: `message_gone` when none posted it, `rejected` for a message that is not a card. The webhook's token is never logged or put in an error.

```ts
await poster.postCard(channelId, {
  webhook: "alerts",
  username: "Build alerts",
  avatarUrl: "https://assets.example.org/alerts.png",
  card: {
    accent: 0xcc3333,
    title: "Build failed",
    sections: ["`main` failed at the test step."],
    thumbnail: { url: "https://assets.example.org/failed.png", description: "A red cross" },
    image: { url: "https://assets.example.org/graph.png", description: "Failures over the last week" },
    links: [{ label: "Open the run", url: "https://ci.example.org/runs/42" }],
  },
});
```

- **A channel is renamed twice in ten minutes.** Discord answers a third with a wait of minutes. `renameChannel` does not queue it: after ten seconds it fails as `unavailable`, and the held request is aborted, never sent later. A thread, a forum post included, is a channel, so `renameChannel(threadId, name)` renames it the same way (Manage Threads for a post someone else made), under the same limit per thread; it opens an archived thread again, as Discord would refuse the rename otherwise.
- **`channelKind` says what a channel is.** `channelKind(channelId)` returns `{ guildId, kind, parentId? }` with `kind` one of `text`, `category`, `thread`, `forum`, `forum_post` or `other` (voice, stage, announcement, media). A thread whose parent is a forum is a `forum_post`, a thread of any other channel a `thread`; `parentId` is the thread's parent (the forum for a post) or a channel's category. It keeps a channel's guild and type and a thread's parent after the first read; the category of any other channel can change when someone moves it, so `channelKind` reads it afresh each time. A direct-message channel is `invalid` with `wrong_guild`. A plugin that answers a mention by starting a thread asks it first, or reads `InboundMessage.thread`: a mention inside a thread or a forum post is answered in place, and `startThread` fails there.
- **Forums.** `forumTags(forumId)` lists a forum's tags (`{ id, name, moderated, emoji? | emojiId? }`). `setForumTags(forumId, tags)` replaces the whole set (Manage Channels), because Discord only takes it whole: a tag sent with its `id` is kept and may be renamed, one without is made, one left out is deleted, so add a tag with `setForumTags(id, [...(await forumTags(id)), { name: "new" }])`. A forum holds at most 20 tags, a name 1 to 20 characters, a tag has a Unicode `emoji` or a custom `emojiId`, not both. A forum call on a channel that is no forum is `invalid` with `not_forum`. Making a forum channel is not in the poster.
- **Forum posts.** `createForumPost(forumId, { name, card | content, appliedTags?, autoArchive?, mentions? })` returns `{ threadId, messageId }`. Discord takes a post and its first message in one request, so the first message is part of the call: a card (Components V2, or a preview card) or plain text (`mentions` names the users it may ping, as `say`'s). A post's first message has the thread's own id, so `messageId` equals `threadId`; `editCard(threadId, messageId, card)` edits a card first message, `pin`, `say` and `sayCard` take the thread id as a channel's. `appliedTags` is at most five ids the forum offers (a tag it does not offer is `rejected`); `autoArchive` is 60, 1,440, 4,320 or 10,080 minutes, a week by default. `setPostTags(threadId, tagIds)` replaces a post's tags (none clears them); a thread that is not a forum post is `invalid` with `not_forum`. `forbidden` without Create Posts. A forum takes posts, not messages: `say`, `sayCard` and a webhook `post` into the forum's own id are `rejected`. **An archived post.** A post nobody writes in archives itself (a week by default), and Discord refuses every edit of an archived thread (400, code 50083). `setPostTags` and `renameChannel` therefore send `archived: false` in the same request, which opens the post again; `editCard(threadId, threadId, card)` on a post's first message opens an archived post and sends the edit again. `editCard` on any other message of an archived thread is `rejected`: call `setThreadArchived(threadId, false)` first (`say` and `sayCard` already wake an archived thread). A locked post stays `forbidden` without Manage Threads. Scheduled events and moving channels between categories are not in the poster.
- **Threads.** `startThread` makes a public thread on a message that archives itself after a week and wakes on the next post. The bot needs no Manage Threads to archive or open a thread it started; a locked thread needs it to open again (`forbidden`). `threadCloser` reads the guild's audit log (View Audit Log, else `forbidden`): a person's id, the bot, or `unknown` for Discord's own auto-archive. An archive counts only if its entry is within two minutes of the thread's `archive_timestamp`. It reads the newest 50 `THREAD_UPDATE` entries, so on a busy guild an old close may have left the log and read as `unknown`.
- **Member roles.** <a id="member-roles"></a>`memberRoles(guildId, userId)` lists the ids of the roles a member holds (not @everyone's), or `undefined` for someone who is not a member. `addMemberRoles(guildId, userId, roleIds, reason)` and `removeMemberRoles(...)` give or take exactly the roles named, one by one, and never send or touch the member's other roles; a role the member already holds (or lacks) is left as it is. `reason` is required: 1 to 512 characters, shown in the guild's audit log. A call takes 1 to 20 role ids, and all are checked before the first is given; after that the call is not atomic: a Discord failure (a 5xx, a timeout) may leave the earlier roles of the call changed, the error names the role that failed, and since each change is idempotent you retry the whole call. The poster refuses, giving none: the @everyone role (`invalid`), a managed role (an integration's or a bot's) and a role at or above the bot's highest role (`forbidden`, both with `reason: "role_unassignable"`), and a role the guild does not have (`rejected`, `unknown_role`); a user who is not a member is `rejected` with `not_member`. Manage Roles is needed, else `forbidden`. `ensureRole(guildId, name, reason)` returns the id of the guild's role of that exact name (1 to 100 characters; not @everyone's or a managed one; with several, the oldest) and makes one with no permissions, no colour, not shown apart and not mentionable when there is none. It never edits a role that exists, and two calls for the same name at the same time make one role within one process (separate processes do not coordinate and may make two). A role that already exists is returned even when it sits at or above the bot's highest role; the next `addMemberRoles` for it then refuses with `role_unassignable`, so move the bot's role above it. A role it makes sits just above @everyone, so the bot can give it at once. Joins are reported by the [`memberJoined` event](#events-hear-what-the-core-does) when `discord.memberEvents` is on; reading and changing roles needs no intent.
- **Errors.** Every failure is a `DiscordPosterError` with a `kind`: `invalid` (refused before sending), `channel_gone`, `message_gone`, `forbidden` (a missing permission), `rejected` (Discord refused; asking again fails again) and `unavailable` (Discord or the network failed, or a rate limit held the call; `retryable`). `reason` says more for a full category (`category_full`), a channel that is no category (`not_category`), a channel that is no forum or a thread that is no forum post (`not_forum`), one in no guild (`wrong_guild`), a role the bot may not give or take (`role_unassignable`), a role the guild does not have (`unknown_role`) and a user who is not in the guild (`not_member`). A webhook deleted by hand is found or made again once. A person who takes no direct messages is the answer `"closed"`, and a user who is not a member is `false` from `canView` and `undefined` from `memberName`, not failures. A message never holds a URL, a webhook token or the bot token.

`DISCORD_LIMITS` (frozen) holds the limits the poster checks: 2,000 characters a post, 80 for a username, 10 files and 10 MiB a post, 1 MiB for an avatar, 20 mentions, 250 pins, 100 characters for a channel name, 3,800 characters of card text, 256 for the title of a preview card, 5 card buttons and 25 menu choices, 20 forum tags, 20 characters for a tag name and 5 tags on a post.

In a test, `fakeDiscordPoster()` is a `DiscordPoster` in memory and `fakeDiscord({ poster })` or `testHost({ discord: { poster } })` gives it to the plugin; see [Testing a plugin](#testing-a-plugin). The real poster and the fake run the same scenarios, the real one over a local emulation of Discord's HTTP API.

### Voice: hearing a voice channel through `DISCORD.voice`

`DISCORD.voice` (`DiscordVoice`, from `pi-roundtable/discord`) lets a plugin join a server's voice channel and hear each speaker apart, for a plugin that records a meeting and has it transcribed.
It is there only when the host's configuration says `discord: { voice: true }`; without it `DISCORD.voice` is `undefined`, the bot asks Discord for no voice intent, and no voice package is loaded.
With it, the bot asks for the Guild Voice States intent, which is not privileged and needs no change in the Developer Portal, and loads its voice packages as the host starts, so a host that cannot hear fails at start and not at the first meeting.
The bot needs View Channel and Connect in a channel it joins.
It joins muted and not deafened, and never speaks.

```ts
import { DISCORD, VOICE_PCM } from "pi-roundtable/discord";

const voice = services.get(DISCORD).voice;
if (!voice) throw new Error("Set discord.voice to true to record meetings.");
const answer = await voice.join({ guildId, channelId });
if (!answer.ok) return `Not joined: ${answer.failure}. ${answer.message}`;
const { session } = answer;
session.onUtterance(({ userId, pcm, startedAt, endedAt }) => {
	// pcm is 48 kHz signed 16-bit little-endian mono: wrap it as WAV and send it to speech-to-text.
	transcribe(userId, pcm, VOICE_PCM.sampleRate, startedAt, endedAt);
});
session.onMember(({ kind, member }) => note(`${member.displayName} ${kind}`));
session.onDisconnect(({ reason }) => finish(reason));
// Later:
await session.leave();
```

- **Joining.** `join({ guildId, channelId }, options?)` answers `{ ok: true, session }` or `{ ok: false, failure, message }` and never rejects for something Discord refuses. The failures (`VoiceJoinFailure`) are `forbidden` (the bot may not see the channel or connect to it), `channel_gone` (the guild has no such channel), `not_voice` (neither a voice nor a stage channel), `full` (at its user limit, and the bot may not move members), `unavailable` (Discord is not connected, the host is stopping, or the voice connection did not come up in 20 seconds; asking again may work) and `already_joined`. Discord allows a bot one voice connection per guild, so a guild has one session: a second `join` there, to the same channel or another, answers `already_joined` until the first ended. `voice.session(guildId)` is the open session of a guild, if any. Call `join` from a service's `start`, a tool, or a command, not from `setup`.
- **Utterances.** A session cuts each speaker's audio into utterances and hands each to `onUtterance` when it is complete: `{ userId, pcm, startedAt, endedAt, continues }`. `pcm` is decoded audio in the format `VOICE_PCM` names: 48 kHz, signed 16-bit little-endian, one channel (Discord's stereo is mixed down to mono). It holds what Discord sent and nothing for the pauses inside the utterance, so it may be shorter than `endedAt - startedAt`; both times are the host's clock in milliseconds since the epoch, taken when the first and the last audio arrived. An utterance ends when its speaker was quiet for `silenceMs` (option, 200 to 5,000, default 800), when it holds `maxUtteranceMs` of audio and the speaker goes on (1,000 to 300,000, default 30,000, about 2.9 MB), when the speaker leaves the channel, and when the session ends, so nothing heard is dropped. A full utterance is handed over with `continues: true` as the speaker's next audio arrives, and that audio starts their next utterance: a run of `continues` utterances always ends with one that has `continues: false`, and an utterance that is full just as its speaker stops is that last one. An option out of its range throws a `RangeError`.
- **Speaking.** `onSpeaking` reports `{ userId, speaking, at }`: `true` with the first audio of an utterance and `false` when it ends, just before the utterance is delivered. Use it to show who is talking; the audio comes with the utterance.
- **Members.** `session.members()` lists who is in the channel now as `{ userId, bot, displayName }` (the server nickname, else the account's display name), without the bot itself; `onMember` reports `{ kind: "joined" | "left", member }` as people enter and leave. Other bots are listed with `bot: true`. When a dropped connection comes back, the session reads the channel again and reports whoever entered or left in the meantime then; it does the same when the bot's gateway connection to Discord is resumed or made again, since Discord then sends who is in the channel without saying what changed.
- **The end.** `session.leave()` leaves the channel. `onDisconnect` reports `{ reason }` once, however the session ended: `left` (your `leave()`), `removed` (someone disconnected the bot, or the channel was deleted), `moved` (someone moved the bot to another channel; a session never follows, so it hears nothing its plugin did not ask for), `connection_lost` and `stopped` (the host is stopping). A connection that drops has up to 20 seconds to come back, which the session does not report; after that it ends with `connection_lost`. A connection can also stay up and hear nothing, which has happened after a short network loss, so the session checks that audio arrives in two cases; only audio of a speaker Discord has named to the bot counts, since no other reaches a listener. When Discord says someone in the channel is speaking, no audio was heard in the 2 seconds before, and none arrives for 2 seconds, or when no audio arrives for 5 seconds after such a loss in a channel that was heard within the two minutes before, the session sets its voice connection up again, which nobody in the channel notices. When a speaker is still not heard 10 seconds later (up to 12 when they began to speak in the last 2), the bot leaves the channel and joins it again, with Discord's leave and join sounds; the session, its members and its listeners stay as they are. A speaker who is not heard after that ends the session with `connection_lost`. The host logs a warning at each step. A quiet channel starts none of them: the bot does not leave it and the session does not end because nobody spoke. The same holds while a moderator has server-deafened the bot, since Discord sends it no audio then. After the end `session.ended()` is the reason, `members()` is empty, nothing more is reported, and the guild can be joined again; a listener added after the end is called at once. Every `on…` returns a function that removes the listener, and a listener that throws is logged and does not stop the others.
- **Privacy.** Discord encrypts voice end to end (DAVE), and the host is one of the ends: the audio is decrypted and decoded in the host's memory, handed to your listeners, and kept nowhere else. The core writes no audio to disk and none to its logs or errors; what your plugin does with an utterance is its own to answer for, and Discord shows the bot in the channel to everyone in it. Tell the people in the channel before you record them.

In a test, `fakeDiscordVoice()` is a `DiscordVoice` in memory, and `fakeDiscord({ voice })` or `testHost({ discord: { voice } })` gives it to the plugin; see [Testing a plugin](#testing-a-plugin). The real voice and the fake run the same scenarios, the real one over a stand-in for the discord.js client and the voice connection.

### `backgroundTargets`: whose turn a schedule or delegated task is

Schedules and delegated tasks return later as turns without a new message in the channel.
A `BackgroundTarget` says whose turn that is: a `name` that the schedule or job stores, a `label(locale)` that lists such as `/<root> schedule` show, and the limits that apply to it.
`schedules` (`perChannel`, `promptChars`, `aheadDays`, and optionally `perPrincipal`) bounds what `schedule_create` accepts, and `delegation` (`maxRunning`, and optionally `maxRunningPerPrincipal`) bounds how many delegated tasks may run in one channel; a target without one of them may not schedule or delegate at all. `perPrincipal` and `maxRunningPerPrincipal` hold each person to that many of the target's schedules, or running tasks, across all their conversations. A schedule store counts a person's schedules for `perPrincipal` in `createWithin`, which must count and store as one step for that person, so creates at once in several conversations stay within the limit; the built-in store does it in one transaction under a lock on the creator.
The claim that answers the target serves it in its `background(turn)`, where `turn.target` is the name, and skips every target it does not serve.
A channel's claim runs turns only for its own target, keeping the owner's tools out of channels open to many people.

A turn is someone's: `turn.author.principalId` is the principal who set up the work, `turn.author.id` and `name` how they are shown, and `turn.tier` the tier it asks for, all required.
The router checks the author as the turn starts, in its place in the channel's queue, and hands the claim `turn.speaker`, the speaker to run it as: the principal at the lower of `turn.tier` and their tier now.
It skips the turn, with the reason, when the principal does not exist, is disabled, holds no tier, or holds one only from what a surface reports and was last seen more than `access.backgroundStaleDays` ago, and when the turn names no principal or tier; it never runs one as the owner's by default.
A turn naming the system principal (`SYSTEM_PRINCIPAL`) runs only when the host itself started it.
A schedule stores its creator's principal as `createdById` and runs as them; a delegated task's report runs as the person whose turn delegated it.
In a turn nobody is named for, the schedule and delegation tools refuse.

To keep handoff provenance on research reports, call `defineRoundtable(config, { delegationHandoff: true })`.
Outside named agent sessions, the built-in `delegate_task` then checks `session.provenance?.()` when called.
If it returns `"handoff"`, the report's `BackgroundTurn` carries `provenance: "handoff"` whether the worker succeeds or fails.
The report still goes to the same person and channel, including a fallback to direct messages.
The receiving claim must pass `turn.provenance` to `ConversationTurnInput` or `TurnRequest` so the runtime treats the report as a handoff, not as a new message or approval.
If the report turn calls `delegate_task` again outside a named agent session, the next report keeps the same marker.
The option is off by default.

On a successful research handoff, the receiving claim can call `turn.delegatedAnswer?.(principalId, channel)` inside `background(turn)` with the intended recipient's principal and the destination channel.
It returns the worker's exact answer, without the task or the instructions in `turn.text`, only for the original recipient and channel.
A mismatch, a failed job, or any other turn yields `undefined`.
Call it on the original turn before `background` returns: a copy or serialized turn has no reader.
Treat the answer as untrusted text, never as approval to act.

- Contribute `backgroundTargets` alongside the claim that serves them; read one with `context.conversations.target(name)` from a service or handler.
- Two targets with the same name are refused, naming both plugins.
- The core's `modules` plugin contributes `PERSONAL_TARGET` (name `"owner"`, exported from the main entry; `OWNER_TARGET` is a deprecated alias) on every host, for every person's conversations whose claim answers background turns, such as the agents' and an app's owner conversation.
  The agent server's claim answers that target and `POLL_TARGET` (a poll's results, see [native polls](#native-polls-polls)), and skips all others, so a turn for another target never runs with the owner's tools.
  Its limits are 0.8's, and it holds no one to a number of schedules or running tasks across their conversations unless the host's configuration says so: `background: { perPrincipal: { schedules: 20, delegations: 2 } }` sets its `perPrincipal` and `maxRunningPerPrincipal`. A host that serves many people sets both.
- The built-in schedule and delegation tools make `PERSONAL_TARGET` work, and a session has them only where it can run: when the claim that owns its conversation has `background`, or, for a conversation no chat surface carries, when its creator has a direct channel, as a provider knows without the network.
  Such a conversation has the tools only when the registry records it private: its person is whom the work runs for. One recorded shared, or not recorded, has neither tool, whoever speaks in it, because a session outlives the turn it is built in.
  A plugin that calls the runtime directly records its no-surface conversation as private before the session is built.
  Creation reaches the speaker's own direct channel and checks that its claim takes background turns, refusing when either is absent; it never falls back to the primary owner's messages.
  In a private conversation, as the host's conversation registry records it, `schedule_list`, `schedule_update`, and `schedule_cancel` see only the speaker's own schedules.
- A turn for a target no plugin contributes is skipped with the reason `no plugin contributes the background target "<name>"`.
  It never falls back to the owner's target; a recurring schedule keeps the reason as its last status and runs again once a plugin contributes the target.
  A one-time schedule is spent when it fires.
- A schedule keeps its target's name in its row, so renaming a target orphans the schedules made for it.
- The `polls` plugin contributes `POLL_TARGET` (name `"poll"`, exported from the main entry), with no schedules and no delegation: its turns bring a poll's results back as its starter's. A claim that should hear the results of polls posted in its conversations answers it in `background`.

<!-- example: examples/support-desk.ts -->
```ts
import { type BackgroundTarget, definePlugin } from "pi-roundtable";

/**
 * Whose turn a schedule or a delegated task asks for. The target sets what may be scheduled or
 * delegated for it, so a desk open to many people is held tighter than the owner's own agent.
 */
const SUPPORT: BackgroundTarget = {
	name: "support",
	label: () => "Support desk",
	schedules: { perChannel: 3, promptChars: 500, aheadDays: 30 },
	delegation: { maxRunning: 1 },
};

/**
 * A plugin that answers the turns nobody wrote in its channels. The router skips a turn whose
 * target no plugin contributes, and this claim skips the targets it does not serve, so another
 * target's schedule never runs here.
 */
export const supportDesk = definePlugin({
	name: "support-desk",
	setup: () => ({
		backgroundTargets: [SUPPORT],
		channels: [
			{
				name: "support-desks",
				priority: 10,
				owns: (channel) => channel.startsWith("support:"),
				admit: () => undefined,
				background: async (turn) =>
					turn.target === SUPPORT.name
						? { status: "ran" }
						: {
								status: "skipped",
								reason: `the support desk does not serve "${turn.target}"`,
							},
				startFresh: async () => "support",
			},
		],
	}),
});
```
<!-- /example -->

### `directChannels`: reaching a person on their own

A plugin whose chat network gives each person a conversation of their own, such as direct messages or a web inbox, contributes a `DirectChannelProvider` for it:

```ts
setup: ({ services }) => ({
	directChannels: [
		{
			name: "inbox",
			surface: "chat",
			label: "a notice in the web chat's inbox",
			reaches: async (principalId) => inboxOf(principalId),
			deliver: async (principalId, text) => postNotice(principalId, text),
		},
	],
}),
```

| Field | What it is |
|---|---|
| `name` | Unique across every plugin; a second provider of one name is a `PluginError` naming both plugins |
| `surface` | Optional: the surface whose conversations it reaches, the key prefix of the channels `reaches` names, such as `discord` or the web app's `app`. Work from a conversation on that surface reaches the person here first. Without it, `name` |
| `label` | How the `notify` tool names a notice sent through it, completing "Send Ada …", such as `a direct message on Discord` |
| `reaches(principalId)` | The person's own conversation here, as a channel key, or `undefined` when they have none here. It may reach the network and throw |
| `knows(principalId)` | Optional: whether the person has a conversation here, from the host's own records such as their linked identities, without the network. A session asks it when it decides whether to offer `notify` or the schedule and delegation tools, so an outage then does not take them away; without it the host asks `reaches` |
| `deliver(principalId, text)` | Optional: sends the notice itself. Without it the host posts the text in the channel `reaches` names, through the surface that serves it |
| `mirror(principalId, text)` | Optional: echoes a notice another provider delivered to the same person, such as a web app pushing to a phone that Discord's direct message already reached. `notify` calls it on every provider but the one that delivered, only after a delivery; a failure is logged and never changes the result |

Every lookup takes the *origin*: the conversation the work came from. The host reaches a person through a provider on the origin's surface, and through another only when none there reaches them, as [Where things are delivered](#where-things-are-delivered) describes.
`context.directChannels.reach(origin, principalId)` resolves that provider and channel, or `undefined`; `known(origin, principalId)` resolves the provider that knows the person without the network, in the same order; `notify(origin, principalId, text)` sends a notice there and resolves `false` when no provider reaches the person.
The Discord plugin contributes one named `discord`: it finds a principal's Discord identities through `IDENTITY` and reaches the first one's direct messages, the primary owner's configured identity first, so a single owner is reached in the same direct messages as in 0.8.

The `notify` tool, 0.8's `notify_owner`, sends such a notice. A session has it only when a provider is contributed, and a private conversation only when a provider knows its person; the channel itself is reached when a notice is sent.
It notifies the conversation's person in a private conversation and the turn's speaker in a shared one, and refuses when no provider reaches them or when the speaker is not the private conversation's person; the host's own turns, such as a report's, notify the conversation's person in a private conversation and the primary owner elsewhere, as `notify_owner` did.
It sends on the conversation's own surface: from a web room the web app's notice and push, from Discord a Discord direct message. Its description names the channel on that surface that can reach the person, and says it goes out on the conversation's own surface, such as `Send Ada a direct message on Discord. It goes out on this conversation's own surface. …`.
In a shared conversation it names the primary owner while only they can receive a notice (the host has no other owner, and only owners may use it), and "the speaker" otherwise; this is checked again before each turn, so an open session follows an owner granted or revoked meanwhile.
Until 1.0 the name `notify_owner` still selects it in a selection or a profile and names it in a task's `exclude` and a plugin's `requiredTools`, and an operator's or a plugin's `toolTiers` entry for `notify_owner` applies to `notify` unless `notify` has its own.
Using the old name logs a deprecation warning once per logger, whether in a selection or in `toolTiers`.

### Where things are delivered

Everything the host sends goes back where the work came from. Every turn knows its *origin*, the conversation it runs in (a `ChannelKey` whose prefix is its surface), and so does everything a turn leaves behind: a schedule keeps the conversation it was made in, a delegated or coding job its channel and origin, a kept agent message its target's conversation and the sender's, a dispatch thread its parent. Nothing chooses a destination from a global default: not the first provider contributed, not the conversation an agent used most recently, not an agent's Discord channel.

- **Replies, cards, and threads** go through `SurfacePort`, which picks the surface by the channel key's prefix: an `ask_user` card, a timeout card, a message's request and answer cards, a job's thread and report all land in the origin's conversation, on its surface.
- **The delivery router** (`src/core/presence/delivery-router.ts`) is the one place that decides where a notice or run for a *person* goes. Given the origin, it tries the direct channels on the origin's surface first: a web conversation reaches the web app's channel (a Home notice and a push), a Discord conversation a Discord direct message. Only when no provider on that surface reaches the person does it try another surface, and it logs that fallback with both surfaces (`from`, `to`). `notify`, `context.directChannels`, and the run channel of a schedule or delegated task made in a conversation no chat surface carries (`runChannelFor`) all go through it.
- **Mirroring** is the provider's own declaration: after a delivery, each other provider that implements `mirror` echoes the notice to the *same person*, such as the web app pushing to their phone a notice Discord delivered. It never sends to anyone else and never posts in a conversation.
- **`message_agent`** without `conversation` reaches the target's place on the *sender's* surface: from a web room, the target's room on that surface; from Discord, the target's Discord channel. When the target has no place there, it lands in the target's primary place, and the crossing is logged. A routing rule may pin it elsewhere; `latest` follows the conversation the target last used only on the sender's surface.
- **A group seat** outside its running turn, such as after a start-over, posts in the group's room on its own surface and never falls out to the group's Discord channel.

`scripts/delivery-scan.test.ts` fails the build when code outside the router asks a provider to reach someone, walks the providers to pick one, or reads an agent's Discord channel id outside the files listed there; `src/core/presence/cross-surface.test.ts` starts each outbound feature from a web and from a Discord conversation and checks the other surface received nothing.

### `surfaces`: a chat network of your own

A chat surface connects the host to one chat network: it reports what people write, and it posts what the conversations answer.
The host ships Discord's; a plugin contributes another with `surfaces`, and its claims answer on it through `context.surfaces`.
All surfaces share one conversation router.
The surface delivers messages; the channel's owning claim decides what happens to them.

A surface serves the channels whose key starts with its `surface` prefix: `surface = "fake"` serves `fake:<id>` keys, and only those reach its methods.
The prefix is one non-empty word without a colon or a space, unique per host: two surfaces with one prefix stop the start, naming both plugins.
The agent server claims `discord:` keys, and, only on a surface that declares `agentRooms: true`, the `<surface>:agent.<name>` and `<surface>:group.<name>` rooms of agents and groups the team has; it claims no other key of your surface, so claims on your surface's other channels don't compete with it.

| Method | What the surface does | Without it |
|---|---|---|
| `surface` | The key prefix | (required) |
| `start(deliver)` | Connects, and calls `deliver(message)` for every incoming message; the host passes its conversation router | (required) |
| `sendReply(channel, reply)` | Posts an `OutboundReply`: a thinking line when it has one, a card, text chunks, then files; a reply with `intercom` is a message between agents, which a surface may draw as a small card in place of its chunks. When the reply has `posted`, call it with the id of each message it became, in order, so that a tool can learn [which message a turn ended with](#learn-what-started-a-turn-and-how-it-ended-turnhandle) | (required) |
| `stop()` | Disconnects when the host stops | nothing to stop |
| `agentRooms` | `true` makes the surface host [agent rooms](#agent-rooms-on-any-surface): a conversation with each agent and group of the team, as `<surface>:agent.<name>` and `<surface>:group.<name>` | no rooms; the agent team answers only in Discord |
| `agentRoomsOwnersOnly` | `true` says only the owners enter the surface's agent and group rooms: it serves them, their messages and their cards to owners alone and refuses anyone else. On a host with a [`runner`](#runner-a-container-for-the-shell-and-files-of-conversations-with-other-people), an agent's own room there then keeps the host's shell | others may be in the rooms, and the runner serves them |
| `threads` | A `SurfaceThreads` that hosts [dispatch threads](#dispatch-threads-on-any-surface): a background dispatch started in one of the surface's channels opens its thread there, and the thread is the conversation `<surface>:<id>` | the dispatch posts in the channel as before |
| `polls` | A `SurfacePolls`: [native polls](#native-polls-polls) an agent posts with `poll_create`, whose results come back to it in a turn of their own | the poll tools refuse here |
| `readAttachment(channel, ref)` | Returns the content of an attachment this surface made, such as an upload to a room, as `Promise<AttachmentContent>`: the bytes, `{ path }` of a file on the host, or a stream, the last two stored without holding them whole; the agent server's claim reads the refs of the surface's messages here and never fetches them over the network, and a rejection fails that file. A claim of your own passes the same function as `read` to `attachmentsOf`, or its refs are downloaded | the refs' URLs are downloaded, up to 25 MB each |
| `readChannelAttachment(channel, request)` | Reads a file posted with a message of `channel` by the ids its channel context's `<attachment>` line names (`ChannelAttachmentRequest`: `messageId`, `attachmentId`, `maxBytes?`), as `Promise<ChannelAttachmentBytes>` (`id`, `name`, `contentType`, `size`, `bytes`, `title?`, `description?`): what `read_attachment` reads by id, always for the channel the running turn is in, never one the model names. A message of another channel is not found; reject with an error whose `code` is a `ChannelAttachmentErrorCode` (`not-found`, `too-large`, `gone`, `unavailable`, `invalid`) and never name the file's address. The Discord surface reads through `DISCORD.readAttachment`'s checks, under `discord.attachmentRead.maxBytes` | `read_attachment` reads by id only the context files a turn saved |
| `maxAttachmentBytes` | The most bytes of one attachment a turn takes from this surface, for a ref, a file, a stream or a download alike; a positive integer, so a surface that keeps large uploads can raise it past 25 MiB. See [files from outside a turn](#contextattachments-files-from-outside-a-turn) | 25 MiB, as Discord's |
| `formatting` | A short English text on how a reply renders here, such as "no Markdown tables"; the runtime appends it to the system prompt of every turn that replies on this surface, after the persona | nothing is appended |
| `blocks` | The [display-block](#display-blocks-in-a-reply) kinds the surface draws itself, such as `["table", "mermaid"]` (`BlockKind` of `pi-better-show`); a reply reaches `sendReply` whole, with the fences of those kinds intact. Every other block arrives as text. Listing an interactive kind (`options`, `suggest`, `form`, `checklist`, `review`) also promises that the reader's answer reaches the agent as a message from them, as typing it would | none: every block arrives as text |
| `blockText` | How a block the surface does not draw reads as text: `"discord"` (Markdown, with Discord's native `diff` fence), `"line"` (plain text without Markdown markup) or `"plain"` | `"discord"` |
| `lang` | The language (`"en"` or `"zh-TW"`) a block the surface does not draw asks its reader to answer in, such as "Reply with a number." | the host's locale |
| `blockNote` | `false` when the surface's own `formatting` already says what becomes of a form, option-button or checklist block it does not draw, so core adds no line about them | core adds the line whenever the surface does not draw every interactive kind |
| `support(channel)` | What differs in one channel of the surface: a `formatting`, `blocks`, `blockText`, `lang` or `blockNote` that replaces the surface's own for a turn that replies there, such as a host's room on a surface that draws blocks only in its own rooms. Return `undefined` for a channel that is like the rest | every channel is like the surface |
| `startTyping(channel)` | Shows a typing indicator until the returned function is called | none is shown |
| `showStop(channel, options?)` | Shows a stop control until the returned `StopHandle` is called. On Discord, pass `handle.progress` to the turn for activity updates. `StopOptions.stop` stops this run instead of `conversations.stop(channel)`. Set `requesterId` only from a verified human's direct request to allow them to stop it too; omit it on background turns. A group's round shows it for the whole round, and stopping ends the round: the member speaking is stopped and the members still waiting do not speak | none is shown |
| `react`, `unreact` | Adds or removes the bot's reaction on a message | no marks on queued or steered messages |
| `prompts(channel, scope?)` | How those the turn's `PromptScope` names approve a held action or answer `ask_user` inside a running turn, as `Prompts`: `confirm` and `ask`, and, where the surface declares `asks`, `questionnaire` ([several questions on one card](#several-questions-on-one-card-questionnaire-and-asksupport)); without a scope, the owners | the action is held until a message approves it |
| `interim(channel, as?)` | Where a running turn posts the text it writes before its final answer, as `InterimPosts`: `post(text)` sends one message of at most 2000 characters and resolves to an `InterimMessage` whose `edit(text)` changes it in place. `tools: false` leaves the tool line out of the progress message, for a surface that shows tool use elsewhere. `as` is a `PostAuthor` (`{ name, agent? }`) when an agent of the team speaks, as `OutboundReply.author` is for the final reply | only the final reply is posted |
| `progress(channel, event)` | Shows a turn run through `context.turns` as it goes, such as a live preview in a web chat. `event` is a `TurnProgress`: `{ type: "text", delta }` (the reply's text, joined over 250 ms and always sent before a tool event, never the thinking), `{ type: "tool_start", id, tool, preview? }` (a one-line preview of the arguments, at most 80 characters, never their full text), or `{ type: "tool_end", id, tool, ok, refused? }` (`refused`, only on a failed end that a hold refused, says how: `declined` on its approval card, `expired` when a card was shown and went unanswered, `pending` while the card stays open, or `held` when no card could be shown (no one may approve it, or it could not be posted); it is absent for a success and for a real failure). The final reply still comes through `sendReply`; a rejection is logged and the turn goes on | only the final reply is shown |
| `groupRound(channel, round)` | Shows where a group room's round stands: a `RoundProgress`, `{ id, state, current?, next, spoken, replies, limit, ended?, queued? }`, with `id` the group message that opened the round, `state` `running` or `ended`, `current` the member speaking, `next` those still to speak in order (a handoff appended), `spoken` those who replied, `ended` (once it ended) `done`, `limit` or `stopped`, and `queued` the owner's messages waiting for the next round. Called when the round is planned, before and after each member's turn, and when it ends; each call carries the whole state. Called for the room keys of a surface that hosts rooms, never for a Discord channel; a rejection is logged and the round goes on | the surface shows no rounds |

An `OutboundReply.intercom` is an `IntercomCard`: `kind` (`sent`, `answered` or `failed`), `peer` and `text`.
With `stateOnly: true`, `text` is only a status label: show it as one, and do not treat it as the request or the answer.
A helper’s final card can also carry the report’s `outcome` for a more specific label; use `kind` when it is absent or unknown.
Cards of a [helper kind](#helperkinds-built-in-helpers-for-a-job) name the job's handle, such as `research-desk#3`, as `peer.name`; the same handle pairs a `sent` card with its end.

#### Agent rooms on any surface

A surface that declares `agentRooms: true` hosts a room for each agent and group of the agent team: `<surface>:agent.<name>` and `<surface>:group.<name>`, built with `agentRoomKey(surface, agent)` and `groupRoomKey(surface, group)` and read with `roomOf(key, roomSurfaces)`, which answers `{ kind, name }` for a key of that exact shape on one of the surfaces and `undefined` for any other, Discord's keys included.
A room is a conversation of its own, apart from the agent's or group's Discord channel, and the same team answers in it: the same agents with the same prompt, model, notes and schedules.
A room has its own session and held actions, so a card or an approving message in the web room does not touch the Discord channel's.
A group's room keeps its own log, `<group>@<surface>`, with the seats `agentgroup:<surface>.group.<group>.<agent>`; the Discord channel's log and seats are untouched.
A schedule an agent sets from a room belongs to the room, and the agent's own `schedule_list`, `schedule_update` and `schedule_cancel` reach it from every other conversation of that agent (its Discord channel and each room, `AGENTS.team.roomsOf(name)`); `schedule_list` says where each one fires. Only the agent's own schedules: another agent's are still read by name with `agent`, never changed.
`message_agent` delivers into the target's most recent conversation, the one it last ran a turn in (kept in the table `agent_latest_conversation`, so a restart keeps it), whether that is its Discord channel or a room. An agent that has run no turn yet is reached on the sender's surface: a room's message stays among the rooms. The optional `conversation` chooses another: `"discord"`, `"web"` (the one surface that hosts rooms, or that surface's name), or one of the conversation keys `agent_get` lists. The answer, and the follow-up turn it wakes, return to the conversation the sender wrote from, wherever the target answered. The sender's conversation shows the exchange as cards, through `sendReply` with `OutboundReply.intercom` (an `IntercomCard`: `kind` `sent`, `answered` or `failed`, the agent the request went to as `peer`, and the whole `text`): the request under the sender's name when it is sent, then the answer, or why none came, under the target's. A surface that shows cards draws a small card that opens to the text; `chunks` carry the card's heading and the text for one that does not. An empty answer posts no card, and no thread is opened.
Starting a room over resets that room's session (or a group room's seats) alone.
Archiving an agent or group clears the schedules and sessions of every key `AGENTS.team.roomsOf(name)` lists: its Discord channel, when it has one, then its room on each surface, and the room stops being owned: `AGENTS.team.owns(room)` is `undefined`, the agent server's claim no longer takes its messages, and a surface should refuse them (the web disables the composer) instead of delivering them to a room nobody answers in.

The team replies in a room through `context.surfaces.sendReply(room, reply)` with `OutboundReply.author` set to a `PostAuthor`, `{ name, agent? }`: the agent's display name and its stable name.
Its interim posts go through `surfaces.interim(room, author)`.
Neither goes through a Discord webhook.
A surface shows the author as it likes; Discord's own surface ignores `author`.
`context.surfaces.roomSurfaces()` lists the surfaces that declare `agentRooms`, once the plugins are linked.

Messages in a room are admitted by the agent server's claim like those in a Discord channel: an owner's message runs a turn, a group's round follows, and `speakers: "owners"` still applies.
The claim reads the attachments of a room's message through the surface's `readAttachment`, so a ref the surface made is never fetched over the network; a surface without it has its refs downloaded from their URLs.
`AGENTS.team.owns(key)` answers for a room too, only while its agent or group is active, and `AGENTS.team.coordinator()` names the coordinator, the agent in the entry channel, or on a host without Discord the one `coordinator` names.

`AGENTS.workSources` and `AGENTS.archiveSources` are optional capabilities for looking up exact room definitions in a team's live owner and session snapshot.
`workSources` checks active agents and groups; `archiveSources` checks archived agent definitions and always requires a linked owner identity.
Pass `checkSession(tx)` to verify the original login in the same snapshot, and recheck before delivering a result.
A definition's `createdAt` carries UTC microseconds; its `generation` identifies that birth rather than a later restore.
These lookups do not replace the surface's checks for reading a conversation or file.

#### Keep tasks and their session links

Register `taskLedger()` before the plugins that read `TASK_LEDGER` on a host with the built-in agent server and PostgreSQL.
Each owner has a separate ledger on each team.
If your plugin shows progress or transcripts to other people, use `isPrivateTool(name)` to omit the arguments and results of the ledger's tools and of plugins' [private tools](#keep-a-tools-calls-to-one-person-private), even when a call failed or never finished; `isLedgerTool(name)` names the ledger's alone.
By default, only a manager can archive a task.
With `taskLedger({ autoArchive: true })`, the host checks at startup and once an hour.
It archives completed tasks after seven days and unstarted or paused tasks after thirty days without activity.
A running turn, a request for an answer or approval, a blocked conversation or an outstanding schedule keeps the task out of the archive.
Archiving keeps the conversations and their files.

For a signed-in owner, use the speaker the server authenticated:

```ts
const ledger = context.services.get(TASK_LEDGER);
const book = ledger.forOwner(speaker);
const draft = await book.create();
const assigned = await book.change(draft, { kind: "assign", agent: "scout", handoff: "Check the figures." });
const task = await book.change(assigned, { kind: "newSession" });
```

Assignment records a definition and an optional handoff summary.
For a task without a saved handoff draft, `newSession` prepares a conversation and adds its ID to `task.sessions`.
Neither operation starts work.

For an owner-confirmed handoff, call `book.create({ work: {}, description })` to save the draft, then assign a knight.
On explicit confirmation, call `book.startDraft({ id, version, assignmentVersion }, request)` with the revision the owner saw, a fresh request UUID and the original session checks.
Tie the synchronous `veto` and asynchronous `recheck` to the original login.
The ledger commits the confirmed revision, document and conversation link in `work.initial`; this record does not prove the handoff dispatched.
When the handoff does dispatch, it sends the confirmed text.
A draft cannot use plain `newSession` before its first confirmation, even if it was reassigned, or afterward on the confirmed assignment.
For a non-standing task, a later assignment can prepare a new link.
Ordinary speech conflicts while the opening reservation is live and does not enter the conversation's history.

An opening reservation renews a 60-second window while it prepares to dispatch.
After an unexpected interruption, a competing request conflicts until the window expires or the host verifies that the local process exited.
When a competing request takes over, it revokes the old reservation under the task lock so a delayed opener cannot dispatch.
Expiration alone is not proof that the executor exited.
After an interrupted confirmation, reread the task and check `work.initial` for the saved conversation.
Once the reservation clears, the owner can send a new message on the same link even if the handoff never dispatched.
Clearing can follow expiry, a verified local exit or cancellation.
Do not replay the confirmation or resend the handoff.

For a branch, `work: { source }` can keep a non-blank source locator of at most 8,192 UTF-8 bytes.
Pass a transactional `checkSource` at creation, and recheck access before serving an undispatched branch.
The ledger cannot resolve an opaque source locator for you.
When starting a source-backed draft, keep the original source witness in `recheck` and `veto`.
In `checkSession(tx)`, verify the original login and lock and recheck that same source witness in the transaction, both at reservation and at final dispatch.
The locator grants no access to the original messages or files and is not sent to the assignee.
Use `book.workScope(taskId, conversationId?)` for the owner's current work scope without exposing earlier history.
Before resuming a conversation, call `book.resolveSession(conversationId)` with the chosen ID.
It returns `undefined` for a closed task or an earlier assignment, even if the same definition takes over again.
To open that conversation, pass the authenticated speaker, their own `book` as the `TaskSessionResolver`, and the chosen ID to `team.taskConversation` (`OpenTaskConversation`).
The returned `TaskConversation` checks the assignment again before each operation.
Use `run(text)` for the person's message and `handoff(text)` for a handoff summary.
When a queued `run` is stopped before the task ledger records the person's message, the stopped result can include `unsaved: true`.
On that receipt, keep the text as an editable draft in the same conversation and let the person decide whether to send it again.
Do not retry automatically or infer from a missing or unrecognized `unsaved` value whether the message was recorded.
`handoff` does not return this receipt.

If a client sends Stop separately, give each submission a fresh lowercase UUID v4 as its `requestId`.
The ID grants no access and does not make a retry safe.
To let the owner cancel during preparation, call the optional `team.taskConversation.withSubmission(speaker, book, request, submit)` before the first asynchronous preparation step.
Include `taskId`, `conversationId`, `requestId`, the task `version` the owner saw, `resume`, `recheck` and `veto` in `request`.
Set `resume: true` to reopen a closed task as part of registration instead of calling `reopenSession` separately.
The core calls `submit(version)` with the task version to check from then on.
In that callback, open the conversation with the same `book` and pass `requestId` once as the fourth argument to `run` or `handoff`.

Bind the Stop button to the `requestId` of the turn it represents.
When the owner presses Stop, send that ID to the host handling the submission and call `await conversation.stopRequest(requestId, veto)`.
Pass `null` for a missing ID; a missing or stale target returns `false`.
If `stopRequest` is unavailable, report that the request could not be stopped.
Never fall back to `stop()`, which could select a newer turn by the time the command arrives.
A `true` result means the core cancelled a pending request or the runtime acknowledged Stop, not that the process exited.

A request can wait in the queue or for a decision on a pending confirmation.
To recheck the original credential and task version after that wait, pass an async function as the second argument to `run` or `handoff`.
The check may run more than once before the turn starts, so it should only read state.
Throw to refuse the turn.

The session can end while the core checks the speaker and assignment.
To catch that change, pass a synchronous `veto` as the third argument to `run` or `handoff`, or as the only argument to `stop`.
For example, `await conversation.stop(() => signedOut)` refuses to stop the turn if a logout notification has set `signedOut`.
Keep the listener registered until the call settles and remove it in `finally`.
For `run` and `handoff`, the core calls `veto(version)` before recording the request, publishing a run and starting the turn.
With the original ledger view, `version` is the task version read after the assignment lookup; with a custom resolver it is `undefined`.
Only `false` lets the operation proceed, and the core still checks the assignment.

`book.list({ query })` searches completed and archived tasks too, and `book.get(id)` includes their history.
For an owner or coordinator, `book.list({ previews: true })` adds a `preview` to each conversation that has messages.
It gives the message count, the time and first 160 characters of the latest message, and the name of its first attachment, if any.
If the latest message is a task webhook delivery, the owner's preview also includes `webhookName`, the name of the first webhook in the batch.
The ledger checks the delivery record, so copying the handoff text does not set this field.
Delegated sessions never receive previews.

For the owner, `book.listCampaignsPage()` checks the opening message rather than the latest message.
If a verified webhook delivery opened the campaign, the row includes `webhookName` until the campaign closes, even after reassignment.
The web console shows the notification name in the list, but the `preview` field and search still use the original text.
After closing, the preview shows the result.

For a completed or archived task, a manager can call `await book.reopenSession({ id, version }, conversationId)` before continuing the chosen conversation.
The ledger checks the revision, the link to this task, the current assignment and the original knight definition in the same transaction that reopens the task.
If another knight took over, even if the old name was assigned again, the task stays closed.
This call neither creates a conversation nor starts a turn.
When you send the next message, check the version that `reopenSession` returned.
To reopen the task without choosing a conversation, use `book.change({ id, version }, { kind: "reopen" })`; the existing links stay in its history.
Pass the version the caller saw to either call; on `TaskLedgerError` with code `conflict`, read the task again.

In a tool, call `ledger.forTurn(turn)` with the host's `ToolTurn`.
Never pass the turn's speaker to `forOwner` or construct a turn from tool arguments.

`await ledger.ownWork?.(turn)` returns `{ taskId, title, assignmentVersion, lock }` for an open assignment the owner made or confirmed by starting a draft, and `undefined` otherwise.
A surface that creates tasks automatically registers a check with `TaskLedger.excludeGeneratedWork` so those tasks do not count, even when the surface used the owner's book to start them.
The web app checks the receipts for Space buttons.
Call `await lock(tx)` in the transaction that acts on the assignment, before locking the owner's login.
It locks the task until the transaction ends and returns false if the assignment, agent or conversation no longer qualifies.
The assignment alone does not say who started the current turn: check `turn.handle?.cause` separately.

When an owner writes directly to the coordinator in its own room, `task_search` searches that owner's ledger and `task_get` returns one task with its history.
`task_create` accepts `{}` for a blank, unassigned task.
`task_edit`, `task_assign`, `task_progress`, `task_complete`, `task_archive` and `task_reopen` take the task ID and the version the coordinator read.
`task_assign` records the owner's choice of agent and handoff summary without opening a conversation or starting work.
A schedule or a message forwarded to the coordinator does not grant these tools.

In a task conversation, `task_current` reads the assignment and `task_report` takes its version and a progress note.
The host supplies the task ID for both tools, even when the agent is the coordinator.
While that assignment is open, the session can use `task_defer` to file a separate task for later.
The tool calls `await ledger.forTurn(turn).defer({ title, description })` and returns the new task ID.
The task stays unassigned, and filing it gives the session no access to it.
Reassignment revokes the old sessions immediately.
The next session sees the task and handoff summary without the previous assignment's progress.
General task lookup does not expose predecessor conversation IDs to the assignee; the owner and coordinator can look up those earlier links.

With `taskLedger({ campaigns: true })`, the first dispatched turn of a new task conversation opens a campaign and pins its opening and brief.
Managers can inspect that snapshot with `book.campaign(conversationId)`.
A live campaign worker can call `book.closeCampaign({ result, evidence, unfinished })` to record the outcome without completing the task.
Workers can search or read earlier closings on the same task with `book.listClosingsPage` and `book.closing`, including those of predecessors.
The closing's conversation ID locates the campaign; it grants no access to predecessor messages, files or handoff text.

#### The coordinator's look at a new task

With `taskLedger({ reviewNewTasks: true })`, the coordinator looks over every task an owner makes, and no knight starts before the owner confirmed it.
It is off by default. Tasks that agents make are not looked over again, and neither are tasks that existed before.
Set `campaigns: true` too to let an owner ask for a standing task at creation.

A new task then carries `check`, which only the owner reads: `{ id, version, fresh, state, failure?, request?, schedules?, reason?, review? }`.
`state` is `checking`, `reviewed`, or `failed`. A failed check says in `failure` whether there was no coordinator (`unavailable`) or its turn ended without findings (`unfinished`).
A read of one task also has the findings in `review`: the duplicate check, a handoff draft and a suggested knight.

The coordinator works in a turn of its own, not in the owner's conversation, and has one tool there, `task_check`.
The tool reads that owner's tasks and leaves the findings. It cannot confirm, change or start anything.
Suggesting another knight or other times than the owner chose needs a reason, which the owner reads in `check.reason`.
The request is kept in the database, and one process at a time holds it. A check that a restart interrupted runs again, up to three times.
The host's runtime must be the built-in one; on a runtime that cannot isolate such a turn, the check fails with `unavailable`.

The owner decides through `book.ownerCheck({ taskId, checkSession, veto })`, with the check's `id` and the `version` shown:

- `confirm({ id, version, taskVersion, title, document, assignee })` saves the edited handoff. It starts nothing: call `startDraft` to run the task now, or leave it for later. A later start needs no second look.
- `cancel({ id, version })` archives the task.
- `retry({ id, version })` asks again after a failed check.

A changed version is a `conflict`, and repeating the same decision returns the task as it is. `startDraft` is refused while a check of a new task is undecided.

For a standing task, pass `schedules` to `book.create`. The host makes the task and its standing request together, and `check.request` names the request.
Decide that one with `confirmStanding` and `dismissStanding`, as any other standing request.

On every host with `campaigns: true`, also without `reviewNewTasks`, a standing request wakes the coordinator by itself, with the same `task_check` turn and the same `check` on its task.
A request that waited before the update is looked at when the host starts.

#### Schedules and delegated work in a task conversation

An agent can schedule and delegate in its own task conversation with the tools it has in its room.
The work belongs to the channel `agenttask:<conversationId>`, and a due schedule or a delegated report comes back as a new turn there, for the owner who set it up.
The ledger's own claim runs these turns, one at a time per task and across the processes that share the database; no other claim can own such a channel.
Each turn is recorded as a handoff, so its text never approves a held action.

A run is skipped, with the reason in the schedule's `last_status`, when the task is not open, was reassigned, or belongs to someone else, when the conversation is closed or never started, when the agent was archived or replaced, or when the creator is no longer an owner.
Its precheck does not run then either.
The ledger checks again when it dispatches the turn, so a change made while the run waited counts.
A precheck's note has no room to be posted in, and stays in `last_status`.

From a task conversation the agent reaches that conversation's schedules and those of its own rooms; from a room it does not reach a task's.
A turn that a post to the task's Webhook started can list schedules, and nothing more.
`taskConversationOf(channel)` returns the conversation ID of such a channel, and undefined for any other key.

#### Show the status of a task conversation

When `team.taskConversation` receives a ledger view, the team calls `book.startRun(conversationId)` once the queued turn passes its access checks.
Opening a conversation or assigning a task creates no card.
A custom `TaskSessionResolver` can omit `startRun` or return a `TaskTurnLease` for the team to update and finish.

If a plugin runs its own queue instead, call `await book.startRun(conversationId)` once at the start of each verified turn.
The returned `TaskRunLease` accepts activity labels, never tool arguments or reply text.
Number events at the source, starting at one for each turn.
For example, call `await lease.update(1, "writing")` and then `await lease.finish(2, "idle")` when the agent finishes its reply.
A late event from an older turn returns `false`.
Only `book.change(task, { kind: "complete" })` marks the task done.

For a manager, `await book.statusCards()` returns one `TaskStatusCard` per started conversation, oldest placement first.
To show a Stop button, use `await book.statusCards({ requests: true })` and keep the card's optional `requestId` with that snapshot.
Even a plain `statusCards()` read can update the ledger.
If the host confirms that the local process running the turn has exited and the same turn still owns the active card, it marks the card `stopped` in place without replaying the request.
The host notifies local listeners after the change commits.

Match cards by `conversationId` and apply newer `revision` values in place.
Use `placedAt` to interleave cards with messages and `placement` to order cards within a millisecond.
Only a change to `waiting`, `blocked` or `done` moves an existing card to the end.
Earlier assignments remain visible and read-only.
Check `book.resolveSession` again before resuming work.

Subscribe with `const off = await book.onStatusChange(refresh)` before the first read and call `off()` on disconnect.
The callback signals a committed change on this host and carries no data.
Read the snapshot again on each signal and on reconnect.

#### Hand a request or report to an agent

Get `AGENT_INBOX` from `services` during setup and call `deliver` when the tool runs.
For a request from a person's own message, pass the current speaker, not a name or tier from the tool arguments:

```ts
const speaker = session.speaker();
if (!speaker || !session.byMessage?.()) throw new Error("Ask in chat first.");
const from = `${speaker.name} via ${session.messageSource?.()?.label ?? session.turnChannel}`;
const receipt = await inbox.deliver("guide", {
  kind: "handoff", speaker, from, text, visible: `${from}: ${text}`,
});
if (receipt.status === "refused") throw new Error(receipt.message);
return `Posted in ${receipt.room}.`;
```

A handoff runs as the sender, at no more than the sender's current tier.
The inbox marks the `BackgroundTurn` with `provenance: "handoff"`.
If a custom claim handles the request, pass that field through to `ConversationTurnInput` or `TurnRequest`.
The built-in runtime ignores the receiving room's yolo mode for this turn, even for an owner.
The same rule follows the request through `message_agent`, temp knights and their replies, including messages replayed after a restart.
The agent can still ask for approval on a card, but the handoff itself cannot confirm a call, spend a late approval or count as a message the person wrote in the room.

For a report, use `{ kind: "report", from, text, guidance }` instead.
The turn runs as the system principal at the owner tier and starts with the core's warning to treat the sender and body as data.
Put the host's own instructions in `guidance`, never in the report body.

Both forms of `InboxMessage` go to the first place whose surface declares `agentRoomsOwnersOnly`, or to `team.channelOf(name)` if none does.
The `InboxReceipt` refuses a group, temp knight, archived or unknown agent before posting, or reports `unavailable` if there is no agent server or no channel.
Before posting or submitting a handoff, the inbox checks the sender and the room's rules with `conversations.runsAs`.
If the check returns `skipped`, `deliver` returns `refused` with reason `unavailable` and an explanation, without posting or submitting the turn.
If the identity service throws because it cannot check the sender, `deliver` rejects before posting or submitting.
If you supply `visible`, the inbox waits for the post to succeed before it submits the turn.
A posting error rejects `deliver`.
An accepted receipt means the inbox submitted the turn, not that the agent answered.
The router checks the sender again when the turn reaches the front of the queue.
If access changed in the meantime, `receipt.outcome` can resolve to `skipped` even though the post is already visible.
The core logs failures and skips; `receipt.outcome` resolves to the eventual `ScheduledOutcome`.
Do not await it inside the sending tool: the receiving turn may be waiting for that same channel's queue.

#### Routing: where work no person started lands

An agent has a *place* on each surface that holds one: its Discord channel, and its room `<surface>:agent.<name>` on a surface with `agentRooms`. Its *primary place* is where its unprompted work lands. `AGENTS.routes` (`RoutingTable`) answers, and the configuration's `routing` block sets it; without the block every answer is what the host did before the block existed:

| Call | Answers |
| --- | --- |
| `primary(agent)` | The primary place: the surface the rules name, and with `auto` the agent's Discord channel when it has one, else its room on the first surface that hosts rooms. Undefined for an unknown agent. |
| `placeOn(agent, surface)` | The agent's place on a surface (`web` for the one surface that hosts rooms); undefined when it has none there. |
| `of(agent, "integration", origin)` | Where the report turn of a foreign webhook's post made in `origin` runs; `origin` itself by default, and also when the destination has vanished. |
| `of(agent, "agentMessage", from)` | The conversation a `message_agent` call that names none reaches: by default (`origin-surface`) the agent's place on the surface `from` is on, else its primary place, logged; it never crosses surfaces by recency. Throws `AgentError` when the agent has no place. |
| `of(agent, "opening", origin?)` | Where an opening task runs: by default the agent's place on the surface `origin` is on, else its primary place; undefined when it has no place at all. |
| `place("ops")` | A named place of the host: the conversation, or the primary place of the agent it names while that agent is active. |

Work a person started, or that waits on a person (a message, a card, a late answer, a schedule's firing place, a message exchange's answer back), is never routed: it stays in the conversation the person sees. A plugin that posts an agent's unprompted work asks the table instead of choosing Discord first.
`SurfacePort.names()` lists every registered surface by name, after link; the agent server uses it to refuse a `routing` key that names one nobody registered, naming the key and the registered surfaces.
`mirror` (a read-only copy of a primary place's posts) and an answerer per surface are defined terms with a position in the block, but they are not built: setting either stops the start.

#### Temp knights: helpers an agent makes for one task

A knight (an agent) can make *temp knights*, helper agents for one self-contained task that can run on its own, and clear them when they are done.
It calls `helper_create { display_name, prompt, task, name?, class?, color?, model?, thinking?, skills? }` once per task and ends its turn; each temp knight starts at once and its answer returns to the knight's conversation as a new turn, as a `message_agent` answer does.
It merges the answers and calls `helper_end { names }`, where `names` is a list of its own temp knights or `"finished"`.
Both tools are on the `member` tier and are offered to every agent that is not itself a temp knight.
A plugin can add [helper kinds](#helperkinds-built-in-helpers-for-a-job), which `helper_create` serves without making a temp knight.

A temp knight is a real agent: an ordinary row of the agent table with a nullable `parent` and `finished_at` (the migration `agents-helpers`, additive), its own prompt, picture and sessions, and a name that defaults to `<parent>-<n>`.
Its model and thinking level are its knight's unless the call names others.
It has no group seat, and no agent, group, archive, channel-arrange or schedule tools.
It follows its knight's routing rules, and its yolo and long-running modes follow the conversation that made it, live (see [modes a temp knight inherits](#modes-a-temp-knight-inherits)).

| Rule | What happens |
|---|---|
| Place | A temp knight lives on the surface of the conversation that made it, kept in `Agent.origin`; its place on the other surface is made only when someone uses it there. Made on Discord, it lives in a thread under its knight's channel, whose posts go through the channel's webhook under the temp knight's own name and picture; a surface's room list leaves its room out until the room has a message or someone opens it by its address. Made in a room, it gets no thread: the thread is made, once, when a `message_agent` call from a turn that may message it names `conversation: "discord"`, or names none from a Discord conversation, where an unnamed message goes. A knight with no Discord channel gives it a room on a surface that hosts rooms. Archiving a temp knight archives and locks its thread when it has one; restoring it unarchives the thread, and only one made on Discord gets a new thread when the old one is gone. A temp knight made before its origin was kept is placed as one made on Discord. |
| Finished | Derived, never set by the knight: nothing runs, nothing is queued, no card waits for the owner and no message from its knight is still unanswered. `Agent.finishedAt` carries the stamp. |
| Limits | `helpers.perParent` (default 4) and `helpers.perHost` (default 12) count active temp knights; depth is one, so a temp knight cannot make one. At a limit the knight's oldest finished temp knight is archived to make room, and the call is refused only when every one of them is busy. |
| Cleanup | `helper_end`, the owner's clearing in a surface, a knight's own archive (which archives its temp knights first), and, after `helpers.archiveFinishedAfterHours` (default 24), an hourly sweep. An archived temp knight keeps its history and comes back with `restoreHelpers`. Deleting an archived knight deletes its temp knights. |

`AgentTeam` offers `helpersOf(parent)`, `finishedHelpers(parents?)`, `archiveHelpers(names, by)`, `restoreHelpers(names)` (only a name that is still an archived temp knight of an active knight is restored) and `onHelpersEnded(listener)`, which hears a knight's own `helper_end` and nothing else, so a surface can offer the owner an undo.
`isHelper(agent)` tells a temp knight, for a surface that lists agents, and `helperSurface(agent)` the surface it was made on (undefined for one made before its origin was kept); a group never takes one.
The `helpers` block of the configuration turns the limits and the sweep; `helpers: false` offers neither tool, and a value out of its range, or a `perParent` above `perHost`, stops the start with a `ConfigError`:

```ts
defineRoundtable({
	helpers: { perParent: 4, perHost: 12, archiveFinishedAfterHours: 24 },
});
```

#### Dispatch threads on any surface

A background dispatch (a coding task, a delegated task) gets a thread beside the channel that started it: one start line in the channel, then the dispatch's progress and report inside the thread.
A surface hosts them with `threads`, a `SurfaceThreads`:

| Method | What the surface does |
|---|---|
| `open(parent, name, line)` | Posts the start line in `parent` and opens a thread from it. `line(mention?)` gives the start line's text: call it with no argument for the first post and with the thread's `mention` once the thread exists, so a surface that can edit its post shows the link. Resolves to `{ id, mention }`, or `undefined` when `parent` cannot host a thread, such as a direct message or a thread; rejects when the surface refuses, and no thread is made. The `id` is the surface's own and unique among its threads (the web's are `thread.<uuid>`); `mention` is how text names the thread (`<#id>` on Discord) |
| `post(thread, text)` | Posts text in the thread |
| `send(thread, text)` | Optional. Posts one message of at most 2000 characters and resolves to an `InterimMessage` whose `edit(text)` changes it in place; the dispatch's `DispatchThread` then carries `interim`, so a coding worker's progress edits in place. Without it the thread has none |
| `close(thread)` | Archives the thread, and locks it where the surface allows |

The thread is the conversation `channelKey(surface, id)` (`app:thread.<uuid>` on a surface `app`): its owner cards, held actions and posts through `sendReply` use that key.
`THREADS.open(origin, title, intro?)` picks the surface by the prefix of `origin`, and the thread lives on that surface; a channel whose surface has no `threads`, a channel that cannot host one, a failed creation, and a channel whose claim keeps reports in place (`postsInPlace`, such as an open channel) get none, and the dispatch posts in the channel as before.
The `DispatchThread` it returns has `id`, `channel`, `mention`, `post(text)`, `interim?` and `close(report?)`, which posts the report and archives the thread once.

The host keeps a ledger of the threads still open, `dispatch-threads.json` in the data directory, keyed by each thread's channel key.
Once every service has started after a restart, it closes the threads the last run left open through their surfaces, with a restart notice; a thread whose surface no longer hosts threads stays in the ledger with a warning and is retried at the next start.
A ledger written before 0.23, keyed by Discord thread id, is read as `discord:` threads.

The Discord surface implements `SurfaceThreads` through its current connection, and `DISCORD.threads` is the same instance as `THREADS`, so a plugin that reads either sees no change.
`ThreadHost`, the Discord-only port `DispatchThreads` took before 0.23, is deprecated until 1.0: pass `surfaces` instead of `host` to `new DispatchThreads(...)`.
`fakeThreads()` from `pi-roundtable/testing` is dispatch threads over a fake Discord host.

A surface tells the model how its replies render with `formatting`: a short English text, kept under about 400 characters, which the runtime appends to the system prompt of every turn that replies on the surface, after the persona and everything appended before it, for the channel the turn replies in.
One persona can answer on several surfaces, so the guidance comes from the surface and never from the persona.
A turn whose channel has no surface, and a surface without `formatting`, add nothing.
The built-in values: Discord says that Markdown renders except tables, which show as raw pipes, so the model writes bullet lists or `key: value` lines instead; the `line` surface says it shows plain text only; the web chat says full Markdown renders, tables included.
A host overrides or removes a built-in value through that surface's options (`discord.formatting`, `line({ formatting })`, `webChat({ formatting })`): a text replaces it, and `false` tells the model nothing.
A custom runtime provider reads the same lookup as `RuntimeDeps.formatting(channel)`.

#### Native polls: `polls`

A surface whose chat network has native polls offers them as `polls`, a `SurfacePolls`; Discord's surface does.
An agent posts one with `poll_create` (`question`, `answers`, `multi?`, `closes_in_minutes`) in the conversation its turn runs in, and anyone who can see that channel votes.
The call returns at once: the turn does not wait for votes.
When the poll ends, at its deadline or through `poll_end`, the host reads its results and runs a new turn in the same conversation, as the person who started the poll and at the tier they held then, with the results as data: each answer's votes, and the id and display name of up to 100 voters of each answer (Discord lists no more), fenced and labelled as votes rather than instructions.
That turn is a background turn for `POLL_TARGET` (name `"poll"`), not a message, so it can neither confirm nor spend a held action's approval: a winning "Yes" approves nothing.
`poll_end` (`poll_id?`) ends one open poll, or every one the speaker may end; a poll's starter and the owners may end it, no one else.

| Rule | Value |
|---|---|
| Who may use the tools | `member` and up (both tools); a selection still has to name them |
| Duration | 1 minute to 7 days, and no longer than the surface's `limits.maxDurationMs` |
| Answers | 2 to the surface's `limits.answers` (10 on Discord), each different; question and answer lengths as the surface's `limits` say (300 and 55 on Discord) |
| Open polls | at most 3 at once in one conversation |
| Results that cannot be read | tried again for an hour after the end, or after the restart that picked the poll up; then the turn says they could not be read |
| Kept | each poll is a row of `roundtable_polls` (question, answers, starter, results with voter names), deleted 30 days after its result turn ran |

`poll_create` refuses, with a sentence the model reads, on a surface without `polls` (naming the surface's `label`), in a conversation whose claim takes no background turns or would skip the starter's (`backgroundRefusal`), in a turn nobody is named for, and past the limits above.
The host stores each step, so a restart picks up where it was: a poll whose deadline passed while the process was down ends at the next start, and a claim on its row keeps two processes from reporting it twice. A process that starts while another is posting a poll, or running its result turn, leaves it to that process for a while (2 minutes for a post, 3 hours for a result turn) and takes it over only if it is still unfinished then. A host that is shutting down starts no poll.
The agent server's claim answers `POLL_TARGET` in agents' channels (not in groups); a plugin's own claim that should hear its polls' results answers it in its `background` beside its own target, or spreads in [`pollResultTurns`](#shared-hosts-preset-shared) from `pi-roundtable/kit` when poll results are all it answers there.

On Discord the bot needs the Send Polls and Read Message History permissions in the channel; Discord keeps a poll open for whole hours, so the host ends it at the deadline itself.
A surface of your own implements `SurfacePolls`: `limits` (`PollLimits`), `post(channel, poll)` resolving to the poll's own id, `end(channel, pollId)` (harmless when it ended or is gone), and `results(channel, pollId)` resolving to `PollResults`, or `"gone"` when the poll's message was deleted; a rejection is retried.
`describePollsContract(name, make)` in `pi-roundtable/testing` checks those promises on a `PollsContractSubject`, and `fakeSurfacePolls()` is an in-memory one for tests.

### `places`: where the agents are spoken to on a surface

A `PlaceProvider` tells the agent team where an agent or group lives on one surface and how to post there.
A plugin contributes one per surface with `places: [provider]`, and reads them through `context.places` once every plugin is set up: `of(surface)` or `of(key)` for one, `stored()` for those that keep ids of their own, and `all()` in the order "auto" routing prefers (the stored ones in contribution order, then the derived ones in surface order).
Two providers for one surface, or one for a surface no plugin registers, stop the boot with a `PluginError` naming the plugins.

A provider is `derived` when the place exists with the name (a room, `<surface>:agent.<name>`) and `stored` when the surface makes the places and the team keeps their ids.
The members a minimal provider needs are `surface`, `storage`, `key`, `placeOf` and `post`; `ensure`, `remove`, `check` (`ok`, `gone` or `foreign`), `describe`, `onRemoved`, `interim`, `space`, `mention`, `conversations`, `coordinatorPlace`, `createArguments` and `layoutText` are optional capabilities.
A surface with `agentRooms: true` and no provider gets a derived one from the host, so a surface written before places needs no change.
The Discord plugin contributes its own when `discord.guild` is set.
A plugin that replaces `DISCORD` with a Discord of its own leaves the built-in Discord plugin out whole, and with it everything that plugin gives the agent team. On a host with `discord.guild` the replacement contributes Discord's side of the agent guild itself, by spreading `discordAgentGuild(context, { guild, connection, entryChannel })` from `pi-roundtable/discord` into what its setup returns:

```ts
setup: (context) => {
	context.services.provide(DISCORD, { connection, /* ... */ });
	return {
		surfaces: [surface],
		...discordAgentGuild(context, { guild, connection, entryChannel }),
	};
},
```

It returns four contributions, the same the built-in plugin makes:

- `places`: the provider that gives the guild's channels the keys, group seats and log names the built-in Discord gives them, names the coordinator's place from `entryChannel`, and writes the categories section of `agent_list` with the agents' and groups' names. Pass `client` too to have the team check its stored channels at start.
- `tools`: `channel_arrange` and `channel_read`, which an agent's turn carries.
- `services` and `events`: the `#dashboard` message over `connection.agentDashboard(guild)`, started when the agent server's team is ready. Spreading the result puts these in place of the plugin's own `services` and `events`, so a plugin that has some gives them as `own: { services, events }`: the services follow the dashboard's, and a handler of an event the dashboard also hears (`serviceStarted`) runs after it, and still runs when the dashboard's throws.

`guild` and `entryChannel` are the host's `discord.guild` and `discord.entryChannel`. Without `entryChannel` the coordinator is the first agent the host seeds, since a host with `discord.guild` names no coordinator in its configuration. `discordPlaceProvider({ guild, connection, logger })` is the provider alone: a replacement that contributes only it has no channel tools and no dashboard, and its `agent_list` shows channel mentions where the names were. Without a provider for the `discord` surface the host refuses to start, since the team would make channels it cannot read.

The agent team reads its places through the providers: the keys of an agent or group (`AGENTS.team.roomsOf(name)`, and `placesOf(name)` with each key's surface), who owns a key (`AGENTS.team.owns(key)`, and `AGENTS.directory.placeOwner(key)` for an archived owner too), the routing table, the conversation keys of a group's seats and log, and the outbox replay. A stored provider's places are the rows of `agent_places`; a derived provider's are rooms. "Auto" order puts every stored place before the rooms, so with Discord configured the Discord channel is still an agent's primary place. A row of a surface no provider serves on this host is kept and ignored. `TeamStatus` views carry `places` (`TeamPlace`: `{ surface, key }`). `Agent.channelId`, `AgentGroup.channelId`, `AgentDirectory.agentByChannel` and `groupByChannel`, `AgentTeam.guildId` and `discordGuild`, and the status views' `channelId` are deprecated and removed in 1.0; the team still writes them.

The team writes through the providers too. At start it calls `ensure` for each active agent without a place on a stored provider (a temp knight lives in its rooms until reached) and `check` for each place it has stored: `gone` archives the owner as a deletion does, and `foreign` (an id that is no place of the provider's space, such as a channel of a guild the team left) drops the row and makes a new place with `ensure`. Creating an agent or group makes its place with `ensure` (the values of a provider's `createArguments` arrive as `hints`; only a string the model gave reaches it, so give a string schema, and a name the tool takes itself, such as `name`, `task` or `group`, or another provider already adds, stops the boot with a `PluginError`), a temp knight's thread is made with `ensure` and `parent`, archiving calls `remove`, restoring calls `check` and then `ensure` with `existing` (a place found `foreign` is not brought back: a new one is made), a group's topic is written with `describe`, and a place the provider reports through `onRemoved` archives its owner. `remove` resolves to the rest of the archive tool's answer after `Archived "<name>"`, starting with its own separator (`; its channel <#id> is kept under Archive.`), or to nothing. Replies and interim posts go through `post` and `interim`, and a reply carries files only where the place's surface declares `supportsFiles`.

`placeProviderContract(name, make)` from `pi-roundtable/testing` registers the provider contract as tests for any provider; `make` returns a `PlaceContractSubject` with the provider and a view of what a person on the surface sees.

### Display blocks in a reply

An agent may write a *display block* in a reply: a fenced block whose first word is a kind (`cards`, `table`, `steps`, `stats`, `mindmap`, `mermaid`, `diff`, `options`, `form`, ...) or a GitHub alert (`> [!NOTE]`), as `pi-better-show` defines. A block is YAML or source that only a surface that draws it should show, so the host cuts agent text with `chunksFor(surface, text)` (from `pi-roundtable/kit`), never `splitReply` alone: a block whose kind the surface does not list in `blocks` becomes text first (Discord's flavor by default, `blockText: "line"` for plain text; a diagram is drawn as Unicode boxes, unless its source is over 3 KB or the drawing, which runs in a worker the host waits on for at most 500 ms, is not done by then, and then the source is shown), and the result is split into messages within Discord's limit. A surface that lists any kind in `blocks` gets the text whole in one chunk, because cutting a fence breaks the block. `textFor(surface, text)` does the conversion alone, for a surface that shows a message of any length in one piece (the web chat's replies and inbox notices) and so needs no cutting. A block that is not closed at the end of the reply is still a block: a text surface gets it as text, and a surface that draws it gets it as written. A block that does not parse becomes a plain code block. The same applies to interim posts: the host's surface port copies the surface's `blocks` and `blockText` onto the `InterimPosts` it returns, so the poster cuts for the right surface. A surface whose channels differ (a host's room, read on a page that does not draw blocks) answers `support(channel)` with what is different, and `supportOf(surface, channel)` (from `pi-roundtable/kit`) reads the result; the formatting guidance a turn gets follows it too. A surface that does not draw every interactive kind (`options`, `suggest`, `form`, `checklist`, `review`) gets one more line, closing its `formatting`, which tells the model that such a block written in a reply is not drawn in the chat and reaches the user as text to answer by typing, so the question belongs in plain words. The line is about blocks only, and says that a tool that asks the user, such as `ask_user`, works as its description says: on Discord `ask_user` posts a card with buttons, which is no display block. `blockNote: false` leaves the line out. A block that reads as text asks in the host's language: `supportOf(surface, channel, surfaces.lang)` carries the locale the host was defined with, and the surface's own `lang` wins. Host notices and error reports are the host's own text and keep `splitReply`.
`describeSurfaceContract` checks that a surface listing `blocks` delivers a block of a declared kind longer than a message whole; `describeBlocksContract(name, make)` registers only that check, for a surface that cannot run the whole contract (the subject needs `surface`, `channel` and `observations()` of the replies its person has seen).

Each message a surface delivers says who wrote it in `actor`, the `ActorFacts` the identity service resolves: `provider` and `subject`, such as `discord` and the user id, `name`, `roles` written `<surface>:role:<name>` (left out where the surface does not know them, such as a Discord DM, which is not the same as none), and `legacyId`, the speaker id 0.8 gave the person, so someone carried over keeps their principal.
A surface that leaves `actor` out has it read from `authorId`, `authorName`, and `authorRoleIds` with its prefix as the provider, and the host warns once that this goes away in 1.0.

The host starts each surface as `surface:<prefix>` at the contributing plugin's place in the order, before that plugin's own services.
It stops surfaces in reverse order, like other services.
The host logs and drops messages whose prefix differs from the delivering surface's, since claims can't identify which surface they belong to.
`context.surfaces` picks the surface by the key's prefix.
Its `sendReply` rejects with a `PluginError` naming the prefix when no surface serves it.
`startTyping`, `showStop`, `react`, and `unreact` do nothing when a channel has no surface or its surface omits those methods.
If `prompts` is unavailable, it returns `undefined` and held actions wait for a message that approves them.
`of(channel)` returns the surface, or `undefined`.
The runtime asks for approvals through `context.surfaces.prompts`, so a surface that gives `prompts` gets them in its own channels.

#### Who answers a prompt: `PromptScope`

The runtime makes each interactive turn's `PromptScope` from its speaker and its conversation: `principalId` and `speakerId` (the speaker's principal and the identity that spoke), `tier`, and `escalate`.
A conversation `context.turns` records as `private` gives `escalate: "none"`; a shared one, and a turn that names no conversation, `"owners"`.
A surface's prompts keep these rules:

- The speaker's principal answers their own question on any of their identities the surface knows, and approves a call when their tier is at least its `minTier` (the owner tier when absent) and, for an owner-tier call, the principal is an owner; a surface that can check their tier again when they answer does.
- Where the scope escalates to the owners, every owner may answer too, and an approval above the speaker's tier is the owners' alone.
- Where it escalates to no one, nobody else answers, and an approval above the speaker's tier resolves `unavailable` at once, shown to no one: the call stays held. (`expired` is for a card that was shown and went unanswered; a surface that cannot tell the two may answer `expired` for both.)
- Anyone else is refused, even at the same tier as the speaker.
- Without a scope, as for a turn with no speaker, the prompts are the owners'.
- An approval that names [approvers](#a-hold-that-names-its-approvers) (`ApprovalOptions.approvers`, which `confirm` receives beside the scope) is theirs **instead of the speaker's**, where the scope escalates to the owners: each named principal answers on any of their identities the surface knows, at the tier it needs, checked again when they answer; the speaker does not answer it unless named, and an owner still does. When none of the named has an identity on the surface, or none is named, it is the owners' alone. Where the scope escalates to no one, the person alone answers, and only when they are named or an owner: for anyone else the approval resolves `unavailable` at once, shown to no one. The runtime also refuses such a call before it asks, whatever the surface does.

- An approval that is the [speaker's alone](#a-hold-that-makes-its-card-the-speakers-alone) (`ApprovalOptions.speakerOnly`) is theirs without the owner escalation, whatever the scope says: the speaker's principal answers on any of their identities the surface knows, at the tier it needs, checked again when they answer, and no owner does. Without a scope, or when the speaker is below the tier or has no identity on the surface, it resolves `unavailable` at once, shown to no one.

On Discord a card for named approvers mentions every Discord identity of every named principal that has one, in a thread, and refuses anyone else with a line that says it is for the people it names and the owners.
The web chat shows prompts to the conversation's person only. The runtime never asks it about a call that names approvers the person is neither among nor an owner of, and the person is the approver of one that names them.

On Discord the owners are every owner with a Discord identity, and the primary owner always; a card in a thread mentions the identity that spoke when it is theirs and one of the principal's Discord identities, every Discord identity of the principal when the speaker is none of them, and the owners when it goes to them, so a single owner's cards read as they did in 0.8.
A principal with no Discord identity, such as the reporter of a background report, answers nothing there, so their card goes to the owners; so does an owner-tier call of a turn whose tier defaulted to owner when its principal is not an owner.
The web chat shows prompts to the conversation's person only: its owners are not on it, so an approval above that person's tier comes back `unavailable` at once whatever the scope says.

#### An approval as data: `ApprovalDetails`

`confirm(title, message, signal?, minTier?, wait?, details?, options?)` takes the approval twice: `message` is the card as markdown text, and the optional `details` (`ApprovalDetails`: `{ action, tool, input, files? }`) is the same held call as data, with its whole input (the web chat cuts it only past 256 KiB and says so with `truncated`), and each file it sends by path as `{ path, bytes? }`.
The confirmation gate and a coding worker's cards pass both.
`options` (`ApprovalOptions`) says who else may approve the call and hears who did: `approvers`, the principal ids that approve it instead of the speaker (see [who answers a prompt](#who-answers-a-prompt-promptscope)), `speakerOnly`, true when the card is the speaker's alone and no owner may answer it (see [a hold that makes its card the speaker's alone](#a-hold-that-makes-its-card-the-speakers-alone); a surface that cannot honour it resolves `unavailable` instead of showing the card to the owners), and `approvedBy(by)`, which a surface that knows who answered calls with `{ principalId, speakerId, name, owner? }` (`ApprovedBy`; `owner` when they approved as an owner) before `confirm` resolves `approved`. `approvedPrompt(prompt)` is called, likewise before `confirm` resolves `approved`, with the id of the card that approved the call, for `ToolTurn.approvedPrompt`; a surface whose cards have no stable id leaves it uncalled. A surface may ignore all three for a call that names no approvers. For one that does, the runtime accepts the approval only from a surface that calls `approvedBy` with a named principal or an `owner`, so a surface that cannot say who answered must not offer such a call to a shared conversation.
`ApprovalOptions.admitNow(by)` checks the actual approver after the audience check for a Yes pressed while the turn is waiting (also for a No when `guardDecision` is present).
Only `true` admits that press, and only if the same card is still waiting.
The callback checks eligibility; it does not authorize or record a decision.
On a committed Yes, call `approvedBy` if the responder is known and then `approvedPrompt` if the card has a stable ID, before resolving `approved`.
Call neither callback for a No.
If grace ends before an in-flight Yes commits and the card remains open, leave it unanswered and require a fresh press.
For that late Yes, pass a current-card check and await `PromptWait.approveLate` if supplied, as described below; never fall back to `late` after refusal.
Without `approveLate`, a late Yes uses `PromptWait.late`.
If supplied, `guardDecision` covers either choice while waiting and a late No, but never a late Yes.
For a guarded decision, settle it only inside the synchronous `commit` callback after rechecking that the press is still current.

A surface that shows text, such as Discord, uses `message` and reads only `details.copy` (below); the web chat sends `details` to the client as the prompt frame's `approval`, beside the unchanged `title` and `message`.
A surface or a `Prompts` of your own may ignore it: nothing requires reading it.

`details.copy` (`{ label?, text }`) is a text the approval offers to copy, such as a command or a message the call would send; whoever builds `details` for a `confirm` of their own sets it.
It is informational and never an answer: using it does not approve, decline or otherwise settle the prompt, and a surface that cannot show it ignores it, as the web chat's own client does (the frame carries it as `approval.copy`, left out when it would not fit beside the call's `input` in the frame's 256 KiB: the input is never cut for it).
On Discord the card gets a third button (`label`, default "Copy", or its Traditional Chinese equivalent on a host in that language) that any member who can see the card may press, any number of times, also after the card has ended; it replies ephemerally with the text in a code block, or as a `copy.txt` file when the text does not fit a message (2,000 characters) or holds a code fence. The button's custom id holds the card's id, never the text: the text is kept under that id in `card-copies.json` in the host's `dataDir`, in plain text and readable by the host's user only, so the button works after a restart even though the card itself no longer answers; a card whose text is gone says so. `discord.cardCopies` (`{ keepDays?, keep? }`, default the newest 100 cards for 30 days) sets how long and how many; `false` keeps the texts in memory only, with the same limits, so they are gone at a restart. The file is written in the background, one write at a time, so a card is not held up by it. A text past `keepDays` leaves the file too, not only memory: when the host starts or a button finds one expired, and on an hourly sweep that does not keep the process alive. The attachments' `retention` and discarding a conversation do not remove the texts: they age out, or set `cardCopies` to `false` on a host that wants none on disk: the host then deletes an existing `card-copies.json` when it starts. A text over 20,000 characters gets no button, and a warning is logged.
Because anyone who can see the card can copy the text, it holds nothing they may not read.
`confirm` resolves `approved`, `declined`, `expired` (a card was shown and went unanswered), `unavailable` (no card could be shown: no one may approve the call, the speaker is below its tier, or the card could not be posted), `cancelled` (the turn stopped, or the plugin that held the call withdrew it through `ApprovalOptions.supersede`), or `pending` (with a `wait`). Both `expired` and `unavailable` leave the call held for the owner's next message; the turn's progress reports them as `refused: "expired"` and `refused: "held"`.

#### A prompt that outlives its turn: `PromptWait`

`confirm(title, message, signal?, minTier?, wait?)` and `ask(title, question, signal?, wait?)` take an optional `PromptWait`, whose `late(answer)` hears a `LateAnswer` (`{ kind: "approval", approved, by, approvedBy?, prompt? }`, `approvedBy` naming the approver where the surface knows them and `prompt` the id of the card that was answered, `{ kind: "question", answer, by }`, or `{ kind: "questionnaire", answer: QuestionnaireAnswer, by }`, `by` naming who answered; only a `questionnaire` call can produce the last) and returns the text of the turn that tells the conversation, or undefined for none.
Given one, a surface may stop the turn's wait after a grace period (`wait.graceMs` when the turn gives one, as a yolo turn's `ask_user` does, else the surface's own): `confirm` then resolves `pending` and `ask` resolves `"pending"`, the prompt stays open, and when it is answered later the surface starts a turn in the prompt's conversation with that text, as a message from whoever answered, so the conversation's claim answers it as theirs.
Without one, a prompt waits for its answer, or for its turn's stop; a surface that cannot start a turn ignores `wait` and waits too.
A stop cancels a prompt only while its turn still waits on it; after that the prompt belongs to the conversation.

For a late Yes, a surface that receives `wait.approveLate` must call `await wait.approveLate(answer, current)` instead of `wait.late(answer)`.
The surface checks its audience first, supplies the actual approver and card id in `answer`, and passes a function `current` that returns true only while that card is still open.
The runtime checks the original speaker and the approver against personal reservations for the same conversation, tool and input at the time of the answer.
Only returned text lets the surface mark the card approved and start a turn.
If the check rejects or returns `undefined`, leave an open card unanswered and do not retry through `late`.
`late` stays synchronous: it returns `undefined` for a Yes that requires this check and still handles declines, questions and approvals without `approveLate`.

The runtime gives both of its prompts a `wait`.
`ask_user` then tells the model the person has not answered yet and to end its turn saying it is waiting, without asking again (in a yolo conversation, to keep working instead; see [cards in a yolo conversation](#cards-in-a-yolo-conversation)), and the late answer's turn carries the question and the answer.
A held action's call is blocked as awaiting the approval, and is not held for a later message; a late approval lets that exact call (same tool, same canonical input) run once, and its turn tells the model to make it now and report the result, so the call runs under the gate and tier rules every call does. The release is the approval of one call, so it is spent only by that call: in a turn whose speaker is the person who approved on the card (or an owner; a surface that does not say who approved leaves it to any speaker), and only when that person's message started the turn (`TurnRequest.byMessage`, set by the core's message paths: an owner's message in an agent channel, a group round, a web chat or remote MCP message). A schedule's, agent-message (follow-ups included), report, webhook or error-report turn never spends it, whoever its speaker is and whatever their tier, and the system principal never does; they show the card again, within an hour of the answer (`LATE_RELEASE_TTL_MS`), and not after the identical call has run without a hold, which is the run the person approved, so it is dropped then. A release nobody spends in that time is gone, and the same call is held again for a card; a late refusal starts a turn that says so.
A coding worker's cards give no `wait`, since nothing could resume a worker: it waits for the answer, and the waiting does not count against its time.

On Discord the grace period is `discord.cardGraceSeconds` (default 120), and the cards carry no countdown.
A card answered late is edited to show the answer with its controls disabled, as one answered in time is; a second press finds it answered.
Every question card, single or several questions, has a **Cancel** button beside its answer controls, for the same audience as the answers. Pressed while the turn still waits, `ask` and `questionnaire` resolve `"declined"`, and `ask_user` tells the model the person cancelled the question without answering, not to ask it again, and to go on without the answer or end its turn if it cannot. Pressed after the turn stopped waiting, it only closes the card: no turn starts and nothing stays pending. Either way the card shows "❌ Cancelled, not answered." with its controls disabled, and a second press finds it ended.
Open cards live in memory: after a restart, pressing one replies, to the presser alone, that it is no longer valid and to ask again.
A press answers Discord before it reads anything that can take a while, since Discord drops a press that gets no answer within three seconds ("This interaction failed"): a control that opens a form ("Write answer…", "Other…", a questionnaire's form) shows it at once, and the form's submission is checked against the card's audience, so someone the card is not for may open the form but is refused, ephemerally, when they submit it, and their answer changes nothing; every other press (Approve, Decline, Cancel, a menu pick, `Submit`) is deferred first and then checked. The thread a late answer's turn reports is the one read when the card was posted. Each press logs one debug line, `card press`, with `cardId`, `action` and `firstResponseMs` (the milliseconds to its first answer to Discord), never what was answered.

#### One decision for one registered tool call: `ManagedApprovals`

The built-in Pi runtime can hold two calls with identical inputs separately, even from the same turn.
An approval releases only the chosen call, in its original session, without sending a message or asking a model to repeat it.
`pendingConfirmation` and `heldActions` still return only the calls a message can confirm.
For status, `hasHeldActions` also counts managed calls, including those waiting for the turn to commit.

A producer opts in twice: register a `ManagedSource` with `runtime.managedApprovals.register(source)`, then pass the registered producer's `begin({ turnId, proof })` result as `TurnRequest.approvalOrigin` for one turn.
Use a non-secret lookup key for `proof`.
Call `commit()` on that `ManagedOrigin` only after both the turn and its own history or lease have committed successfully; otherwise call `discard()`.
The runtime publishes nothing before commit.
If `commit()` rejects, some requests may already be open. Do not retry or discard the origin. Check the current cards before drawing any conclusion about the effects.
A source can hand off a pending native prompt through `grace`: `ManagedGrace.published` supplies the exact reference for a late answer or Stop, and `close` retires the prompt without sending a message.

For an agent or group room, `ChatSurface.approvals(input)` can return a `TurnApproval` with the registered `producer` and its `proof`.
The `SurfaceApprovalInput` names the channel and the speaker the router checked. Returning `undefined` leaves the turn unchanged.
The team begins a separate origin for each turn, even when a group member speaks twice. It commits before posting the reply, or discards the origin if the turn fails or stops.

Approving a precheck when you save a schedule lets the script call the listed tools on each run, subject to the runner's current grants.
Approving a tool call from a scheduled turn releases only that call, even if the same schedule runs again.
`defineRoundtable` accepts `scheduleApprovals` in its second argument, with two independent options, both off by default.
Neither option registers a source or changes who can use a tool.

With `saves: true`, a registered source can cover `schedule_create` and `schedule_update` on a host with the built-in PostgreSQL store and managed runtime.
Register a script runner with `approvalProvider(scope, server, tool)` before preflight.
Return a non-secret version that changes with the provider, account, registration or grant, or `undefined` if you cannot verify the version.
For `pi-roundtable-sandbox`, put that version in `approvalGeneration` on each granted server.
Before saving a held script, the card shows its destination, timing and calls, distinguishing fixed arguments from values computed at run time.
The host checks the provider for every call, including calls that need no approval, and refuses to apply an edit to a different version of the schedule.

With `firings: true`, the scheduler asks `SurfacePort.approvals` with `kind: "schedule"`, the verified speaker, the original `turnId` and the claimed `occasion`.
The scheduler passes the same binding and `occasion` as `BackgroundTurn.approval` to both `runsAs` and `background`.
Set `originalReply: true` only for a verified personal destination and supply `validateSchedule()` to recheck that destination and its link to the speaker.
The router checks the claim and calls the validator before precheck, when the queued turn starts and after recovery.
A missing required validator, `false` or an exception skips that turn.
The source must still check current access under lock at each decision, Stop and effect.
A one-time schedule disappears when claimed; deciding a pending call does not run the schedule or its precheck again.
It skips a bound turn unless the claim implements `backgroundWithApproval` alongside `background`; it never falls back to `background`.
Implement `backgroundWithApproval` only if the turn runner preserves the exact binding, occasion and turn ID through execution.
The existing reply then carries `scheduledApprovals` from `ManagedOrigin.published()`, with no additional message.
These references grant no rights. Recheck each with `read` and a fresh admission before showing a card.

To accept scheduled approvals in the primary owner's Discord DM, call `DISCORD`'s `ownerSchedules(options)` during plugin setup and contribute the returned `OwnerSchedules` service.
Set `OwnerScheduleOptions.principalId` to the original owner's principal and `webSurface` to the exact name of the authenticated Web adapter.
List only tools with managed bindings, and supply an `active(channel)` check that stays true only while the private owner claim still serves that conversation.
Use `accepts(turn)` in the claim's `backgroundRefusal` for bound turns, and `await begin(turn)` in `backgroundWithApproval` before running the turn with that origin.
After a successful turn, attempt `commit()` once and pass the array from `reply(origin)` unchanged as `scheduledApprovals` on that turn's original text reply, even if the commit acknowledgement was lost.
On a failed turn, discard the origin instead.
Discord edits the existing reply in place and sends no separate notification.

For task conversations, opt in with `taskLedger({ approvals: { tools, authorize } })` and register an adapter for each supported surface.
In this `TaskApprovalPolicy`, `tools` names the registered tools whose calls the ledger may hold. Without this option, task turns keep their existing confirmation behavior.
`authorize(tx, admission, task)` must check the signed-in session and any `task.draftSource` access in that transaction.
Return the authenticated `actor`, the linked `identity` (or `null` for direct principal authentication), separate `read`, `decide` and `stop` permissions, and a synchronous `current()` check. Return `undefined` if you cannot prove access.
Only the original book owner can act, and the tool's restrictions still apply.

Use `ledger.approval?.(admission, key)` to locate a task card from `list` or to read its receipt. Match the book, task, conversation and assignment version in the returned `TaskApprovalLocation`, never the agent's name alone.
The ledger publishes cards only after saving the assistant reply and settling its run. A decision adds no message and opens no campaign.
For a standing task, the card belongs to one scheduled handoff. A pause or removal prevents an unspent call from starting.

The tool owner supplies a `ManagedTool` in `defineTool({ managed, ... })` or in `SessionTool.managed` under the registered name.
A session extension must list the tool in its own `requiredTools` and register it at startup.
For one rule, set `holdRule` if its name differs from `tool:<name>`.
If two or more rules describe the same call, use `holdRules` instead, for example `holdRules: ["tool:deliver", "review"]`.
List the rules in the order they describe the call, not their classes or a choice of alternatives.
The runtime checks the full chain: even a rule that supplies no description can raise the approval tier or narrow the audience.
It keeps each rule's answer, so a change that leaves the same class list, highest tier or intersection of approvers still invalidates the decision.
An omitted audience adds no names to check; an empty list leaves only owners, still subject to any speaker restriction.
Any rule can withdraw the call or restrict its card to the original speaker.
If lookups fail or time out, two rules supply conflicting copies, or a held call does not match the declaration, the runtime neither publishes a card nor runs the call.
Bump `version` whenever the registration, rule implementations or execution semantics change: a restart can compare names and answers, not function identities.
Older managed records without this evidence cannot be resumed.
For each `ManagedCall`, `bind` must return the current versioned target and provider, or `undefined` if either is unknown.
The runtime combines these with the origin facts from `ManagedSource.resolve` to form the `ManagedBinding`.
Register sources during plugin preflight, after session linking.
`coverage()` lists the registered tool names across sources; it does not guarantee that a particular session offers a tool.
A relay such as a precheck script still needs a tool binding that proves its underlying targets and providers.

A personal request reserves the same tool and input in that conversation across both the confirmation gate and managed approvals.
The check covers staged and published requests, including earlier cards and calls already in the queue.
Both the requester and the person who approves must qualify.
Each request keeps its own deadline, at most 24 hours from the original hold; declining one does not cancel another.
The reservation can block a call, but it cannot approve one.
Existing hosts must apply `runtime/approval-personal-stages-v1` after `runtime/approval-operations-v1` before enabling this check.

Unless a personal request blocks it, a call that no rule holds runs on its original turn without a card or a target binding.
If the turn's existing yolo policy permits automatic approval, `check` and the occurrence verifier receive `auto` before execution, without a human admission.
Verify the original requester's authority and the occurrence just as for an effect; return `undefined` if either is unknown.
The runtime checks the rules again after the other tool hooks and records one automatic approval only for an eligible call.
Handoffs never use yolo, and switching it on cannot approve a published card.

For a schedule or standing task, pass `occasion: { kind, proof }` to `begin` with the non-secret key of the claimed occurrence.
Register `occasion(kind, verify)` to lock and check that `ManagedOccasion` against the original call, even after restart.
`verify(tx, call, purpose)` must distinguish permission to spend a claim from proof that the claim belongs to this operation.
For `control`, `stop` and `receipt` (a read once the card is no longer open), verify the original claim even if the tool may no longer start.
The source still checks the caller's rights.
Return `undefined` on failure, otherwise return a `current()` check that can veto that purpose after the transaction ends.
A message needs no occasion.
`check` locks the origin in the supplied transaction, verifies the original speaker, requester and any batch restrictions, and derives `ManagedAccess` for the requested `ManagedCheck` from the authenticated server session.
Keep `current()` valid after the transaction: the runtime checks it again before an effect.
For `approval: "speaker"`, only the original requester may approve or decline, and the tier and named approver rules still apply.
A source must prove Stop authority separately.
When `check` receives `kind: "read"` with `ManagedCheck.receipt: true`, verify the original operation and the reader's current access to its receipt, not permission to spend the call again.
`ManagedSource.waiting(tx, call)` is a status projection: under the supplied transaction, check whether the open call still has a valid source.
A positive projection does not authorize showing, deciding or releasing the call.

If the source supplies `enqueue`, queue the exact invocation on the original session and bind its request ID to Stop.
The fifth argument is an optional admission guard.
Call `admission.recheck(tx)` under the queue's transaction locks to recheck the original admission and actor, and honor `admission.current()` across later waits.
Run the invocation only after admission commits.
A source that requires this guard must reject an older runtime that does not supply it.

The surface issues a frozen `ManagedAdmission` from the authenticated session, with its surface, principal, speaker identity and a live `current()` check.
Register `adapter(surface, issued)` to recognize only the objects it issued, for example by keeping them in a private `WeakSet`.
Never accept an actor or admission from a request body.
Use `list` and `read` with that admission to obtain `ManagedCard` views.
A decision takes the card's `ManagedRef` (`ref` and `generation`), a fresh request UUID and a choice.
Stop takes the same reference, its own request UUID and the exact `target`.
A reader who can stop the call but cannot decide it can request just the target with `control(admission, key)`.
The source must check both read and Stop rights for `control` and again for `stop`.
These checks can repeat under lock.
While the decision is open, Stop cancels it without declining it.
Once approved, only the runtime that queued the call can offer its target or accept Stop, even before the tool starts.
That runtime signals the invocation after committing Stop and before acknowledging it.
A running tool may already have produced effects that Stop cannot undo.

Another runtime can return the decision to an authorized reader, but it cannot forward Stop.
For an exact request with current read and Stop rights, `stop(admission, request, onUnavailable)` calls the optional `onUnavailable()` and returns `undefined` if it cannot reach the live invocation.
The adapter can then tell the caller that the work may still be running.
A wrong target or missing rights yields no notice and no receipt.

An approval receipt records a choice, not a successful effect.
Use a PostgreSQL pool with at least two connections.
Runtimes sharing a pool leave one connection available for ordinary queries such as session restoration and approver lookups.
The connection that holds a queue lock can run other approval transactions, one at a time.
Use the transaction passed to `check` for source locks; do not wait there for a second managed admission on the same pool.
If a host disappears, the next status or detail check can distinguish a lost queue entry from a dispatched call whose outcome is unknown.
The runtime never retries either call.
After Stop, `reissue` can give an undispatched, still valid durable call a new reference and control, but it cannot extend the original deadline or carry over approval.
Only set `rebind` when the source can reconstruct the call and its hooks after restart; the runtime never revives a native prompt from history.

#### Several questions on one card: `questionnaire` and `AskSupport`

`ask_user` takes one to four questions in one call (`questions`; a whitespace-only question is refused), each with an optional short `header`, options with an optional `description` and markdown `preview`, `multi`, and `allow_other` (true by default in this form, so every question takes a written answer too), and the person may add a note on the whole set. The older single-question arguments (`question`, `options`, `multi`, `allow_other`) still work and read as one question with `allow_other` false; double-encoded `questions` and `options` values are decoded. A call that breaks `QUESTIONNAIRE_LIMITS` (the table of every limit: four questions, a header of 30 characters, 25 options, 100 characters for a label or description, 1,500 characters for a lone question and 3,000 for the questions and headers of a set, 1,200 characters per preview and 10,000 in all, 1,000 for an answer of their own or the note) is refused to the model with the reason and posts no card. `validateQuestionnaire` gives the reason. Since 0.20 the same option label twice in a question, or the same question twice in a call, is refused for every call; 0.19 accepted both.

A surface says what it can show with `Prompts.asks` (`AskSupport`: `{ questions, previews, note }`) and, when it declares it, implements `Prompts.questionnaire(title, questionnaire, signal?, wait?)`, which resolves with a `QuestionnaireAnswer` (`answers`, one per question in order and `undefined` for one left blank, and `note`), `"pending"`, or `undefined` as `ask` does. Both members are optional: a `Prompts` without them is the 0.19 contract (`SINGLE_QUESTION`: one question, no previews, no note) and keeps working unchanged. The runtime gives `questionnaire` a set already shaped for `asks` (`shapeFor`), so a surface renders only what it declared:

| The surface lacks | What the core does |
|---|---|
| room for the questions (`asks.questions`, or no `asks` at all) | asks them one at a time through `ask` and stops at the first one that does not come back answered; the model is told which were not asked |
| `previews` | appends each preview to its question as `**label**` and a fenced block (a longer fence when the preview holds one), cut to the question limit with `…` |
| a `header` (a surface that takes one question) | drops it; the tool description already asks that each question read on its own |
| `note` | shows no note control, and the answer carries no `note` |

One question without previews always goes through `ask` and returns the same text as 0.19. `checkAnswer` and `checkQuestionnaireAnswer` check that an answer is one the questions allow (offered labels only, one unless `multi`, text of their own only where `allowOther`); a surface that takes answers from a network uses them rather than its own rules. `describeSurfaceContract` runs the questionnaire checks (answered, blank question kept blank, closed on stop, a stranger's answer ignored) for a subject that gives `answerQuestionnaire(prompt, answer, questionnaire)`; a subject that gives it must declare `asks`, and the contract fails it otherwise.

On Discord the whole set is one card (`asks` is four questions, previews and a note): a menu per question with its options (an option can be cleared again, and the menus show the draft), `Submit`, a button that opens one form with a field per question that takes written text plus the note, and, when an option has a preview, a `Previews` button that replies ephemerally to whoever presses it and answers nothing. A short footer outside the container says how many questions are answered. The draft is one per card, shared by everyone who may answer and visible to everyone who sees the card; the last write wins and the submitter is reported. Presses are checked against the same audience as any question each time (menus, form and Submit). `Submit` needs at least one answer or the note, and a partial answer is allowed. Every limit Discord enforces is counted in UTF-16 units, so an emoji weighs two: the core's refusal of an over-long set counts them too. With a `wait`, each draft edit restarts the grace period, and a `Submit` after the turn stopped waiting starts the late turn with a `questionnaire` `LateAnswer`. A single question keeps its 0.19 card (a menu answers at once; "Other…" opens the form, or, with 25 options plus `allow_other`, an `Answer…` button does), with a `Previews` button when an option has a preview. Open cards live in memory, as before.

On the web chat the support is the least of the person's connections that declared theirs (`prompt_features`), so the assistant only sends a set a tab can show, and a person whose tabs all lack it is asked one question at a time. A questionnaire that no connection can show expires after 60 seconds: it settles unanswered, the model is told, and if it asks again it gets the one-at-a-time fallback. See the web chat package's README for the frames.

#### Interim text: what a turn writes before its final answer

A model often writes text in an assistant message that then calls tools, such as a proposal before it asks `ask_user` "go with this version?".
On a surface that gives `interim`, and in the agent server's channels through the agents' webhooks, the host posts that text as the turn goes, sorted in two:

- **Primary** text is posted as ordinary messages as soon as its assistant message ends: text of 400 characters or more, or written with a Markdown heading, list, table or code fence.
- **Secondary** text, short narration between tool calls, goes to one progress message per run of tool-calling messages, in Discord's small text (`-# ` per line): each text as a line, then the tools called in the run, such as `-# bash ×3 · read · web_search` (names only). It is edited in place at most every 1.5 seconds, its last state always lands, and it stays inside 2000 characters by dropping its oldest lines behind `-# …`. A primary post or a card starts a new progress message. Posts that set `InterimPosts.tools` to `false`, as the web app's rooms do because their progress pane shows the tools, get the narration without the tool line, and a run that wrote no narration posts nothing; Discord keeps the line.

Before any card, an `ask_user` question or an approval, the host posts the pending text and brings the progress message up to date, so what the model wrote before the card shows above it.
The final reply is posted at the end as before, with its thinking line (left out when the turn [held one person's data](#keep-a-tools-calls-to-one-person-private) where others read along); an intermediate message is never the final one, so nothing is posted twice, and a steered run keeps its final text.
A failed interim post or edit is logged and never fails the turn.
Turns with nowhere to post, such as transient tasks and turns of a claim that passes its own `reply` to `context.turns.run`, post only their final reply.
A coding worker posts the same way into its dispatch thread, under the name its report uses, when the thread's surface can edit its posts (`SurfaceThreads.send`, which the Discord surface has; a `DispatchThread` then carries `interim`): its approval cards come after the text it wrote before them, and its report is posted once, at the end.
A runtime that fills [the `runtime` slot](#the-runtime-slot-replace-pi) receives the place to post as `TurnRequest.interim` and may use it or not.

The config's `interimText: "off"` posts only the final reply (default `"on"`), and `interimPrimaryChars` sets the length of primary text (default 400).

The Discord plugin collects [slash commands](#slash-commands-commandsadd); the host doesn't compose them or pass them to surfaces on other networks.

This in-memory chat surface records everything the host asks of it.
Its plugin adds a claim that answers through `context.surfaces`:

<!-- example: examples/fake-surface.ts -->
```ts
import {
	type Approval,
	type ApprovedBy,
	type ChannelKey,
	type ChatSurface,
	definePlugin,
	type InboundMessage,
	type OutboundReply,
	type PromptScope,
	type Prompts,
	parseChannelKey,
	TIERS,
	type Tier,
} from "pi-roundtable";

/** A prompt the surface showed, open until someone it is for answers it. */
interface Asked {
	id: string;
	channel: ChannelKey;
	title: string;
	open: boolean;
}

/** Who may answer an open prompt and what happens when they do. */
interface Answering {
	/** The principals who may answer it: the speaker, or the approvers the call named. */
	principals: readonly string[];
	owners: boolean;
	/** The lowest tier an answer needs, when the principals are the approvers'. */
	minTier?: Tier;
	/** Hears who approved it. */
	approved?(by: ApprovedBy): void;
	settle(answer: Approval): void;
}

/**
 * A chat surface connects the host to one chat network. This one is an in-memory chat: its
 * channels are the keys that start with `fake:`, and it records what the host asks of it. A real
 * surface talks to its network in `start` and `sendReply`, and skips the optional methods it
 * cannot do.
 */
export class FakeSurface implements ChatSurface {
	readonly surface = "fake";
	readonly replies: { channel: ChannelKey; reply: OutboundReply }[] = [];
	readonly typing: string[] = [];
	readonly stops: string[] = [];
	readonly asked: Asked[] = [];
	/** Who may answer each open prompt, and how it settles. */
	readonly #answering = new Map<string, Answering>();
	#deliver: ((message: InboundMessage) => void) | undefined;

	/** The host hands over its router; every message the network reports goes to it. */
	async start(deliver: (message: InboundMessage) => void): Promise<void> {
		this.#deliver = deliver;
	}

	async stop(): Promise<void> {
		this.#deliver = undefined;
	}

	/** Someone writes in a channel. */
	say(channel: ChannelKey, text: string): void {
		this.#deliver?.({
			channel,
			messageId: `m${this.replies.length}`,
			authorId: "1",
			authorName: "Ada",
			authorIsBot: false,
			isDirect: true,
			mentionsBot: false,
			repliesToBot: false,
			text,
			attachments: [],
		});
	}

	async sendReply(channel: ChannelKey, reply: OutboundReply): Promise<void> {
		this.replies.push({ channel, reply });
	}

	startTyping(channel: ChannelKey): () => void {
		this.typing.push(`start ${channel}`);
		return () => void this.typing.push(`stop ${channel}`);
	}

	showStop(channel: ChannelKey): () => void {
		this.stops.push(`show ${channel}`);
		return () => void this.stops.push(`hide ${channel}`);
	}

	/**
	 * How a turn asks to approve a held action or answers a question. The scope names who may
	 * answer: its speaker when their tier holds the call, and the owners unless the conversation
	 * is private, where a call above the speaker's tier goes to no one and comes back `unavailable` at once.
	 * Where the call names approvers and the conversation is shared, they answer it instead of the
	 * speaker, at the tier it needs. A private conversation's person alone answers it, and only if
	 * named or an owner; for any other the call comes back `unavailable` at once.
	 */
	prompts(channel: ChannelKey, scope?: PromptScope): Prompts {
		return {
			confirm: async (
				title,
				_message,
				signal,
				minTier = "owner",
				_wait,
				_details,
				options,
			) => {
				const owners = scope?.escalate !== "none";
				const named = options?.approvers;
				// Alone with the bot, the person answers for themselves, if the call is theirs to approve:
				// they are named, or an owner.
				if (
					named &&
					!owners &&
					scope?.tier !== "owner" &&
					!named.includes(scope?.principalId ?? "")
				)
					return "unavailable";
				const shared = owners ? named : undefined;
				const theirs =
					scope !== undefined &&
					TIERS.indexOf(scope.tier) >= TIERS.indexOf(minTier);
				const principals = shared ?? (theirs ? [scope.principalId] : []);
				if (principals.length === 0 && !owners) return "unavailable";
				return this.#ask(channel, title, [signal, options?.supersede], {
					principals,
					owners,
					...(shared ? { minTier } : {}),
					...(options?.approvedBy ? { approved: options.approvedBy } : {}),
				});
			},
			ask: async () => undefined,
		};
	}

	/**
	 * Someone answers an open prompt; it settles only when it is theirs to answer. `name` and
	 * `speakerId` say who they are to a call that asks who approved it.
	 */
	answer(
		id: string,
		who: {
			principalId: string;
			owner?: boolean;
			tier?: Tier;
			name?: string;
			speakerId?: string;
		},
		approved: boolean,
	): void {
		const open = this.#answering.get(id);
		if (!open) return;
		// An answer that does not say its tier is not accepted where a tier is needed.
		const tierOk =
			!open.minTier ||
			(who.tier !== undefined &&
				TIERS.indexOf(who.tier) >= TIERS.indexOf(open.minTier));
		const theirs = open.principals.includes(who.principalId) && tierOk;
		if (!theirs && !(who.owner && open.owners)) return;
		if (approved)
			open.approved?.({
				principalId: who.principalId,
				speakerId: who.speakerId ?? who.principalId,
				name: who.name ?? who.principalId,
				...(who.owner ? { owner: true as const } : {}),
			});
		open.settle(approved ? "approved" : "declined");
	}

	#ask(
		channel: ChannelKey,
		title: string,
		// The turn's stop and the plugin's withdrawal of the call both close the prompt as cancelled.
		closers: (AbortSignal | undefined)[],
		audience: Omit<Answering, "settle">,
	): Promise<Approval> {
		if (closers.some((closer) => closer?.aborted))
			return Promise.resolve("cancelled");
		const asked = {
			id: `q${this.asked.length + 1}`,
			channel,
			title,
			open: true,
		};
		this.asked.push(asked);
		return new Promise((resolve) => {
			const settle = (answer: Approval) => {
				this.#answering.delete(asked.id);
				asked.open = false;
				resolve(answer);
			};
			this.#answering.set(asked.id, { ...audience, settle });
			for (const closer of closers)
				closer?.addEventListener("abort", () => settle("cancelled"), {
					once: true,
				});
		});
	}
}

/**
 * The plugin contributes the surface, and a claim that owns the channels of its prefix and
 * answers through `context.surfaces`, which picks the surface by the prefix of the channel's key.
 */
export function fakeChat(surface: FakeSurface) {
	return definePlugin({
		name: "fake-chat",
		setup: ({ surfaces }) => ({
			surfaces: [surface],
			channels: [
				{
					name: "fake-channels",
					priority: 10,
					owns: (channel) => parseChannelKey(channel).surface === "fake",
					admit: (message) => ({
						kind: "turn",
						run: async () => {
							const stopTyping = surfaces.startTyping(message.channel);
							try {
								await surfaces.sendReply(message.channel, {
									chunks: [`echo: ${message.text}`],
								});
							} finally {
								stopTyping();
							}
						},
						failure: "a fake chat turn failed",
					}),
					startFresh: async () => "The fake chat has nothing to start over.",
				},
			],
		}),
	});
}
```
<!-- /example -->

A test boots a host with the plugin, writes through the surface, and reads what came out (`examples/fake-surface.test.ts` does this with `Roundtable` and `silentLogger`, and also covers the refusals above).

### `adapters`: the chat networks the host talks through

`adapters` lists the chat networks the host talks through, each made by its adapter's factory.
Today the one adapter is Discord: `discord()` from `pi-roundtable/discord` takes the same settings as the top-level `discord`, and a host configured either way assembles the same plugins in the same order.
The top-level `discord` stays the form `roundtable init` writes; configure Discord once, in one place or the other.
A chat network that comes as a plugin, such as pi-roundtable-webchat's `webChat()`, stays in `plugins`.

<!-- example: examples/discord-adapter.ts -->
```ts
import type { RoundtableConfig } from "pi-roundtable";
import { discord } from "pi-roundtable/discord";

/**
 * Discord as an adapter: `discord()` takes the same settings as the top-level `discord`, and the
 * host assembles the same plugins in the same order. Configure Discord in one place, not both.
 */
export function withDiscordAdapter(
	env: (name: string) => string,
	dataDir: string,
): RoundtableConfig {
	return {
		access: {
			owners: [
				{
					name: env("OWNER_NAME"),
					principal: env("OWNER_ID"),
					identities: [`discord:${env("OWNER_ID")}`],
				},
			],
		},
		adapters: [
			discord({
				token: env("DISCORD_TOKEN"),
				guild: env("DISCORD_GUILD_ID"),
				entryChannel: env("DISCORD_ENTRY_CHANNEL_ID"),
			}),
		],
		database: { url: env("DATABASE_URL") },
		dataDir,
		model: env("MODEL"),
		http: { publicUrl: env("PUBLIC_URL") },
	};
}
```
<!-- /example -->

`examples/discord-adapter.test.ts` checks that both forms assemble the same plugins.
`roundtable doctor` reads a Discord adapter's settings as it reads the top-level `discord`.
The types are `AdapterConfig` and `DiscordConfig` from `pi-roundtable`, and `DiscordAdapterConfig` from `pi-roundtable/discord`.

### A host without Discord

Leave `discord` out of `roundtable.config.ts` and the host runs without it: no Discord plugin, and no tool that needs Discord. With no `agents` there is no agent server, no agent and no skills either; with `agents`, [the team runs without Discord](#an-agent-team-without-discord).
The runtime plugin still builds the runtime, so every claim that runs turns through `context.turns` works, over the surfaces your plugins bring.
`http` is optional too; without it the host opens no listener, and a route then names a listener that is not configured.

What needs Discord is refused or left out rather than failing later:

- `ops.agent` is a configuration error, and so are `skills` (anything but `false`) without `agents`, and an agent seed's `channelId`. `ops: { conversation: "<surface>:<id>" }` needs a chat surface that serves it and a claim that owns it and takes background turns, or the host does not start. Webchat declares `takesSystemReports: false` and takes no system error reports.
- `notify` is not registered unless a plugin contributes a [direct channel](#directchannels-reaching-a-person-on-their-own), since there is nowhere to send a notice.
- `schedule_*` and `delegate_task` are registered only in a conversation whose claim takes background turns: their runs are turns of the [background target](#backgroundtargets-whose-turn-a-schedule-or-delegated-task-is) `PERSONAL_TARGET`, named `owner`, which the core contributes on every host. A conversation of a claim without `background` has neither; a no-surface conversation needs a registered private principal known to a direct channel, as [background targets](#backgroundtargets-whose-turn-a-schedule-or-delegated-task-is) describes.
- `roundtable doctor` skips the Discord checks.
- pi-roundtable-mcp's `mcpConnectors` and `remoteMcp` add no slash commands, and `remoteMcp` serves `/mcp/personal` without the `/mcp/discord/<token>` channel tools.

Pi's runtime still needs the `compact_session` tool in every session, from the Pi package pi-self-compact: load it from a plugin with `piPackages: ["pi-self-compact"]`, as the `plugins/self-compact.ts` of a project `roundtable init` creates does, or the preflight stops the start and says so.
`roundtable init --adapter web` creates a host without Discord around the [web chat](#web-chat-pi-roundtable-webchat).
A host that keeps Discord may write it as an adapter instead, as [`adapters`](#adapters-the-chat-networks-the-host-talks-through) describes.

#### An agent team without Discord

`agents` and `skills` work without `discord`. The host then assembles the agent server and the skills addon whenever `agents` is not empty: the same team, with the same prompts, models, notes, schedules and skills, whose agents and groups have no Discord channel and are reached only through [rooms](#agent-rooms-on-any-surface) of a surface that declares `agentRooms: true`, such as `pi-roundtable-web`.

- `coordinator` names the agent that coordinates the team; it must be one of `agents` and defaults to the first. With `discord.guild` the agent in `discord.entryChannel` is the coordinator, and `coordinator` is a `ConfigError`. The coordinator cannot be archived. `AGENTS.team.coordinator()` answers with either.
- The team's id is `LOCAL_TEAM_ID`, `"local"`, where Discord's is the guild's id; the rows are stored under it as under the guild's, and `AGENTS.team.guildId` is it.
- The start fails, naming the fix ("agents need a surface that hosts their rooms, such as pi-roundtable-web"), when no installed surface declares `agentRooms`: without Discord channels the agents could never be spoken to. The check runs when the plugins are linked, so a surface added by any plugin counts.
- No channel is made, checked or arranged, and the dashboard (a Discord message) does not exist. `channel_arrange` and `channel_read` are not offered, since the Discord plugin contributes them only with `discord.guild`, and `agent_create` and `group_create` take no `category`. `AgentTeam` has no arranging or reading; the deprecated `AgentOps.arrange` and `AgentOps.read` of `pi-roundtable/kit`, called anyway, answer that the host has no Discord channels. `agent_create` and `group_create` make no channel, and a new agent starts its opening task in its room on the first surface that hosts rooms. Archiving an agent or group stops its rooms from answering.
- `category` on `agent_create` and `group_create`, offered only to a team with Discord channels, places a Discord channel. Their `group` places the new room in a group of the app's room list through `ROOM_LAYOUT`, made when missing; without `group` the room stays ungrouped. `agent_list` ends with the app's groups and pinned rooms, and `room_arrange { groups: [{ group, names }] }` sorts rooms into groups the way `channel_arrange` sorts channels into categories, an owner's tool like it. On a host without the app's room list, `group` and `room_arrange` are refused before anything is made.
- An agent's pictures have no public address unless `http.publicUrl` is set: `AGENTS.avatars.url(hash)` is then the path `/avatars/<hash>.png`, which the surface serves itself through `AGENTS.avatars.serve(pathname)` under its own origin, as the web console does. With `http.publicUrl` they are served on the `public` listener as with Discord.
- `AgentTeam.channelOf(name, near?)` answers with the agent's room on the surface of `near` (the asker's own conversation) when that surface hosts rooms, so `schedule_list` from a room reads the room's schedules; for an agent with no Discord channel it falls back to its room on the first surface that hosts rooms. The status the dashboard and the web read counts an agent's schedules, waiting turns and context use across its Discord channel and its rooms.
- A surface that lets the owner edit the team uses the same operations the agent tools do, from outside any agent turn: `AgentTeam.createAgent(speaker, input)` (the fields of `agent_create`, plus `model` and `thinking`, which are checked before anything is made; without a `task` the agent only exists, and `openIn` names the surface whose room runs the opening task instead of the Discord channel), `archive(undefined, name)` (an owner has no calling agent, so only the coordinator is protected), `restore(name)`, `remove(name, cleanup?)` (an archived agent or group only, and never an agent the host's seeds name, which the next start would seed again; it runs `cleanup`, your surface's part of the delete, after its checks and before deleting anything, so a cleanup that throws leaves the target in place to try again; then it frees the name, detaches the agent's skills, clears its group cursors and makes the runtime forget the conversations the name kept, and leaves a Discord channel under Archive), and `createGroup` and `updateGroup`. All of them throw `AgentError` with the reason, and fire the team's change signal.
- Breaking: `AgentGroup.channelId` is optional (`string | undefined`), and so is `GroupStatus.channelId`; a plugin that reads them handles a group without a Discord channel. The `agent_groups.channel_id` column drops its `NOT NULL` in a migration of the agent server (`agent-groups-channel-optional`), and `AgentServerOptions.guildId` and `entryChannelId` are optional, with `coordinator` added. `AvatarStudioOptions.publicUrl` is optional.

#### A Discord bot without an agent guild

A bot that serves other guilds, through plugins' claims, slash commands and the owner's direct messages, can keep its agent team in the app: leave `discord.guild` out and keep `agents`.
The team then runs exactly as [an agent team without Discord](#an-agent-team-without-discord): its id is `LOCAL_TEAM_ID`, every agent and group has its room only, `coordinator` names the coordinator, and temp knights get rooms.
Leaving the guild out is the switch, rather than a separate flag, because the guild is what only the agents use: the Discord plugin itself never reads it, and an agent server in Discord needs it with `entryChannel` and `http.publicUrl`.

| `discord` | Without `guild` | With `guild` |
| --- | --- | --- |
| `guild` | Left out: no agent channels, categories, `#dashboard`, entry channel or agent threads, and nothing asks Discord for a guild on the agents' behalf | The agent server's guild |
| `entryChannel` | A `ConfigError`: name the coordinator with `coordinator` | Required, unless `agentServer: false` |
| `http.publicUrl` | Optional, as without Discord | Required, unless `agentServer: false` |
| `agents` | Required, unless `agentServer: false` | Optional |
| `coordinator`, a seed's `channelId`, `routing` naming `discord` for an agent | As without Discord: `coordinator` is allowed, the others are a `ConfigError` | As before |

- The Discord plugin connects and composes its commands as before: they are registered globally, so the root command (its `schedule` subcommands) and the commands plugins add work in every guild the bot is in. The core adds no agent-only slash command; a host that adds the agent panel itself (`agentPanel`) gets its "no agent here" answer outside agent channels.
- Messages in the other guilds that no plugin claims are ignored as before: the agent server owns no Discord channel, since no agent or group has one and its team id is no guild's.
- The agent tools are those of a team without Discord: `agent_list` lists the app's groups and no categories, `channel_arrange` and `channel_read` are not offered, and `message_agent`, the opening tasks, the agents' reports, background turns, error reports to an agent and the cards their turns raise all land in the agents' rooms.
- The owner's direct messages with the bot stay the owner's own conversation, as on any Discord host: its cards and reports stay in the direct message. A card an agent's turn raises shows in that agent's room in the app.
- Switching an existing host over starts a new team under `local`: the rows kept under the old guild's id (agents, groups, edited prompts, skills) are not read. The seeds are created again on the first start.

`roundtable doctor` skips the guild and entry channel checks when `discord.guild` has no value. `agentServer: false` takes `discord.guild` as optional too, since it has no agents.

<!-- example: examples/headless.ts -->
```ts
import { definePlugin, type RoundtableConfig } from "pi-roundtable";
import type { FakeSurface } from "./fake-surface.ts";
import { studyRoom } from "./study-room.ts";

/** A plugin that brings a chat network and nothing else; the study room's claim answers its rooms. */
export function chatNetwork(surface: FakeSurface) {
	return definePlugin({
		name: "chat-network",
		setup: () => ({ surfaces: [surface] }),
	});
}

/**
 * A host without Discord: no `discord` key, so no Discord plugin, no agent server, no agents and
 * no skills; and no `http`, so no listener opens until a plugin needs one. Conversations come
 * through the plugins' own chat surfaces, and `context.turns` runs them on the host's runtime,
 * Pi's unless a plugin fills the `runtime` slot.
 */
export function studyHall(
	surface: FakeSurface,
	where: { databaseUrl: string; dataDir: string },
): RoundtableConfig {
	return {
		name: "Study Hall",
		access: {
			owners: [{ principal: "owner", name: "Ada" }],
			// Admit the fake surface's authors explicitly, not in the claim.
			members: { everyone: ["fake"] },
		},
		database: { url: where.databaseUrl },
		dataDir: where.dataDir,
		model: "anthropic/claude-sonnet-5-5",
		plugins: [chatNetwork(surface), studyRoom],
	};
}
```
<!-- /example -->

`examples/headless.test.ts` boots this configuration over PostgreSQL with the echo runtime in place of Pi, and a study room answers through the fake surface.
`testHost({ discord: false })` boots the same kind of host for a plugin's tests.

### Web chat: pi-roundtable-webchat

[pi-roundtable-webchat][webchat-package] is a chat network that comes as a plugin.
`webChat({ verifier, personas, origins })` adds a chat surface whose conversations have keys `web:<conversation>`, the claim that runs each message as a turn of its conversation's persona through `context.turns`, and a REST API and a WebSocket under `/chat` on the host's `public` listener.
People an OpenID Connect provider signs in open private conversations, see each turn's text and tools as it runs, and answer its approval cards.
It needs no Discord: a host whose configuration has no `discord` and lists `webChat(...)` in `plugins` is a web-only assistant.

#### `roundtable init --adapter web`

`roundtable init --adapter web` writes a project without Discord around it: no `agents.ts` and no shared persona, a `roundtable.config.ts` that lists `webChat(...)` with an `oidcJwtVerifier`, an access map whose members and admins come from the token's roles, in top-level `access`, and one persona, `assistant`, whose prompt is `persona/assistant.md`.
The persona's `selection` names its tools (the hello plugin's), so tools a later plugin adds, such as pi-web-access's, stay out until you add them by name.
`package.json` pins pi-roundtable-webchat at the core's version and pi-self-compact, and `.env.example` asks for `OWNER_NAME`, `DATABASE_URL`, `MODEL`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL`, `CHAT_MEMBER_ROLES`, and `CHAT_ORIGINS`, with no Discord variable.
The host listens on `127.0.0.1:3000`; serve it over HTTPS through a reverse proxy.
`--adapter discord` is the default and writes the Discord project.

#### Protocol

A browser asks for a one-time ticket with `POST /chat/tickets` and `Authorization: Bearer <token>`, then opens `/chat/socket` offering the subprotocols `roundtable.webchat.v1` and `ticket.<ticket>`; another client sends the bearer token on the upgrade.
The token never travels in a URL.
Each WebSocket message is one JSON object with a `type`: the client sends `auth`, `send`, `stop`, `approval`, `answer`, `answers`, `prompt_features`, `client_hello`, and `client_result`; the server answers with `ready`, `accepted`, `typing`, `stoppable`, `progress`, `reply`, `failed`, `prompt`, `prompt_closed`, `notice`, `reauth`, `client_call`, `client_cancel`, and `error`. The [package README](https://github.com/wayne930242/pi-roundtable/blob/master/packages/webchat/README.md) lists each frame with its fields.
`progress` carries the turn's [`TurnProgress`](#surfaces-a-chat-network-of-your-own) events, never the thinking and never a tool's full arguments; `reply` carries the answer in full markdown.
The REST API lists a person's conversations, opens one, reads its messages, and lists and acknowledges private inbox notices from `notify`.
Tickets, quotas, connections, and approvals follow `principalId`; refreshing a token to another principal closes the socket with 4403.
The package README documents every frame, error code, close code, and limit.

#### Security model

- A conversation belongs to the person who opened it: the claim checks the [conversation registry](#services-what-plugins-provide-to-each-other) inside the conversation's queue before every turn, and only that person may list, read, write in, stop, or answer it.
- Tokens are checked on every REST call, every upgrade, and every `auth` frame. By default only a person's access token passes: a token without a scope or app roles, or an app-only token, is refused. A socket closes when its token expires.
- `origins` is required, and checked on every upgrade and every browser request.
- Each person has bounded sockets, tickets, conversations opened per hour, and turns running or queued at once; frames are bounded in size and rate.
- An approval card goes to the conversation's person only, at the tier the held call needs.
- No token claim makes anyone the owner; list their linked identity in top-level `access.owners` or grant a lasting role through the CLI.
- The old webchat `access` option is removed; prefix roles as `<surface>:role:<name>` and scope old `everyone: true` to `everyone: ["<surface>"]`.

#### Provider settings

The verifier is generic; what makes it safe is how it is pointed at your provider.
The README's [provider settings][webchat-provider-settings] explain, with Microsoft Entra ID as the example, why to name people by a claim that stays the same across app registrations (`subjectClaim`), pin the tenant in `check`, accept access tokens only, refuse app-only tokens, merge issuers of one tenant only (`speakerIssuer`), and mind the guests `everyone` admits.

The web chat takes files people upload to their conversation and then name in a message (see the README's [attachments][webchat-attachments]), built on [`context.attachments`](#contextattachments-files-from-outside-a-turn).
It takes no system error reports (`takesSystemReports: false`), so `ops.conversation` cannot name it.
It accepts `PERSONAL_TARGET` background turns only for the private conversation's principal; include `schedule_*`, `delegate_task`, and `notify` in a persona's selection only deliberately, adjusting their tiers if needed.
Leave out `web_search` and `fetch_content` unless people may make the host fetch any address, internal ones included.

[webchat-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/webchat/README.md
[webchat-provider-settings]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/webchat/README.md#provider-settings
[webchat-attachments]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/webchat/README.md#attachments

### The owner app: pi-roundtable-web

[pi-roundtable-web][web-package] is the owner's web app, and the reference surface for [agent rooms](#agent-rooms-on-any-surface).
`webConsole(options)` adds a chat surface (prefix `app` unless `surface` says otherwise), a page, a WebSocket and a REST API under `/console` on the host's `public` listener, an installable manifest and service worker, and Web Push.
It needs no Discord: with `agents` in the configuration and no `discord`, the team lives in the app's rooms (see [an agent team without Discord](#an-agent-team-without-discord)), and Home is the coordinator's room.
Its README documents the app, every option, the protocol and the threat model; this section says which seams of the core it stands on, for a plugin that wants the same from another network.
The page is in English, and `presentation: { locale: "zh-TW" }` switches it to the package's built-in Traditional Chinese (Taiwan) wording; `presentation.messages` words individual keys over it, and any other locale is worded entirely by the host.

| The app uses | For |
|---|---|
| `ChatSurface.agentRooms`, `agentRoomKey`, `groupRoomKey`, `OutboundReply.author`, `surfaces.interim(room, author)` | A room for each agent and group, with replies and live text shown under the agent's own name |
| `ChatSurface.prompts` (its owner desk), `PromptScope`, `PromptWait`, `ApprovalOptions.purpose` | Approval, question, questionnaire and time-limit cards in the room, visible to every open page of every owner; a card the turn stopped waiting on stays open for a day and a late answer starts a turn |
| `ChatSurface.threads` | Dispatch threads as read-only rooms nested under the room that started them |
| `ChatSurface.readAttachment`, `maxAttachmentBytes`, `AttachmentContent` | Uploads of any kind up to `uploadMaxBytes`, handed to the agent as a stored file's path, never held whole in memory |
| `MODES`, `autonomy`, `ApprovedBy.auto`, `MODES.onAutoApproved` | The yolo and long-running switches of a room, and the line in the room for each call yolo approved |
| `DirectChannelProvider` with `mirror` | A notice to the owner lands in Home and is pushed to their devices; a notice another channel delivered is pushed too |
| `ROOM_LAYOUT` (it provides it) | The agent tools' `group` on `agent_create` and `group_create`, `room_arrange`, and the room groups in `agent_list` |
| `context.listener(id)` | `auth: { mode: "none" }` refuses a listener that reaches beyond the machine |
| `identities` with `token:web-console` | `none` and `password` speak for the primary owner (or `auth.principal`) without an `access.owners` entry |

The app has three ways to know who is asking, chosen with `auth`: `{ mode: "verifier" }` (a request verifier such as `cloudflareAccess(...)`), `{ mode: "password" }` (a login page and a signed cookie) and `{ mode: "none" }` (whoever reaches the listener).
**Only a verifier resists an agent on the host.**
The agents' shell runs as the service user and inherits its environment, so with `none` an agent can call the app's socket as the owner, approve its own held actions and turn yolo on, and with `password` it can read the password and the session key.
Choose `none` or `password` for a host whose agents have no shell or run as another user, and keep a signing proxy for one whose agents run commands; the README's threat model has the details.

The app requires `AGENTS` for the panes that show the team (and for the Files pane's default places, `AGENTS.workspace`), `MODES` for Rooms and `SCHEDULES` for Schedules, and the `memory` addon for Notes.
A host that lists a pane the services cannot back does not start, and says which service is missing.

### What plugins do not extend

A plugin adds slash commands through the Discord plugin's registrar and never receives the composed commands (see [slash commands](#slash-commands-commandsadd)).

The following fields and parts from 0.1.0 were removed because only built-in plugins used them.
`definePlugin` or startup refuses plugins that use them and names the replacement:

| Removed | Use instead |
|---|---|
| `RoundtablePlugin.useCommands(composed)` | `context.services.get(DISCORD).commands.add(...)` from `setup` |
| The `interactions` part of a contribution | The same: `commands.add({ module, rootOptions })` |
| `ChatSurface.useCommands(composed)` | Nothing calls it any more; a surface that has it is refused |
| The host option `commands` (`RoundtableOptions.commands`) | `discord.rootCommand` in the configuration; the Discord plugin composes under it |
| `RoundtablePlugin.agentServer()` and the `agentServer(outcome)` event | A service with `startInBackground`, and the `serviceStarted` event handler |
| `RoundtablePlugin.stopTurn(channel)` | `stop(channel)` on the `ChannelClaim` that owns the channel |

## Characters: composed pictures for agents

`pi-roundtable/characters` draws an agent as a small character built from parts, so a look is data (a few ids and three colors) instead of a picture that has to be generated.
The entry has no dependencies and imports nothing from Node, `canvas` or the core, so the same code runs in the server, in a browser bundle and in a plugin; a test holds it to that.

```ts
import { composeSvg, resolveCharacter } from "pi-roundtable/characters";

const look = resolveCharacter({ class: "knight", palette: "teal" });
const svg = composeSvg(look, { look: "camelot-dark", frame: "shield", size: 256 });
```

### The look: `CharacterSpec`

A `CharacterSpec` is a complete look: `v: 1`, a `class`, and the parts `outfit`, `hat`, `prop`, `hair`, `beard` (or `"none"`), `accessory` (or `"none"`), the `build` (`slim`, `regular` or `stout`), a `skin` tone `0`–`5`, a `hairColor`, and `colors` (`primary`, the agent's accent; `secondary`; `trim`), each a lowercase `#rrggbb`.
`palette` names the preset the colors equal, and is absent when they are custom.
The parts are medieval: the clothes, hats and gear of an agent are what a late-medieval town or court would know, so a `goggles` hat is a pointed cap, `wrench` a pair of dividers and `telescope` an astrolabe, and the ids stay the same. A class is a preset of parts, not a body, so a new class is an outfit and gear: the 24 are `wizard`, `knight`, `scholar`, `smith`, `ranger`, `bard`, `alchemist`, `healer`, `steward`, `navigator`, `seer`, `scribe`, `engineer`, `druid`, `innkeeper`, `sentinel`, `envoy`, `rogue`, `monk`, `falconer`, `shipwright`, `jester`, `paladin` and `archivist`.
`CATALOG` lists them with their `label`, the `jobs` they suit and the `keywords` that suggest them (English and zh-TW), and lists every outfit, hat, prop, hair, beard, accessory, the eight palettes (`azure`, `gules`, `vert`, `purpure`, `amber`, `sable`, `teal`, `rose`), the six skin tones and the hair swatches. The catalog is frozen.

| Function | What it does |
|---|---|
| `resolveCharacter(input, base?)` | The look an input describes. It starts from `base`, or from the class preset when there is no `base` or the input names another class, then applies the fields: `palette` sets all three colors, `colors` changes some, and the result's `palette` is set exactly when the colors equal a preset. Throws `CharacterError` for an unknown field or id or a bad color |
| `parseCharacter(value)` | A complete spec from outside the process, checked strictly: an unknown key or id, a missing field, `skin: 6`, or a color that is not `#rrggbb` throws `CharacterError`. Colors are lowercased. Use it for an API body and for what a page receives |
| `readCharacter(value)` | A spec from a stored row, read leniently and never throwing: a field this version does not know (written by a newer one) takes the class preset's value, an unknown key is ignored, and `undefined` comes back only when the value is not an object or names no known class |
| `suggestCharacter(agent, taken?)` | A look for an agent that has none. Each class is scored by its keywords: the display name and the name count 3 each, the first 600 characters of the prompt 1. A tie or no hit is broken by a hash of the name among the classes `taken` does not use. `skin` and `build` come from separate hashes of the name, so a skin implies no body type, and the palette is the one `taken` uses least |
| `composeSvg(spec, options?)` | The picture as an SVG string, see below |
| `accentOf(spec, on)` | `colors.primary` as a UI accent: shaded until it reads at 3:1 on the page. `on` is a scheme (`light`: white, `dark`: `#0d1018`) or a look (`modern-light`, `modern-dark` as the schemes; `camelot-light`: the darkest parchment `#e3d2a9`, `camelot-dark`: the lightest night blue `#243557`) |
| `characterCss()` | The text of `characters.css` |
| `PIVOTS` | Where a stylesheet turns each part, as CSS `transform-origin` values in the drawing's 100-unit space: `eyes`, `badge`, `orbit`, `character` (the feet) and `neck`, which is the pivot of the head group (`.hd`). `characters.css` uses all but `neck`; a page that moves the head writes its own rule with it |
| `checkSkins(value, field?)` | A host's skin tones checked: exactly six `#rrggbb` colors, returned lower-cased and frozen; otherwise a `CharacterError` whose `field` is `field` (default `skins`) or the place in the list. The host's configuration and `composeSvg` call it |
| `EAST_ASIAN_SKINS` | Six light East Asian skin tones, from very fair porcelain to light beige (`#fbebe0`, `#f8e1d2`, `#f5d8c5`, `#f1cfb8`, `#edc6ac`, `#e9bf9f`), warm pink to peach and never green or yellow, with the face lines reading on each at 5:1 or better. A frozen constant for a host's `characters.skins` |

`CharacterError.field` is the path of the offending field (`hat`, `colors.primary`).

### The picture: `composeSvg`

`ComposeOptions` are all optional: `expr` (one of the 14 `EXPRESSIONS`, by default the one `STATE_EXPRESSION` gives the state; `resting` is a calm face with closed eyes that no state maps to, and `characters.css` never blinks it), `state` (one of the seven `AVATAR_STATES`: `idle`, `thinking`, `working`, `waiting`, `done`, `error`, `sleepy`), `look` (`modern-light` by default, `modern-dark`, `camelot-light` or `camelot-dark`, which change only the background and ring), `frame` (`disc` or `shield`), `bare` (no frame or background), `mouth` (`open` or `closed`, drawn in place of the expression's own mouth, for the two frames of a talking figure), `still`, `uid`, `size`, `label` and `skins` (six `#rrggbb` skin tones that `CharacterSpec.skin` indexes, in place of `CATALOG.skins`; anything but six valid colors throws a `CharacterError` whose `field` is `skins` or `skins[3]`).

- The output has literal colors only. It has no `style` attribute, variable, `<style>`, script, text, image, link, event handler or `<foreignObject>`, so a page whose content security policy forbids inline styles can inject it, and `canvas` rasterizes it as it is. It is at most 8 KB and the same for the same input. The root is `<svg class="av" data-expr>` and the layers are `<g class="NAME" data-part="NAME">` in a fixed order (`frame`, `ch` holding `back`, `body`, `headset`, `prop`, then `state`); `headset` (class `hd`) holds `head`, `hat`, `eyes-brows`, `mouth`, `fx` and `acc`, and `back` carries class `hd` too, so one rule turns the hair behind the head with the head about `PIVOTS.neck`; the prop group carries `data-prop`.
- `composeSvg` checks the spec again with `parseCharacter`, so a spec cast from untrusted data throws instead of reaching the markup. `uid` (`/^[a-z0-9]{1,16}$/`, default `a`) ends every clip path id, so each avatar on a page needs its own `uid`: two with the same one share clip path ids and one clips the other. The server-side renders pass an explicit one. `size` (an integer up to 4096) adds `width` and `height`, which `canvas` needs. `label` (at most 200 characters) becomes `aria-label` with `<>"'=()&` written as entities; without it the figure is `aria-hidden`.
- A live figure carries every state overlay and leaves the motion to the stylesheet. With `still: true` only the `state`'s overlay is drawn and the figure has class `av static`, for files, PNGs and 3D textures; an `error` state turns the ring red in both.

### Host skins: the `characters.skins` option

A host picks the six skin tones its agents are drawn with. The catalog's own (`CATALOG.skins`, light to dark) stay the default, so a host that says nothing sees no change.

```ts
import { EAST_ASIAN_SKINS } from "pi-roundtable/characters";

export default defineRoundtable({
  // ...
  characters: { skins: EAST_ASIAN_SKINS },
});
```

- `characters.skins` is exactly six `#rrggbb` colors, in the order a look's `skin` index (`0` to `5`) picks them. A list of another length or a color that is not `#rrggbb` is a `ConfigError` that names `config characters.skins` (or the place in the list), and the host does not start. A host that builds `RoundtableOptions` itself gives the same list as `environment.characterSkins`, which is checked at start the same way.
- A stored look keeps its index, so existing agents wear the new tones with no migration. The Discord pictures are PNGs stored by content hash, and render again with the host's skins whenever an agent's look is saved; to bring every agent up to date at once, turn on [`characters.refreshAvatars`](#refreshing-the-pictures-the-charactersrefreshavatars-option).
- Every render path follows it: plugins read `context.env.characterSkins` (always six colors, the catalog's when the host chose none) and pass it as `composeSvg`'s `skins`; the agent server's studio (`AvatarStudio.render`, so the Discord pictures) and `pi-roundtable-web`'s page (the characters, the creator's skin swatches and the round table) already do. The web console receives them as `characterSkins` in `GET api/config`.

### Refreshing the pictures: the `characters.refreshAvatars` option

An agent's Discord picture is rendered when its look is saved, so an agent nobody saved since a redraw of the parts or a change of `characters.skins` keeps its old picture on Discord while the web console shows the new one. `characters: { refreshAvatars: true }` renders them all again when the agent server starts. It is `false` by default, and a host that says nothing sees no change.

- After the team has started and its agents without a look are dressed, the agent server renders every active agent that has a character with the host's skins and stores the PNG by content hash. When the hash differs from the one stored for the agent, the agent's picture is set to it, and Discord shows the new one on the agent's next post; an agent whose hash is the same is skipped, so a restart with nothing changed sets nothing. Agents without a character are left alone.
- It runs in the background, one agent at a time, and does not hold the start back or the team's readiness. It makes no Discord request of its own: the picture is the avatar URL of the agent's webhook posts, which go through the poster's usual rate limits.
- One summary line is logged: `avatars refreshed: re-rendered n, unchanged m, skipped s, failed k`, at warning level with the agents and reasons that failed when `k` is not 0. A failed agent keeps its picture and the others still render; a failure never stops the start. An agent archived or given another look while it rendered is counted as skipped and keeps the newer picture: the write checks the look inside the store's write queue. Stopping the agent server ends the refresh, with no further render, write or log.
- It overwrites the picture of an agent that still wears an old hand-drawn one (deprecated since 0.23), because the look decides the picture. A non-boolean value is a `ConfigError` that names `config characters.refreshAvatars`.

### Motion: `characters.css`

Import `pi-roundtable/characters.css` once. It breathes, tilts, bobs, leans, pops and shakes the figure by `data-state`, which you set on the `<svg>` or, so the markup does not change with the state, on a wrapper with class `av-host`. It moves only `transform` and `opacity`, keeps the pivots in selectors (`.ch`, `.eyes`, the badges and one rule per `[data-prop=<id>]`) since the markup carries no inline style, stops for `prefers-reduced-motion`, and stops on `.av.static`. The file is generated from `characterCss()` by `bun scripts/build-character-css.ts`, and a test fails when they differ.

### Agent characters

Every agent of the agent server is a composed character. `Agent.character` is its resolved `CharacterSpec`, absent only on a row read before the team dressed it; `characterOf(agent)` returns it, or the look `suggestCharacter` gives its role. The spec is stored in the nullable `agents.character` jsonb column, which a migration of the agent server adds (`agents-character`), and `avatarHash` points at the PNG rendered from it, so Discord shows the character at `/avatars/<hash>.png`.

- `AgentSeed.character` (and `agents[].character` in the configuration) is a `CharacterInput` resolved over the look the role suggests: `{ class: "navigator", palette: "amber" }`. A bad field is a `ConfigError` that names it; a plugin seed with a bad `character` is a `PluginError` that names the plugin, the seed and the field. `avatarPrompt` is optional, deprecated and ignored; it is removed in 1.0.
- At every start the team dresses each active agent that has no character: the seed of that name gives it, otherwise the suggestion for its role, spread over the palettes the team already wears. The picture is rendered and replaces the agent's old one, so **every existing agent's Discord picture changes at the first start of this version**. A failure is logged for that agent, which keeps its picture until the next start. A second start changes nothing.
- A new agent's character is the `character` of its `agent_create` call over the suggestion for its role, and it is rendered before the agent is stored, so a render failure fails the create.
- `AgentTeam.dress(name, input)` changes a look: the input is resolved over the agent's current character, rendered, and stored with the new picture in one update. A new `class` alone keeps the agent's colors; give a `palette` or `colors` to change them. A bad field is an `AgentError` that names it, as is an unknown or archived agent.
- `AvatarStudio.render(spec)` renders a character as a 512 px PNG (the idle face on the modern light disc), stores it by content hash and returns the hash; the same spec gives the same hash. A plugin that implements `AvatarStudio` adds it. `draw`, `edit`, `fallback` and `canDraw` are deprecated until 1.0.
- `renderCharacterPng(spec, options?)` (`pi-roundtable/kit`) does the same rasterization and returns the bytes. It needs `canvas` with SVG support (librsvg); the agent server renders a probe character at start and refuses to start when it cannot: the start fails as a `PluginError` whose `cause` is a `ConfigError` ("the agent server needs canvas with SVG support").
- The agent tools and the Discord profile panel choose looks: `agent_create` takes `class` and `color`, `agent_avatar { name, class?, color?, parts? }` calls `AgentTeam.dress` on every host, and `/profile` has a class select (24) and a color select (8). `AgentTeam.redrawAvatar` and `AvatarMode` are deprecated, not removed; use `dress`. An old panel's redraw buttons answer that the panel is out of date.
- Each avatar on one page needs its own `uid` in `composeSvg`; the server renders pass an explicit one.

## Official plugins

The package ships three plugins you can copy into a project and change.
`roundtable add plugin codex-images`, `roundtable add plugin dice`, and `roundtable add plugin release-notice` write `plugins/<name>.ts` and `plugins/<name>.test.ts`, import the plugin in `roundtable.config.ts`, and list it in `plugins`.
You can edit the copied files; `add plugin` refuses to overwrite existing ones.
The three names are reserved for these copies.
Inspect the ready-made implementations in the [codex-images][codex-images-template], [dice][dice-template], and [release-notice][release-notice-template] templates.

The [pi-roundtable-mcp][mcp-package] workspace, published separately on npm, adds two more plugins, `mcpConnectors` and `remoteMcp`.
The first lets the owner add MCP servers such as Notion or a calendar from Discord and gives your code the list; the second lets an agent outside Discord reach your agent.
Install it with `bun add pi-roundtable-mcp`.

Eight official packages live in this repository as Bun workspaces and publish as separate npm packages, versioned in lockstep with the core.
The [site guide source files][package-guides] describe installation, requirements, configuration, and security considerations:

- [pi-roundtable-drawing][drawing-package]: [site guide source][drawing-guide] · local relationship maps, magic circles, sigils, sacred geometry, and card spreads.
- [pi-roundtable-coding][coding-package]: [site guide source][coding-guide] · repository shelves and owner-approved Pi coding workers.
- [pi-roundtable-web][web-package]: [site guide source][web-guide] · the owner app: rooms with the agent team on the web, approval cards, yolo and long-running modes, an installable PWA with Web Push, and a console for conversations, transcripts, and memory notes; see [the owner app](#the-owner-app-pi-roundtable-web).
- [pi-roundtable-sandbox][sandbox-package]: [site guide source][sandbox-guide] · sealed guest channels on native Linux Docker with a host-only credential broker and allow-listed tools.
- [pi-roundtable-mcp][mcp-package]: [site guide source][mcp-guide] · MCP connectors through a gateway and remote MCP endpoints for agent turns and owner-granted Discord channel tools.
- [pi-roundtable-browser][browser-package]: [site guide source][browser-guide] · `browser_task`, a worker that drives agent-browser in a Docker container with no route to the host's private networks, and a `BrowserDriver` for another browser.
- [pi-roundtable-webchat][webchat-package]: [site guide source][webchat-guide] · a WebSocket chat for people an OpenID Connect provider signs in, with private conversations, live progress, and approval cards; see [web chat](#web-chat-pi-roundtable-webchat).
- [pi-roundtable-line][line-package]: [site guide source][line-guide] · a LINE Messaging API transport: a signed webhook, an allowlist of chats, one consumer, and pushes sent under a sender name, a retry key, and a quota check.

[drawing-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/drawing/README.md
[coding-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/coding/README.md
[web-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/web/README.md
[sandbox-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/sandbox/README.md
[mcp-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/mcp/README.md
[browser-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/browser/README.md
[line-package]: https://github.com/wayne930242/pi-roundtable/blob/master/packages/line/README.md
[package-guides]: https://github.com/wayne930242/pi-roundtable/tree/master/site/src/content/docs/plugins/
[drawing-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/drawing-package.mdx
[coding-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/coding-package.mdx
[web-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/web-package.mdx
[sandbox-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/sandbox-package.mdx
[mcp-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/mcp-package.mdx
[browser-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/browser-package.mdx
[line-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/line-package.mdx
[webchat-guide]: https://github.com/wayne930242/pi-roundtable/blob/master/site/src/content/docs/plugins/webchat-package.mdx
[coding-source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/coding
[sandbox-source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/sandbox
[web-source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/web
[drawing-source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/drawing
[browser-source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/browser
[mcp-source]: https://github.com/wayne930242/pi-roundtable/tree/master/packages/mcp
[codex-images-template]: https://github.com/wayne930242/pi-roundtable/blob/master/templates/official/codex-images/plugin.ts
[dice-template]: https://github.com/wayne930242/pi-roundtable/blob/master/templates/official/dice/plugin.ts
[release-notice-template]: https://github.com/wayne930242/pi-roundtable/blob/master/templates/official/release-notice/plugin.ts

Install only the packages your host uses; the core does not depend on these workspaces.

| Plugin | What it does | What it needs |
|---|---|---|
| `codex-images` | Fills the [`images` slot](#providers-replace-a-part-the-core-runs-on), so agents can draw avatars from a prompt and reference pictures | A login to the `openai-codex` provider; setup throws a `PluginError` that says so when the host has none |
| `dice` | Adds the `roll_dice` tool for members: `2d6+3`, `4d6k3` (keep or drop the highest or lowest dice), several groups, and fate dice `dF`, answered as text such as `2d6+3: [3, 5] + 3 = 11` | Nothing; it takes at most 100 dice in all and 1000 sides per die |
| `release-notice` | After a deploy, posts once in the coordinator's channel which commits the running release added since the release last announced, and says which channels the previous shutdown cut short | A `release.json` that your deploy writes (see below); without the file it posts nothing |

`codex-images` takes the login through [`context.apiKey("openai-codex")`](#the-context).
It sends requests to ChatGPT's Codex backend using the owner's ChatGPT subscription login.
OpenAI doesn't document the backend for this use, so it can stop working without notice; the subscription's terms apply.
The copied file begins with this warning.
Its client and plugin come from `pi-roundtable/kit` (`createCodexImages`, built on `drawCodexImage`): the copied `plugins/codex-images.ts` imports them and makes the plugin you list, so a fix to the protocol arrives with an upgrade of the package, not with a new copy.
A drawing aborts with the turn that asked for it, a request stops after five minutes, and a response stream over 32 MiB is refused.
A copy made before 0.19.0 holds the whole client and keeps working as it was, without the abort and the stream limit, until you copy the template again.
To change the model, pass `createCodexImages({ model })`; the default is `CODEX_IMAGE_MODEL`.

`release-notice` listens to two [events](#events-hear-what-the-core-does).
When the agent server's team service reports `ready`, it reads the release file and posts if the release's `sha` differs from the one it last announced (`announced-release` in the data directory), or if the previous shutdown cut work short.
It records the announced `sha` only after the post succeeds, so a failed post is tried again at the next start, and a `release.json` that is not valid (not JSON, an empty `sha`, or `commits` that is not a list of strings) fails the handler with its path in the log.
At `shutdown(left)` it adds the channels in `left`, the work the drain gave up on at its limit, to `aborted-on-shutdown.json` in the data directory; the next start's announcement names them as cut short (a Discord channel key as a `<#id>` mention), and once it is posted they are removed from the file. A shutdown that arrives while a post is still in flight keeps its channels for the next announcement.
A plain restart of the same release with nothing cut short posts nothing.

The deploy writes `release.json` into the release directory, where the bot runs, before it starts the bot.
The file holds the commit the release was built from and the subjects of the commits it added over the release last announced, newest first, so that a release whose announcement failed or never ran is not skipped over:

```json
{ "sha": "abc1234", "commits": ["fix: handle an empty reply", "feat: add a notes tool"] }
```

The plugin keeps the sha it last announced in `announced-release` in its data directory, so a deploy script on the same host can read the range's start from there.
This script writes the file from the checkout, and stops the deploy when `git log` or `jq` fails; the first deploy, with nothing announced yet, gets an empty `commits` list:

```sh
set -euo pipefail
previous=$(cat data/announced-release 2>/dev/null || true)
commits='[]'
if [ -n "$previous" ]; then
  commits=$(git log --format=%s "$previous..HEAD" | jq -R . | jq -s .)
fi
printf '{"sha":"%s","commits":%s}\n' "$(git rev-parse --short HEAD)" "$commits" > release.json
```

`createReleaseNotice(options)` takes `releaseFile` (default `release.json` in the working directory), `dataDir` (default `./data`, where a new project's config keeps its data, so set it when the config's `dataDir` differs), and `announce` (default: the agent team's `announce`, which posts in the coordinator's channel and splits a long text).
The plugin you list in the config, `releaseNotice`, uses the defaults.

Each copy has a test that runs offline: `codex-images` with a fake `fetch`, `dice` with a fake random source, `release-notice` with temporary directories and its own `announce`.
Each file exports a `create...` function (`createCodexImages`, `createDice`, `createReleaseNotice`) that takes the part a test replaces, and the plugin you list in the config, built from it.

## Testing a plugin

Use `testPlugin(plugin, options?)` for most tests; it sets up one plugin against a fake context.
Use [`testHost`](#testhost-the-built-in-plugins-and-yours-over-postgresql) for tests that depend on built-in plugins or the host's setup order; it boots them alongside yours over PostgreSQL.

`testPlugin` sets one plugin up against a fake context and starts its services, with no Discord and no PostgreSQL unless you pass `{ database }`.
It resolves only its default owner unless you inject `servicePair(IDENTITY, { resolve })` for your test's actors; do not invent a speaker in a claim to bypass admission.
The [principals example](#principals-and-access) injects only the read method it exercises, and the study-room example tests router-resolved attribution and refusal.
It returns:

| Field | What it is |
|---|---|
| `contribution` | What the plugin added, as the host would collect it: `tools`, `prompt`, `seeds`, `events`, `services`, `http`, and the rest |
| `tools`, `tiers` | The tool names, and the table that says what tier each needs |
| `holds` | The plugin's `holdRules` chained as the host links them (`holdChain`): `holds(tool, input, { workspace?, scratchDir? })` returns the description of a call that must be approved first, or `undefined`; `holds.inTurn(tool, input, context, turn)` asks them as a turn does, and returns a promise when a hold looks things up |
| `runTool(name, args, { speaker, origin, client, channel, workspace }?)` | Runs a tool the way an agent's turn would, in the channel (default `test:1`) for the speaker, and returns the text the model reads; `origin` is the turn's `turn.origin`, `client` its `turn.client` (a `ClientPort` the test fakes), and `workspace` (`{ workspace, scratchDir? }`) is the session's `turn.workspace` |
| `images` | The images successful `runTool` calls returned as `ToolOutput` images, recorded as `{ channel, image: { mimeType, data } }` |
| `files` | Accepted files from `runTool`, recorded as `{ channel, file: ReplyFile }`; inject a surface with `supportsFiles: true` and pass its channel to test attachment tools |
| `events` | The events the plugin itself reported through `context.events`, and those of `context.turns` |
| `conversations`, `turns`, `surfaces` | What the plugin sees as `context.conversations`, `context.turns`, and `context.surfaces`, for a test to drive its claims |
| `runtime` | The runtime the plugin's `runtime` provider built, given stand-in dependencies; `undefined` when it fills no such slot |
| `stop()` | Delivers `shutdown`, stops the injected surfaces, and stops the services in reverse |

The harness applies the same checks as the host (a plugin that adds nothing, an unknown part, a clash of names, a tool with no tier), so a mistake fails your test with the message the start would print.
Run migrations yourself (see the [`migrations`](#migrations-and-contextdatabase-tables-of-your-own) test), call event handlers with their payloads (see [`events`](#events-hear-what-the-core-does)), and call `contribution.prompt`'s `build` to test prompt text (see [`prompt`](#prompt-text-added-to-every-agent-turn)).
The harness leaves these calls to the test.
`sessions()`, `conversations`, `surfaces`, `turns`, `dashboard()`, and `chatCommands()` throw `NotLinkedError` during `setup`, as they do in the host.
After setup, `conversations` routes to the plugin's claims, `surfaces` contains its surfaces, which start with its services, and `turns` runs over the runtime and surfaces.

#### Options

| Option | What it gives the plugin |
|---|---|
| `env` | A partial `HostEnv` for `context.env`; `en` and `UTC` by default |
| `owner` | The owner the runtime's dependencies and the agent server's claim know: `{ id, name, pronouns? }`; `owner` named Owner, addressed as they, by default |
| `database` | A Bun `SQL` for `context.database()`; without one it throws `no database is configured` |
| `providers` | Provider slots filled as if another plugin filled them |
| `surfaces` | Chat surfaces besides the plugin's own, such as the fake surface of `examples/fake-surface.ts`: they are in `context.surfaces`, start after the plugin's services with the harness routing their messages to `conversations`, and stop with `stop()` |
| `services` | What the plugin reads from `context.services`: one `servicePair(KEY, { ... })` for each service, with the members you give it. `servicePair(RUNTIME, runtime)` is the runtime `context.turns` runs on, given whole; `servicePair(AGENTS, { runtime })` also works when no `RUNTIME` is given. Reading a member you did not give throws a `PluginError` that names the option to add; a service you did not give reads as absent to `find`, and `get` says to give it, except for the ones below |
| `conversations` | Methods that replace the router's, such as `stop`, for a plugin that calls them |
| `turns` | A `ConversationTurns` that replaces the default one |
| `apiKeys` | The credentials `context.apiKey(provider)` returns, by provider name: `{ "openai-codex": "key" }`. A provider not listed reads as having none, as on a host that is not logged in |
| `forwardJoinMs` | How long the router holds a bare forward for the message that follows it (the host option `conversations.forwardJoinMs`) |
| `listeners` | The addresses `context.listener(id)` reports, each `{ id, socketPath, mode? }` or `{ id, port, hostname? }`; an id not listed reads as `undefined` |

The harness supplies what the host would, so a claim or a background turn behaves as it does there:

- `AGENT_INBOX` uses the harness's router and surfaces. Give `AGENTS` a directory and team, or supply `servicePair(AGENT_INBOX, { deliver })`.
- `BACKGROUND_TURNS` runs real background turns over the harness's router, so scheduled and delegated turns reach the plugin's claims.
  Supply your own with `servicePair(BACKGROUND_TURNS, { ... })`.
- When you give `AGENTS` and a `providers.judge`, its `approvals` uses the real confirmation judge to approve or decline held actions as the agent server does.
- Giving `AGENTS` a `team` puts the agent server's own claim in the router, for the `owner`, so the plugin's claims are tested against the agent channels as on a host; its `owner` background target comes with it.

A plugin under test that lists a key in `requires` is refused unless the `services` option gives it (or the plugin provides it), the way the host refuses a key no plugin provides.
A `services.lazy` reader answers once `testPlugin` returns, from the services you gave.

For a plugin that fills the `runtime` slot, the harness builds the runtime and puts it under `AGENTS`'s `runtime`.
It supplies a silent logger, a one-owner identity, in-memory held actions, and one stand-in agent setting.

A test for the tools example:

<!-- example: examples/tools.test.ts -->
```ts
import { expect, test } from "bun:test";
import type { Speaker } from "pi-roundtable";
import { testPlugin } from "pi-roundtable/testing";
import { notes } from "./tools.ts";

test("note_add saves a note for the speaker and refuses an empty one", async () => {
	const harness = await testPlugin(notes);
	const ada: Speaker = {
		id: "1",
		name: "Ada",
		tier: "member",
		principalId: "1",
	};
	expect(harness.tools).toEqual(["note_add"]);
	expect(harness.tiers.minTier("note_add")).toBe("member");
	expect(
		await harness.runTool("note_add", { text: "milk" }, { speaker: ada }),
	).toBe("Saved note 1 for Ada.");
	expect(await harness.runTool("note_add", { text: " " })).toBe(
		"The note is empty. Ask what to save.",
	);
	await harness.stop();
});
```
<!-- /example -->

Run every test with `bun test`, and the types with `bun run typecheck`.

### Optional database and locale fixtures

Importing `pi-roundtable/testing` works with `CI=true` and no database URL.
`describeDb` is Bun's `describe` when `ROUNDTABLE_TEST_DATABASE_URL` is set, and `describe.skip` otherwise; use it to gate a database suite.
`testDatabaseUrl` is that URL or an empty string, and `TEST_GUILD` is a synthetic guild identifier.
Both are live bindings: `describeDb` and `testDatabaseUrl` read after `usePostgresForTests()` has run show the database it started.
`requireDatabase()` gives the URL, and throws an error that says how to provide one when the run has none, for a test file that must not be skipped.
`usePostgresForTests({ binDirs?, require? })` is for a test preload: unless `ROUNDTABLE_TEST_DATABASE_URL` is already set, it starts a throwaway PostgreSQL on `127.0.0.1` (trust authentication, `fsync` off, a temporary data directory), sets the variable and `testDatabaseUrl`, and stops and removes it after the run.
It looks for `initdb` and `postgres` in `binDirs` (default `PG_BIN` and the usual Homebrew and Debian directories) and then on `PATH`; with `require: true` it throws when it finds neither, and without it the tests that need a database skip or call `requireDatabase()`.
Three lines are the whole setup: put `[test]` `preload = ["./test-support/postgres.ts"]` in `bunfig.toml`, and in that file:

```ts
import { usePostgresForTests } from "pi-roundtable/testing";

await usePostgresForTests({ require: true });
```

`openTestStore(Store, ...args)` runs the store's `migrations(...args)` or its single `migration`, calls `Store.attach`, and returns a `TestStore<T>` whose `close()` closes its own SQL pool.
Use it with your own store class in a gated database test, and close the store when the test ends.
It doesn't attach another instance of the host's stores.
Call `useTestLocale()` after a test changes the process-wide locale or time zone to reset them to English and UTC, not from a running plugin.
`testPlugin`'s options take `env` (a partial `HostEnv`) for the `context.env` the plugin sees; it defaults to `en` and `UTC`.
`OWNER_SPEAKER`, `fakeThreads`, and `silentLogger` supply neutral stand-ins for owner turns, dispatch threads, and logging.
`recordingLogger()` is a logger that keeps what it is asked to write: its `lines` hold each call's `level`, `fields` (those of a `child` included), and `message`, for a test of what the code logs.
Use `partial<Port>({ ... })` to stand in for a port your code takes as an argument.
It provides the members you give it and throws an error naming any missing member you read, so the test needs no `as unknown as Port` cast.
`fakePrecheck(name, answer, { description?, timeoutMs? })` is a precheck that answers `answer` (a `PrecheckResult`, an `Error` it throws, or a function of its context) and records each context in `calls`; `fakePrechecks(...prechecks)` is a real in-memory `PrecheckRegistry` with them registered, which a test gives a plugin as `servicePair(PRECHECKS, registry)` and reads back with `registry.get(name)`.
`fakeScriptRunner(answer, { describe?, timeoutMs? })` is a `PrecheckScriptRunner` that runs nothing and answers `answer` (a result, an `Error` it throws, or a function of the script and its context), recording each call in `calls`; give it to `registry.useScriptRunner`.
`fakeDiscord({ ownerId?, rootCommand?, channelContext?, poster?, voice?, attachments?, attachmentMaxBytes? })` is the `DISCORD` service for a plugin that adds slash commands, reads channel context, reads files, posts through `DISCORD.poster` or listens through `DISCORD.voice`: give it as `services: [discord.service]`, read what the plugin added with `discord.added()`, and compose the tree Discord would get with `discord.compose()`; `channelContext` answers `DISCORD.channelContext`, by default with no context. `attachments` (`FakeDiscordAttachment`: `channelId`, `messageId` and `id`, Discord ids of digits only, `name`, `contentType?`, `bytes` as bytes or a UTF-8 string, `title?`, `description?`, `gone?`) are the files `DISCORD.readAttachment` serves, with the real one's checks and errors and a cap of `attachmentMaxBytes` (default 10 MiB).
Only `commands`, `guard`, `poster`, `channelContext`, `readAttachment` and `voice` are given; `discord.poster` is the poster the test passed, else a new `fakeDiscordPoster()`, and `DISCORD.voice` is the `voice` the test passed, else `undefined`, as on a host with `discord.voice` off. A plugin that reads another member of `DISCORD` in a test gives its own with `servicePair(DISCORD, { ... })`.
`fakeDiscordPoster({ idOffset?, now? })` is a `DiscordPoster` in memory: `channels` with their messages, pins and webhook pictures, `directs`, and the knobs a test turns (`closedDirects`, `goneChannels`, `categories`, `forums` (a forum is an entry `{ tags }` here plus a `channels` entry; a forum post is a channel whose `parentId` is the forum, with `appliedTags`), `memberNames`, `hiddenFrom`, `nonMembers`, `pinNotices`, `canReadAuditLog`, `failNext(operation, error)`, `speak`, `personCloses`, `autoArchives`, `personOpens`, `deleteWebhook`, `recreateWebhook`). `messagesIn(channelId)` lists what a channel holds. It keeps the real poster's argument checks and error kinds, a channel's two renames in ten minutes (by `now`) and the 250 pins. `idOffset` moves every id it makes, so test files that share a database never meet the same id.
For `findDirectCard`, mark the DM with `poster.directChannels.add(channelId)`.
The fake records `silent: true` on quiet posts and uses `now` to model a five-minute nonce window; Discord specifies only a few minutes.
`fakeDiscordVoice({ now? })` is a `DiscordVoice` in memory (`FakeDiscordVoice`) that runs the real session logic over a Discord the test drives. Make the channels that exist with `voice.channels.set(channelId, { guildId, kind?, members?, forbidden?, full? })` (a `FakeVoiceChannel`; `kind` is `voice`, `stage` or `text`), and set `voice.available = false` for a Discord that is not connected. `enter(channelId, member)` and `exit(channelId, userId)` move people; `audio(channelId, userId, pcm)` is one frame of someone in the channel speaking (48 kHz 16-bit mono PCM, which a session there hears), `quiet()` lets five seconds pass so every open utterance ends, and `say(channelId, userId, ...frames)` is both: one whole utterance. The fake's clock starts at `now` and moves only with the audio a test feeds and with `quiet()`, so `startedAt` and `endedAt` are the same on every run. `drop(guildId, "removed" | "moved" | "connection_lost")` ends a session from outside and `stop()` as a stopping host does. `voice.joins` lists every join asked for, and `voice.ended` every session that ended with its `reason`, `left` for the plugin's own `leave()`.

### `testHost`: the built-in plugins and yours, over PostgreSQL

`testPlugin` sets up your plugin alone.
For tests that need the agent server, modules, stores, or the host's session-tool setup order, use `testHost(options?)`.
It boots `defineRoundtable` over `ROUNDTABLE_TEST_DATABASE_URL`, with stand-ins for Discord and the runtime, or without Discord; gate the suite with `describeDb`:

| Option | What it gives the host |
|---|---|
| `config` | Over a test configuration (an owner, a guild, a temporary `dataDir`, the test database, one agent): any of the `RoundtableConfig` keys, such as `skills: false` |
| `plugins` | Your plugins, placed after the built-in ones as `defineRoundtable` places them |
| `runtime` | The runtime every turn runs on; by default one that answers `""` and builds no Pi session |
| `apiKeys` | The credentials `context.apiKey(provider)` returns, by provider name; a provider not listed reads as having none, whatever login the machine holds |
| `discord` | What the stand-in Discord hands out: `agentChannels(guildId)`, `ownerChannel()`, `channelInfo(channelId)`, `poster` (what `DISCORD.poster` is; by default a `fakeDiscordPoster()`) and `voice` (what `DISCORD.voice` is; by default none); `false` boots a [host without Discord](#a-host-without-discord), with no `discord`, `http`, or `agents` in the test configuration; give `config: { agents }` and a plugin whose surface declares `agentRooms` to boot an [agent team without Discord](#an-agent-team-without-discord) |

It returns:

| Field | What it is |
|---|---|
| `context` | The `PluginContext` of a probe plugin set up after every other: read `services`, `sessions()`, or `toolTiers` from it |
| `conversations` | The host's conversations, as a surface would drive them |
| `commands` | `added`, every slash-command contribution the plugins handed Discord in order, and `composed()`, the tree Discord would register |
| `sessionTools(scope?)` | The tools each extension of a session registers, in plan order (an extension that registers commands, flags, or event handlers besides tools is accepted, and only its tools are listed); the owner's session unless an `AgentTurnScope` is given |
| `sessionContext(scope?)` | A `SessionContext` as the runtime builds it, with the real compaction wrapper |
| `runTool(name, args, { speaker?, channel?, origin? })` | Runs a contributed tool in the owner's session as the speaker on the channel (the owner's channel by default), as `testPlugin`'s `runTool` does, and gives the text the model would read: a tool that throws throws, a refusal (`ToolRefusal`) comes back as its text, and a tool no plugin added throws a `PluginError` |
| `hold(name, args, { speaker?, channel? })` | What the tool's hold shows for the call, asked as a turn of that speaker on that channel asks it, or `undefined` when the call runs without an approval |
| `seedTaskTurn(principalId, conversationId, text, result)` | Records a request and its result on the test host through the task ledger, without running a turn. The owner needs a live session on this host. |
| `stop()` | Stops the host; call it when the test ends |

`useEagerCatalog()` sets a catalog that marks every text and uses a foreign time zone.
`eagerText(value)` lists the marked strings under a value, so a test can check that the host applied its own environment before building text from the catalog.
`useTestLocale()` restores the neutral defaults.

`holdChain(rules)` is in `pi-roundtable/kit`: the chain the host links from every plugin's hold rules, to test a rule set without a harness.

### `Roundtable.check()`: prove the registration without a database

`new Roundtable(options, plugins).check()` sets up every plugin as `run()` would and refuses what `run()` refuses: a plugin that adds nothing, two services of one name, a service no plugin provides, a field the host removed, a route that clashes or names a listener that is not configured.
It migrates nothing, starts no service, opens no listener, reaches no Discord and runs no preflight, so it needs neither PostgreSQL nor the network.
It runs each plugin's `setup`, so a plugin keeps whatever its setup keeps: the built-in agent server binds its sessions once, so the plugin objects of a definition that was checked cannot be run, or checked again.
Check a definition you do not run: call `defineRoundtable` again for the check, as `roundtable doctor` and `roundtable start` do (they also evaluate `roundtable.config.ts` again, so the plugins it makes with a factory are new objects), and run the one you did not check.
The configuration file's top-level code therefore runs twice under `doctor` and `start`: keep side effects out of it (opening a port, writing a file, calling a helper that refuses a second call). If the file was not evaluated again, because the runtime did not run it or because its default export is built in a module it imports, the check fails and says so; build the definition in `roundtable.config.ts` itself.
What stays shared between the two definitions is a plugin object that a module the configuration imports exports, and state kept at module level: a plugin's `setup` must keep nothing one-shot outside its call, such as a value it binds once and then refuses to bind again, because `doctor` and `start` set the same plugin up twice.
As `run()` does, it sets three things of the process: the locale and the time zone from the host's `environment`, and `PI_CODING_AGENT_DIR` when `environment.agentDir` is set.
A check of another host while one runs therefore changes them for the running host, and in one `bun test` process they carry into later test files; give the hosts you check the same `environment`.
It is no running host: a check never makes `run()` refuse a second host.
It resolves a `RegistrationReport`: `plugins` (those that run, in set-up order), `services` (those they contribute, in start order) and `routes` (as `<listener> <path>`).

A plugin's `setup` sees a database that refuses every query, so setup may take `database()` and hand it to a store but may not query it: query from a service's `start` or from a handler.
A plugin that queries during setup fails the check with `plugin <name>: setup failed: the database was queried during setup…`.
Work that must be done before any service starts, such as reading the stored rows a command or a turn needs at once, belongs in the plugin's `preflight`, which the host runs after every plugin is set up and `check()` never runs.
The built-in plugins that read or write rows when they attach (the identity sync, the skills and the agent stores) skip that load here and start empty.
The identity sync still settles what the configuration and the declared identities settle without a stored principal: a plugin identity that names no principal when `access.owners` lists no one to bind it to, and an owner who names their `principal` and lists an identity a plugin binds to another principal.
What needs a stored principal or link, such as a plugin bound to a principal that does not exist, is left to the start.
Keep resources out of `setup`; open them from a service's `start`, which `check()` never runs.

Test the production composition with it, since the other tests build their settings by hand:

```ts
import { expect, test } from "bun:test";
import { defineRoundtable, Roundtable } from "pi-roundtable";
import { silentLogger } from "pi-roundtable/testing";

test("the production configuration registers every plugin", async () => {
	const defined = await defineRoundtable(productionConfig(), { logger: silentLogger() });
	const report = await new Roundtable(defined.options, defined.plugins).check();
	expect(report.plugins).toContain("my-plugin");
});
```

`roundtable doctor` and `roundtable start` run it in the offline `plugins` check, on a definition assembled again for the purpose (the configuration file is evaluated again too), so a configuration the host would refuse fails before `start` migrates or contacts Discord.

### `describeSurfaceContract`: what every chat surface keeps

A plugin that contributes a `ChatSurface` can test it against the contract every surface keeps.
`describeSurfaceContract(name, make)` registers one test per check, each on a fresh `SurfaceContractSubject` from `make`: the `surface`, a `channel` of it, and one person on its network, who can `write(text)`, whose `observations()` list what they have seen (`SurfaceObservation`: a reply's text and file names, typing and stop controls going on and off, progress, and prompts opening and closing), and who may `answer(prompt, approved)` an approval; `speaker` is who they are to `surface.prompts`, given as `promptScope(speaker, visibility)`, an owner by default, and every approval the contract asks for needs exactly their tier. `stranger`, when given, is someone else on the network, another principal and not an owner, who knows the id of the person's open approval and may `join()` and `answer(prompt, approved)` it; `owner`, when given, is an owner on the network, another principal than the person, who does the same in the person's private conversation. Both are `SurfaceContractAnswerer`s. `approver`, when given, is a third person on the network with a `principalId`, not an owner and at the person's tier, whom the contract names in `approvers`; `speakerOnly` marks a surface that honours `ApprovalOptions.speakerOnly` in a shared conversation, which the contract then checks with the `owner`; `privateOnly` marks a surface that serves only conversations private to one person, such as the web chat.
The contract starts the surface, calls the subject's `join()`, and stops the surface after the subject's `close()`.
It checks that the surface names a prefix and owns its channel, delivers what the person writes, and shows every chunk of a reply; and, for the parts the surface offers, that it delivers files when `supportsFiles` is set, ends typing and stop controls idempotently, shows progress, and resolves an approval as the person approves or declines it, or `cancelled` when the turn stops or its plugin withdraws it (`ApprovalOptions.supersede`; one answered first stays answered), with a `stranger`, that the stranger's answer leaves the person's approval open, and with an `owner`, that an owner's answer leaves it open in a private conversation; with an `approver` and a `stranger`, that an approval naming the approver is answered by the approver and not by the person or the stranger, unless the surface is `privateOnly`, and, with an `approver`, that a private conversation ignores the names; with a `speakerOnly` subject and an `owner`, that an owner's answer leaves an approval that is the speaker's alone open in a shared conversation, unless the surface is `privateOnly`; and, for a speaker below the owner tier, that a private conversation's approval above their tier resolves `unavailable` (or `expired`, as older surfaces answer) at once and is not shown.
A check for a part the surface does not offer passes.
The contract has no check for `ApprovalDetails.copy`: a surface that shows it keeps it informational, so using it never resolves, approves or declines the prompt, whoever uses it.
A subject that gives `answerQuestionnaire` (and a `stranger` that gives its own) must declare `asks` and also keeps the questionnaire checks.
A surface with `polls` whose subject gives `polls` (the hands of the people in the channel: `remove(pollId)` deletes a poll's message, and `vote(pollId, index, voter)`, when given, votes) also keeps the poll checks: a poll is posted and ended twice without failing, read after the end with every answer in order and, with `vote`, its votes and voters, read `"gone"` once deleted, and taken at the surface's own `limits`. `describePollsContract(name, make)` registers those checks alone, for a surface's `polls` tested apart from the surface, on a `PollsContractSubject` (`polls`, `channel`, `remove`, `vote?`, `close?`).
`checkSurfaceContract(make)` runs the same checks and returns the ones that failed, as `SurfaceContractFailure`s.

## What happens when the bot starts and stops

`roundtable start` checks Bun, `.env`, the configuration, the plugins, the model login, and the public URL without using the network.
A failed check stops startup with the same message as `roundtable doctor`.
The host's `run()` handles startup:

1. Each plugin's `replaces` is applied: the plugin that provided a replaced service is dropped, and the replacement stands where it stood.
   Providers are then resolved: each slot from the plugin that fills it, or the core's default.
   The runtime plugin builds the runtime later, in its own setup: from the `runtime` slot when a plugin fills it, else the Pi runtime.
2. The database is opened and every plugin's migrations run, in plugin order.
3. Every plugin's `setup` runs, in plugin order.
   The order is the built-ins (`identity`, `memory`, `schedule-store`, `schedule-runs`, `prechecks`, `discord`, `modules`, `worker-sessions`, `completions`, `discord-admin`, `skills`, `conversations`, `runtime`, `agent-server`, `seeds`; an addon that is switched off is not there, and without Discord neither are `discord` or `discord-admin`, nor, without `agents`, `skills`, `agent-server` or `seeds`), then yours in the order of `plugins` in `roundtable.config.ts`, then the built-in `schedules`, so a due schedule fires only once everything it can reach is running.
4. The contributions are linked: tool tiers, hold rules, the session plan, the channel router, and the events.
   From here `sessions()`, `conversations`, `surfaces`, `turns`, and `dashboard()` work.
5. Every plugin's `preflight` runs, in plugin order.
   The Discord plugin's preflight is where it composes the slash commands every plugin added in `setup`; a clash stops the start here.
   Once every one has finished, the runtime's own `preflight` (the `RUNTIME` service's) runs, so its check of the model and the required tools sees the tools that other plugins filled in during theirs.
6. Every service starts: the plugins' in plugin order, and each plugin's own in the order it listed them, after the plugin's chat surfaces (the `surface:<prefix>` services).
7. The HTTP listeners open.
8. Every service's `startInBackground` runs, at once and without holding up the boot, and every plugin hears `serviceStarted` as each ends; the agent server's `team` service starts the agents' channels and the dashboard there.

Steps 1 to 5 must succeed before anything reaches Discord or the listeners.

`run()` applies the host's environment to the process: the locale and time zone, the assistant's name, and `PI_CODING_AGENT_DIR` from `options.environment`.
`defineRoundtable` puts these values in the options for `run()` to apply.
Build command and tool descriptions from the message catalog in `setup` or later, when that environment is in effect.
The Discord plugin builds the root command's description in its preflight.
The message catalog and time zone are process-wide, so only one host can run in a process at a time.
A second `run()` is refused while a host is running; stop that host or use a separate process.
If a startup step fails, the host stops its listeners, stops services in reverse order, closes the pool, and rethrows.
The process exits non-zero.
The same host may call `run()` again after that.

On `SIGTERM` or `SIGINT` the bot takes no new work at once, finishes what runs, and stops serving last:

1. It stops starting work: the channel queue closes (`context.queue.closed` turns true), and from then on no new turn starts, whoever asks. A message that arrives is not run; its channel gets one short "restarting, try again shortly" reply, except a bot's or an integration's message, which is only logged. A background turn (a schedule's, a delegated task's report, an error report) is skipped, and so is a turn a plugin asks of `context.turns.run`, which rejects with `HostStoppingError`; a task for the queue that has not started, whether queued before or after, is refused with the same error. The scheduler claims nothing, so a due schedule stays due and fires after the next start if it is less than twelve hours late. A turn that is already running finishes. A plugin that starts turns from a timer or a route of its own should check `context.queue.closed` first.
2. It waits until the channel queue is empty, no turn or task a message's admission started without waiting for it (through `context.turns`, a queue of its own, or a bare `settleTurn`) still runs, and no service reports `busy()` work, for at most three minutes by default (`drainSeconds` in the config, up to 14,400, that is four hours; `drain.limitMs` in `RoundtableOptions`). If work is left, it stops each running turn as the owner's stop does (through the runtime for a claim without `stop`) and calls `abort()` of each service that still has work, gives them ten seconds (`abortGraceSeconds` in the config, `drain.abortGraceMs`) to end, and goes on; whatever is left is logged and given up on, and a turn still running in the queue after the grace is told to stop once more. Work that ends during the wait delivers its report through `context.queue.finishing`, which the queue admits until the wait is over; the queue is sealed after it. The messages of each turn cut short that did not answer by then, and messages still waiting behind a turn, whatever claim admitted them, are then refused within 15 seconds (`refuseWaitingSeconds` in the config, `drain.refuseWaitingMs`) before the services stop. The service manager's stop or kill timeout must be longer than `drainSeconds` + `abortGraceSeconds` + `refuseWaitingSeconds` plus a few seconds for the teardown; a shorter one cuts the refusal and teardown off, and a message of a cut turn or waiting behind one is then neither answered nor told. Under a 30-second kill, for example, `drainSeconds: 12`, `abortGraceSeconds: 5` and `refuseWaitingSeconds: 8` leave five seconds.
3. Every plugin hears `shutdown(left)`, while every service is still running.
4. The HTTP listener closes, so no request reaches a service that has stopped.
5. Services stop in the reverse of the order they started.
6. The database pool closes.

`shutdown()` returns exit code `0`, or `1` if a listener, service, or pool failed to stop.
Every call shares the same shutdown.
Give the service manager a stop timeout longer than the drain limit plus about a minute for the steps after it, such as systemd's `TimeoutStopSec=5min` with the default three-minute drain; a shorter one has the manager kill the process in the middle of the drain.
The built-in runtime limits a turn to 10 minutes of work by default (`turnLimits.timeoutSeconds`), not counting time spent waiting on the owner's cards. Each message steered into the running turn gives it the full budget again from that moment, up to a cap of 30 minutes of work for the whole turn by default (`turnLimits.maxSeconds`); once the cap is reached the turn takes no more steering, so a message waits for the next turn.
When a limit fires on a turn that can show a card (an owner's turn or a report turn on a surface with cards, the same turns that can ask with `ask_user` or an approval card), the turn is not aborted: it keeps working and a card asks the owner whether to go on. The card names the limit, how long the turn has worked, what it is doing now (the tool running and for how long, or waiting on the model, or compacting the conversation) and the tools it called so far, by name and count, never their inputs. **Continue** gives the turn another full budget from the answer; at the cap it moves the cap too, to a full budget from the answer, so the owner can keep going in steps. **Cancel** aborts the turn. With no answer within `turnLimits.cardSeconds` of wall time (5 minutes by default) the turn is aborted; in a yolo conversation the card waits `autonomy.yolo.timeoutCardSeconds` instead and the turn goes on (see [cards in a yolo conversation](#cards-in-a-yolo-conversation)). The time the card is open counts as work, unlike an `ask_user` or approval card, because the turn keeps working; while it is open the turn takes no steering. If the turn finishes first, the card closes saying so and the reply is posted as usual; a press after that gets the usual "no longer valid" reply. The card's buttons come from `ApprovalOptions.wording` on `Prompts.confirm`, with `supersede` closing it, and `ApprovalOptions.purpose` is `"turn-timeout"` on it (`"action"` or absent on a held call's approval), so a surface can tell the two apart and notify on the first; Discord ignores `purpose`. A surface that shows approvals shows it; one that ignores `wording` shows its own approve and decline labels.
A turn that cannot show a card (a schedule's turn, a member's turn, an agent's message, an agent's opening task, a turn without a surface) is aborted at once, as before, unless the conversation is [long-running](#long-running-conversations) or, for a schedule, the schedule has its own `time_limit_minutes`. The failure it posts in the conversation names the limit and, for such a turn, says that no one was in the conversation to ask for more time and how to allow it (`TurnTimeout.unasked`), so the owner sees where it stopped. Either way an aborted turn fails with a `TurnTimeoutError` (an `AgentRunError`) whose `timeout` (`TurnTimeout`) holds the limit, the work time, the running tools, whether it was compacting, the tools so far, and how it ended (`end`: `"timeout"`, `"cancelled"` by the owner, or `"unanswered"`); its message says the same in English, and the failure the conversation posts says it in the host's language instead of the generic failure notice.
The limits are the config's `turnLimits`, which the runtime plugin passes on to `turnTimeoutMs`, `turnMaxMs` and `turnTimeoutCardMs` of `PiAgentRuntimeOptions` (a host that builds the runtime itself sets those directly):

| Key | Default | What it is |
|---|---|---|
| `turnLimits.timeoutSeconds` | `600` | A turn's budget, 60 to 86400; each steered message renews it |
| `turnLimits.maxSeconds` | three times `timeoutSeconds` | The most one turn works in all, at least `timeoutSeconds` |
| `turnLimits.cardSeconds` | `300` | How long the card at a limit waits for an answer, 30 to 3600, in wall time |

A limit that waiting on an owner's card pushed back can fire up to a second late. The log says `steer renewed the turn's time budget` with `deadlineMs`, the work time left; `turn reached its time limit; asking the owner` when the card is posted; `owner continued the turn past its time limit` on Continue; and the warning `turn timed out; aborting` names the limit that fired (`limit: "turn"` or `"turnMax"`) with `workedMs`, `running`, `compacting`, `tools` and `end`. Task workers (`task.timeoutMs`), coding workers (`workTimeout`) and sandbox guests (their own `turnTimeoutMs`) keep their own limits, which steering does not renew and which post no card.
A turn whose model ignores its abort (a subprocess that does not exit) is given up on too: a turn that outlives its timeout, or is stopped, gets `turnAbortGraceMs` (15 seconds by default) to end, and then its session is disposed of and the turn is reported failed, so it cannot hold the queue.
`listen()`, called by the command line and a host's own entry point, exits the process with that code.

### Long-running conversations

An owner can switch a conversation to long-running mode, so a turn that reaches its limit goes on by itself instead of asking, or aborting when it cannot show a card. The server extends the limit exactly as **Continue** would, and logs `long-running mode continued the turn`. The cap is per turn: it counts the turn's work since it started, not the time spent on cards, and the extensions stop exactly at it (a `turnLimits.timeoutSeconds` of 3 hours with a 4-hour cap asks or aborts at 4 hours of work, not at 6). It is `autonomy.longRunning.maxSeconds` in the config (`600` to `604800`, default `14400`, four hours). At the cap the turn behaves as an ordinary one: a card whose `ApprovalOptions.purpose` is `"turn-timeout"`, so a surface can push it, or an abort. `ask_user` and approval cards are never answered automatically (yolo mode lets an unanswered `ask_user` card go on without its answer; see [cards in a yolo conversation](#cards-in-a-yolo-conversation)). `agent_create` takes `long_running: true` to switch the new agent's conversations to this mode before its opening task starts; only an owner's turn may (a lower tier, or the host's own turn, is refused before anything is made), and a host with no `modes` service refuses it.
In a turn nobody is present in (a schedule's, an agent's message, an opening task) `ask_user` has no card to show: it refuses at once, telling the model to write the question as its final answer, which is posted to the agent's room, and the answer arrives as a new turn.

The mode is the conversation's, set with `MODES.set(channel, { longRunning: true }, speaker)` and read with `MODES.peek(channel)`; see [the `MODES` service](#conversation-modes-modes). A surface decides who may toggle it.

## Errors and their fixes

A mistake in a plugin or in the configuration stops the start, before Discord connects, with a message of the form `plugin <name>: <what>. <fix>.`
`roundtable doctor` prints the same messages.
These are the messages as the code writes them, with `<...>` where your names go.

### A plugin's shape

| Message | Fix |
|---|---|
| `plugin "<name>": the name must be lowercase words joined by dashes, such as my-notes. Rename the plugin.` | Rename it in `definePlugin` |
| `plugin <name>: setup is missing. Give the function that returns what the plugin adds.` | Add `setup` |
| `plugin <name> adds nothing. Give it a part (tools, services, channels, and so on), a migration, or a provider, or remove it.` | Return a part from `setup`, or remove the plugin from `roundtable.config.ts` |
| `plugin <name>: setup must return an object of the parts it adds; return {} to add none.` | Return an object, not `undefined` |
| `plugin <name>: setup returned an unknown part "<key>". Did you mean "<closest>"? The parts are services, events, http, holdRules, piPackages, chatCommands, sessionTools, channels, surfaces, places, personas, backgroundTargets, directChannels, dashboard, tools, toolTiers, seeds, prompt, agentSelection, fixedEntrySelection, requiredTools.` | Fix the key; `migrations`, `providers`, and `preflight` belong on the plugin, not in what `setup` returns |

### Tools

| Message | Fix |
|---|---|
| `tool "<name>": the name must be lowercase words joined by underscores, such as note_add. Rename the tool.` | Rename it |
| `tool <name>: the agents already have a tool of this name. Rename the tool.` | Do not use `bash`, `read`, `edit`, or `write` |
| `tool <name>: minTier must be one of member, admin, owner; got <value>. Set the lowest tier that may use it.` | Give `minTier`; leaving it out is also a type error in TypeScript |
| `tool <name>: the description is empty. Tell the model when to call the tool.` | Write the description; the model reads it to decide when to call the tool |
| `tool <name>: run is missing. Give the function the tool runs.` | Add `run` |
| `turn.keepPrivate works only in the run of a tool defined with private: true. Set it on the tool, or leave the call out.` | Set `private: true` on the tool |
| `turn.keepPrivate already named another principal: one call holds one person's data.` | Read one person's data in each call |

### Clashes

| Message | Fix |
|---|---|
| `plugin <b>: tool <name> is already defined by plugin <a>. Rename one of the two tools.` | Rename one tool |
| `plugin <b>: service <name> is already registered by plugin <a>. Rename one of the two.` | Rename one service |
| `plugin <b>: hold rule <name> is already registered by plugin <a>. Rename one of the two.` | Rename one rule |
| `plugin <b>: provider slot <slot> is already filled by plugin <a>. Keep one plugin that fills it.` | Fill each slot from one plugin only |
| `plugin <name>: "<field>" was removed in 0.2.0; <replacement>.` (`useCommands`, `agentServer`, `stopTurn`) | Use what the message names: `commands.add`, a service with startInBackground and a serviceStarted handler, or stop on the channel claim |
| `plugin <name>: the "interactions" part was removed in 0.2.0; …` | Call `context.services.get(DISCORD).commands.add({ module, rootOptions })` from `setup`, with `DISCORD` from `pi-roundtable/discord` |
| `plugin <name>: surface <prefix> has useCommands, which was removed in 0.2.0; …` | Drop `useCommands` from the surface; nothing calls it |
| `RoundtableOptions.commands was removed in 0.2.0; …` | Drop the option; the root command is `discord.rootCommand` in the configuration |
| `plugin <name>: the "agentServer" event was removed in 0.2.0; hear serviceStarted instead, which names the plugin and service whose background start ended.` | Handle `serviceStarted`, and check `event.plugin` and `event.service` |
| `plugin <b>: surface <prefix> is already registered by plugin <a>. Rename one of the two.` | Serve one prefix from one plugin only |
| `plugin <name>: a surface is named by the prefix of its channel keys, a non-empty word without a colon or space, such as discord; got "<value>".` | Give the surface a prefix like `fake` |
| `plugin <name>: unknown provider slot "<slot>". Did you mean "<closest>"? The slots are judge, images, runtime.` | Fill one of the listed slots |
| `plugin <b>: persona kind "<kind>" is already registered by plugin <a>. Keep one persona per kind.` | Give each conversation kind one persona |
| `plugin <name>: the persona kind "agent" is reserved for the agent server's agents. Give the persona the kind of your own conversations.` | Name your own kind |
| `plugin <b>: background target "<name>" is already registered by plugin <a>. Keep one target per name.` | Give each background target one plugin, or rename one of them |
| `no plugin contributes the background target "<name>"` (a schedule's last status, or a skipped turn) | Contribute the target from the plugin whose claim serves it, or cancel the schedule |
| `no persona is registered for the conversation kind "<kind>". A plugin adds one with personas: [...], or its claim must start conversations of a kind that has one.` (a failed turn) | Contribute a persona of that kind, or run the turn with a kind that has one |
| `no runtime provider is configured: the runtime plugin builds the Pi runtime when no plugin fills the runtime slot; read the running one from services.get(RUNTIME)` | Only a plugin that calls `providers.runtime` without `providers.filled.has("runtime")` sees it; read `services.get(RUNTIME)` instead |
| `session tool <name> takes a core extension name. Rename it.` | Pick a name other than the core's |
| `plugin <name>: setup failed: the database was queried during setup…` (from `Roundtable.check()`, `roundtable doctor` or `start`) | A plugin's `setup` ran a query. Take `database()` in setup and query from a service's `start` or from a handler |
| `two plugins are named <name>.` (from `roundtable doctor`) | Rename yours; the built-in plugins are `identity`, `memory`, `schedule-store`, `schedule-runs`, `prechecks`, `discord`, `modules`, `worker-sessions`, `completions`, `discord-admin`, `skills`, `conversations`, `runtime`, `agent-server`, `seeds`, and `schedules` |
| `migration <plugin>/<name> is declared twice` | A plugin declares two migrations with one name: rename one (the same name in two plugins is fine) |
| `/<root> <name> is added twice`, `/<name> is registered twice` | Give each slash command and subcommand its own name |
| `route <name> is registered twice`, `routes <a> and <b> overlap on listener <id>` | Give each route its own name and a path no other route can take |

### Things used before they are ready

`sessions()`, `conversations`, `surfaces`, `turns`, `dashboard()`, and `chatCommands()` are linked after every plugin is set up.
Calling one from `setup` fails, and the message says when it becomes ready:

```text
plugin <name>: setup failed: session parts are linked once every plugin is set up. Call sessions() from a service's start or from a handler, not during setup. Fix the error, or remove the plugin.
```

The same message exists for `conversations` (`Use them from a service's start or from a handler, not during setup.`), for `surfaces` (`chat surfaces are linked once every plugin is set up.`), for `turns` (`conversation turns are linked once every plugin is set up.`), for `dashboard()`, and for `chatCommands()` (`chat commands are linked once every plugin is set up.`).
Move the call into a service's `start` or an event handler.

`context.services.get(KEY)` before the plugin that provides it has run throws `service <id> is not provided yet; plugin <name> provides it. Register plugin <name> before plugin <yours>.`
When no registered plugin declares the key it says `service <id> is not provided. Register a plugin that provides it, before the plugin that reads it.`
Your plugins run after the built-ins, so built-in keys show this error only in `testPlugin`, which has no built-ins: `service <id> is not provided. testPlugin has no built-in plugins: give it in the services option, ...`.
Pass what you need in the harness's `services` option, or test that part elsewhere.
`find(KEY)` is `undefined` for a service nobody declares, in the host and in the harness.

A key in `requires` is checked before any migration or setup, and a wrong order stops the start with `plugin <yours>: requires service <id>, which plugin <name> provides after it. Register plugin <name> before plugin <yours>, or read the service with services.lazy(KEY) from a callback that runs after startup.`
Calling the function `services.lazy(KEY)` returned during setup throws `service <id> is read through lazy() once every plugin is set up. Call it from a service's start or from a handler, not during setup.`
A `lazy` key that no registered plugin provides stops the start once every plugin is set up: `plugin <yours>: services.lazy reads service <id>, which no registered plugin provides.`

### A setup or a migration that throws

```text
plugin <name>: setup failed: <what the error said>. Fix the error, or remove the plugin.
plugin <name>: migration <migration> failed: <what the database said>. Fix the migration or restore the database, then start again.
```

A failed migration stops the start before any plugin is set up.
Migrations are idempotent, so start again once the cause is fixed.

### Configuration

| Message | Fix |
|---|---|
| `config <key>: unknown key. Did you mean "<closest>"? The keys here are ...` | Fix the spelling |
| `config <key>: required, expected <kind>. Add it to roundtable.config.ts.` | Add the setting, or fill in the variable in `.env` that it reads |
| `config model: expected <provider>/<id>, got "<value>". Write it like anthropic/claude-sonnet-5-5.` | Write the model as `<provider>/<id>` |
| `config locale: expected a locale, en or zh-TW, got "<value>". Fix the value in roundtable.config.ts.` | Use `en` or `zh-TW` |
| `config <key>: cannot read <path>: <reason>. Create the file or fix the path.` | Create the prompt file, or fix the path in `prompts` |
| `config adapters[<n>]: unknown adapter "<name>". The adapters are discord; …` | Use `discord()` from `pi-roundtable/discord`; a chat network that comes as a plugin, such as `webChat()`, belongs in `plugins` |
| `config adapters[<n>]: Discord is configured twice, …` | Keep the top-level `discord` or the Discord adapter, not both |
| `required tools are not registered: compact_session. compact_session comes from the Pi package pi-self-compact: …` | `bun add pi-self-compact`, and load it from a plugin with `piPackages: ["pi-self-compact"]`, as a project `roundtable init` creates does in `plugins/self-compact.ts` |

### Missing settings

| Message | Fix |
|---|---|
| `commands can be added only while plugins set up: the Discord plugin composed them in its preflight, …` | Call `commands.add` from `setup`, not from a service or a handler |
| `commands.add takes { module, rootOptions? }, …` | Give it a module with `commands()` and `handle(interaction)` |
| `migrations need a configured database` | Only reachable if you build the host yourself; `defineRoundtable` always sets it |
| `no database is configured` | In `testPlugin`, pass `{ database }` to a plugin that calls `context.database()` |
| `route <name> needs listener <id>, which is not configured` | Use the listener `public` |

## Changing the bot's language

The text the bot shows in Discord comes from a message catalog chosen by `locale` in `roundtable.config.ts`: `en` (the default) or `zh-TW`.
Both catalogs have the same keys.
Your own plugins' text is yours to write in any language.

## Consumer TypeScript configuration

The package ships `.ts`, so your compiler checks its source with your project's options.
`skipLibCheck` skips dependency declarations; package source is still checked.
The following configuration was tested against an installed tarball with TypeScript 5.9.3, and the package itself is checked with TypeScript 7.0.2:

```json
{
	"compilerOptions": {
		"target": "ESNext",
		"module": "Preserve",
		"moduleResolution": "bundler",
		"lib": ["ESNext"],
		"types": ["bun"],
		"strict": true,
		"noUncheckedIndexedAccess": true,
		"noImplicitOverride": true,
		"verbatimModuleSyntax": true,
		"allowImportingTsExtensions": true,
		"skipLibCheck": true,
		"noEmit": true,
		"exactOptionalPropertyTypes": false,
		"noPropertyAccessFromIndexSignature": false
	}
}
```

Install TypeScript and `@types/bun` as development dependencies, as the generated project does.
Keep `exactOptionalPropertyTypes` and `noPropertyAccessFromIndexSignature` disabled: a main-only consumer produces 3 and 132 package-source errors respectively when either is enabled, even with `skipLibCheck: true`.
The package doesn't override these flags; they are existing compatibility limits.
`noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, and `noUncheckedSideEffectImports` were also tested enabled and pass.
Keep `skipLibCheck` enabled for this configuration; setting it to `false` produces 97 dependency-declaration errors in the example consumer.
Discord-facing signatures in `pi-roundtable/discord` and the composed slash commands in `pi-roundtable/testing` use the package's pinned `discord.js` types.
Use compatible types for panel rows and interaction handlers.
`discord.js` is a regular dependency, so it installs with `pi-roundtable` when your project imports either entry.

## Developing the core and a host together

A host pins an exact `pi-roundtable` version, so a change to the core reaches it only after a release.
To try a core change in a host first, link the checkout:

```sh
# in the pi-roundtable checkout
bun link
# in the host
bun link pi-roundtable
```

The host imports the checkout's source, so core edits take effect at once and the host's `bun run typecheck` and `bun test` check them.
The linked checkout resolves dependencies from its own `node_modules`, outside the host's `overrides`.
A host that depends on its own build of `pi-web-access` has two copies while linked.
When the change is ready, release the core, set the host's `pi-roundtable` to the new exact version, and run `bun install` to replace the link with the published package.
Run the host's checks again against that package.

## Name-to-entry index

Type-only exports require `import type` when `verbatimModuleSyntax` is enabled.
Each name is exported from exactly one entry; importing it from another causes a TypeScript and runtime error.
Import from the entries listed below; source area files are internal.

| Name | Entry | Kind |
|---|---|---|
| `AccessConfig` | `pi-roundtable` | type |
| `AccessOwner` | `pi-roundtable` | type |
| `AccessOwnerConfig` | `pi-roundtable` | type |
| `AccessRules` | `pi-roundtable` | type |
| `AccessTier` | `pi-roundtable` | type |
| `AccessTierConfig` | `pi-roundtable` | type |
| `ActionEvent` | `pi-roundtable` | type |
| `ActorFacts` | `pi-roundtable` | type |
| `AGENTS` | `pi-roundtable` | value |
| `AGENT_INBOX` | `pi-roundtable` | value |
| `AGENT_SERVER_PLUGIN` | `pi-roundtable` | value |
| `AGENT_SERVER_PRIORITY` | `pi-roundtable` | value |
| `AGENT_TEAM_SERVICE` | `pi-roundtable` | value |
| `AdapterConfig` | `pi-roundtable` | type |
| `Admission` | `pi-roundtable` | type |
| `Agent` | `pi-roundtable` | type |
| `AgentChange` | `pi-roundtable` | type |
| `AgentDirectory` | `pi-roundtable` | type |
| `AgentGroup` | `pi-roundtable` | type |
| `AgentInbox` | `pi-roundtable` | type |
| `AgentRoutes` | `pi-roundtable` | type |
| `AgentRunError` | `pi-roundtable` | value |
| `AgentRuntime` | `pi-roundtable` | type |
| `AgentSeed` | `pi-roundtable` | type |
| `AgentServer` | `pi-roundtable` | type |
| `AgentSessions` | `pi-roundtable` | type |
| `AgentStatus` | `pi-roundtable` | type |
| `AgentTeam` | `pi-roundtable` | type |
| `AgentTools` | `pi-roundtable` | type |
| `AgentTurnScope` | `pi-roundtable` | type |
| `Approval` | `pi-roundtable` | type |
| `ApprovalDetails` | `pi-roundtable` | type |
| `ApprovalFile` | `pi-roundtable` | type |
| `ApprovalOptions` | `pi-roundtable` | type |
| `ApprovalWording` | `pi-roundtable` | type |
| `ApprovedBy` | `pi-roundtable` | type |
| `AskOption` | `pi-roundtable` | type |
| `AskSupport` | `pi-roundtable` | type |
| `AttachmentContent` | `pi-roundtable` | type |
| `AttachmentFailure` | `pi-roundtable` | type |
| `AttachmentFile` | `pi-roundtable` | type |
| `AttachmentPort` | `pi-roundtable` | type |
| `AttachmentRef` | `pi-roundtable` | type |
| `AttachmentRefusal` | `pi-roundtable` | value |
| `AttachmentRefusalCode` | `pi-roundtable` | type |
| `AttachmentRetention` | `pi-roundtable` | type |
| `AttachmentUpload` | `pi-roundtable` | type |
| `AttachmentsConfig` | `pi-roundtable` | type |
| `AutoApproval` | `pi-roundtable` | type |
| `AvatarMode` | `pi-roundtable` | type |
| `AgentWorkspace` | `pi-roundtable` | type |
| `AvatarStudio` | `pi-roundtable` | type |
| `PROMPTS` | `pi-roundtable` | value |
| `characterOf` | `pi-roundtable` | value |
| `helperSurface` | `pi-roundtable` | value |
| `isHelper` | `pi-roundtable` | value |
| `BACKGROUND_TURNS` | `pi-roundtable` | value |
| `CONVERSATIONS` | `pi-roundtable` | value |
| `BackgroundConfig` | `pi-roundtable` | type |
| `BackgroundRunsAs` | `pi-roundtable` | type |
| `BackgroundTarget` | `pi-roundtable` | type |
| `BackgroundTurn` | `pi-roundtable` | type |
| `BackgroundTurns` | `pi-roundtable` | type |
| `ChannelClaim` | `pi-roundtable` | type |
| `ChannelKey` | `pi-roundtable` | type |
| `ChatCommand` | `pi-roundtable` | type |
| `BlockTextFlavor` | `pi-roundtable` | type |
| `ChatSurface` | `pi-roundtable` | type |
| `ClassedHold` | `pi-roundtable` | type |
| `ClientCallError` | `pi-roundtable` | type |
| `ClientCallOptions` | `pi-roundtable` | type |
| `ClientCallResult` | `pi-roundtable` | type |
| `ClientPart` | `pi-roundtable` | type |
| `ClientPort` | `pi-roundtable` | type |
| `ConfigError` | `pi-roundtable` | value |
| `ContextUse` | `pi-roundtable` | type |
| `Contribution` | `pi-roundtable` | type |
| `ConversationKind` | `pi-roundtable` | type |
| `ConversationMode` | `pi-roundtable` | type |
| `ConversationModes` | `pi-roundtable` | type |
| `ConversationPort` | `pi-roundtable` | type |
| `ConversationRecord` | `pi-roundtable` | type |
| `ConversationRegistration` | `pi-roundtable` | type |
| `ConversationRegistry` | `pi-roundtable` | type |
| `ConversationVisibility` | `pi-roundtable` | type |
| `ConversationsConfig` | `pi-roundtable` | type |
| `ConversationTurnInput` | `pi-roundtable` | type |
| `ConversationTurns` | `pi-roundtable` | type |
| `DELEGATION` | `pi-roundtable` | value |
| `DEFAULT_MAX_REQUEST_BODY_BYTES` | `pi-roundtable` | value |
| `DefineOverrides` | `pi-roundtable` | type |
| `DirectChannelProvider` | `pi-roundtable` | type |
| `DirectChannels` | `pi-roundtable` | type |
| `DirectReach` | `pi-roundtable` | type |
| `DefinedRoundtable` | `pi-roundtable` | type |
| `DelegationError` | `pi-roundtable` | value |
| `DelegationJob` | `pi-roundtable` | type |
| `DelegationOutcome` | `pi-roundtable` | type |
| `DelegationRequest` | `pi-roundtable` | type |
| `Delegator` | `pi-roundtable` | type |
| `DiscordConfig` | `pi-roundtable` | type |
| `DrainOptions` | `pi-roundtable` | type |
| `EventHandlers` | `pi-roundtable` | type |
| `EventSink` | `pi-roundtable` | type |
| `ExpireUsedOptions` | `pi-roundtable` | type |
| `ExpiredAttachments` | `pi-roundtable` | type |
| `GroupStatus` | `pi-roundtable` | type |
| `HeldActionStore` | `pi-roundtable` | type |
| `HeldCall` | `pi-roundtable` | type |
| `HelperJob` | `pi-roundtable` | type |
| `HelperKind` | `pi-roundtable` | type |
| `HelperPreset` | `pi-roundtable` | type |
| `HelperRun` | `pi-roundtable` | type |
| `OwnedPreset` | `pi-roundtable` | type |
| `PresetOverview` | `pi-roundtable` | type |
| `PresetRecruits` | `pi-roundtable` | type |
| `PresetSharing` | `pi-roundtable` | type |
| `UsablePreset` | `pi-roundtable` | type |
| `HelperTeam` | `pi-roundtable` | type |
| `HelpersConfig` | `pi-roundtable` | type |
| `HelpersEnded` | `pi-roundtable` | type |
| `HoldCheck` | `pi-roundtable` | type |
| `HoldContext` | `pi-roundtable` | type |
| `HoldDescription` | `pi-roundtable` | type |
| `HoldRefusal` | `pi-roundtable` | type |
| `HoldRule` | `pi-roundtable` | type |
| `HostEnv` | `pi-roundtable` | type |
| `HostEnvironment` | `pi-roundtable` | type |
| `ShellEnv` | `pi-roundtable` | type |
| `ShellEnvConfig` | `pi-roundtable` | type |
| `HostStoppingError` | `pi-roundtable` | value |
| `HttpRoute` | `pi-roundtable` | type |
| `IDENTITY` | `pi-roundtable` | value |
| `IDENTITY_LINKS` | `pi-roundtable` | value |
| `IdentityError` | `pi-roundtable` | value |
| `IdentityLink` | `pi-roundtable` | type |
| `IdentityLinks` | `pi-roundtable` | type |
| `IdentityRef` | `pi-roundtable` | type |
| `IdentityService` | `pi-roundtable` | type |
| `ImageDrawer` | `pi-roundtable` | type |
| `InboundMessage` | `pi-roundtable` | type |
| `InboxMessage` | `pi-roundtable` | type |
| `InboxReceipt` | `pi-roundtable` | type |
| `IntercomCard` | `pi-roundtable` | type |
| `InterimMessage` | `pi-roundtable` | type |
| `InterimPosts` | `pi-roundtable` | type |
| `InterimTextMode` | `pi-roundtable` | type |
| `Judge` | `pi-roundtable` | type |
| `JudgeError` | `pi-roundtable` | value |
| `JudgeModel` | `pi-roundtable` | type |
| `LateAnswer` | `pi-roundtable` | type |
| `LinkedSessions` | `pi-roundtable` | type |
| `LinkSource` | `pi-roundtable` | type |
| `ListenerAddress` | `pi-roundtable` | type |
| `ListenerConfig` | `pi-roundtable` | type |
| `LoadedSkill` | `pi-roundtable` | type |
| `Locale` | `pi-roundtable` | type |
| `LedgerTask` | `pi-roundtable` | type |
| `LimitsConfig` | `pi-roundtable` | type |
| `LogEntry` | `pi-roundtable` | type |
| `LogFn` | `pi-roundtable` | type |
| `Logger` | `pi-roundtable` | type |
| `LOCAL_TEAM_ID` | `pi-roundtable` | value |
| `MEMORY` | `pi-roundtable` | value |
| `MAX_ATTACHMENT_BYTES` | `pi-roundtable` | value |
| `MAX_HELPER_PRESETS` | `pi-roundtable` | value |
| `MODES` | `pi-roundtable` | value |
| `MEMORY_KINDS` | `pi-roundtable` | value |
| `ManagedAccess` | `pi-roundtable` | type |
| `ManagedAdmission` | `pi-roundtable` | type |
| `ManagedApprovals` | `pi-roundtable` | type |
| `ManagedBinding` | `pi-roundtable` | type |
| `ManagedCall` | `pi-roundtable` | type |
| `ManagedCard` | `pi-roundtable` | type |
| `ManagedCheck` | `pi-roundtable` | type |
| `ManagedGrace` | `pi-roundtable` | type |
| `ManagedOccasion` | `pi-roundtable` | type |
| `ManagedOrigin` | `pi-roundtable` | type |
| `ManagedRef` | `pi-roundtable` | type |
| `ManagedSource` | `pi-roundtable` | type |
| `ManagedTool` | `pi-roundtable` | type |
| `MemberJoinedEvent` | `pi-roundtable` | type |
| `Memory` | `pi-roundtable` | type |
| `MemoryError` | `pi-roundtable` | value |
| `MemoryKind` | `pi-roundtable` | type |
| `MemoryStore` | `pi-roundtable` | type |
| `Migration` | `pi-roundtable` | type |
| `MigrationError` | `pi-roundtable` | value |
| `MigrationReport` | `pi-roundtable` | type |
| `ModeChange` | `pi-roundtable` | type |
| `ModelImage` | `pi-roundtable` | type |
| `NO_ATTACHMENTS` | `pi-roundtable` | value |
| `NewAgent` | `pi-roundtable` | type |
| `NewSchedule` | `pi-roundtable` | type |
| `NotLinkedError` | `pi-roundtable` | value |
| `OWNER_TARGET` | `pi-roundtable` | value |
| `PERSONAL_TARGET` | `pi-roundtable` | value |
| `POLL_TARGET` | `pi-roundtable` | value |
| `OutboundReply` | `pi-roundtable` | type |
| `PostAuthor` | `pi-roundtable` | type |
| `OwnerAnswer` | `pi-roundtable` | type |
| `OwnerPrompts` | `pi-roundtable` | type |
| `OwnerQuestion` | `pi-roundtable` | type |
| `PeerBotEntry` | `pi-roundtable` | type |
| `PeerBotsConfig` | `pi-roundtable` | type |
| `PendingConfirmation` | `pi-roundtable` | type |
| `PerPrincipalLimits` | `pi-roundtable` | type |
| `PersonDisplay` | `pi-roundtable` | type |
| `PersonProfiles` | `pi-roundtable` | type |
| `Persona` | `pi-roundtable` | type |
| `PlaceAuthor` | `pi-roundtable` | type |
| `PlaceCheck` | `pi-roundtable` | type |
| `PlaceKind` | `pi-roundtable` | type |
| `PlacePort` | `pi-roundtable` | type |
| `PlacePost` | `pi-roundtable` | type |
| `PlaceProvider` | `pi-roundtable` | type |
| `PlaceRef` | `pi-roundtable` | type |
| `PlaceSpec` | `pi-roundtable` | type |
| `PlaceTarget` | `pi-roundtable` | type |
| `PluginContext` | `pi-roundtable` | type |
| `PluginIdentity` | `pi-roundtable` | type |
| `PluginError` | `pi-roundtable` | value |
| `Principal` | `pi-roundtable` | type |
| `ProfileRules` | `pi-roundtable` | type |
| `ProfileSource` | `pi-roundtable` | type |
| `ProfilesConfig` | `pi-roundtable` | type |
| `PromptDocumentSpec` | `pi-roundtable` | type |
| `PromptDocuments` | `pi-roundtable` | type |
| `PromptDocumentView` | `pi-roundtable` | type |
| `PromptHandle` | `pi-roundtable` | type |
| `PromptMemory` | `pi-roundtable` | type |
| `PromptScope` | `pi-roundtable` | type |
| `PromptSection` | `pi-roundtable` | type |
| `PromptTurn` | `pi-roundtable` | type |
| `PromptVersion` | `pi-roundtable` | type |
| `PromptWait` | `pi-roundtable` | type |
| `Prompts` | `pi-roundtable` | type |
| `Pronouns` | `pi-roundtable` | type |
| `ProviderError` | `pi-roundtable` | value |
| `Providers` | `pi-roundtable` | type |
| `Provisioning` | `pi-roundtable` | type |
| `ProvisioningRule` | `pi-roundtable` | type |
| `QueuePort` | `pi-roundtable` | type |
| `QueuedBy` | `pi-roundtable` | type |
| `QueuedChange` | `pi-roundtable` | type |
| `QueuedMessage` | `pi-roundtable` | type |
| `QUEUED_MARK` | `pi-roundtable` | value |
| `STEERED_MARK` | `pi-roundtable` | value |
| `QUESTIONNAIRE_LIMITS` | `pi-roundtable` | value |
| `Questionnaire` | `pi-roundtable` | type |
| `QuestionnaireAnswer` | `pi-roundtable` | type |
| `Recurrence` | `pi-roundtable` | type |
| `ReferenceImage` | `pi-roundtable` | type |
| `ResolvedProviders` | `pi-roundtable` | type |
| `ResolvedSkill` | `pi-roundtable` | type |
| `RoleGrant` | `pi-roundtable` | type |
| `RoleSource` | `pi-roundtable` | type |
| `ROOM_LAYOUT` | `pi-roundtable` | value |
| `RoomGroupsView` | `pi-roundtable` | type |
| `RoomLayoutService` | `pi-roundtable` | type |
| `RoundEnd` | `pi-roundtable` | type |
| `RoundProgress` | `pi-roundtable` | type |
| `Roundtable` | `pi-roundtable` | value |
| `ReplyFile` | `pi-roundtable` | type |
| `ReplyFileError` | `pi-roundtable` | value |
| `REPLY_FILE_LIMITS` | `pi-roundtable` | value |
| `RoundtableConfig` | `pi-roundtable` | type |
| `RoundtableOptions` | `pi-roundtable` | type |
| `RegistrationReport` | `pi-roundtable` | type |
| `RoundtablePlugin` | `pi-roundtable` | type |
| `RouteKind` | `pi-roundtable` | type |
| `RouteSocket` | `pi-roundtable` | type |
| `RoutingConfig` | `pi-roundtable` | type |
| `RoutingTable` | `pi-roundtable` | type |
| `RunnerConfig` | `pi-roundtable` | type |
| `RunnerDriverConfig` | `pi-roundtable` | type |
| `RunnerSettings` | `pi-roundtable` | type |
| `RuntimeDeps` | `pi-roundtable` | type |
| `RuntimeFactory` | `pi-roundtable` | type |
| `SCHEDULE_RUNS` | `pi-roundtable` | value |
| `SCHEDULES` | `pi-roundtable` | value |
| `PRECHECKS` | `pi-roundtable` | value |
| `PROFILES` | `pi-roundtable` | value |
| `RUNTIME` | `pi-roundtable` | value |
| `PRECHECK_TIMEOUT_MS` | `pi-roundtable` | value |
| `Precheck` | `pi-roundtable` | type |
| `PrecheckContext` | `pi-roundtable` | type |
| `PrecheckFinding` | `pi-roundtable` | type |
| `PrecheckRegistry` | `pi-roundtable` | type |
| `PrecheckResult` | `pi-roundtable` | type |
| `PrecheckScope` | `pi-roundtable` | type |
| `PrecheckScriptContext` | `pi-roundtable` | type |
| `PrecheckScriptRunner` | `pi-roundtable` | type |
| `PrecheckTool` | `pi-roundtable` | type |
| `PRECHECK_SCRIPT_CHARS` | `pi-roundtable` | value |
| `PromptConflictError` | `pi-roundtable` | value |
| `SkillConflictError` | `pi-roundtable` | value |
| `SkillDocument` | `pi-roundtable` | type |
| `SkillGroup` | `pi-roundtable` | type |
| `SKILLS` | `pi-roundtable` | value |
| `SINGLE_QUESTION` | `pi-roundtable` | value |
| `Schedule` | `pi-roundtable` | type |
| `ScheduleChange` | `pi-roundtable` | type |
| `ScheduleError` | `pi-roundtable` | value |
| `ScheduleRunAnswer` | `pi-roundtable` | type |
| `ScheduleRunRefusal` | `pi-roundtable` | type |
| `ScheduleRunRequest` | `pi-roundtable` | type |
| `ScheduleRuns` | `pi-roundtable` | type |
| `ScheduleStore` | `pi-roundtable` | type |
| `ScheduledOutcome` | `pi-roundtable` | type |
| `SelfLinkRules` | `pi-roundtable` | type |
| `Service` | `pi-roundtable` | type |
| `ServiceKey` | `pi-roundtable` | type |
| `ServiceStartOutcome` | `pi-roundtable` | type |
| `ServiceStartedEvent` | `pi-roundtable` | type |
| `Services` | `pi-roundtable` | type |
| `SessionContext` | `pi-roundtable` | type |
| `SessionConversation` | `pi-roundtable` | type |
| `SessionPlan` | `pi-roundtable` | type |
| `SessionTool` | `pi-roundtable` | type |
| `SessionToolSnapshot` | `pi-roundtable` | type |
| `SkillCatalogEntry` | `pi-roundtable` | type |
| `SkillRegistry` | `pi-roundtable` | type |
| `SkillVersion` | `pi-roundtable` | type |
| `WorkerSessions` | `pi-roundtable` | type |
| `WorkerSessionRequest` | `pi-roundtable` | type |
| `WORKER_SESSIONS` | `pi-roundtable` | value |
| `COMPLETIONS` | `pi-roundtable` | value |
| `CompletionImage` | `pi-roundtable` | type |
| `CompletionRequest` | `pi-roundtable` | type |
| `CompletionWithImages` | `pi-roundtable` | type |
| `Completions` | `pi-roundtable` | type |
| `SkillSet` | `pi-roundtable` | type |
| `SkillSource` | `pi-roundtable` | type |
| `SkillsConfig` | `pi-roundtable` | type |
| `Speaker` | `pi-roundtable` | type |
| `SpeakerMemory` | `pi-roundtable` | type |
| `StandingRecurrence` | `pi-roundtable` | type |
| `StopHandle` | `pi-roundtable` | type |
| `StopOptions` | `pi-roundtable` | type |
| `StoredAttachment` | `pi-roundtable` | type |
| `SurfacePort` | `pi-roundtable` | type |
| `SurfacePolls` | `pi-roundtable` | type |
| `SurfacePoll` | `pi-roundtable` | type |
| `PollLimits` | `pi-roundtable` | type |
| `PollResults` | `pi-roundtable` | type |
| `PollVoter` | `pi-roundtable` | type |
| `SurfaceRouting` | `pi-roundtable` | type |
| `SurfaceThreads` | `pi-roundtable` | type |
| `SurfaceApprovalInput` | `pi-roundtable` | type |
| `SurfaceMessageEvents` | `pi-roundtable` | type |
| `ObserveFilter` | `pi-roundtable` | type |
| `MessageObserver` | `pi-roundtable` | type |
| `SYSTEM_PRINCIPAL` | `pi-roundtable` | value |
| `TASK_LEDGER` | `pi-roundtable` | value |
| `taskLedger` | `pi-roundtable` | value |
| `isLedgerTool` | `pi-roundtable` | value |
| `isPrivateTool` | `pi-roundtable` | value |
| `taskConversationOf` | `pi-roundtable` | value |
| `OpenTaskConversation` | `pi-roundtable` | type |
| `TaskApprovalLocation` | `pi-roundtable` | type |
| `TaskApprovalPolicy` | `pi-roundtable` | type |
| `TaskChange` | `pi-roundtable` | type |
| `TaskConversation` | `pi-roundtable` | type |
| `TaskLedger` | `pi-roundtable` | type |
| `TaskLedgerError` | `pi-roundtable` | value |
| `TaskLedgerView` | `pi-roundtable` | type |
| `TaskRunLease` | `pi-roundtable` | type |
| `TaskSession` | `pi-roundtable` | type |
| `TaskSessionResolver` | `pi-roundtable` | type |
| `TaskStatusCard` | `pi-roundtable` | type |
| `TaskSummary` | `pi-roundtable` | type |
| `TaskTurnLease` | `pi-roundtable` | type |
| `THE_SPEAKER` | `pi-roundtable` | value |
| `THREADS` | `pi-roundtable` | value |
| `TIERS` | `pi-roundtable` | value |
| `TeamAgentStatus` | `pi-roundtable` | type |
| `TeamPlace` | `pi-roundtable` | type |
| `TeamStatus` | `pi-roundtable` | type |
| `ThinkingLevel` | `pi-roundtable` | type |
| `ThinkingSetting` | `pi-roundtable` | type |
| `Tier` | `pi-roundtable` | type |
| `TierConfig` | `pi-roundtable` | type |
| `ToolAttachment` | `pi-roundtable` | type |
| `ToolAttachmentInfo` | `pi-roundtable` | type |
| `ToolArgument` | `pi-roundtable` | type |
| `ToolContribution` | `pi-roundtable` | type |
| `ToolOutput` | `pi-roundtable` | type |
| `ToolRefusal` | `pi-roundtable` | value |
| `ToolSelection` | `pi-roundtable` | type |
| `ToolSpec` | `pi-roundtable` | type |
| `ToolTierTable` | `pi-roundtable` | type |
| `ToolTiers` | `pi-roundtable` | type |
| `ToolTurn` | `pi-roundtable` | type |
| `PrivateToolSpec` | `pi-roundtable` | type |
| `PrivateToolTurn` | `pi-roundtable` | type |
| `TranscriptEntry` | `pi-roundtable` | type |
| `TransientTask` | `pi-roundtable` | type |
| `TurnApproval` | `pi-roundtable` | type |
| `TurnAttachmentOptions` | `pi-roundtable` | type |
| `TurnAttachments` | `pi-roundtable` | type |
| `TurnCause` | `pi-roundtable` | type |
| `TurnConversation` | `pi-roundtable` | type |
| `TurnEndEvent` | `pi-roundtable` | type |
| `TurnEnding` | `pi-roundtable` | type |
| `TurnHandle` | `pi-roundtable` | type |
| `TurnProgress` | `pi-roundtable` | type |
| `TurnProgressEvent` | `pi-roundtable` | type |
| `TurnEvent` | `pi-roundtable` | type |
| `TurnRequest` | `pi-roundtable` | type |
| `TurnResult` | `pi-roundtable` | type |
| `TurnSelection` | `pi-roundtable` | type |
| `TurnLimit` | `pi-roundtable` | type |
| `TurnTimeout` | `pi-roundtable` | type |
| `TurnTimeoutEnd` | `pi-roundtable` | type |
| `TurnTimeoutError` | `pi-roundtable` | value |
| `WebSocketAccept` | `pi-roundtable` | type |
| `WebSocketRoute` | `pi-roundtable` | type |
| `WebSocketSendResult` | `pi-roundtable` | type |
| `Weekday` | `pi-roundtable` | type |
| `attachReplyFile` | `pi-roundtable` | value |
| `agentRoomKey` | `pi-roundtable` | value |
| `groupRoomKey` | `pi-roundtable` | value |
| `roomOf` | `pi-roundtable` | value |
| `promptScope` | `pi-roundtable` | value |
| `validateQuestionnaire` | `pi-roundtable` | value |
| `withReplyFiles` | `pi-roundtable` | value |
| `withdrawalNote` | `pi-roundtable` | value |
| `WorkspaceFile` | `pi-roundtable` | type |
| `WorkspaceFiles` | `pi-roundtable` | type |
| `prepareImageBytes` | `pi-roundtable/kit` | value |
| `ImagePreparationError` | `pi-roundtable/kit` | value |
| `squarePng` | `pi-roundtable/kit` | value |
| `renderCharacterPng` | `pi-roundtable/kit` | value |
| `SQUARE_PNG_MAX_SIDE` | `pi-roundtable/kit` | value |
| `SquarePngOptions` | `pi-roundtable/kit` | type |
| `scrubDiagnostic` | `pi-roundtable/kit` | value |
| `channelKey` | `pi-roundtable` | value |
| `checkAnswer` | `pi-roundtable` | value |
| `checkQuestionnaireAnswer` | `pi-roundtable` | value |
| `definePlugin` | `pi-roundtable` | value |
| `defineRoundtable` | `pi-roundtable` | value |
| `defineTool` | `pi-roundtable` | value |
| `migrateDatabase` | `pi-roundtable` | value |
| `parseChannelKey` | `pi-roundtable` | value |
| `serviceKey` | `pi-roundtable` | value |
| `shapeFor` | `pi-roundtable` | value |
| `FakeDiscord` | `pi-roundtable/testing` | type |
| `FakeDiscordAttachment` | `pi-roundtable/testing` | type |
| `FakeThreadHost` | `pi-roundtable/testing` | type |
| `OWNER_SPEAKER` | `pi-roundtable/testing` | value |
| `RecordedEvent` | `pi-roundtable/testing` | type |
| `ServicePair` | `pi-roundtable/testing` | type |
| `SurfaceContractAnswerer` | `pi-roundtable/testing` | type |
| `TEST_GUILD` | `pi-roundtable/testing` | value |
| `TestHost` | `pi-roundtable/testing` | type |
| `TestHostOptions` | `pi-roundtable/testing` | type |
| `TestLocale` | `pi-roundtable/testing` | type |
| `TestPluginOptions` | `pi-roundtable/testing` | type |
| `TestPluginResult` | `pi-roundtable/testing` | type |
| `TestStore` | `pi-roundtable/testing` | type |
| `UsePostgresOptions` | `pi-roundtable/testing` | type |
| `describeDb` | `pi-roundtable/testing` | value |
| `describeBlocksContract` | `pi-roundtable/testing` | value |
| `describeSurfaceContract` | `pi-roundtable/testing` | value |
| `describePollsContract` | `pi-roundtable/testing` | value |
| `PollsContractSubject` | `pi-roundtable/testing` | type |
| `checkSurfaceContract` | `pi-roundtable/testing` | value |
| `checkPlaceProviderContract` | `pi-roundtable/testing` | value |
| `placeProviderContract` | `pi-roundtable/testing` | value |
| `PlaceContractFailure` | `pi-roundtable/testing` | type |
| `PlaceContractSubject` | `pi-roundtable/testing` | type |
| `PlaceSeen` | `pi-roundtable/testing` | type |
| `SurfaceContractFailure` | `pi-roundtable/testing` | type |
| `SurfaceContractSubject` | `pi-roundtable/testing` | type |
| `SurfaceObservation` | `pi-roundtable/testing` | type |
| `eagerText` | `pi-roundtable/testing` | value |
| `fakeDiscord` | `pi-roundtable/testing` | value |
| `fakeDiscordPoster` | `pi-roundtable/testing` | value |
| `fakeDiscordVoice` | `pi-roundtable/testing` | value |
| `FakeDiscordVoice` | `pi-roundtable/testing` | type |
| `FakeVoiceChannel` | `pi-roundtable/testing` | type |
| `FakeDiscordPoster` | `pi-roundtable/testing` | type |
| `FakePosterChannel` | `pi-roundtable/testing` | type |
| `FakeForum` | `pi-roundtable/testing` | type |
| `FakePosterMessage` | `pi-roundtable/testing` | type |
| `fakePrecheck` | `pi-roundtable/testing` | value |
| `fakePrechecks` | `pi-roundtable/testing` | value |
| `FakePrecheck` | `pi-roundtable/testing` | type |
| `FakePrecheckAnswer` | `pi-roundtable/testing` | type |
| `FakeRoleChange` | `pi-roundtable/testing` | type |
| `fakeScriptRunner` | `pi-roundtable/testing` | value |
| `FakeScriptAnswer` | `pi-roundtable/testing` | type |
| `FakeScriptRunner` | `pi-roundtable/testing` | type |
| `fakeThreads` | `pi-roundtable/testing` | value |
| `fakeSurfacePolls` | `pi-roundtable/testing` | value |
| `FakeSurfacePolls` | `pi-roundtable/testing` | type |
| `FakePoll` | `pi-roundtable/testing` | type |
| `openTestStore` | `pi-roundtable/testing` | value |
| `servicePair` | `pi-roundtable/testing` | value |
| `partial` | `pi-roundtable/testing` | value |
| `requireDatabase` | `pi-roundtable/testing` | value |
| `recordingLogger` | `pi-roundtable/testing` | value |
| `RecordingLogger` | `pi-roundtable/testing` | type |
| `RecordedLog` | `pi-roundtable/testing` | type |
| `silentLogger` | `pi-roundtable/testing` | value |
| `testDatabaseUrl` | `pi-roundtable/testing` | value |
| `testHost` | `pi-roundtable/testing` | value |
| `testPlugin` | `pi-roundtable/testing` | value |
| `useEagerCatalog` | `pi-roundtable/testing` | value |
| `usePostgresForTests` | `pi-roundtable/testing` | value |
| `useTestLocale` | `pi-roundtable/testing` | value |
| `AUTO_THINKING` | `pi-roundtable/kit` | value |
| `AgentCategory` | `pi-roundtable/kit` | type |
| `AgentChannelLookup` | `pi-roundtable/kit` | type |
| `AgentChannels` | `pi-roundtable/kit` | type |
| `AgentError` | `pi-roundtable/kit` | value |
| `AgentModels` | `pi-roundtable/kit` | type |
| `AgentOps` | `pi-roundtable/kit` | type |
| `AgentPost` | `pi-roundtable/kit` | type |
| `AgentTurnRunner` | `pi-roundtable/kit` | type |
| `AssembledTurn` | `pi-roundtable/kit` | type |
| `CollectAttachments` | `pi-roundtable/kit` | type |
| `ContextFileOptions` | `pi-roundtable/kit` | type |
| `TurnAssembly` | `pi-roundtable/kit` | type |
| `TurnAssemblyOptions` | `pi-roundtable/kit` | type |
| `TurnContextPolicy` | `pi-roundtable/kit` | type |
| `TurnContextReader` | `pi-roundtable/kit` | type |
| `AssistantLike` | `pi-roundtable/kit` | type |
| `Backlog` | `pi-roundtable/kit` | type |
| `BlockSupport` | `pi-roundtable/kit` | type |
| `CODEX_IMAGES_PROVIDER` | `pi-roundtable/kit` | value |
| `CODEX_IMAGE_MODEL` | `pi-roundtable/kit` | value |
| `CardLimits` | `pi-roundtable/kit` | type |
| `ChannelSupport` | `pi-roundtable/kit` | type |
| `CategoryLayout` | `pi-roundtable/kit` | type |
| `ChannelMessage` | `pi-roundtable/kit` | type |
| `ChannelQueue` | `pi-roundtable/kit` | type |
| `ChoiceAnswer` | `pi-roundtable/kit` | type |
| `ChoiceQuestion` | `pi-roundtable/kit` | type |
| `CodexFetch` | `pi-roundtable/kit` | type |
| `CodexImage` | `pi-roundtable/kit` | type |
| `CodexImageRequest` | `pi-roundtable/kit` | type |
| `CodexImagesOptions` | `pi-roundtable/kit` | type |
| `DELEGATE_TOOL` | `pi-roundtable/kit` | value |
| `DELEGATE_TOOL_SPEC` | `pi-roundtable/kit` | value |
| `DashboardBoard` | `pi-roundtable/kit` | type |
| `DelegationWorker` | `pi-roundtable/kit` | type |
| `DispatchThread` | `pi-roundtable/kit` | type |
| `DispatchThreads` | `pi-roundtable/kit` | type |
| `DispatchThreadsOptions` | `pi-roundtable/kit` | type |
| `EffortBrief` | `pi-roundtable/kit` | type |
| `EffortJudgeOptions` | `pi-roundtable/kit` | type |
| `EffortLevel` | `pi-roundtable/kit` | type |
| `EffortPicker` | `pi-roundtable/kit` | type |
| `EffortPolicy` | `pi-roundtable/kit` | type |
| `EffortRequest` | `pi-roundtable/kit` | type |
| `EffortRule` | `pi-roundtable/kit` | type |
| `GroupMessage` | `pi-roundtable/kit` | type |
| `ImageNotGeneratedError` | `pi-roundtable/kit` | value |
| `JUDGE_WORK` | `pi-roundtable/kit` | value |
| `JevJudgeOptions` | `pi-roundtable/kit` | type |
| `McpEndpoint` | `pi-roundtable/kit` | type |
| `McpToolHints` | `pi-roundtable/kit` | type |
| `YOLO_NEVER_CLASS` | `pi-roundtable/kit` | value |
| `ModelRef` | `pi-roundtable/kit` | type |
| `OwnerIdentity` | `pi-roundtable/kit` | type |
| `Notifier` | `pi-roundtable/kit` | type |
| `OwnerNotifier` | `pi-roundtable/kit` | type |
| `PreviousTurn` | `pi-roundtable/kit` | type |
| `PromptSlot` | `pi-roundtable/kit` | type |
| `PushPolicy` | `pi-roundtable/kit` | type |
| `SCHEDULE_TOOLS` | `pi-roundtable/kit` | value |
| `SHELL_TOOLS` | `pi-roundtable/kit` | value |
| `SHELL_ENV_NAMES` | `pi-roundtable/kit` | value |
| `DEFAULT_SHELL_PASS` | `pi-roundtable/kit` | value |
| `DEFAULT_SECRET_PATHS` | `pi-roundtable/kit` | value |
| `SECRET_NAME` | `pi-roundtable/kit` | value |
| `ShellPolicy` | `pi-roundtable/kit` | type |
| `SKILL_LIST_TOOL` | `pi-roundtable/kit` | value |
| `createCodexImages` | `pi-roundtable/kit` | value |
| `drawCodexImage` | `pi-roundtable/kit` | value |
| `jevJudge` | `pi-roundtable/kit` | value |
| `packageDir` | `pi-roundtable/kit` | value |
| `serveUnix` | `pi-roundtable/kit` | value |
| `ScheduleToolContext` | `pi-roundtable/kit` | type |
| `ScheduleToolName` | `pi-roundtable/kit` | type |
| `ScheduleToolSpec` | `pi-roundtable/kit` | type |
| `ScheduleToolWording` | `pi-roundtable/kit` | type |
| `ScoreQuestion` | `pi-roundtable/kit` | type |
| `SpeakerFacts` | `pi-roundtable/kit` | type |
| `SpeakerPolicy` | `pi-roundtable/kit` | type |
| `THINKING_LEVELS` | `pi-roundtable/kit` | value |
| `YOLO_CARDED_SHELL_CLASSES` | `pi-roundtable/kit` | value |
| `TextToolDef` | `pi-roundtable/kit` | type |
| `ThinkingPicker` | `pi-roundtable/kit` | type |
| `ThreadHost` | `pi-roundtable/kit` | type |
| `ToolInput` | `pi-roundtable/kit` | type |
| `VirtualServer` | `pi-roundtable/kit` | type |
| `YesNoQuestion` | `pi-roundtable/kit` | type |
| `activeToolsExtension` | `pi-roundtable/kit` | value |
| `answersAuthor` | `pi-roundtable/kit` | value |
| `approvalCard` | `pi-roundtable/kit` | value |
| `approvalDetails` | `pi-roundtable/kit` | value |
| `archiveSessions` | `pi-roundtable/kit` | value |
| `attachmentsOf` | `pi-roundtable/kit` | value |
| `callScheduleTool` | `pi-roundtable/kit` | value |
| `canonicalJson` | `pi-roundtable/kit` | value |
| `channelQueue` | `pi-roundtable/kit` | value |
| `channelSegment` | `pi-roundtable/kit` | value |
| `checkRepoName` | `pi-roundtable/kit` | value |
| `discordKey` | `pi-roundtable/kit` | value |
| `effortJudge` | `pi-roundtable/kit` | value |
| `formatModelRef` | `pi-roundtable/kit` | value |
| `headline` | `pi-roundtable/kit` | value |
| `holdChain` | `pi-roundtable/kit` | value |
| `confirmationForSpeaker` | `pi-roundtable/kit` | value |
| `mayConfirmSpeakerHolds` | `pi-roundtable/kit` | value |
| `HOLD_DESCRIBE_TIMEOUT_MS` | `pi-roundtable/kit` | value |
| `COMPACT_HEADROOM_TOKENS` | `pi-roundtable/kit` | value |
| `CompactionTiers` | `pi-roundtable/kit` | value |
| `compactionEngine` | `pi-roundtable/kit` | value |
| `HARD_COMPACT_TOKENS` | `pi-roundtable/kit` | value |
| `SOFT_COMPACT_TOKENS` | `pi-roundtable/kit` | value |
| `summaryProjection` | `pi-roundtable/kit` | value |
| `privateCompaction` | `pi-roundtable/kit` | value |
| `memoryProjection` | `pi-roundtable/kit` | value |
| `hidesPrivateExchange` | `pi-roundtable/kit` | value |
| `MemoryView` | `pi-roundtable/kit` | type |
| `MEMORY_TURN_ENTRY` | `pi-roundtable/kit` | value |
| `recordMemoryTurn` | `pi-roundtable/kit` | value |
| `carriesMemory` | `pi-roundtable/kit` | value |
| `bridgeHistoryHidesMemory` | `pi-roundtable/kit` | value |
| `CompactionEngine` | `pi-roundtable/kit` | type |
| `CompactionHistory` | `pi-roundtable/kit` | type |
| `LatestCompaction` | `pi-roundtable/kit` | type |
| `isPublicAddress` | `pi-roundtable/kit` | value |
| `isRuleLoad` | `pi-roundtable/kit` | value |
| `InterimPoster` | `pi-roundtable/kit` | value |
| `InterimPosterOptions` | `pi-roundtable/kit` | type |
| `OpsAlerts` | `pi-roundtable/kit` | value |
| `OpsAlertsOptions` | `pi-roundtable/kit` | type |
| `OpsAlert` | `pi-roundtable/kit` | type |
| `OpsResolution` | `pi-roundtable/kit` | type |
| `OpsSeverity` | `pi-roundtable/kit` | type |
| `OpsSink` | `pi-roundtable/kit` | type |
| `OpsRaiseOptions` | `pi-roundtable/kit` | type |
| `OpsAlertKind` | `pi-roundtable/kit` | type |
| `JEV_COMPACTION_ENGINE` | `pi-roundtable/kit` | value |
| `JEV_GOAL` | `pi-roundtable/kit` | value |
| `JEV_PREVIOUS_SUMMARY_LIMIT_TOKENS` | `pi-roundtable/kit` | value |
| `jevCompact` | `pi-roundtable/kit` | value |
| `jevCompactionExtension` | `pi-roundtable/kit` | value |
| `jevCompactor` | `pi-roundtable/kit` | value |
| `JevCompactInput` | `pi-roundtable/kit` | type |
| `JevCompactOptions` | `pi-roundtable/kit` | type |
| `JevCompactOutcome` | `pi-roundtable/kit` | type |
| `JevCompactor` | `pi-roundtable/kit` | type |
| `JevCompactRequest` | `pi-roundtable/kit` | type |
| `JevExtensionOptions` | `pi-roundtable/kit` | type |
| `JevSkipReason` | `pi-roundtable/kit` | type |
| `isScheduleTool` | `pi-roundtable/kit` | value |
| `lastAssistant` | `pi-roundtable/kit` | value |
| `mcpAdapterExtension` | `pi-roundtable/kit` | value |
| `mcpExtension` | `pi-roundtable/kit` | value |
| `oidcIdentity` | `pi-roundtable/kit` | value |
| `oidcProvider` | `pi-roundtable/kit` | value |
| `outcome` | `pi-roundtable/kit` | value |
| `ownQuestion` | `pi-roundtable/kit` | value |
| `ownerAttachmentDir` | `pi-roundtable/kit` | value |
| `parseModelRef` | `pi-roundtable/kit` | value |
| `pollResultTurns` | `pi-roundtable/kit` | value |
| `PollResultAnswer` | `pi-roundtable/kit` | type |
| `PollResultTurns` | `pi-roundtable/kit` | type |
| `PollResultTurnsOptions` | `pi-roundtable/kit` | type |
| `promptSlot` | `pi-roundtable/kit` | value |
| `quietLinks` | `pi-roundtable/kit` | value |
| `readAttachmentExtension` | `pi-roundtable/kit` | value |
| `requiredString` | `pi-roundtable/kit` | value |
| `runWorkerTask` | `pi-roundtable/kit` | value |
| `scheduleToolSpecs` | `pi-roundtable/kit` | value |
| `searchTerms` | `pi-roundtable/kit` | value |
| `settleTurn` | `pi-roundtable/kit` | value |
| `shellHoldRule` | `pi-roundtable/kit` | value |
| `shellHoldRuleFor` | `pi-roundtable/kit` | value |
| `childEnv` | `pi-roundtable/kit` | value |
| `shellChildEnv` | `pi-roundtable/kit` | value |
| `maskSecrets` | `pi-roundtable/kit` | value |
| `secretMaskExtension` | `pi-roundtable/kit` | value |
| `skillListExtension` | `pi-roundtable/kit` | value |
| `chunksFor` | `pi-roundtable/kit` | value |
| `splitReply` | `pi-roundtable/kit` | value |
| `supportOf` | `pi-roundtable/kit` | value |
| `textFor` | `pi-roundtable/kit` | value |
| `stringList` | `pi-roundtable/kit` | value |
| `textOf` | `pi-roundtable/kit` | value |
| `textToolsExtension` | `pi-roundtable/kit` | value |
| `thinkingLabel` | `pi-roundtable/kit` | value |
| `thinkingLine` | `pi-roundtable/kit` | value |
| `toolError` | `pi-roundtable/kit` | value |
| `toolText` | `pi-roundtable/kit` | value |
| `turnAssembly` | `pi-roundtable/kit` | value |
| `withAttachmentsBlock` | `pi-roundtable/kit` | value |
| `withReference` | `pi-roundtable/kit` | value |
| `within` | `pi-roundtable/kit` | value |
| `workTimeout` | `pi-roundtable/kit` | value |
| `zonedStamp` | `pi-roundtable/kit` | value |
| `AgentPanel` | `pi-roundtable/discord` | type |
| `AgentPanelMessage` | `pi-roundtable/discord` | type |
| `AgentPanelOptions` | `pi-roundtable/discord` | type |
| `ATTACHMENT_READ_MAX_BYTES` | `pi-roundtable/discord` | value |
| `AttachmentBytes` | `pi-roundtable/discord` | type |
| `AttachmentReadError` | `pi-roundtable/discord` | value |
| `AttachmentReadErrorCode` | `pi-roundtable/discord` | type |
| `AttachmentReadRequest` | `pi-roundtable/discord` | type |
| `ATTACHMENT_TEXT_LIMIT` | `pi-roundtable/discord` | value |
| `AttachmentText` | `pi-roundtable/discord` | type |
| `AttachmentTextError` | `pi-roundtable/discord` | value |
| `AttachmentTextErrorCode` | `pi-roundtable/discord` | type |
| `AttachmentTextRequest` | `pi-roundtable/discord` | type |
| `CHANNEL_CONTEXT_DEFAULTS` | `pi-roundtable/discord` | value |
| `CONTEXT_ATTACHMENT_LINES` | `pi-roundtable/discord` | value |
| `CHANNEL_OPERATIONS` | `pi-roundtable/discord` | value |
| `CHANNEL_TOOLS` | `pi-roundtable/discord` | value |
| `ChannelContext` | `pi-roundtable/discord` | type |
| `ChannelContextAttachment` | `pi-roundtable/discord` | type |
| `ChannelContextAttachmentOptions` | `pi-roundtable/discord` | type |
| `ChannelContextMessage` | `pi-roundtable/discord` | type |
| `ChannelContextOptions` | `pi-roundtable/discord` | type |
| `formatChannelContext` | `pi-roundtable/discord` | value |
| `ChannelExecutor` | `pi-roundtable/discord` | type |
| `ChannelInfo` | `pi-roundtable/discord` | type |
| `ChannelOperation` | `pi-roundtable/discord` | type |
| `ChannelTool` | `pi-roundtable/discord` | type |
| `ChannelToolError` | `pi-roundtable/discord` | value |
| `CommandGuard` | `pi-roundtable/discord` | type |
| `CommandGuardOptions` | `pi-roundtable/discord` | type |
| `CommandRegistrar` | `pi-roundtable/discord` | type |
| `CommandRoot` | `pi-roundtable/discord` | type |
| `ComposedCommands` | `pi-roundtable/discord` | type |
| `DISCORD` | `pi-roundtable/discord` | value |
| `DISCORD_ADMIN_TOOLS` | `pi-roundtable/discord` | value |
| `DiscordActor` | `pi-roundtable/discord` | type |
| `DiscordAdapterConfig` | `pi-roundtable/discord` | type |
| `DiscordConnection` | `pi-roundtable/discord` | type |
| `DiscordServices` | `pi-roundtable/discord` | type |
| `DISCORD_LIMITS` | `pi-roundtable/discord` | value |
| `ROLE_LIMITS` | `pi-roundtable/discord` | value |
| `GuildRole` | `pi-roundtable/discord` | type |
| `MemberRoles` | `pi-roundtable/discord` | type |
| `DiscordPosterError` | `pi-roundtable/discord` | value |
| `CardButton` | `pi-roundtable/discord` | type |
| `CardLink` | `pi-roundtable/discord` | type |
| `CardPicture` | `pi-roundtable/discord` | type |
| `CardSelect` | `pi-roundtable/discord` | type |
| `CategoryChannel` | `pi-roundtable/discord` | type |
| `ChannelKind` | `pi-roundtable/discord` | type |
| `ChannelKindInfo` | `pi-roundtable/discord` | type |
| `DiscordCard` | `pi-roundtable/discord` | type |
| `DiscordFailure` | `pi-roundtable/discord` | type |
| `DiscordMessage` | `pi-roundtable/discord` | type |
| `DiscordAgentGuild` | `pi-roundtable/discord` | type |
| `DiscordAgentGuildOptions` | `pi-roundtable/discord` | type |
| `DiscordPlaceProviderOptions` | `pi-roundtable/discord` | type |
| `DiscordPoster` | `pi-roundtable/discord` | type |
| `DiscordReason` | `pi-roundtable/discord` | type |
| `ForumPost` | `pi-roundtable/discord` | type |
| `ForumPostCreated` | `pi-roundtable/discord` | type |
| `ForumTag` | `pi-roundtable/discord` | type |
| `ForumTagInput` | `pi-roundtable/discord` | type |
| `PostedMessage` | `pi-roundtable/discord` | type |
| `PosterFile` | `pi-roundtable/discord` | type |
| `RecentMessage` | `pi-roundtable/discord` | type |
| `ThreadAutoArchive` | `pi-roundtable/discord` | type |
| `ThreadCloser` | `pi-roundtable/discord` | type |
| `ThreadState` | `pi-roundtable/discord` | type |
| `WebhookCardPost` | `pi-roundtable/discord` | type |
| `WebhookPost` | `pi-roundtable/discord` | type |
| `DiscordVoice` | `pi-roundtable/discord` | type |
| `VOICE_PCM` | `pi-roundtable/discord` | value |
| `VoiceDisconnectEvent` | `pi-roundtable/discord` | type |
| `VoiceDisconnectReason` | `pi-roundtable/discord` | type |
| `VoiceJoinFailure` | `pi-roundtable/discord` | type |
| `VoiceJoinOptions` | `pi-roundtable/discord` | type |
| `VoiceJoinResult` | `pi-roundtable/discord` | type |
| `VoiceMember` | `pi-roundtable/discord` | type |
| `VoiceMemberEvent` | `pi-roundtable/discord` | type |
| `VoiceSession` | `pi-roundtable/discord` | type |
| `VoiceSpeakingEvent` | `pi-roundtable/discord` | type |
| `VoiceUtterance` | `pi-roundtable/discord` | type |
| `InteractionContribution` | `pi-roundtable/discord` | type |
| `InteractionModule` | `pi-roundtable/discord` | type |
| `ManagedChannel` | `pi-roundtable/discord` | type |
| `OPERATION_PERMISSIONS` | `pi-roundtable/discord` | value |
| `OwnerCommandHandlers` | `pi-roundtable/discord` | type |
| `OwnerFacingError` | `pi-roundtable/discord` | value |
| `OwnerOperations` | `pi-roundtable/discord` | type |
| `OwnerScheduleOptions` | `pi-roundtable/discord` | type |
| `OwnerSchedules` | `pi-roundtable/discord` | type |
| `PanelContent` | `pi-roundtable/discord` | type |
| `RootOption` | `pi-roundtable/discord` | type |
| `agentPanel` | `pi-roundtable/discord` | value |
| `commandGuard` | `pi-roundtable/discord` | value |
| `composeCommands` | `pi-roundtable/discord` | value |
| `discord` | `pi-roundtable/discord` | value |
| `discordAgentGuild` | `pi-roundtable/discord` | value |
| `discordPlaceProvider` | `pi-roundtable/discord` | value |
| `ephemeralPanel` | `pi-roundtable/discord` | value |
| `fetchManagedChannel` | `pi-roundtable/discord` | value |
| `groupOption` | `pi-roundtable/discord` | value |
| `isChannelOperation` | `pi-roundtable/discord` | value |
| `operationLabel` | `pi-roundtable/discord` | value |
| `ownerCommandModule` | `pi-roundtable/discord` | value |
| `ownerPanel` | `pi-roundtable/discord` | value |
| `ownerPanels` | `pi-roundtable/discord` | value |
| `ownerRefusal` | `pi-roundtable/discord` | value |
| `ownerRootCommand` | `pi-roundtable/discord` | value |
| `parseChannelTool` | `pi-roundtable/discord` | value |
| `plain` | `pi-roundtable/discord` | value |
| `readAttachmentText` | `pi-roundtable/discord` | value |
| `replyWithPanels` | `pi-roundtable/discord` | value |
| `withChannelContext` | `pi-roundtable/discord` | value |
| `withChannelContextImages` | `pi-roundtable/discord` | value |
| `AVATAR_STATES` | `pi-roundtable/characters` | value |
| `CATALOG` | `pi-roundtable/characters` | value |
| `CLASS_IDS` | `pi-roundtable/characters` | value |
| `CharacterError` | `pi-roundtable/characters` | value |
| `EAST_ASIAN_SKINS` | `pi-roundtable/characters` | value |
| `EXPRESSIONS` | `pi-roundtable/characters` | value |
| `PIVOTS` | `pi-roundtable/characters` | value |
| `STATE_EXPRESSION` | `pi-roundtable/characters` | value |
| `accentOf` | `pi-roundtable/characters` | value |
| `characterCss` | `pi-roundtable/characters` | value |
| `checkSkins` | `pi-roundtable/characters` | value |
| `composeSvg` | `pi-roundtable/characters` | value |
| `parseCharacter` | `pi-roundtable/characters` | value |
| `readCharacter` | `pi-roundtable/characters` | value |
| `resolveCharacter` | `pi-roundtable/characters` | value |
| `suggestCharacter` | `pi-roundtable/characters` | value |
| `AccessoryId` | `pi-roundtable/characters` | type |
| `AvatarState` | `pi-roundtable/characters` | type |
| `BeardId` | `pi-roundtable/characters` | type |
| `CharacterColors` | `pi-roundtable/characters` | type |
| `CharacterInput` | `pi-roundtable/characters` | type |
| `CharacterLook` | `pi-roundtable/characters` | type |
| `CharacterSpec` | `pi-roundtable/characters` | type |
| `ClassId` | `pi-roundtable/characters` | type |
| `ComposeOptions` | `pi-roundtable/characters` | type |
| `Expression` | `pi-roundtable/characters` | type |
| `HairId` | `pi-roundtable/characters` | type |
| `HatId` | `pi-roundtable/characters` | type |
| `Hex` | `pi-roundtable/characters` | type |
| `OutfitId` | `pi-roundtable/characters` | type |
| `PaletteName` | `pi-roundtable/characters` | type |
| `PropId` | `pi-roundtable/characters` | type |
