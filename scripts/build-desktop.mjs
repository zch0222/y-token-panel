import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  throw new Error(`Desktop builds require Node.js 22.18 or newer. Found ${process.version}.`);
}

const root = join(import.meta.dirname, "..");
const server = join(root, "src-tauri", "resources", "server");

async function nodeLicense() {
  if (process.env.NODE_LICENSE_PATH) return readFileSync(process.env.NODE_LICENSE_PATH);
  const nodeDir = dirname(process.execPath);
  for (const path of [join(nodeDir, "LICENSE"), join(nodeDir, "..", "LICENSE")]) {
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    if (text.includes("Node.js contributors")) return text;
  }

  // The Windows MSI may omit the license alongside node.exe.
  const url = `https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (!text.includes("Node.js contributors")) throw new Error("Unexpected license content");
    return text;
  } catch (cause) {
    throw new Error(`Cannot download ${url}. Set NODE_LICENSE_PATH for offline builds.`, { cause });
  }
}

const license = await nodeLicense();
const env = { ...process.env, Y_TOKEN_PANEL_DESKTOP_BUILD: "1" };
delete env.NEXT_DIST_DIR;
execFileSync(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build"], {
  cwd: root,
  env,
  stdio: "inherit",
});

mkdirSync(server, { recursive: true });
if (realpathSync(server) !== server) throw new Error(`Refusing to clean redirected path: ${server}`);
rmSync(server, { recursive: true, force: true });

// Materialize Windows junctions and omit traced local settings and private data.
const options = {
  recursive: true,
  dereference: true,
  filter: (file) => !/^(?:\.env|\.data$)|\.(?:test|spec)\.tsx?$/i.test(basename(file)),
};
// Next's file traces can include unrelated parts of the build machine's workspace.
for (const path of [".next", "server.js", "node_modules", "package.json"]) {
  cpSync(join(root, ".next/standalone", path), join(server, path), options);
}

// Next omits static assets and cannot trace the worker's dynamic TypeScript imports.
for (const path of [".next/static", "public", "src/lib"]) {
  cpSync(join(root, path), join(server, path), options);
}
const node = join(server, process.platform === "win32" ? "node.exe" : "node");
copyFileSync(process.execPath, node);
if (process.platform !== "win32") chmodSync(node, 0o755);
writeFileSync(join(server, "NODE-LICENSE"), license);
