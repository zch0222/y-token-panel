import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

/**
 * ~/.kimi-code/config.toml 的读写层。
 *
 * 文件结构以本机 Kimi Code Desktop 与 cc-switch src-tauri/src/kimi_config.rs
 * 为准：顶层 default_model 等裸键在前，其后是 [providers.<id>] / [models.<alias>]
 * 表组（各自可再带子表，如 .oauth / .overrides / .custom_headers），以及
 * [thinking]、[secondary_model]、[services.<name>] 等独立表。
 *
 * 写入不整文件序列化：参照 kimi_config.rs 的 write()（toml_edit 保注释思路），
 * 把原文按表头切成区块，只重写「受管前缀」（providers / models / services /
 * thinking / secondary_model）中发生变化的条目与顶层 default_model，其余区块
 * （含注释、空行与一切不认识的小节）逐字节保留。
 */

export type TomlValue = Record<string, unknown>;

/** 受管的表组前缀：[providers.<id>] / [models.<alias>] / [services.<name>]。 */
const TABLE_GROUP_PREFIXES = ["providers", "models", "services"] as const;
/** 受管的独立表：[thinking] / [secondary_model]（含其子表）。 */
const SINGLE_TABLE_PREFIXES = ["thinking", "secondary_model"] as const;
/** 顶层（表前区域）里受管的裸键仅 default_model；default_provider 归 Kimi 自己管，不动。 */

function isTable(value: unknown): value is TomlValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseKcodeToml(text: string): TomlValue {
  const document: unknown = parseToml(text);
  if (!isTable(document)) {
    throw new Error("Invalid Kimi Code TOML configuration");
  }
  for (const key of ["providers", "models"]) {
    const section = document[key];
    if (section !== undefined && !isTable(section)) {
      throw new Error("Kimi Code providers and models must be objects");
    }
  }
  return document;
}

// ── 原文切块 ─────────────────────────────────────────────────

interface TableChunk {
  kind: "table";
  /** [a.b.c] 的段（已按 TOML 键规则拆引号）。 */
  segments: string[];
  /** 是否为 [[a.b]] 数组表。 */
  array: boolean;
  startLine: number;
  endLine: number;
}

interface TriviaChunk {
  kind: "trivia";
  startLine: number;
  endLine: number;
}

/**
 * 切块规则：表头行开始一个 table 区块，到「下一个表头前的空白/注释尾巴」为止；
 * 那截尾巴单独成 trivia 区块（文件级注释随块保留）。首个表头之前的行全部归
 * preamble（顶层裸键 + 头部注释）。
 */
function scanChunks(lines: string[]): {
  preambleLines: string[];
  chunks: Array<TableChunk | TriviaChunk>;
} {
  const headerAt: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isTomlTableHeader(lines[i])) headerAt.push(i);
  }
  const preambleEnd = headerAt[0] ?? lines.length;
  const preambleLines = lines.slice(0, preambleEnd);

  const chunks: Array<TableChunk | TriviaChunk> = [];
  for (let i = 0; i < headerAt.length; i += 1) {
    const start = headerAt[i];
    const next = i + 1 < headerAt.length ? headerAt[i + 1] : lines.length;
    // 区块内容到最后一行非空白、非注释行为止；剩余尾巴进 trivia。
    let contentEnd = next;
    while (
      contentEnd > start + 1 &&
      isTriviaLine(lines[contentEnd - 1])
    ) {
      contentEnd -= 1;
    }
    chunks.push({
      kind: "table",
      segments: splitTomlKey(headerKeyText(lines[start])),
      array: lines[start].trimStart().startsWith("[["),
      startLine: start,
      endLine: contentEnd,
    });
    if (contentEnd < next) {
      chunks.push({ kind: "trivia", startLine: contentEnd, endLine: next });
    }
  }
  return { preambleLines, chunks };
}

function isTomlTableHeader(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || trimmed.startsWith("[[")) {
    return trimmed.startsWith("[[") && trimmed.endsWith("]]");
  }
  return trimmed.endsWith("]");
}

function headerKeyText(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith("[[")) return trimmed.slice(2, -2);
  return trimmed.slice(1, -1);
}

function isTriviaLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === "" || trimmed.startsWith("#");
}

