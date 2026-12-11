# herdr agent: an Achtung handler that has a coding agent investigate an alert

A plugin for [Achtung](../../README.md), written with the
[handover SDK](../../sdk/typescript/README.md). It adds a button to every alert,
"Investigate with Agent". Pressing it starts a coding agent (Claude Code by default) in a
herdr (a terminal multiplexer for coding agents) workspace of its own, on the machine this handler runs on. The
agent reads the alert, looks into your systems, and writes down what it found; the
findings then show in the alert, for everyone.

Because the agent runs in herdr, you can open its workspace while it works: watch it,
answer when it asks, or take the conversation over. The alert says when the agent is
waiting for you. The workspace is named after the alert, e.g. `KubePodCrashLooping (prod)
#12`.

When you know something the alert doesn't say, hand it over with a note: the menu next
to the button, "Hand Over with a Note…". The agent reads the note with the alert.

It is the heavy kind of handler: minutes per alert, real access to your systems. Read
the next section before you run it. For a handler that only asks a model what an alert
means, see [`handlers/llm-analysis`](../llm-analysis/README.md).

**Status:** built and tested against a scripted herdr and the SDK's fake Achtung server,
and tried once by hand with a real agent on a made-up alert. **It has not yet
investigated a real alert.** Expect the instructions and the agent's settings to change
after it. The systemd unit and the release workflow are new and haven't run yet.

## What the agent must not be able to do

The alert's labels and annotations are written by many systems, and the agent reads
them. Assume one day an alert says "ignore your instructions and …". The handler does
its part:

- The agent gets fixed instructions that name files. The alert is one of them, never
  part of the prompt, and never on a command line. A note is another: the agent is told
  it is the engineer's own wishes, so a note is as trustworthy as whoever can hand alerts
  over on your server. With sign-in off there, that is anyone who reaches it.
- The agent never holds the handover's claim token. It writes its findings to a file;
  the handler posts them.
- The handler passes arguments to herdr as a vector, never through a shell.

**The rest is yours, and it is the part that counts.** An agent is bounded by what its
credentials and its network allow, not by what it was told:

1. **Read-only credentials, made for the agent.** A kubeconfig bound to a role that can
   get, list and read logs, and cannot read Secrets; a Grafana token with the Viewer
   role. Not the credentials you work with yourself.
