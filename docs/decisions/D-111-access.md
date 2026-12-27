# D-111: How people get in

- **Status:** Decided, 2026-12-26, by the Room lead (KC-111).

## Context

The contract says that a room is made with a setup code, that members join with an invite, and that each
request carries a token. Brief §5 and §9 ask for hashed, revocable tokens that can expire, a limit on requests
per token, and loopback by default. This record fills in the rest.

## Decision

1. **Tokens, invite codes and setup codes are 32 random bytes** in base64url, after `kc_`, `inv_` or `setup_`.
   The store keeps only a SHA-256 hash of a token or invite code. A slow hash is for passwords that people choose.
   Nobody can guess 32 random bytes.
2. **The setup code is never stored.** While there is no room, each start makes a new one. It works only from the
   same machine, and only until the room exists.
3. **A token lasts until it is revoked.** The store has an end time for each token and the server checks it, but
   the contract has no way to choose one yet. That is an addition for later.
4. **An invite works once, for 72 hours.** Making another one leaves earlier ones valid. Revoking cancels
   them all.
5. **`member.joined` is recorded for every invite that is used**, so a second computer shows in the log.
6. **The checks run in a fixed order:** address and method, `Host` and `Origin`, version, size and form of the body, token, request
   limit, who is acting, role, and then the content. Someone without a token learns nothing about the rest.
7. **Each token may send 100 requests at once and 20 a second after that.** That is far above what hooks need.
   Requests without a valid token are limited per address: 20 at once, then one every 3 seconds.
   The counts are kept in memory, for at most 5,000 addresses. `GET /v1/health` is not counted.
8. **The server listens on loopback.** Any other address needs a flag that says the network is private and
   encrypted (brief §9). The server has no HTTPS of its own.
9. **Web pages from elsewhere can't use the API.** The server allows only its own origin, and refuses a request whose `Host` is a name
   it doesn't expect. Otherwise a page could reach a loopback server through DNS.
10. **A revoked member stays a member** without tokens, and can get a new invite. The contract has no other state for
    it.
11. **Logs hold the method, the endpoint, the status and the time taken.** They never hold a token, a code, a query,
    a body or an address.

## Known limits

- A request refused before its token is checked, for its `Host` or its body, isn't counted against its address.
- An endpoint that isn't built yet answers `roomUnreachable`. A client whose room fails open would then allow
  every call, so clients can't be used with this server before KC-112 adds `POST /v1/decide`.
- A proxy on the same machine makes calls from elsewhere look local, so the setup code would work through it.
  Make the room before starting one.
- The key for `callHash` is in the store in clear, because each session needs it.
- Revoking a member doesn't end their agent sessions yet. They can't be used without a token, but a new invite
  would bring them back. KC-114 ends them.

## Considered

- Signed tokens such as JWT: they can't be revoked without a list, and then the list is enough.
- Counting requests in the store: every read would become a write.
