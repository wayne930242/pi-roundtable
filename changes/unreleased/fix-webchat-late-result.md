---
type: Fixed
packages: [webchat]
---
Web chat now ignores late answers to the last 64 calls settled on a connection instead of sending `unknown_call` when a reply crosses a timeout or cancellation.
