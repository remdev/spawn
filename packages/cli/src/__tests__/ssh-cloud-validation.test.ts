import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { isString } from "@openrouter/spawn-shared";
import { _resetCacheForTesting } from "../manifest";
import { createConsoleMocks, restoreMocks } from "./test-helpers";

const { cmdRunHeadless } = await import("../commands/index.js");
const { validateSshTargetOpts } = await import("../ssh/ssh.js");

const manifestWithSsh = {
  agents: {
    claude: {
      name: "Claude Code",
      description: "AI coding assistant",
      url: "https://claude.ai",
      install: "npm install -g claude",
      launch: "claude",
      env: {
        ANTHROPIC_API_KEY: "test",
      },
    },
  },
  clouds: {
    ssh: {
      name: "Any SSH VM",
      description: "Bring your own VM over SSH",
      price: "Varies",
      url: "https://github.com/OpenRouterTeam/spawn/tree/main/sh/ssh",
      type: "bring-your-own",
      auth: "none",
      provision_method: "none",
      exec_method: "ssh/scp",
      interactive_method: "ssh -t",
    },
  },
  matrix: {
    "ssh/claude": "implemented",
  },
};

describe("ssh cloud validation", () => {
  let consoleMocks: ReturnType<typeof createConsoleMocks>;
  let originalFetch: typeof global.fetch;
  let processExitSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    consoleMocks = createConsoleMocks();
    originalFetch = global.fetch;
    processExitSpy = spyOn(process, "exit").mockImplementation((_code?: number): never => {
      throw new Error("process.exit called");
    });
    _resetCacheForTesting();
    delete process.env.SPAWN_SSH_HOST;
    delete process.env.SPAWN_SSH_USER;
    delete process.env.SPAWN_SSH_PORT;
    delete process.env.SPAWN_SSH_AUTH;
    delete process.env.SPAWN_SSH_PASSWORD;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    processExitSpy.mockRestore();
    restoreMocks(consoleMocks.log, consoleMocks.error);
    delete process.env.SPAWN_SSH_HOST;
    delete process.env.SPAWN_SSH_USER;
    delete process.env.SPAWN_SSH_PORT;
    delete process.env.SPAWN_SSH_AUTH;
    delete process.env.SPAWN_SSH_PASSWORD;
  });

  it("cmdRunHeadless returns validation error when ssh host is missing", async () => {
    global.fetch = mock(async (url: string | URL | Request) => {
      const urlStr = isString(url) ? url : url instanceof URL ? url.href : url.url;
      if (urlStr.includes("manifest.json")) {
        return new Response(JSON.stringify(manifestWithSsh));
      }
      return new Response("#!/bin/bash\nexit 0");
    });

    await expect(
      cmdRunHeadless("claude", "ssh", {
        outputFormat: "json",
      }),
    ).rejects.toThrow("process.exit called");

    expect(processExitSpy).toHaveBeenCalledWith(3);
    const jsonCalls = consoleMocks.log.mock.calls.flat().filter((v) => isString(v) && v.includes("VALIDATION_ERROR"));
    expect(jsonCalls.length).toBeGreaterThan(0);
  });

  it("cmdRunHeadless returns validation error for invalid ssh port", async () => {
    process.env.SPAWN_SSH_HOST = "203.0.113.10";
    process.env.SPAWN_SSH_PORT = "70000";
    global.fetch = mock(async () => new Response(JSON.stringify(manifestWithSsh)));

    await expect(
      cmdRunHeadless("claude", "ssh", {
        outputFormat: "json",
      }),
    ).rejects.toThrow("process.exit called");

    expect(processExitSpy).toHaveBeenCalledWith(3);
  });

  it("validateSshTargetOpts applies defaults for user/port", () => {
    const parsed = validateSshTargetOpts({
      host: "example.com",
    });

    expect(parsed.host).toBe("example.com");
    expect(parsed.user).toBe("root");
    expect(parsed.port).toBe(22);
  });

  it("validateSshTargetOpts throws for invalid port", () => {
    expect(() =>
      validateSshTargetOpts({
        host: "203.0.113.10",
        user: "ubuntu",
        port: "0",
      }),
    ).toThrow("Expected integer 1-65535");
  });
});
