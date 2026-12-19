# RoomAdmission

TLC reached 9 states and 8 steps. The chart draws 9 states and 8 arrows.

## DeskDrained breaks
The shortest path has 7 steps:
0. Not subscribed
1. Request leave: First leave at login. later frame not started. Not subscribed
2. Request subscription: First leave at login. later frame at login. Not subscribed
3. Later frame passes login: First leave at login. later frame at gate. Not subscribed
4. Admit later frame: First leave at login. later frame checking access. Not subscribed
5. First login returns: First leave at gate. later frame checking access. Not subscribed
6. Finish first gate check: First leave finished. later frame checking access. Not subscribed
7. Grant later read: First leave finished. later frame finished. Not subscribed

## Membership breaks
The shortest path has 7 steps:
0. Not subscribed
1. Request leave: First leave at login. later frame not started. Not subscribed
2. Request subscription: First leave at login. later frame at login. Not subscribed
3. Later frame passes login: First leave at login. later frame at gate. Not subscribed
4. Admit later frame: First leave at login. later frame checking access. Not subscribed
5. First login returns: First leave at gate. later frame checking access. Not subscribed
6. Finish first gate check: First leave finished. later frame checking access. Not subscribed
7. Grant later read: First leave finished. later frame finished. Not subscribed

## HostDrained breaks
The shortest path has 8 steps:
0. Not subscribed
1. Request leave: First leave at login. later frame not started. Not subscribed
2. Request subscription: First leave at login. later frame at login. Not subscribed
3. Later frame passes login: First leave at login. later frame at gate. Not subscribed
4. Admit later frame: First leave at login. later frame checking access. Not subscribed
5. First login returns: First leave at gate. later frame checking access. Not subscribed
6. Finish first gate check: First leave finished. later frame checking access. Not subscribed
7. Grant later read: First leave finished. later frame finished. Not subscribed
8. Publish new message: New post. Not subscribed

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DirectNotice
