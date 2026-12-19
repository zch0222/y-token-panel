import {
  Document,
  isAlias,
  isMap,
  isSeq,
  parseDocument,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import {
  DSH_DEFAULT_MODEL_ENTRY_ID,
  DSH_DEFAULT_MODEL_PLUGIN,
  DSH_PI_AI_ENTRY_ID,
  DSH_PI_AI_PLUGIN,
  type DshDefaultSelection,
  type DshPatchRecord,
} from "@/lib/harness-config/dsh-schema";

/**
 * $DSH_HOME/profiles/<profile>/cordis.patch.yml 的 YAML 读写层。
 *
 * DSH 的 profile patch 是顶层补丁列表：
 * - `- id: llm-pi-ai` / `config.providers: { <route>: <PiAiProviderProfile> }`
 *   （写在此处的第三方/自定义供应商，就是 DSH 模型页维护的同一段）
 * - `- id: agent-default-model` / `config: { provider, model, reasoningEffort? }`
 * - 其他 `- id:` 覆盖项、`- insert:` 行以及 `!!js` 表达式。
 *
 * 写入不重建整份 YAML：只在原 Document AST 上对发生变化的供应商/字段做最小替换。
 * - 其他配置行与其注释、`!!js` 标签原样保留；
 * - providers 字典里未变化的供应商节点（含内部注释与 `!!js`）逐节点保留；
 * - 被编辑供应商内部未变化的字段节点同样保留（只替换值真的变化的字段）；
 * - 仅真正被修改/删除的字段或数组（如 models）会按新值重写。
 * 因此「读取 → 改一个受管字段 → 保存」不会把未触碰的 `!!js baseURL` 退化成普通字符串。
 */

export type DshYamlDocument = Document;

export function isPlainRecord(value: unknown): value is DshPatchRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]),
    )
  );
}

export function parseDshPatchDocument(text: string): DshYamlDocument {
  const document = parseDocument(text);
  if (document.errors.length > 0) {
    throw new Error(
      document.errors.map((error) => error.message).join("; ") ||
        "Invalid cordis.patch.yml",
    );
  }
  if (document.contents !== null && !isSeq(document.contents)) {
    throw new Error("cordis.patch.yml 顶层必须是补丁数组（YAML 列表）");
  }
  return document;
}