/** 按 TOML 键规则拆分 a."b.c".d：引号内的点不分段，引号转义按基本串/字面串处理。 */
export function splitTomlKey(raw: string): string[] {
  const segments: string[] = [];
  let index = 0;
  const text = raw;
  const skipWs = () => {
    while (index < text.length && (text[index] === " " || text[index] === "\t")) {
      index += 1;
    }
  };
  while (index < text.length) {
    skipWs();
    let segment: string;
    if (text[index] === '"' || text[index] === "'") {
      const quote = text[index];
      index += 1;
      let value = "";
      while (index < text.length && text[index] !== quote) {
        if (quote === '"' && text[index] === "\\") {
          value += text[index] + (text[index + 1] ?? "");
          index += 2;
          continue;
        }
        value += text[index];
        index += 1;
      }
      index += 1; // 收尾引号
      segment = value;
    } else {
      const start = index;
      while (index < text.length && text[index] !== ".") index += 1;
      segment = text.slice(start, index).trim();
    }
    segments.push(segment);
    skipWs();
    if (text[index] === ".") index += 1;
  }
  return segments;
}

// ── preamble（顶层裸键区）编辑 ────────────────────────────────

/** 找到一行里不在引号内的首个 =。 */
function unquotedEquals(line: string): number {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") return -1;
    else if (ch === "=") return i;
  }
  return -1;
}

function bareKeySegments(line: string): string[] | undefined {
  const eq = unquotedEquals(line);
  if (eq <= 0) return undefined;
  const segments = splitTomlKey(line.slice(0, eq));
  return segments.length > 0 ? segments : undefined;
}

/** inline 表/数组可能跨行；按花括号/方括号深度吞掉整条语句。 */
function statementEnd(lines: string[], start: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      if (quote) {
        if (ch === "\\" && quote === '"') {
          j += 1;
          continue;
        }
        if (ch === quote) quote = undefined;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "#") break;
      else if (ch === "{" || ch === "[") depth += 1;
      else if (ch === "}" || ch === "]") depth -= 1;
    }
    if (depth <= 0) return i + 1;
  }
  return lines.length;
}

function serializeKeyValue(key: string, value: unknown): string {
  return stringifyToml({ [key]: value }).trim();
}

// ── 深比较（TOML 值域：string/number/bool/array/object/Date） ──

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqual((a as TomlValue)[key], (b as TomlValue)[key]),
    )
  );
}

// ── 序列化受管条目 ────────────────────────────────────────────

function serializeGroupItem(
  prefix: string,
  key: string,
  value: unknown,
): string {
  return stringifyToml({ [prefix]: { [key]: value } }).trim();
}

function serializeSingleTable(prefix: string, value: unknown): string {
  return stringifyToml({ [prefix]: value }).trim();
}

/**
 * 手术式写回：before / after 是 smol-toml 解析出的整棵文档。
 * 只重写发生变化的受管条目（providers / models / services / thinking /
 * secondary_model）与顶层 default_model；注释、空行、其他小节原样保留。
 * 前缀若出现 [[数组表]] 或 preamble 内联写法，该前缀整段重序列化，避免与
 * 新写的标准表混排成非法 TOML。
 */
