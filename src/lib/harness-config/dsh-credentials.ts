import "server-only";
import { readFile } from "node:fs/promises";
import { Document, isMap, parseDocument } from "yaml";
import { writeFileAtomic } from "@/lib/atomic-file";
import { withDshFileLock } from "@/lib/harness-config/dsh-lock";
import { dshCredentialsPath } from "@/lib/harness-config/dsh-paths";
import {
  DshConfigError,
  dshApiKeyDraftFailure,
  isDshCredentialRefName,
} from "@/lib/harness-config/dsh-schema";

/**
 * DSH 本机凭据库 `$DSH_HOME/.credentials.yaml` 的读写实现。
 *
 * 口径来自 dsh-credentials-local/src/index.ts 与 dsh-credentials/src/index.ts：
 * - 空文档（含仅注释）是空库；非空文档必须是 `version: 1`，refs / records 都得是映射。
 *   refs 是 POSIX 变量名 → 非空字符串；records 的键是 `<scope>/<id>`（两段均为小写
 *   字母数字连字符、字母开头），值只允许 kind=api-key（key? / env?）或 kind=grant（payload）。
 *   任何不符合文档都拒绝写入、只给出不含值的安全提示；旧版无 version 的扁平布局拒绝
 *   改写，交由 DSH 自己迁移或用户手工修复。
 * - 密钥字面量只放 refs；写 refs 时只改对应键，其余节点（含 records、注释、未知顶层键）
 *   由 YAML Document AST 原样保留。
 * - 与 DSH 相同，在 `<file>.lock` 跨进程写锁内重读 → 改 → 原子替换（0600）。
 */

const DOCUMENT_VERSION = 1;
const RECORD_KEY_SEGMENT = /^[a-z][a-z0-9-]*$/;

export interface DshCredentialStoreSnapshot {
  exists: boolean;
  refs: Record<string, string>;
  error?: string;
}

interface LoadedCredentialDocument {
  exists: boolean;
  text?: string;
  document?: Document;
  refs: Record<string, string>;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function yamlErrorPosition(error: { linePos?: Array<{ line: number }> }): string {
  const line = error.linePos?.[0]?.line;
  return typeof line === "number" && line > 0 ? `（第 ${line} 行）` : "";
}

function validCredentialKey(key: string): boolean {
  const segments = key.split("/");
  return (
    segments.length === 2 &&
    segments.every((segment) => RECORD_KEY_SEGMENT.test(segment))
  );
}

/**
 * DSH `assertJsonValue` 的只读对照：只接受能原样 JSON 往返的值，且诊断绝不引用值本身。
 * 本文件用 `intAsBigInt` 解析以保留未知顶层整数精度，所以 grant 里的 bigint 视为整数。
 */
function isJsonRoundTrippable(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "bigint") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.every((item) => isJsonRoundTrippable(item, seen));
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    return Object.values(value as Record<string, unknown>).every((item) =>
      isJsonRoundTrippable(item, seen),
    );
  } finally {
    seen.delete(value);
  }
}

function validateRefsSection(section: unknown): { refs: Record<string, string>; error?: string } {
  if (section === undefined || section === null) return { refs: {} };
  if (!isRecord(section)) return { refs: {}, error: "凭据文件的 refs 必须是映射" };
  const refs: Record<string, string> = {};
  for (const [name, value] of Object.entries(section)) {
    if (!isDshCredentialRefName(name)) {
      return { refs: {}, error: "凭据文件 refs 含非法引用名（须为 POSIX 环境变量名）" };
    }
    if (typeof value !== "string" || value.length === 0) {
      return {
        refs: {},
        error: `凭据文件 refs.${name} 必须是非空字符串`,
      };
    }
    refs[name] = value;
  }
  return { refs };
}

