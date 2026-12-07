import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { antigravityRoots } from "@/lib/antigravity";
import { claudeSource } from "@/lib/claude";
import { codeBuddySource } from "@/lib/codebuddy";
import { codexRoot } from "@/lib/codex";
import { dshSource } from "@/lib/dsh";
import { kcodeRoot } from "@/lib/kcode";
import { resolveOpenCodeDatabasePath, resolveOpenCodeDataDir } from "@/lib/opencode";
import { resolvePiDesktopSessionsDir } from "@/lib/pi-desktop";
import { qoderSource } from "@/lib/qoder";
import { workBuddySource } from "@/lib/workbuddy";
import { resolveDevinDatabasePath } from "@/lib/devin";
import { resolveZcodeDatabasePath } from "@/lib/zcode";
import { stepCodeAgentDir, stepCodeSessionRoot } from "@/lib/stepcode";

const ENV_KEYS = [
  "CODEBUDDY_DATA_DIR",
  "CODEBUDDY_CONFIG_DIR",
  "WORKBUDDY_DATA_DIR",
  "WORKBUDDY_CONFIG_DIR",
  "WORKBUDDY_INSTANCE_NUMBER",
  "QODER_DATA_DIR",
  "QODERCN_CONFIG_DIR",
  "QODERCN_CLI_HOME",
  "QODERCN_CONFIG_DIR_NAME",
  "DSH_HOME",
  "ZCODE_DATA_DIR",
  "ZCODE_SESSION_DB_PATH",
  "ZCODE_SESSION_DB",
  "OPENCODE_DATA_DIR",
  "OPENCODE_DB",
  "XDG_DATA_HOME",
  "KIMI_CODE_HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "ANTIGRAVITY_DATA_DIR",
  "PI_DESKTOP_DATA_DIR",
  "PI_DESKTOP_DEV",
  "DEVIN_DATA_DIR",
  "DEVIN_SESSIONS_DIR",
  "DEVIN_CONFIG_HOME",
  "DEVIN_SESSION_STORE",
  "STEPCODE_CONFIG_DIR",
  "STEP_CODING_AGENT_DIR",
  "STEP_CODING_AGENT_SESSION_DIR",
] as const;
const original = new Map<string, string | undefined>();
const temporaryRoots: string[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) {
    if (!original.has(key)) original.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function temporaryHome(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "y-token-harness-paths-"));
  temporaryRoots.push(root);
  return root;
}

