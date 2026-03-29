// ssh/ssh.ts — Generic SSH backend for arbitrary user-provided VMs

import { spawnSync } from "node:child_process";
import { connect } from "node:net";
import { isNumber, isString } from "@openrouter/spawn-shared";
import { validateConnectionIP, validateUsername } from "../security.js";
import { asyncTryCatch, tryCatch } from "../shared/result.js";
import {
  killWithTimeout,
  SSH_BASE_OPTS,
  SSH_INTERACTIVE_OPTS,
  sleep,
  spawnInteractive,
  validateRemotePath,
  waitForSsh,
} from "../shared/ssh.js";
import { ensureSshKeys, getSshKeyOpts } from "../shared/ssh-keys.js";
import {
  getServerNameFromEnv,
  logInfo,
  logStep,
  logStepDone,
  logStepInline,
  sanitizeTermValue,
  shellQuote,
} from "../shared/ui.js";

type AuthMode = "key" | "password";

interface SshState {
  host: string;
  user: string;
  port: number;
  authMode: AuthMode;
  password?: string;
}

const _state: SshState = {
  host: "",
  user: "root",
  port: 22,
  authMode: "key",
};

function isPasswordAuth(): boolean {
  return _state.authMode === "password";
}

function ensureSshpassInstalled(): void {
  const probe = spawnSync(
    "sshpass",
    [
      "-V",
    ],
    {
      stdio: "ignore",
    },
  );
  if (probe.status === 0) {
    return;
  }
  throw new Error(
    "Password authentication requires sshpass, but it is not installed.\n" +
      "Install it and retry (macOS: brew install hudochenkov/sshpass/sshpass, Ubuntu/Debian: sudo apt-get install sshpass).",
  );
}

function baseSshCommand(cmd: string): string {
  return `export PATH="$HOME/.npm-global/bin:$HOME/.claude/local/bin:$HOME/.local/bin:$HOME/.bun/bin:$PATH" && bash -c ${shellQuote(cmd)}`;
}

async function getAuthArgs(forScp = false): Promise<{
  command: string;
  args: string[];
  env?: Record<string, string | undefined>;
}> {
  if (!isPasswordAuth()) {
    const keyOpts = getSshKeyOpts(await ensureSshKeys());
    return {
      command: forScp ? "scp" : "ssh",
      args: keyOpts,
    };
  }

  ensureSshpassInstalled();
  if (!_state.password) {
    throw new Error("Password auth mode selected, but no SSH password was provided.");
  }
  return {
    command: "sshpass",
    args: [
      "-e",
      forScp ? "scp" : "ssh",
      "-o",
      "BatchMode=no",
      "-o",
      "PreferredAuthentications=password",
      "-o",
      "PubkeyAuthentication=no",
    ],
    env: {
      ...process.env,
      SSHPASS: _state.password,
    },
  };
}

function waitForTcpPort(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({
      host,
      port,
    });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, timeoutMs);
    socket.on("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(false);
    });
  });
}

