---
type: Added
packages: [core, sandbox, mcp]
---
`AGENT_INBOX` provides an `AgentInbox` for handing a person's request or an untrusted system report to a permanent agent. Its `deliver` method takes an `InboxMessage` and returns an `InboxReceipt` without waiting for the receiving turn. `SessionContext.byMessage()` and `messageSource()` distinguish a chat message from a schedule, handoff or remote relay without changing late approvals.

Pi sandbox hosts can use `SandboxReports` with `SandboxReportOptions` to send environment reports through the inbox. Each channel can send 20 reports per rolling day, and the tool suppresses duplicates for 10 minutes.
