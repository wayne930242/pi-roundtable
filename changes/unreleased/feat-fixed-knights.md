---
type: Added
packages: [core, web]
---
Set `fixedEntry: true` on an agent in `agents` to let an owner create an unassigned task by asking in that agent’s room.
The agent keeps its own profile and cannot read or manage other tasks from the room.
Neither fixed entries nor the coordinator can receive new task or to-do assignments on that host.
The coordinator keeps its management tools, and existing assignments stay in place.
