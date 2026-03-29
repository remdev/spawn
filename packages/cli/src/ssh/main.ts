#!/usr/bin/env bun

// ssh/main.ts — Orchestrator: deploys an agent to any SSH-reachable VM

import type { CloudOrchestrator } from "../shared/orchestrate.js";

import * as p from "@clack/prompts";
import { getErrorMessage } from "@openrouter/spawn-shared";
import { runOrchestration } from "../shared/orchestrate.js";
import { promptSpawnNameShared } from "../shared/ui.js";
import { agents, resolveAgent } from "./agents.js";
import {
  configureSshTarget,
  downloadFile,
  getConnectionInfo,
  getServerName,
  interactiveSession,
  runServer,
  uploadFile,
  validateSshTargetOpts,
  waitForReady,
} from "./ssh.js";

function isNonInteractive(): boolean {
  return process.env.SPAWN_NON_INTERACTIVE === "1" || process.env.SPAWN_HEADLESS === "1";
}

async function chooseAuthMode(): Promise<"key" | "password"> {
  const envMode = process.env.SPAWN_SSH_AUTH?.trim().toLowerCase();
  if (envMode === "key" || envMode === "password") {
    return envMode;
  }
  if (envMode) {
    throw new Error(`Invalid SPAWN_SSH_AUTH='${process.env.SPAWN_SSH_AUTH}'. Use 'key' or 'password'.`);
  }

  if (process.env.SPAWN_SSH_PASSWORD) {
    return "password";
  }
  if (isNonInteractive()) {
    return "key";
  }

  const selected = await p.select({
    message: "SSH authentication method",
    options: [
      {
        value: "key",
        label: "SSH key",
        hint: "Use local SSH keys (recommended)",
      },
      {
        value: "password",
        label: "Password",
        hint: "Use sshpass with password auth",
      },
    ],
    initialValue: "key",
  });
  if (p.isCancel(selected)) {
    process.exit(0);
  }
  if (selected === "key" || selected === "password") {
    return selected;
  }
  throw new Error("Unexpected SSH auth mode selection.");
}

async function resolvePassword(authMode: "key" | "password"): Promise<string | undefined> {
  if (authMode !== "password") {
    return undefined;
  }
  if (process.env.SPAWN_SSH_PASSWORD) {
    return process.env.SPAWN_SSH_PASSWORD;
  }
  if (isNonInteractive()) {
    throw new Error("Password auth requires SPAWN_SSH_PASSWORD in non-interactive mode.");
  }

  const entered = await p.password({
    message: "SSH password",
    mask: "*",
  });
  if (p.isCancel(entered)) {
    process.exit(0);
  }
  if (!entered) {
    throw new Error("SSH password cannot be empty when password auth is selected.");
  }
  return entered;
}

async function resolveTarget(): Promise<{
  host: string;
  user: string;
  port: number;
  authMode: "key" | "password";
  password?: string;
}> {
  let host = process.env.SPAWN_SSH_HOST?.trim() ?? "";
  let user = process.env.SPAWN_SSH_USER?.trim() ?? "root";
  let port = process.env.SPAWN_SSH_PORT?.trim() ?? "22";

  if (!host) {
    if (isNonInteractive()) {
      throw new Error("SSH cloud requires --host <ip-or-hostname> (or SPAWN_SSH_HOST) in headless mode.");
    }
    const hostInput = await p.text({
      message: "SSH host (IP or hostname)",
      placeholder: "203.0.113.10",
    });
    if (p.isCancel(hostInput)) {
      process.exit(0);
    }
    host = (hostInput || "").trim();
  }

  if (!process.env.SPAWN_SSH_USER && !isNonInteractive()) {
    const userInput = await p.text({
      message: "SSH user",
      defaultValue: user || "root",
      placeholder: "root",
    });
    if (p.isCancel(userInput)) {
      process.exit(0);
    }
    user = (userInput || "root").trim() || "root";
  }

  if (!process.env.SPAWN_SSH_PORT && !isNonInteractive()) {
    const portInput = await p.text({
      message: "SSH port",
      defaultValue: port || "22",
      placeholder: "22",
    });
    if (p.isCancel(portInput)) {
      process.exit(0);
    }
    port = (portInput || "22").trim() || "22";
  }

  const authMode = await chooseAuthMode();
  const password = await resolvePassword(authMode);
  const validated = validateSshTargetOpts({
    host,
    user,
    port,
  });

  return {
    ...validated,
    authMode,
    password,
  };
}

async function main() {
  const agentName = process.argv[2];
  if (!agentName) {
    console.error("Usage: bun run ssh/main.ts <agent>");
    console.error(`Agents: ${Object.keys(agents).join(", ")}`);
    process.exit(1);
  }

  const agent = resolveAgent(agentName);
  const target = await resolveTarget();
  configureSshTarget(target);

  const cloud: CloudOrchestrator = {
    cloudName: "ssh",
    cloudLabel: "SSH VM",
    runner: {
      runServer,
      uploadFile,
      downloadFile,
    },
    async authenticate() {
      await promptSpawnNameShared("SSH target");
    },
    async promptSize() {},
    async createServer(_name: string) {
      return {
        ip: target.host,
        user: target.user,
        cloud: "ssh",
        metadata: {
          ssh_port: String(target.port),
        },
      };
    },
    getServerName,
    waitForReady,
    interactiveSession,
    getConnectionInfo,
  };

  await runOrchestration(cloud, agent, agentName);
}

main().catch((err) => {
  process.stderr.write(`\x1b[0;31mFatal: ${getErrorMessage(err)}\x1b[0m\n`);
  process.exit(1);
});