describe("Harness 配置路径与本机实现一致", () => {
  it("CodeBuddy CONFIG_DIR 是配置根且空白按未设置，DATA_DIR 才是 projects 直接覆盖", () => {
    process.env.CODEBUDDY_CONFIG_DIR = "   ";
    expect(codeBuddySource()).toBe(path.join(homedir(), ".codebuddy", "projects"));
    process.env.CODEBUDDY_CONFIG_DIR = "/data/codebuddy-home";
    expect(codeBuddySource()).toBe(path.join(path.resolve("/data/codebuddy-home"), "projects"));
    process.env.CODEBUDDY_DATA_DIR = "/data/projects-only";
    expect(codeBuddySource()).toBe(path.resolve("/data/projects-only"));
  });

  it("WorkBuddy 只认 WORKBUDDY_DATA_DIR / WORKBUDDY_CONFIG_DIR，不把 INSTANCE_NUMBER 当目录后缀，也不串读 CODEBUDDY_CONFIG_DIR", () => {
    process.env.WORKBUDDY_INSTANCE_NUMBER = "2";
    process.env.CODEBUDDY_CONFIG_DIR = "/data/codebuddy-home";
    expect(workBuddySource()).toBe(path.join(homedir(), ".workbuddy", "projects"));
    process.env.WORKBUDDY_CONFIG_DIR = "  /data/workbuddy-custom  ";
    expect(workBuddySource()).toBe(path.join(path.resolve("/data/workbuddy-custom"), "projects"));
    process.env.WORKBUDDY_DATA_DIR = "  /data/workbuddy-data  ";
    expect(workBuddySource()).toBe(path.join(path.resolve("/data/workbuddy-data"), "projects"));
  });

  it("Qoder CN 对齐 WV/pxt 与 SDK Na/Te：CONFIG_DIR 是完整根，CLI_HOME 拼接 CONFIG_DIR_NAME", () => {
    process.env.QODERCN_CLI_HOME = "/data/qoder-cli";
    expect(qoderSource()).toBe(
      path.join(path.resolve("/data/qoder-cli"), ".qoder-cn", "projects"),
    );
    process.env.QODERCN_CONFIG_DIR_NAME = ".qoder-enterprise";
    expect(qoderSource()).toBe(
      path.join(path.resolve("/data/qoder-cli"), ".qoder-enterprise", "projects"),
    );
    process.env.QODERCN_CONFIG_DIR_NAME = "../bad";
    expect(() => qoderSource()).toThrow(/QODERCN_CONFIG_DIR_NAME/);
    process.env.QODERCN_CONFIG_DIR = "/data/qoder-config";
    expect(qoderSource()).toBe(path.join(path.resolve("/data/qoder-config"), "projects"));
    process.env.QODER_DATA_DIR = "/data/qoder-projects";
    expect(qoderSource()).toBe(path.resolve("/data/qoder-projects"));
  });

  it("DSH 忽略空白 HOME，并按官方范围展开波浪号", () => {
    process.env.DSH_HOME = "   ";
    expect(dshSource()).toBe(path.join(homedir(), ".dsh", "sessions"));
    process.env.DSH_HOME = "~/dsh-custom";
    expect(dshSource()).toBe(path.join(homedir(), "dsh-custom", "sessions"));
    process.env.DSH_HOME = "~other/dsh";
    expect(dshSource()).toBe(path.resolve("~other/dsh", "sessions"));
  });

  it("KCode、Claude 与 Codex 共享根目录解析并覆盖各自环境变量", () => {
    process.env.KIMI_CODE_HOME = "   ";
    expect(kcodeRoot()).toBe(path.join(homedir(), ".kimi-code"));
    process.env.KIMI_CODE_HOME = "~/kimi-custom";
    expect(kcodeRoot()).toBe(path.join(homedir(), "kimi-custom"));

    expect(claudeSource()).toBe(path.join(homedir(), ".claude", "projects"));
    process.env.CLAUDE_CONFIG_DIR = "/data/claude-acc";
    expect(claudeSource()).toBe(path.join(path.resolve("/data/claude-acc"), "projects"));

    expect(codexRoot()).toBe(path.join(homedir(), ".codex"));
    process.env.CODEX_HOME = "/data/codex-custom";
    expect(codexRoot()).toBe(path.resolve("/data/codex-custom"));
  });

  it("Antigravity 默认同时尝试 IDE 与 CLI 根，面板 DATA_DIR 覆盖为单一根", () => {
    expect(antigravityRoots()).toEqual([
      path.join(homedir(), ".gemini", "antigravity"),
      path.join(homedir(), ".gemini", "antigravity-cli"),
    ]);
    process.env.ANTIGRAVITY_DATA_DIR = "  /data/antigravity-data  ";
    expect(antigravityRoots()).toEqual([path.resolve("/data/antigravity-data")]);
    process.env.ANTIGRAVITY_DATA_DIR = "   ";
    expect(antigravityRoots()).toEqual([
      path.join(homedir(), ".gemini", "antigravity"),
      path.join(homedir(), ".gemini", "antigravity-cli"),
    ]);
  });

  it("ZCode 面板 DATA_DIR 优先于官方会话库配置", async () => {
    process.env.ZCODE_DATA_DIR = "/data/zcode-root";
    process.env.ZCODE_SESSION_DB_PATH = "/data/elsewhere.sqlite";
    await expect(resolveZcodeDatabasePath()).resolves.toBe(
      path.join(path.resolve("/data/zcode-root"), "cli", "db", "db.sqlite"),
    );
  });

  it("ZCode 对齐 zcode.cjs：支持 ~/、绝对路径与相对路径，后出现变量覆盖前一个，空串回退", async () => {
    process.env.ZCODE_SESSION_DB_PATH = "~/zcode-custom/db.sqlite";
    await expect(resolveZcodeDatabasePath()).resolves.toBe(
      path.join(homedir(), "zcode-custom", "db.sqlite"),
    );
    process.env.ZCODE_SESSION_DB_PATH = "relative/db.sqlite";
    await expect(resolveZcodeDatabasePath()).resolves.toBe(
      path.resolve("relative/db.sqlite"),
    );
    await expect(
      resolveZcodeDatabasePath({
        env: {
          ZCODE_SESSION_DB_PATH: "/data/primary.sqlite",
          ZCODE_SESSION_DB: "/data/legacy-override.sqlite",
        },
      }),
    ).resolves.toBe(path.resolve("/data/legacy-override.sqlite"));
  });

  it("ZCode 从 cli/config.json 读取 storage.sessionDbPath，损坏或类型非法时静默回退默认库", async () => {
    const home = await temporaryHome();
    const configDir = path.join(home, ".zcode", "cli");
    await mkdir(configDir, { recursive: true });
    await writeFile(
      path.join(configDir, "config.json"),
      JSON.stringify({ storage: { sessionDbPath: "~/custom-zcode/db.sqlite" } }),
    );
    await expect(resolveZcodeDatabasePath({ homeDir: home, env: {} })).resolves.toBe(
      path.join(home, "custom-zcode", "db.sqlite"),
    );

    // Env 为空串时不覆盖 User 层（对齐 zcode.cjs ConfigStore 仅在非空时 set）。
    await expect(
      resolveZcodeDatabasePath({
        homeDir: home,
        env: { ZCODE_SESSION_DB_PATH: "" },
      }),
    ).resolves.toBe(path.join(home, "custom-zcode", "db.sqlite"));

    // JSON 损坏或 schema 不合法时对齐 loadFileConfig（Zve），捕获并回退默认库而不抛错。
    await writeFile(path.join(configDir, "config.json"), "{ invalid json");
    await expect(resolveZcodeDatabasePath({ homeDir: home, env: {} })).resolves.toBe(
      path.join(home, ".zcode", "cli", "db", "db.sqlite"),
    );

    await writeFile(
      path.join(configDir, "config.json"),
      JSON.stringify({ storage: { sessionDbPath: 123 } }),
    );
    await expect(resolveZcodeDatabasePath({ homeDir: home, env: {} })).resolves.toBe(
      path.join(home, ".zcode", "cli", "db", "db.sqlite"),
    );
  });

  it("ZCode 缺少配置文件或空配置时使用默认库", async () => {
    const home = await temporaryHome();
    await expect(resolveZcodeDatabasePath({ homeDir: home, env: {} })).resolves.toBe(
      path.join(home, ".zcode", "cli", "db", "db.sqlite"),
    );
    const configDir = path.join(home, ".zcode", "cli");
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(configDir, "config.json"), JSON.stringify({ storage: {} }));
    await expect(resolveZcodeDatabasePath({ homeDir: home, env: {} })).resolves.toBe(
      path.join(home, ".zcode", "cli", "db", "db.sqlite"),
    );
  });

  it("Devin：Windows 对齐 devin.exe（%APPDATA%/DEVIN_CONFIG_HOME 根），macOS/Linux 对齐 XDG 数据目录", () => {
    // Windows 默认：appData 注入的根（实机为 %APPDATA%\devin）。
    expect(
      resolveDevinDatabasePath({
        env: {},
        homeDir: "C:\\Users\\tester",
        appDataDir: "C:\\Users\\tester\\AppData\\Roaming",
        platform: "win32",
      }),
    ).toBe(path.join("C:\\Users\\tester\\AppData\\Roaming", "devin", "cli", "sessions.db"));

    // macOS/Linux 默认 ~/.local/share/devin（官方 troubleshooting 文档与本机
    // macOS 实测库位置），非 ~/Library/Application Support。
    expect(
      resolveDevinDatabasePath({ env: {}, homeDir: "/Users/tester", platform: "darwin" }),
    ).toBe(path.join("/Users/tester", ".local", "share", "devin", "cli", "sessions.db"));

    // 官方 DEVIN_SESSIONS_DIR 直接指向含 sessions.db 的目录。
    process.env.DEVIN_SESSIONS_DIR = "  /data/devin-sessions  ";
    expect(resolveDevinDatabasePath()).toBe(
      path.join(path.resolve("/data/devin-sessions"), "sessions.db"),
    );
    delete process.env.DEVIN_SESSIONS_DIR;

    // 官方 DEVIN_CONFIG_HOME 只覆盖 Windows 根（仅 devin.exe 字符表有该变量）。
    process.env.DEVIN_CONFIG_HOME = "/data/devin-config";
    expect(resolveDevinDatabasePath({ platform: "win32" })).toBe(
      path.join(path.resolve("/data/devin-config"), "cli", "sessions.db"),
    );
    expect(
      resolveDevinDatabasePath({ env: {}, homeDir: "/Users/tester", platform: "darwin" }),
    ).toBe(path.join("/Users/tester", ".local", "share", "devin", "cli", "sessions.db"));
    delete process.env.DEVIN_CONFIG_HOME;

    // 面板专用 DEVIN_DATA_DIR 优先级最高（对齐 ZCODE_DATA_DIR 约定）。
    process.env.DEVIN_DATA_DIR = "/data/devin-root";
    expect(resolveDevinDatabasePath()).toBe(
      path.join(path.resolve("/data/devin-root"), "cli", "sessions.db"),
    );
  });

  it("StepCode 对齐 agent/session 目录解析，空白忽略并支持波浪号", () => {
    process.env.STEPCODE_CONFIG_DIR = "   ";
    expect(stepCodeSessionRoot({ env: {}, homeDir: "/home/tester" })).toBe(
      path.join("/home/tester", ".stepcode", "agent", "sessions"),
    );
    process.env.STEPCODE_CONFIG_DIR = ".stepcode-dev";
    expect(stepCodeAgentDir({ homeDir: "/home/tester" })).toBe(
      path.join("/home/tester", ".stepcode-dev", "agent"),
    );
    process.env.STEP_CODING_AGENT_DIR = "~/stepcode-agent";
    expect(stepCodeAgentDir({ homeDir: "/home/tester" })).toBe(
      path.join("/home/tester", "stepcode-agent"),
    );
    process.env.STEP_CODING_AGENT_SESSION_DIR = "  /data/stepcode-sessions  ";
    expect(stepCodeSessionRoot({ homeDir: "/home/tester" })).toBe(
      path.resolve("/data/stepcode-sessions"),
    );
  });

  it("OpenCode 对齐官方 xdg-basedir 与 OPENCODE_DB，面板 DATA_DIR 只覆盖数据根", () => {
    expect(resolveOpenCodeDataDir()).toBe(path.join(homedir(), ".local", "share", "opencode"));
    expect(resolveOpenCodeDatabasePath()).toBe(
      path.join(homedir(), ".local", "share", "opencode", "opencode.db"),
    );

    process.env.XDG_DATA_HOME = "/data/xdg";
    expect(resolveOpenCodeDataDir()).toBe(path.join("/data/xdg", "opencode"));
    expect(resolveOpenCodeDatabasePath()).toBe(path.join("/data/xdg", "opencode", "opencode.db"));

    // OPENCODE_DB 是官方覆盖项：相对路径基于数据目录，绝对路径直接使用。
    process.env.OPENCODE_DB = "nested/opencode-custom.db";
    expect(resolveOpenCodeDatabasePath()).toBe(
      path.resolve("/data/xdg/opencode/nested/opencode-custom.db"),
    );
    process.env.OPENCODE_DB = "/data/opencode-absolute.db";
    expect(resolveOpenCodeDatabasePath()).toBe(path.resolve("/data/opencode-absolute.db"));
    delete process.env.OPENCODE_DB;

    // 面板专用 OPENCODE_DATA_DIR 是数据目录本身，优先级高于 XDG。
    process.env.OPENCODE_DATA_DIR = "  /data/opencode-root  ";
    expect(resolveOpenCodeDataDir()).toBe(path.resolve("/data/opencode-root"));
    expect(resolveOpenCodeDatabasePath()).toBe(
      path.join(path.resolve("/data/opencode-root"), "opencode.db"),
    );
  });

  it("Pi Desktop 对齐 app resolveDataDir：env 覆盖、开发目录与默认根", async () => {
    await expect(resolvePiDesktopSessionsDir()).resolves.toBe(
      path.join(homedir(), ".pi-desktop", "sessions"),
    );
    process.env.PI_DESKTOP_DATA_DIR = "  /data/pi-data  ";
    await expect(resolvePiDesktopSessionsDir()).resolves.toBe(
      path.join(path.resolve("/data/pi-data"), "sessions"),
    );
    delete process.env.PI_DESKTOP_DATA_DIR;

    process.env.PI_DESKTOP_DEV = "1";
    await expect(resolvePiDesktopSessionsDir()).resolves.toBe(
      path.join(homedir(), ".pi-desktop-dev", "sessions"),
    );
    delete process.env.PI_DESKTOP_DEV;
  });

  it("Pi Desktop 跟随应用内迁移 storage-location.json，损坏 / 版本不符 / 相对路径时静默回退", async () => {
    const home = await temporaryHome();
    const appData = path.join(home, "appdata");
    const preferenceDir = path.join(appData, "PI-Desktop");
    await mkdir(preferenceDir, { recursive: true });
    const relocated = path.join(home, "relocated");
    const preference = path.join(preferenceDir, "storage-location.json");

    await writeFile(
      preference,
      JSON.stringify({ version: 1, roots: { data: relocated, browser: appData }, backups: [] }),
    );
    await expect(
      resolvePiDesktopSessionsDir({ env: {}, homeDir: home, appDataDir: appData }),
    ).resolves.toBe(path.join(relocated, "sessions"));

    // env 覆盖时忽略迁移偏好（对齐 app 的 overridden 分支）。
    await expect(
      resolvePiDesktopSessionsDir({
        env: { PI_DESKTOP_DATA_DIR: "/data/pi-override" },
        homeDir: home,
        appDataDir: appData,
      }),
    ).resolves.toBe(path.join(path.resolve("/data/pi-override"), "sessions"));

    await writeFile(preference, "{ invalid");
    await expect(
      resolvePiDesktopSessionsDir({ env: {}, homeDir: home, appDataDir: appData }),
    ).resolves.toBe(path.join(home, ".pi-desktop", "sessions"));

    await writeFile(preference, JSON.stringify({ version: 2, roots: { data: relocated } }));
    await expect(
      resolvePiDesktopSessionsDir({ env: {}, homeDir: home, appDataDir: appData }),
    ).resolves.toBe(path.join(home, ".pi-desktop", "sessions"));

    await writeFile(preference, JSON.stringify({ version: 1, roots: { data: "relative/data" } }));
    await expect(
      resolvePiDesktopSessionsDir({ env: {}, homeDir: home, appDataDir: appData }),
    ).resolves.toBe(path.join(home, ".pi-desktop", "sessions"));
  });
});
