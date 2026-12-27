# D-118: How a person starts the room server

- **Status:** Decided, 2026-12-27, by the Room lead (KC-128).

## Context

`koala init` needs a running server and its setup code, but only `startServer` in code could start one. The person who hosts a
room is a member too, and works on the same computer. `koala init` takes only an address on that computer.

The owner decided on 2026-12-27 that a second computer reaches the room over HTTPS, not over plain HTTP in a private network.

## Decision

1. **`npm run server` starts it**, from `packages/server/src/main.ts`. It runs in the terminal until it is stopped. A `koala`
   command can wrap it later.
2. **The port is 5625 unless `--port` says otherwise**, because invites and saved connections hold the address. When it is taken, the server
   doesn't try another.
3. **The room's file is `koalacode/room.sqlite` in the user's data folder**: `$XDG_DATA_HOME`, or `~/.local/share`. `--file` names
   another. It is never made in the current folder by default, so that it can't end up in a repository. Folders that are missing
   are made for this user only.
4. **It listens on this computer only**, unless `--host`, `--tls-cert`, `--tls-key` and `--name` are given, all four. Then it
   listens with HTTPS on that address **and** with plain HTTP on this computer, on the same port. It never does one without the
   other. `--name` is the name in the certificate that members use, and can be repeated.
   The output names both addresses, and says which one is for the host's own tools and which one other members use.
5. **There is no option for plain HTTP to other computers.** An address that stands for all networks, such as `0.0.0.0`, is refused, so
   that the person names the network they mean.
6. **The setup code is shown only in a terminal**, and only while there is no room. Otherwise the output says how to see it. So it doesn't get
   into a log file or into the transcript of an agent by accident. `--show-setup-code` shows it anywhere.
7. **Ctrl+C or a termination signal finishes the requests in progress and closes the file.** A second one stops at once.
8. **It prints no requests**, unless `--log` is given: then the time, endpoint, status and duration of each, without who sent it.
9. **Exit codes:** 0 when stopped, 1 when it can't start, 2 for a wrong option. Each problem says what to do next. A certificate or key that
   can't be read, has expired, doesn't belong to the other or lacks a `--name` is such a problem. The text never has what is in the files.

10. **`--host` is an IP address of one network, and `--name` a full name or an IP address.** OpenSSL would take a name that starts with
    a dot for every name below it.
11. **The same signal again within 100 ms counts as one**, because npm passes on the Ctrl+C that the terminal has already sent.

## Known limits

- The command is stricter than `startServer` in code. That one takes `0.0.0.0` with a certificate, and plain HTTP on another address when
  the caller says that the network is private and encrypted (D-111). No command does this.
- After a second signal the file isn't closed in order. SQLite puts that right at the next start.
- A new certificate counts after a restart.
- **A proxy on the same computer isn't supported.** Its requests look as if they came from this computer (D-111), so the setup code would
  work from elsewhere and all members would share one limit. That needs a setting for trusted proxies first.

## Considered

- Plain HTTP in a private network such as Tailscale: the owner preferred HTTPS. `tailscale cert` makes a certificate for it.
- HTTPS on this computer too: the name in the certificate doesn't fit `127.0.0.1`.
- Listening on the other address alone: the host's own tools would lose the room.
- A free port chosen by the system: each restart would break every saved address.
- A service that starts with the computer: it would run without anybody noticing. Possible later, with consent.