export function configureSshTarget(opts: {
  host: string;
  user: string;
  port?: number;
  authMode?: AuthMode;
  password?: string;
}): void {
  validateConnectionIP(opts.host);
  validateUsername(opts.user);

  const port = opts.port ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid SSH port: ${port} (expected 1-65535)`);
  }

  _state.host = opts.host;
  _state.user = opts.user;
  _state.port = port;
  _state.authMode = opts.authMode ?? "key";
  _state.password = opts.password;
}

export function getConnectionInfo(): {
  host: string;
  user: string;
} {
  return {
    host: _state.host,
    user: _state.user,
  };
}

export async function runServer(cmd: string, timeoutSecs?: number): Promise<void> {
  if (!cmd || /\0/.test(cmd)) {
    throw new Error("Invalid command: must be non-empty and must not contain null bytes");
  }

  const auth = await getAuthArgs(false);
  const proc = Bun.spawn(
    [
      auth.command,
      ...auth.args,
      ...SSH_BASE_OPTS,
      "-p",
      String(_state.port),
      `${_state.user}@${_state.host}`,
      baseSshCommand(cmd),
    ],
    {
      stdio: [
        "ignore",
        "inherit",
        "inherit",
      ],
      env: auth.env ?? process.env,
    },
  );

  const timeout = (timeoutSecs || 300) * 1000;
  const timer = setTimeout(() => killWithTimeout(proc), timeout);
  const runResult = await asyncTryCatch(() => proc.exited);
  clearTimeout(timer);
  if (!runResult.ok) {
    throw runResult.error;
  }
  if (runResult.data !== 0) {
    throw new Error(`run_server failed (exit ${runResult.data}): ${cmd}`);
  }
}

export async function uploadFile(localPath: string, remotePath: string): Promise<void> {
  const normalizedRemote = validateRemotePath(remotePath, /^[a-zA-Z0-9/_.~-]+$/);
  const auth = await getAuthArgs(true);
  const portArg = auth.command === "sshpass" ? "-P" : "-P";

  const proc = Bun.spawn(
    [
      auth.command,
      ...auth.args,
      ...SSH_BASE_OPTS,
      portArg,
      String(_state.port),
      localPath,
      `${_state.user}@${_state.host}:${normalizedRemote}`,
    ],
    {
      stdio: [
        "ignore",
        "inherit",
        "inherit",
      ],
      env: auth.env ?? process.env,
    },
  );
  const timer = setTimeout(() => killWithTimeout(proc), 120_000);
  const uploadResult = await asyncTryCatch(() => proc.exited);
  clearTimeout(timer);
  if (!uploadResult.ok) {
    throw uploadResult.error;
  }
  if (uploadResult.data !== 0) {
    throw new Error(`upload_file failed for ${remotePath}`);
  }
}

export async function downloadFile(remotePath: string, localPath: string): Promise<void> {
  const normalizedRemote = validateRemotePath(remotePath, /^[a-zA-Z0-9/_.~$-]+$/);
  const expandedPath = normalizedRemote.replace(/^\$HOME/, "~");
  const auth = await getAuthArgs(true);
  const portArg = auth.command === "sshpass" ? "-P" : "-P";

  const proc = Bun.spawn(
    [
      auth.command,
      ...auth.args,
      ...SSH_BASE_OPTS,
      portArg,
      String(_state.port),
      `${_state.user}@${_state.host}:${expandedPath}`,
      localPath,
    ],
    {
      stdio: [
        "ignore",
        "inherit",
        "inherit",
      ],
      env: auth.env ?? process.env,
    },
  );
  const timer = setTimeout(() => killWithTimeout(proc), 120_000);
  const dlResult = await asyncTryCatch(() => proc.exited);
  clearTimeout(timer);
  if (!dlResult.ok) {
    throw dlResult.error;
  }
  if (dlResult.data !== 0) {
    throw new Error(`download_file failed for ${remotePath}`);
  }
}

export async function interactiveSession(cmd: string): Promise<number> {
  if (!cmd || /\0/.test(cmd)) {
    throw new Error("Invalid command: must be non-empty and must not contain null bytes");
  }
  const term = sanitizeTermValue(process.env.TERM || "xterm-256color");
  const fullCmd = `export TERM='${term}' LANG='C.UTF-8' PATH="$HOME/.npm-global/bin:$HOME/.claude/local/bin:$HOME/.local/bin:$HOME/.bun/bin:$PATH" && exec bash -l -c ${shellQuote(cmd)}`;
  const auth = await getAuthArgs(false);

  const exitCode = spawnInteractive(
    [
      auth.command,
      ...auth.args,
      ...SSH_INTERACTIVE_OPTS,
      "-p",
      String(_state.port),
      `${_state.user}@${_state.host}`,
      fullCmd,
    ],
    auth.env,
  );

  process.stderr.write("\n");
  logInfo(`Session ended. Remote VM at ${_state.host} is still running.`);
  logInfo(`Reconnect: ssh ${_state.user}@${_state.host} -p ${_state.port}`);
  return exitCode;
}

export async function getServerName(): Promise<string> {
  return getServerNameFromEnv("SPAWN_SSH_NAME");
}

export async function waitForReady(): Promise<void> {
  if (!isPasswordAuth()) {
    const keys = await ensureSshKeys();
    await waitForSsh({
      host: _state.host,
      user: _state.user,
      port: _state.port,
      extraSshOpts: getSshKeyOpts(keys),
    });
    return;
  }

  const maxAttempts = 45;
  logStep(`Waiting for TCP ${_state.host}:${_state.port} to accept connections...`);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const open = await waitForTcpPort(_state.host, _state.port, 2000);
    if (open) {
      logStepDone();
      logInfo(`TCP ${_state.host}:${_state.port} is reachable`);
      return;
    }
    if (attempt % 5 === 0 || attempt === 1) {
      logStepInline(`Waiting for TCP port... (${attempt}/${maxAttempts} attempts)`);
    }
    await sleep(2000);
  }
  logStepDone();
  throw new Error(`SSH connectivity timeout — ${_state.host}:${_state.port} is unreachable`);
}

export function validateSshTargetOpts(opts: { host?: string; user?: string; port?: string | number }): {
  host: string;
  user: string;
  port: number;
} {
  const host = (opts.host ?? "").trim();
  const user = (opts.user ?? "root").trim() || "root";
  const rawPort = isNumber(opts.port) ? String(opts.port) : isString(opts.port) ? opts.port.trim() : "22";
  const parsedPort = Number.parseInt(rawPort || "22", 10);

  if (!host) {
    throw new Error("Missing required SSH target host. Use --host <ip-or-hostname>.");
  }

  const hostResult = tryCatch(() => validateConnectionIP(host));
  if (!hostResult.ok) {
    throw new Error(
      `Invalid SSH host '${host}': ${hostResult.error instanceof Error ? hostResult.error.message : "unknown error"}`,
    );
  }
  const userResult = tryCatch(() => validateUsername(user));
  if (!userResult.ok) {
    throw new Error(
      `Invalid SSH user '${user}': ${userResult.error instanceof Error ? userResult.error.message : "unknown error"}`,
    );
  }
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error(`Invalid SSH port '${rawPort}'. Expected integer 1-65535.`);
  }

  return {
    host,
    user,
    port: parsedPort,
  };
}
