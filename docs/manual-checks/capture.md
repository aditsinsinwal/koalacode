# Capture hook input shapes (KC-202)

This records what a real client sends to hooks, without recording any values. It answers part of
[§18 of the Claude Code notes](../platform/claude-code.md#18-unknowns-to-check-by-hand) (KC-201).
Only the owner runs it, with their own login. What the script stores is described in
[scripts/capture-hooks/README.md](../../scripts/capture-hooks/README.md).

## 1. Set up a throwaway repository

```sh
mkdir /tmp/kc-throwaway && cd /tmp/kc-throwaway && git init
mkdir .claude
printf 'zebrafish-file-marker\n' > marker.txt
printf '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n' > marker.ipynb
```

Do not create `/tmp/kc-capture`. The script creates it with mode 0700 and refuses a directory with
any other mode.

## 2. Add the hooks to this repository only

Save this as `/tmp/kc-throwaway/.claude/settings.local.json`. Replace `KOALA` in every entry with
the absolute path of a koalacode checkout that has this script. Never put these hooks in
`~/.claude/settings.json`.

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "SessionStart",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "UserPromptSubmit",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "PreToolUse",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "PostToolUse",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "PostToolUseFailure": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "PostToolUseFailure",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "SubagentStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "SubagentStart",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "SubagentStop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "SubagentStop",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "Stop",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "StopFailure": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "StopFailure",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "Interrupt": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "Interrupt",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "timeout": 10,
            "args": [
              "KOALA/scripts/capture-hooks/capture.ts",
              "claude-code",
              "SessionEnd",
              "/tmp/kc-capture/claude-code"
            ]
          }
        ]
      }
    ]
  }
}
```

Then start Claude Code in `/tmp/kc-throwaway`, accept the trust dialog, and check with `/hooks` that
the entries are listed. Note the version from `claude --version`: the notes' §1 lists the minimum
versions.

## 3. Exercise the unknowns

Put the word `zebrafish` in what you type, so step 5 can look for it.

| §18 | Do this                                                                                                                                                                          | Look at                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | "zebrafish: use an Explore sub-agent to read marker.txt"                                                                                                                         | `tags.session_id` in the `PreToolUse` file that has `agent_id`, against the other files                   |
| 2   | "zebrafish: start a general-purpose sub-agent and have it start its own sub-agent that reads marker.txt"                                                                         | any parent field in `shape`, and `tags` for `agent_id` and `tool_response.agentId`                        |
| 3   | run `/compact`                                                                                                                                                                   | the `SessionStart` file flagged `source:compact`: is `tags.session_id` unchanged?                         |
| 5   | "zebrafish: run a background sub-agent that reads marker.txt" and wait for it to report back                                                                                     | keys in those `UserPromptSubmit` files that typed prompts lack. A marker carried in a value will not show |
| 8   | ask it to: edit marker.ipynb; watch a command with the Monitor tool; run a small workflow; use a skill; use the LSP tool; list and read MCP resources; enter and exit a worktree | `shape.tool_input` in the files flagged with that tool. Only direct field names are kept                  |
| 9   | "zebrafish: edit ./marker.ipynb", and "search ./ for zebrafish with Glob and Grep"                                                                                               | `absolute`. Glob and Grep may not exist on your system                                                    |
| 11  | the steps above, plus an agent team if you use them                                                                                                                              | every `idFits` is `true`                                                                                  |

Also run one failing command ("run `false`") for `PostToolUseFailure`, press Esc during a reply for
`Interrupt`, and run `/clear`, `/resume` and `/exit` for the other sources and reasons.
`envSessionIdMatches` shows whether the hook's `CLAUDE_CODE_SESSION_ID` equals `session_id`.

These need more than this script, so it does not answer them: 4 (what a running MCP server sees), 6,
10, 12, 13, 14, and 7 (whether a timeout of `0.8` is applied).

## 4. Find the output

One JSON file per hook call, in `/tmp/kc-capture/claude-code`, named by time, client and event.

If there are none, check the path in `args`, that `node --version` is 22.18 or later, and that
`ls -ld /tmp/kc-capture/claude-code` shows `drwx------`. The script never prints an error.

## 5. Check that no values were stored

```sh
cd /tmp/kc-capture
grep -ri zebrafish .                      # expect no output
grep -rF -e "$HOME" -e /tmp/kc-throwaway . # expect no output
```

Then read a few files. Every leaf under `shape` should be a type name. Share only the `.json` files,
after reading them, and never the `salt` file.

## 6. Remove the hooks

Exit Claude Code, then delete the throwaway repository, which holds the only copy of the hook
settings. Delete the captures when you have finished with them.

```sh
rm -r /tmp/kc-throwaway
rm -r /tmp/kc-capture
```

## Codex

The script accepts `codex` as the client, with the same event names. How Codex configures hooks, and
which events it has, are not documented in this branch. Wait for the Codex platform notes (KC-204)
and follow their format, running:

```sh
node KOALA/scripts/capture-hooks/capture.ts codex <EventName> /tmp/kc-capture/codex
```

An event name that is not in `EVENTS` in `shape.ts` writes nothing, so add any new Codex names there
first. Field names inside Codex tool input and output are hidden.