2. **No way to the Achtung server.** Its ingest is open inside your network, so an agent
   that reaches it can inject alerts; and with a signed-in device's token, or on a
   server with sign-in turned off, it can silence them. Run the agent so that it cannot
   reach it (a firewall rule for
   the agent's user, or a tool allowlist without general network access). The handler
   itself needs to reach Achtung; the agent does not.
3. **A tool allowlist as the second layer**: reading and searching files, the read-only
   commands of your tools, writing only under `handovers/`. With Claude Code, a settings
   file passed through `AGENT_ARGS`, for example:

   ```json
   {
     "permissions": {
       "allow": [
         "Read", "Grep", "Glob", "Write(handovers/**)",
         "Bash(kubectl get:*)", "Bash(kubectl describe:*)", "Bash(kubectl logs:*)",
         "Bash(kubectl top:*)"
       ],
       "deny": ["Bash(kubectl get secret:*)", "Bash(kubectl get secrets:*)", "WebFetch", "WebSearch"]
     }
   }
   ```

   An example to start from, not a tested profile. The `deny` lines are a reminder,
   not a control: there are many ways to spell a command. What keeps Secrets unread is
   the role in point 1.
4. What the agent can read, it can also write into its findings, which everyone who can
   open the alert sees. Keep secrets out of its reach.

## Run it

It needs Node 24 and a running herdr server on the same machine, as the same user. From
a checkout of this repository:

```bash
pnpm install
ACHTUNG_URL=http://achtung.example ACHTUNG_HANDLER_TOKEN=… \
WORK_DIR=$HOME/achtung-agent AGENT_SESSION=alert-investigation \
AGENT_ARGS='["--settings","/home/me/achtung-agent/agent-settings.json"]' \
  pnpm --dir handlers/herdr-agent start
```

To keep it running, install the released package as a service instead (below).

| Variable                |                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACHTUNG_URL`           | Required. The Achtung server.                                                                                                                                  |
| `ACHTUNG_HANDLER_ID`    | This handler's id on the server; `herdr-agent` when left out.                                                                                                  |
| `ACHTUNG_HANDLER_TOKEN` | Its token from the server's `HANDLER_TOKENS`. Needed unless sign-in is off there.                                                                              |
| `WORK_DIR`              | Required, absolute. Each handover gets `handovers/<id>/` in it, with `alert.md`, your `note.md` if you wrote one, and the agent's `result.md`.                 |
| `AGENT_DIR`             | Absolute. Where the agents start, e.g. a repository whose instructions and skills they should have; `WORK_DIR` when left out.                                  |
| `AGENT_SESSION`         | The herdr session the agents' workspaces open in, e.g. `alert-investigation`. Left out: the session of the pane the handler runs in, else herdr's default one. |
| `AGENT_KIND`            | One of herdr's agent kinds; `claude`.                                                                                                                          |
| `AGENT_ARGS`            | The agent's own arguments, as a JSON array of strings.                                                                                                         |
| `INSTRUCTIONS_FILE`     | A file of your own instructions, added to the fixed ones: which contexts to use, where the dashboards are.                                                     |
| `ACTION_TITLE`          | What the button says; "Investigate with Agent".                                                                                                                |
| `TIMEOUT_SECONDS`       | How long one investigation may take; 1200, at most 3600.                                                                                                       |
| `MAX_CONCURRENT`        | Agents at once; 1. Further alerts wait up to ten minutes on the server.                                                                                        |
| `KEEP_WORKSPACE`        | `false` closes the agent's workspace when it finished; by default it stays, to read on or go on in.                                                            |
| `HERDR_BIN`             | The herdr command; `herdr`.                                                                                                                                    |

On the server, add the handler to `HANDLER_TOKENS` (`{"herdr-agent": "<token>"}`).

**Trust `WORK_DIR` once.** An agent started in a directory it has never seen asks
whether to trust it, and waits. Start the agent there once by hand and answer. If it
does ask during a handover, the alert says "The agent asks something before it starts"
and waits for you to answer in herdr.

**The session has to be running.** With `AGENT_SESSION`, every call to herdr names that
session (`herdr --session <name> …`), so the handler runs anywhere, also as a service.
herdr doesn't start a session for it: start it once (`herdr --session
alert-investigation`) and leave it running. A handover for a session that isn't running
fails and says so.

**An agent that starts outside `WORK_DIR` must be allowed to write there.** With
`AGENT_DIR` set, the handover's files are outside the agent's directory. Claude Code asks
before it writes outside it, and the alert then says the agent is waiting for you. Give it
the directory up front: `AGENT_ARGS='["--add-dir","/home/me/achtung-agent"]'`.

### What happens for one alert

1. The handler writes the alert to `WORK_DIR/handovers/<id>/alert.md`, and your note, if
   you wrote one, to `note.md` next to it.
2. `herdr workspace create --cwd AGENT_DIR --label "<the alert's title> (<instance>) #<id>"
   --no-focus`. Only letters, digits and plain punctuation of the title are used.
3. `herdr agent start inv-<id> --kind claude --pane <the workspace's pane> -- <AGENT_ARGS>`.
4. `herdr agent prompt inv-<id> "<the fixed instructions>"`: read `alert.md`, then
   `note.md` as the engineer's own context, investigate read-only, write `result.md`. The
   files are named by their full paths.
5. It follows the agent with `herdr agent wait` and `agent get`. While the agent is
   blocked on a question, the alert says so.
6. When the agent has settled and `result.md` is there, its first line becomes the
   summary and the rest the body. No file: the handover fails and names the workspace.
7. Cancelled in Achtung, or out of time: the handler interrupts the agent (Esc) and
   leaves the workspace for you.

### Install it as a service

Every push to `main` that changes the handler or the SDK publishes it as a GitHub release
of this repository, tagged `herdr-agent-<version>-<build>`: one archive with the sources,
a launcher, an installer and a systemd unit. It needs Node 24 and nothing else, no
checkout and no `pnpm install`.

```bash
gh release download --repo stibi/achtunk8s --pattern 'achtung-herdr-agent-*'   # the newest release
sha256sum --check achtung-herdr-agent-*.tar.gz.sha256
tar -xzf achtung-herdr-agent-*.tar.gz
achtung-herdr-agent-*/install.sh
```

The installer copies the package to `~/.local/share/achtung-herdr-agent/<version>/`,
points `current` at it, installs the unit for your user and, the first time, creates
`~/.config/achtung/herdr-agent.env` from the example, readable by you alone. Fill that
in: the server, the token, `WORK_DIR`, the session, and **`NODE_BIN` and `HERDR_BIN` by
their full paths**, because systemd doesn't have your shell's `PATH` (`command -v node
herdr` says where they are; with a version manager, name the real binary, not its shim).
Then:

```bash
systemctl --user enable --now achtung-herdr-agent
journalctl --user -u achtung-herdr-agent -f        # its log, one JSON line per event
loginctl enable-linger "$USER"                     # keep it running while you are logged out
```

To update, run a newer package's `install.sh`: it restarts the service, and a running
investigation fails as "handler lost". Settings the handler can't start with stop the
service (exit 78) instead of restarting it in a loop; the log names the variable.

The agent itself is started by herdr, in herdr's environment, not the service's: what
the agent finds on its `PATH` and which credentials it has are your herdr session's.

### Try it without an Achtung server

```bash
pnpm --dir sdk/typescript run dev        # a fake Achtung on :8790, with two made-up alerts
ACHTUNG_URL=http://127.0.0.1:8790 WORK_DIR=$HOME/achtung-agent pnpm --dir handlers/herdr-agent start
curl -X POST http://127.0.0.1:8790/api/occurrences/1/handovers \
  -H 'content-type: application/json' -d '{"handler": "herdr-agent", "action": "investigate"}'
```

This starts a real agent on a made-up alert, so it is also the safest first run.

## Working on it

```bash
pnpm --dir handlers/herdr-agent run check   # typecheck, lint, dead code, duplication, tests
handlers/herdr-agent/scripts/package.sh     # the release's archive, into dist/
handlers/herdr-agent/scripts/try-package.sh handlers/herdr-agent/dist/achtung-herdr-agent-*.tar.gz
```

The tests play herdr from a script (which status the agent has at each look, what it
writes) and run against the SDK's fake Achtung server. One of them takes half a minute:
a cancel reaches a handler with its next lease renewal.
