# RoomAdmission

TLC reached 10 states and 9 steps. The chart draws 10 states and 9 arrows.

## DeskDrained breaks
The shortest path has 8 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed
2. Recheck access: First leave at login. later frame not started. Subscribed. waiting for 1. held for 1
3. Request subscription: First leave at login. later frame at login. Subscribed. waiting for 1. held for 1
4. Later frame passes login: First leave at login. later frame at gate. Subscribed. waiting for 1. held for 1
5. Admit later frame: First leave at login. later frame checking access. Subscribed. waiting for 1. held for 1
6. First login returns: First leave at gate. later frame checking access. Subscribed. waiting for 1. held for 1
7. Finish first gate check: First leave finished. later frame checking access. Not subscribed. waiting for 1. no hold
8. Grant later read: First leave finished. later frame finished. Not subscribed. can read

## Membership breaks
The shortest path has 8 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed
2. Recheck access: First leave at login. later frame not started. Subscribed. waiting for 1. held for 1
3. Request subscription: First leave at login. later frame at login. Subscribed. waiting for 1. held for 1
4. Later frame passes login: First leave at login. later frame at gate. Subscribed. waiting for 1. held for 1
5. Admit later frame: First leave at login. later frame checking access. Subscribed. waiting for 1. held for 1
6. First login returns: First leave at gate. later frame checking access. Subscribed. waiting for 1. held for 1
7. Finish first gate check: First leave finished. later frame checking access. Not subscribed. waiting for 1. no hold
8. Grant later read: First leave finished. later frame finished. Not subscribed. can read

## HostDrained breaks
The shortest path has 9 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed
2. Recheck access: First leave at login. later frame not started. Subscribed. waiting for 1. held for 1
3. Request subscription: First leave at login. later frame at login. Subscribed. waiting for 1. held for 1
4. Later frame passes login: First leave at login. later frame at gate. Subscribed. waiting for 1. held for 1
5. Admit later frame: First leave at login. later frame checking access. Subscribed. waiting for 1. held for 1
6. First login returns: First leave at gate. later frame checking access. Subscribed. waiting for 1. held for 1
7. Finish first gate check: First leave finished. later frame checking access. Not subscribed. waiting for 1. no hold
8. Grant later read: First leave finished. later frame finished. Not subscribed. can read
9. Publish new message: New post. Not subscribed. can read

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DirectNotice
