# D-001: The subscription terms allow the design

- **Status:** Decided, 2026-12-25.
- **Decided by:** the owner, in
  [a comment on PR #2](https://github.com/aditsinsinwal/koalacode/pull/2#issuecomment-8070302175).
  Proposed by the Room lead. The Clients lead's sign-off is not recorded yet.
- **Checked:** 2026-12-25, by the Room lead (KC-001). Repeat before each release.

This is an engineering reading of public pages, not legal advice.

## Anthropic: Claude Code legal and compliance

Source: https://code.claude.com/docs/en/legal-and-compliance. The page shows no date.

> **OAuth authentication** is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra,
> Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and
> other native Anthropic applications.

> Anthropic does not permit third-party developers to offer Claude.ai login into their own
> applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of
> their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or
> session tokens — sign-in to a Claude account must complete through Anthropic's own flow.

> **The Claude Code binary must not be modified.**

> Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude
> Code and the Agent SDK.

> But you can't use the Claude Code or Anthropic names or logos as part of your own product, feature,
> or company name, in your own logo, or in a way that suggests Anthropic built, endorses, or is
> partnered with your product.

The binary and naming passages come from the section on offering Claude Code inside a product.
koalacode does not do that, but follows both anyway.

## OpenAI: Terms of Use

Source: https://openai.com/policies/terms-of-use/. Published and effective January 1, 2026.

> You may not share your account credentials or make your account available to anyone else and are
> responsible for all activities that occur under your account.

Under "What you cannot do":

> Automatically or programmatically extract data or Output (defined below).

> Interfere with or disrupt our Services, including circumvent any rate limits or restrictions or
> bypass any protective measures or safety mitigations we put on our Services.

## Compared with brief §2

Every passage the brief quotes is still there in the same words. Two passages matter that the brief
does not quote:

1. **OpenAI's ban on programmatic extraction of Output.** Events hold ids, counts, codes and paths,
   never tool output (brief §10). The one place Output could enter the room is a handoff drafted by a
   member's agent. The member reviews and approves it before it is stored (brief §3). Keep that
   approval step, and never add automatic transcript or output capture.
2. **Anthropic's naming rule.** No published package, plugin or feature may have "Claude" in its name.
   `packages/adapter-claude-code` is an internal folder name. If the adapter is ever published or
   listed, it needs a name without it.

## Decision

The terms still allow the design, so work continues. Two rules apply from now on:

- Never capture agent output automatically. A handoff drafted by an agent is stored only after the
  member approves it.
- No published package, plugin or feature may have "Claude" in its name.