function validateRecordsSection(section: unknown): string | undefined {
  if (section === undefined || section === null) return undefined;
  if (!isRecord(section)) return "凭据文件的 records 必须是映射";
  for (const [key, value] of Object.entries(section)) {
    if (!validCredentialKey(key)) {
      return "凭据文件 records 含非法键（须为 <scope>/<id>，两段均为小写字母数字连字符）";
    }
    if (!isRecord(value)) return `凭据文件 record「${key}」必须是映射`;
    const fields = value as Record<string, unknown>;
    const kind = fields.kind;
    if (kind === "api-key") {
      for (const field of Object.keys(fields)) {
        if (!["kind", "key", "env"].includes(field)) {
          return `凭据文件 record「${key}」含未知字段「${field}」`;
        }
      }
      if (
        fields.key !== undefined &&
        (typeof fields.key !== "string" || fields.key.length === 0)
      ) {
        return `凭据文件 record「${key}」的 key 必须是非空字符串`;
      }
      if (fields.env !== undefined) {
        if (!isRecord(fields.env)) {
          return `凭据文件 record「${key}」的 env 必须是映射`;
        }
        for (const [name, envValue] of Object.entries(fields.env)) {
          if (!isDshCredentialRefName(name)) {
            return `凭据文件 record「${key}」的 env 含非法引用名`;
          }
          if (typeof envValue !== "string" || envValue.length === 0) {
            return `凭据文件 record「${key}」的 env.${name} 必须是非空字符串`;
          }
        }
      }
    } else if (kind === "grant") {
      for (const field of Object.keys(fields)) {
        if (!["kind", "payload"].includes(field)) {
          return `凭据文件 record「${key}」含未知字段「${field}」`;
        }
      }
      if (!Object.prototype.hasOwnProperty.call(fields, "payload")) {
        return `凭据文件 record「${key}」缺少 payload`;
      }
      if (!isJsonRoundTrippable(fields.payload)) {
        return `凭据文件 record「${key}」的 payload 无法 JSON 往返`;
      }
    } else if (kind === undefined) {
      return `凭据文件 record「${key}」缺少 kind`;
    } else {
      return `凭据文件 record「${key}」的 kind 不受支持（仅支持 api-key / grant）`;
    }
  }
  return undefined;
}

/**
 * 只读取 refs 供状态展示，并完整验证文档形状（含 records）；
 * 任何错误都只返回不含密钥片段的安全描述。
 */
function readCredentialDocument(text: string): LoadedCredentialDocument {
  const document = parseDocument(text, {
    prettyErrors: true,
    uniqueKeys: true,
    intAsBigInt: true,
  });
  if (document.errors.length > 0) {
    return {
      exists: true,
      refs: {},
      error: `凭据文件 YAML 解析失败${yamlErrorPosition(document.errors[0])}`,
    };
  }
  let root: unknown;
  try {
    root = document.toJS();
  } catch {
    return { exists: true, refs: {}, error: "凭据文件无法解析为 YAML 文档" };
  }
  if (root === null || root === undefined) {
    return { exists: true, text, document, refs: {} };
  }
  if (!isRecord(root)) {
    return { exists: true, refs: {}, error: "凭据文件顶层必须是映射" };
  }
  const keys = Object.keys(root);
  if (keys.length === 0) {
    return { exists: true, text, document, refs: {} };
  }
  if (!Object.prototype.hasOwnProperty.call(root, "version")) {
    return {
      exists: true,
      refs: {},
      error:
        "凭据文件缺少 version: 1（可能是 DSH 旧版扁平布局）；请先由 DSH 迁移或手工修复，面板不会改写",
    };
  }
  const version = root.version;
  const versionMatches =
    typeof version === "bigint"
      ? version === BigInt(DOCUMENT_VERSION)
      : version === DOCUMENT_VERSION;
  if (!versionMatches) {
    return {
      exists: true,
      refs: {},
      error: `不支持的凭据文件版本：${String(version)}（仅支持 version ${DOCUMENT_VERSION}）`,
    };
  }
  const refsResult = validateRefsSection(root.refs);
  if (refsResult.error !== undefined) {
    return { exists: true, refs: {}, error: refsResult.error };
  }
  const recordsError = validateRecordsSection(root.records);
  if (recordsError !== undefined) {
    return { exists: true, refs: {}, error: recordsError };
  }
  return { exists: true, text, document, refs: refsResult.refs };
}

async function loadCredentialDocument(): Promise<LoadedCredentialDocument> {
  let text: string;
  try {
    text = await readFile(dshCredentialsPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { exists: false, refs: {} };
    }
    throw error;
  }
  return readCredentialDocument(text);
}

