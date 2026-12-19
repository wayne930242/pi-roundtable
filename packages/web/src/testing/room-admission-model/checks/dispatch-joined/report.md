# RoomAdmission

TLC reached 9 states and 8 steps. The chart draws 9 states and 8 arrows.

## Membership breaks
The shortest path has 7 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed
2. Request subscription: First leave at login. later frame at login. Subscribed
3. Later frame passes login: First leave at login. later frame at gate. Subscribed
4. Admit later frame: First leave at login. later frame checking access. Subscribed
5. Grant later read: First leave at login. later frame finished. Subscribed. received open
6. First login returns: First leave at gate. later frame finished. Subscribed. received open
7. Finish first gate check: First leave finished. later frame finished. Not subscribed. received open

## HostDrained breaks
The shortest path has 8 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed
2. Request subscription: First leave at login. later frame at login. Subscribed
3. Later frame passes login: First leave at login. later frame at gate. Subscribed
4. Admit later frame: First leave at login. later frame checking access. Subscribed
5. Grant later read: First leave at login. later frame finished. Subscribed. received open
6. First login returns: First leave at gate. later frame finished. Subscribed. received open
7. Finish first gate check: First leave finished. later frame finished. Not subscribed. received open
8. Publish new message: New post. Not subscribed. received open

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained, DirectNotice
