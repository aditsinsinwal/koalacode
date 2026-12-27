# D-118: How a person starts the room server

- **Status:** Decided, 2026-12-27, by the Room lead (KC-128).

## Context

`koala init` needs a running server and its setup code, but only `startServer` in code could start one. The person who hosts a
room is a member too, and works on the same computer. `koala init` takes only an address on that computer.

## Decision

1. **`npm run server` starts it**, from `packages/server/src/main.ts`. It runs in the terminal until it is stopped. A `koala`
   command can wrap it later.
2. **The port is 5625 unless `--port` says otherwise**, because invites and saved connections hold the address. When it is taken, the server
   doesn't try another.
3. **The room's file is `koalacode/room.sqlite` in the user's data folder**: `$XDG_DATA_HOME`, or `~/.local/share`. `--file` names
   another. It is never made in the current folder by default, so that it can't end up in a repository. Folders that are missing
   are made for this user only.
4. **It listens on this computer only.** `--host` with an address of a private network needs `--private-network` too, by which the
   person says that the network encrypts. Then it listens on that address **and** on this computer, on the same port. It never does one
   without the other.
5. **An address that stands for all networks, such as `0.0.0.0`, is refused**, because it would include networks that don't encrypt.
   `--allowed-host` adds a name of this computer in the private network, and can be repeated.
6. **The setup code is shown only in a terminal**, and only while there is no room. Otherwise the output says how to see it. So it doesn't get
   into a log file or into the transcript of an agent by accident. `--show-setup-code` shows it anywhere.
7. **Ctrl+C or a termination signal finishes the requests in progress and closes the file.** A second one stops at once.
8. **It prints no requests**, unless `--log` is given: then the time, endpoint, status and duration of each, without who sent it.
9. **Exit codes:** 0 when stopped, 1 when it can't start, 2 for a wrong option. Each problem says what to do next.

## Considered

- Listening on the private address alone: the host's own tools would lose the room.
- A free port chosen by the system: each restart would break every saved address.
- A service that starts with the computer: it would run without anybody noticing. Possible later, with consent.