export async function readDshCredentialStore(): Promise<DshCredentialStoreSnapshot> {
  const loaded = await loadCredentialDocument();
  return {
    exists: loaded.exists,
    refs: loaded.refs,
    ...(loaded.error !== undefined ? { error: loaded.error } : {}),
  };
}

function validatedApiKey(raw: string): string {
  const failure = dshApiKeyDraftFailure(raw);
  if (failure === "blank") {
    throw new DshConfigError(400, "API 密钥不能只包含空白字符");
  }
  if (failure === "illegal") {
    throw new DshConfigError(
      400,
      "API 密钥只能包含可打印 ASCII 字符（不含空格），且不能是 NAME=value 或带引号的粘贴文本",
    );
  }
  return raw.trim();
}

function validatedRef(ref: string): string {
  if (!isDshCredentialRefName(ref)) {
    throw new DshConfigError(
      400,
      "凭据引用名必须匹配 POSIX 环境变量名（字母或下划线开头，仅字母、数字、下划线）",
    );
  }
  return ref;
}

let credentialQueue: Promise<unknown> = Promise.resolve();

async function mutateCredentialDocument(
  mutate: (document: Document) => boolean | void,
): Promise<void> {
  const task = credentialQueue.then(async () => {
    const credentialsPath = dshCredentialsPath();
    // 与 dsh-credentials-local 的 set/unset 一致：在 <file>.lock 内重读、改 refs、原子替换。
    await withDshFileLock(credentialsPath, async () => {
      const loaded = await loadCredentialDocument();
      if (loaded.error !== undefined) {
        throw new DshConfigError(
          500,
          `凭据库无法写入：${loaded.error}（不会覆盖无法解析的文件）`,
        );
      }
      const document =
        loaded.document ?? new Document({ version: DOCUMENT_VERSION, refs: {} });
      const changed = mutate(document);
      if (changed !== true) return;
      document.setIn(["version"], DOCUMENT_VERSION);
      const rendered = document.toString({ lineWidth: 0 });
      await writeFileAtomic(credentialsPath, rendered);
    });
  });
  credentialQueue = task.catch(() => undefined);
  await task;
}

/** 写入/覆盖一个 refs 密钥；空值、非法字符与非法引用名直接 400。 */
export async function setDshStoredCredential(
  refInput: string,
  rawValue: string,
): Promise<void> {
  const ref = validatedRef(refInput);
  const value = validatedApiKey(rawValue);
  await mutateCredentialDocument((document) => {
    if (document.contents !== null && !isMap(document.contents)) {
      throw new DshConfigError(500, "凭据文件顶层必须是映射，已拒绝写入");
    }
    const root = document.toJS() as Record<string, unknown> | null;
    const refs = root?.refs;
    if (refs !== undefined && refs !== null && !isRecord(refs)) {
      throw new DshConfigError(500, "凭据文件的 refs 必须是映射，已拒绝写入");
    }
    document.setIn(["version"], DOCUMENT_VERSION);
    // refs: null 在 DSH 里等同空节；YAML AST 的 null 标量不能直接当映射向下 setIn，
    // 这里整节替换成只含该引用的新映射（records/其他顶层键保持原节点不动）。
    if (refs === undefined || refs === null) {
      document.setIn(["refs"], document.createNode({ [ref]: value }));
    } else {
      document.setIn(["refs", ref], value);
    }
    return true;
  });
}

/** 删除一个 refs 密钥（幂等）；只改 refs 下对应键。 */
export async function unsetDshStoredCredential(
  refInput: string,
): Promise<void> {
  const ref = validatedRef(refInput);
  await mutateCredentialDocument((document) => {
    const root = document.toJS() as Record<string, unknown> | null;
    const refs = root?.refs;
    if (refs === undefined || refs === null) return false;
    if (!isRecord(refs)) {
      throw new DshConfigError(500, "凭据文件的 refs 必须是映射，已拒绝写入");
    }
    if (!Object.prototype.hasOwnProperty.call(refs, ref)) return false;
    document.deleteIn(["refs", ref]);
    return true;
  });
}
