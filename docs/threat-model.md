# Threat model

> **Status: skeleton (KC-001).** Nothing described here is built yet. Mitigations are the plan from
> [brief §9](brief.md). KC-140 replaces them with what was built, and each claim then names its
> test. Until then every test is `not_run`.

koalacode is for trusted collaborators. It limits mistakes and makes actions traceable. It does not
defend against a determined, malicious member.

## Prompt injection between members

- **Threat:** handoffs, nudges, tasks and decisions written by one member reach another member's
  agent.
- **Planned mitigation:** member text is delimited, labelled as information, cleaned and capped. No
  hook decision depends on it.
- **Test:** not_run

## A member disabling their hooks

- **Threat:** a member turns off their own hooks and edits without a lease or a record.
- **Planned mitigation:** none that prevents it. `koala audit` detects it by comparing git history
  with the event log, leases and fences.
- **Test:** not_run

## Confused deputy

- **Threat:** an agent or sub-agent acts with more rights than the person who asked.
- **Planned mitigation:** every tool call is decided with the rights of the requesting human. An
  unresolved principal is refused.
- **Test:** not_run

## Cross-member leakage

- **Threat:** private-channel content reaches a member who should not see it.
- **Planned mitigation:** one channel filter on every read path, tested with canary probes on the
  API, the dashboard and the MCP tools.
- **Test:** not_run

## Stolen room token

- **Threat:** someone uses another member's room token or dashboard link.
- **Planned mitigation:** tokens are kept in the OS keychain or a `0600` file, never in the repo,
  stored on the server only as hashes, and can expire or be revoked. Dashboard links are single-use
  and short-lived.
- **Test:** not_run

## Network

- **Threat:** traffic is read or changed in transit, or the server is reachable by strangers.
- **Planned mitigation:** loopback by default. Other computers need HTTPS from the server itself, TLS 1.2 or
  newer, with a certificate that the host names (D-118). A proxy on the same computer isn't supported. Tokens are rate-limited. The dashboard has CSRF protection and a
  strict CSP.
- **Test:** not_run

## A malicious server

- **Threat:** the member who runs the server changes or invents room state.
- **Planned mitigation:** none that prevents it. The server can lie about coordination. By design it
  never receives credentials or file contents.
- **Test:** not_run

## Hooks are guardrails

- Hooks in Claude Code and Codex can be bypassed or switched off by the person who runs them. They
  are not a security boundary.

## Reporting

- Report vulnerabilities privately. See [SECURITY.md](../SECURITY.md).