export function dshPatchRows(document: DshYamlDocument): unknown {
  if (document.contents === null) return [];
  try {
    return document.toJS();
  } catch (error) {
    throw new Error(
      `无法解析 cordis.patch.yml 的值：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function ensurePatchSequence(document: DshYamlDocument): YAMLSeq {
  if (document.contents === null) {
    document.contents = document.createNode([]) as YAMLSeq;
  }
  if (!isSeq(document.contents)) {
    throw new Error("cordis.patch.yml 顶层必须是补丁数组（YAML 列表）");
  }
  return document.contents;
}

/** 同一 id 在 profile patch 里出现多次时，DSH 以最后一条为准。 */
function findLastRowIndex(document: DshYamlDocument, id: string): number {
  if (!isSeq(document.contents)) return -1;
  let found = -1;
  document.contents.items.forEach((item, index) => {
    if (isMap(item) && item.get("id") === id) found = index;
  });
  return found;
}

/**
 * 把一个普通映射节点的值同步成 next：只 set/delete 真正变化的键。
 * 未变化的值（包括带 `!!js` 标签的标量、带注释的嵌套节点）保持原 AST 节点不动。
 */
function syncMapNode(
  document: DshYamlDocument,
  node: YAMLMap,
  next: DshPatchRecord,
): void {
  const original = node.toJS(document) as unknown;
  const originalRecord = isPlainRecord(original) ? original : {};
  for (const [key, value] of Object.entries(next)) {
    if (!Object.prototype.hasOwnProperty.call(originalRecord, key)) {
      node.set(key, document.createNode(value));
      continue;
    }
    if (deepEqual(originalRecord[key], value)) continue;
    const existingNode = node.get(key, true);
    if (
      isPlainRecord(originalRecord[key]) &&
      isPlainRecord(value) &&
      isMap(existingNode)
    ) {
      syncMapNode(document, existingNode, value);
    } else {
      node.set(key, document.createNode(value));
    }
  }
  for (const key of Object.keys(originalRecord)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) node.delete(key);
  }
}

function requireRowMap(item: unknown): YAMLMap {
  if (!isMap(item)) {
    throw new Error("cordis.patch.yml 的补丁项必须是映射");
  }
  return item;
}

/**
 * 把 providers 字典写进 llm-pi-ai 覆盖行。
 * 行存在就只对 config.providers 做逐供应商/逐字段的 AST 同步；
 * 行不存在则在补丁列表末尾追加与 DSH 自身写出的相同形态的行。
 */
export function setDshProvidersInDocument(
  document: DshYamlDocument,
  providers: Record<string, unknown>,
): void {
  const index = findLastRowIndex(document, DSH_PI_AI_ENTRY_ID);
  if (index < 0) {
    ensurePatchSequence(document).add(
      document.createNode({
        id: DSH_PI_AI_ENTRY_ID,
        name: DSH_PI_AI_PLUGIN,
        config: { providers },
      }),
    );
    return;
  }
  const sequence = ensurePatchSequence(document);
  const item = requireRowMap(sequence.items[index]);
  const row = item.toJS(document) as Record<string, unknown>;
  const configNode = item.get("config", true);
  if (row.config === undefined || row.config === null) {
    item.set("config", document.createNode({ providers }));
    return;
  }
  if (!isMap(configNode)) {
    throw new Error("目标配置项的 config 必须是普通映射，面板不会重写无法理解的结构");
  }
  const current = configNode.toJS(document) as Record<string, unknown>;
  const providersNode = configNode.get("providers", true);
  if (current.providers === undefined || current.providers === null) {
    configNode.set("providers", document.createNode(providers));
    return;
  }
  if (!isMap(providersNode)) {
    throw new Error(
      "llm-pi-ai.config.providers 使用了别名、标签或非映射结构，为避免破坏原文，面板拒绝重写",
    );
  }
  syncMapNode(document, providersNode, providers);
}

/** 把默认模型选择写进 agent-default-model 覆盖行（只同步 provider / model / reasoningEffort）。 */
export function setDshDefaultSelectionInDocument(
  document: DshYamlDocument,
  selection: DshDefaultSelection,
): void {
  const index = findLastRowIndex(document, DSH_DEFAULT_MODEL_ENTRY_ID);
  const config: DshPatchRecord = {
    provider: selection.provider,
    model: selection.model,
  };
  if (selection.reasoningEffort !== undefined) {
    config.reasoningEffort = selection.reasoningEffort;
  }
  if (index < 0) {
    ensurePatchSequence(document).add(
      document.createNode({
        id: DSH_DEFAULT_MODEL_ENTRY_ID,
        name: DSH_DEFAULT_MODEL_PLUGIN,
        config,
      }),
    );
    return;
  }
  const sequence = ensurePatchSequence(document);
  const item = requireRowMap(sequence.items[index]);
  const row = item.toJS(document) as Record<string, unknown>;
  const configNode = item.get("config", true);
  if (row.config === undefined || row.config === null) {
    item.set("config", document.createNode(config));
    return;
  }
  if (!isMap(configNode)) {
    throw new Error("agent-default-model 的 config 必须是普通映射，面板不会重写无法理解的结构");
  }
  syncMapNode(document, configNode, config);
}

export function renderDshPatchDocument(document: DshYamlDocument): string {
  return document.toString({ lineWidth: 0 });
}

const PLAIN_YAML_TAGS = new Set([
  "tag:yaml.org,2002:str",
  "tag:yaml.org,2002:int",
  "tag:yaml.org,2002:float",
  "tag:yaml.org,2002:bool",
  "tag:yaml.org,2002:null",
  "tag:yaml.org,2002:timestamp",
  "tag:yaml.org,2002:map",
  "tag:yaml.org,2002:seq",
]);

/** 节点里是否含 `!!js` 等自定义标签或 YAML 别名；这些节点不能安全地按 JS 值重写。 */
function hasDynamicYaml(node: unknown): boolean {
  if (node === null || node === undefined || typeof node !== "object") return false;
  if (isAlias(node)) return true;
  const tag = (node as { tag?: unknown }).tag;
  if (
    typeof tag === "string" &&
    tag !== "" &&
    !PLAIN_YAML_TAGS.has(tag)
  ) {
    return true;
  }
  if (isSeq(node)) return node.items.some((item) => hasDynamicYaml(item));
  if (isMap(node)) {
    return node.items.some(
      (pair) => hasDynamicYaml(pair.key) || hasDynamicYaml(pair.value),
    );
  }
  return false;
}

/**
 * 某个供应商的 AST 节点是否含 `!!js` 表达式/别名。
 * 这类配置只能由 DSH 在组合层求值，面板无法不丢语义地写回，编辑时明确拒绝；
 * 编辑其他供应商、删除它或改默认模型不受影响。
 */
export function dshProviderHasDynamicYaml(
  document: DshYamlDocument,
  id: string,
): boolean {
  const index = findLastRowIndex(document, DSH_PI_AI_ENTRY_ID);
  if (index < 0 || !isSeq(document.contents)) return false;
  const item = document.contents.items[index];
  if (!isMap(item)) return false;
  const configNode = item.get("config", true);
  if (!isMap(configNode)) return false;
  const providersNode = configNode.get("providers", true);
  if (!isMap(providersNode)) return false;
  if (!providersNode.has(id)) return false;
  return hasDynamicYaml(providersNode.get(id, true));
}

/** 新建空补丁文档（文件不存在时保存配置用）。 */
export function createEmptyDshPatchDocument(): DshYamlDocument {
  return parseDocument("[]\n");
}