export function spliceKcodeToml(
  original: string,
  before: TomlValue,
  after: TomlValue,
): string {
  const managedPrefixes = [...TABLE_GROUP_PREFIXES, ...SINGLE_TABLE_PREFIXES];
  const changed = new Set(
    managedPrefixes.filter(
      (prefix) => !deepEqual(before[prefix], after[prefix]),
    ),
  );
  const lines = original.split(/\r?\n/);
  const { preambleLines, chunks } = scanChunks(lines);
  const blocks: string[] = [];

  // ── preamble：default_model 增删改 + 受管前缀的内联键摘除。
  const defaultChanged = !deepEqual(before["default_model"], after["default_model"]);
  const preambleOut: string[] = [];
  let defaultSeen = false;
  for (let i = 0; i < preambleLines.length; ) {
    const line = preambleLines[i];
    const segments = bareKeySegments(line);
    const end = segments ? statementEnd(preambleLines, i) : i + 1;
    const first = segments?.[0];
    if (first === "default_model") {
      defaultSeen = true;
      if (!defaultChanged) {
        preambleOut.push(...preambleLines.slice(i, end));
      } else if (after["default_model"] !== undefined) {
        preambleOut.push(serializeKeyValue("default_model", after["default_model"]));
      }
    } else if (first !== undefined && changed.has(first as never)) {
      // 内联写法（如 providers = {}）摘除：该前缀以标准表重写。
    } else {
      preambleOut.push(...preambleLines.slice(i, end));
    }
    i = end;
  }
  if (!defaultSeen && after["default_model"] !== undefined) {
    // 顶层裸键只能出现在首个表之前，补到 preamble 末尾。
    preambleOut.push(serializeKeyValue("default_model", after["default_model"]));
  }
  const preambleText = preambleOut.join("\n").trimEnd();
  if (preambleText) blocks.push(preambleText);

  // ── 表区块逐条裁决。
  const emittedItems = new Map<string, Set<string | undefined>>();
  const emitPos = new Map<string, number>(); // 该前缀最后一次吐出的块下标
  const firstSeenPos = new Map<string, number>(); // 该前缀首个区块的位置（forceAll 用）
  const forceAll = new Set<string>();
  for (const chunk of chunks) {
    if (
      chunk.kind === "table" &&
      chunk.array &&
      changed.has(chunk.segments[0] as never)
    ) {
      // 数组表与标准表混排非法：该前缀整段按 after 重序列化。
      forceAll.add(chunk.segments[0]);
    }
  }

  const markEmitted = (prefix: string, itemKey: string | undefined) => {
    let set = emittedItems.get(prefix);
    if (!set) {
      set = new Set();
      emittedItems.set(prefix, set);
    }
    set.add(itemKey);
    emitPos.set(prefix, blocks.length);
  };

  for (const chunk of chunks) {
    const text = lines.slice(chunk.startLine, chunk.endLine).join("\n").trimEnd();
    if (chunk.kind === "trivia") {
      if (text) blocks.push(text);
      continue;
    }
    const [prefix, itemKey] = chunk.segments;
    if (!changed.has(prefix as never)) {
      blocks.push(text);
      continue;
    }
    if (!firstSeenPos.has(prefix)) firstSeenPos.set(prefix, blocks.length);
    if (forceAll.has(prefix)) continue; // 整段重排，不保留任何原文区块。
    if ((SINGLE_TABLE_PREFIXES as readonly string[]).includes(prefix)) {
      // 单表整体一次出清：首个区块处整表重排（含其子表），其余区块不再发。
      if (!emittedItems.get(prefix)?.size) {
        const value = after[prefix];
        if (value !== undefined) {
          blocks.push(serializeSingleTable(prefix, value));
        }
        markEmitted(prefix, undefined);
      }
      continue;
    }
    if (itemKey === undefined) {
      // 裸 [providers] 父表：保留（可能带直属标量；条目另以子表编排）。
      blocks.push(text);
      markEmitted(prefix, undefined);
      continue;
    }
    const afterSection = after[prefix] as TomlValue | undefined;
    if (afterSection === undefined || !(itemKey in afterSection)) {
      continue; // 条目被删除：其全部区块（含子表）都不发。
    }
    if (deepEqual((before[prefix] as TomlValue | undefined)?.[itemKey], afterSection[itemKey])) {
      // 未变条目：每个区块（父表与子表）都逐字节保留。
      blocks.push(text);
      markEmitted(prefix, itemKey);
      continue;
    }
    if (emittedItems.get(prefix)?.has(itemKey)) {
      continue; // 已变条目已在首个区块整体重序列化，子表区块不再发。
    }
    blocks.push(serializeGroupItem(prefix, itemKey, afterSection[itemKey]));
    markEmitted(prefix, itemKey);
  }

  // ── 新增条目：排到各自前缀最后一块的后面；没有区块的前缀按规范顺序补到文末。
  const insertions: { index: number; order: number; rendered: string[] }[] = [];
  managedPrefixes.forEach((prefix, order) => {
    if (!changed.has(prefix as never) && !forceAll.has(prefix)) return;
    const section = after[prefix];
    if (section === undefined) return;
    const rendered: string[] = [];
    if ((SINGLE_TABLE_PREFIXES as readonly string[]).includes(prefix)) {
      if (!emittedItems.get(prefix)?.size) {
        rendered.push(serializeSingleTable(prefix, section));
      }
    } else if (isTable(section)) {
      for (const [itemKey, value] of Object.entries(section)) {
        if (!emittedItems.get(prefix)?.has(itemKey) && isTable(value)) {
          rendered.push(serializeGroupItem(prefix, itemKey, value));
        }
      }
    }
    if (rendered.length) {
      insertions.push({
        index: emitPos.get(prefix) ?? firstSeenPos.get(prefix) ?? blocks.length,
        order,
        rendered,
      });
    }
  });
  // 倒序 splice 防索引漂移；同位置时靠后的前缀先插，落位后仍按规范顺序。
  insertions
    .sort((a, b) => b.index - a.index || b.order - a.order)
    .forEach(({ index, rendered }) => blocks.splice(index, 0, ...rendered));

  return `${blocks.filter((block) => block.trim() !== "").join("\n\n")}\n`;
}
