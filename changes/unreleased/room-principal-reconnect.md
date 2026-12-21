---
type: Security
packages: [web]
---
If a login now belongs to a different person, the web app disconnects and verifies the new identity on reconnect.
The server immediately stops sending messages to the old connection and drops its pending actions.
