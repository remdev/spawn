# Any SSH VM

Deploy agents to any existing VM reachable via SSH.

> Spawn does not create or delete servers in this mode. You bring your own VM and credentials.

## Quick Start

With the [spawn CLI](https://github.com/OpenRouterTeam/spawn):

```bash
spawn claude ssh --host 203.0.113.10 --user ubuntu
spawn codex ssh --host dev.example.com --user root --port 2222
```

Password auth (requires `sshpass`):

```bash
SPAWN_SSH_PASSWORD='your-password' \
  spawn claude ssh --host 203.0.113.10 --user ubuntu --ssh-auth password
```

Without installing the CLI:

```bash
bash <(curl -fsSL https://openrouter.ai/labs/spawn/ssh/claude.sh) --host 203.0.113.10 --user ubuntu
```

## Required Inputs

- `--host` (or `SPAWN_SSH_HOST`): VM IP/hostname
- `--user` (or `SPAWN_SSH_USER`): SSH username (default `root`)
- `--port` (or `SPAWN_SSH_PORT`): SSH port (default `22`)

## Authentication Modes

- `key` (default): uses your local SSH keys (`~/.ssh/*`)
- `password`: use `--ssh-auth password` + `SPAWN_SSH_PASSWORD` (or interactive password prompt)

## Security Notes

- Prefer key-based auth whenever possible.
- Password mode requires `sshpass`; keep `SPAWN_SSH_PASSWORD` in secret storage (CI secret/env manager), not in plain shell history.
- Use least-privilege SSH users where feasible; `root` is convenient but not always necessary.

## Non-Interactive / CI

```bash
export OPENROUTER_API_KEY=sk-or-v1-xxxxx
export SPAWN_SSH_HOST=203.0.113.10
export SPAWN_SSH_USER=ubuntu
export SPAWN_SSH_PORT=22
spawn claude ssh --headless --output json
```

Password mode in CI:

```bash
export SPAWN_SSH_AUTH=password
export SPAWN_SSH_PASSWORD='your-password'
spawn codex ssh --headless --output json
```

## Troubleshooting

- `sshpass not installed`: install it first.
  - macOS: `brew install hudochenkov/sshpass/sshpass`
  - Ubuntu/Debian: `sudo apt-get install sshpass`
- Connection timeout: verify host/port and firewall rules.
- Permission denied: verify SSH user and credentials.
- Command not found after connect: ensure remote user has `bash`, `curl`, and internet access.
