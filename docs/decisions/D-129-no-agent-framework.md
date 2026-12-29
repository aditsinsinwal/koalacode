# D-129: No LangGraph for the developer agents. `scripts/kc next` holds the workflow

- **Status:** Open, 2026-12-28 (issue #122). Proposed in a session the owner started to make the developer agents cheaper. The owner
  decides by merging or closing the pull request.

## Context

The owner asked for LangGraph in this repository, if that is possible. LangGraph is a library for writing an agent workflow as a
graph. Its nodes call models, and the library moves the state from node to node.

The developer agents here are Claude Code and Codex sessions that a person starts, each on that person's subscription. What they lack
is not a framework. They spend most of their output on finding out where a task stands and on reading check output.

## Why it is not possible here

1. **The dependency fails a required check.** `@langchain/langgraph` 1.8.2 needs `@langchain/core` as a peer dependency, and that
   package holds the model interfaces. `scripts/kit/policy.ts` counts every `@langchain/` package as a model SDK. An import of it, or
   its line in `package.json` or the lockfile, fails `no-model-calls`. That is hard constraint 5 in `AGENTS.md`, working as meant.
2. **A graph that runs the agents needs what the brief forbids.** A node would start `claude` or `codex` without a person, which is
   an unattended loop on a subscription (hard constraint 3, and 4 for the Agent SDK). The same check finds those commands in code. Or
   a node would call a model API with a key, which costs money and is the owner's decision (brief §15).
3. **Without model calls, a graph is a state machine.** The steps of a task and what moves it from one to the next fit in one pure
   module. The repository has three development dependencies and no runtime dependency.

## Decision

1. **No LangGraph and no other agent framework in this repository.**
2. **The workflow of a task is a state machine in `scripts/kit/flow.ts`.** `scripts/kc next` reads git and the last verify result
   and prints where the branch stands and the one next step: start, name, fetch, build, commit, verify, fix, push, wait, verify-pr
   or record.
3. **It starts nothing.** It makes no model request and runs no agent. A session reads the step and acts in a turn its person started.
4. **The steps for people and agents are skills**, in `.claude/skills/`: `kc-start`, `kc-ship` and `kc-verify-pr`.

## Considered

- **LangGraph with nodes that call no model.** The dependency still fails the check, and it would do what `flow.ts` does in 150 lines.
- **Leaving `scripts/` out of the check.** It would weaken a gate that a hard constraint depends on.
- **An orchestrator outside this repository**, with LangGraph and API keys. Possible, and none of this repository's rules cover it.
  It pays per token and does not use the subscriptions. It is for the owner to decide and is not built.

## Known limits

- `scripts/kc next` knows what git and the last verify of this commit say. It does not know whether a pull request is open or what CI
  reported. It says so and names the command that does.
- It reads `origin/main` as of the last fetch.
