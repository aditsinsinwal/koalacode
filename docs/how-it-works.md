# How it works

> **Status: early development.** You can try it from a clone with the
> [Claude Code](quickstart-claude-code.md) or [Codex](quickstart-codex.md) quick start. The
> [README](../README.md#still-missing) lists what is still missing.

koalacode lets a small team (2–10 people) work on one software project with Claude Code and Codex.
Each person keeps their own subscription. What the team shares is a **room**: the goal, decisions,
tasks, handoffs, and a record of who did what. [Glossary](glossary.md).

```
member A machine                          member B machine
┌──────────────────────────┐              ┌──────────────────────────┐
│ claude (own login)       │              │ codex (own login)        │
│  └─ koalacode plugin ────┼──┐        ┌──┼── .codex hooks           │
│  └─ koalacode MCP ───────┼──┤        ├──┼── koalacode MCP          │
│  koala CLI, status line  │  │        │  │  koala CLI               │
└──────────────────────────┘  ▼        ▼  └──────────────────────────┘
                     ┌────────────────────────┐
                     │ koalacode-server       │  one member runs it; private network
                     │ SQLite · arbiter ·     │  serves the dashboard
                     │ hash-chained log       │  never calls a model
                     └────────────────────────┘
```

## In short

1. One member runs the room server. The others join with an invite link.
2. When your agent starts, it gets a short summary of the room, called the brief.
3. Before your agent uses a tool, a hook asks the server whether it may. The server checks your
   role, who has claimed which files, and whether someone has to approve first.
4. What happened is added to the room's log, with who asked and which agent did it.

## No model requests go through koalacode

You run your own, unmodified `claude` or `codex`, signed in with your own account. koalacode never
makes, forwards or schedules a model request, and never reads or stores your Claude or ChatGPT
login. Room notes shown to your agent become part of its context, so your model provider receives
them with your requests.

## What koalacode never sends to the room server

- Your Claude or ChatGPT login.
- The text of your prompts.
- The text of the commands your agent runs, what goes into its tools and what comes out. File paths,
  what you write with the room tools, and a keyed fingerprint (hash) of each tool call are sent.
- The contents of your files.

Your own `claude` or `codex` still sends your prompts, and what your agent reads, to your model
provider, as it does without koalacode.

## What goes to the room server

- What you or your agent write to share: the goal, decisions, tasks, handoffs and nudges. Anything
  you type into these is stored.
- Facts about activity, such as tool names, file paths inside the repository, branch names, times,
  the model name if known, and keyed fingerprints (hashes) in place of some text. Each member has their
  own key, so members can't check guesses at each other's text. Whoever has the server's database
  has every key ([D-126](decisions/D-126-member-keys.md)).

The server's database is on the machine of the member who runs it. The room owner chooses how long
things are kept. koalacode sends no telemetry. See [privacy](privacy.md).

## Hooks are guardrails, not a security boundary

The person running Claude Code or Codex can switch hooks off or get around them. koalacode is for
people who trust each other: it limits mistakes and makes actions traceable.

## What it cannot do

- Give several people one shared model context. Each session keeps its own.
- Use one person's subscription for another person's turn.
- Run agents unattended, or let a message start another member's agent.
- Stop a member from disabling their own hooks. At best it can be detected afterwards, and no
  command does that yet.
- Always know which files a shell command will change. Such a command can edit a file someone else
  has claimed, and nothing finds that yet.
- Stop the person who runs the server from changing or inventing room records.
- Replace git or code review. It never commits, pushes or merges for you.

More on the risks: [threat model](threat-model.md).
