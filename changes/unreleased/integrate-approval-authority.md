---
type: Fixed
packages: [core]
---
A pending personal request now reserves the same tool and input across message confirmations and managed cards in that conversation.
Another person, including an owner, cannot repeat the call through the other path, even if the tool no longer asks for approval.
A worker launched from a group conversation checks that conversation’s pending requests, not the agent’s private channel.
A reply confirms only the calls the host submitted for review, not a replacement with the same arguments.

Retrying a recovered approval while its card is open now points to that card instead of asking for another one.

If a personal request blocks a previously approved call before the tool starts, the result now says that the call did not run.
