/**
 * 多源加载器：把"一个 File / 一组 File / 一个 zip" 归一化为
 *   { rawText, files[], entryFile }
 * 再交给 parser.ts。
 *
 * 浏览器环境使用；依赖 jszip（已在 package.json）。
 */
import JSZip from "jszip";
import type { SkillFile } from "./canonical";

export interface LoadedSkill {
  rawText: string;           // entry file 的完整文本
  files: SkillFile[];        // skill 目录下的所有文件
  entryFile: string;         // 相对路径
  rootName: string;          // 文件夹名 / zip 名 / 单文件名（展示用，批量时可能重复）
  /** 上传根下的包目录路径，用于批量场景唯一标识（如 agent-a/总技能） */
  packagePath: string;
}

/** Stable key for React lists and per-skill run state in batch uploads. */
export function skillInstanceKey(skill: LoadedSkill): string {
  return skill.packagePath
    ? `${skill.packagePath}/${skill.entryFile}`
    : `${skill.rootName}/${skill.entryFile}`;
}

export interface LoadedSkillBatch {
  type: "batch";
  rootName: string;
  skills: LoadedSkill[];
}

export type LoadedUpload = LoadedSkill | LoadedSkillBatch;

function isLoadedSkillBatch(loaded: LoadedUpload): loaded is LoadedSkillBatch {
  return "type" in loaded && loaded.type === "batch";
}

/** Normalize loader output for UI callbacks (batch → skill array). */
export function toUploadResult(loaded: LoadedUpload): LoadedSkill | LoadedSkill[] {
  return isLoadedSkillBatch(loaded) ? loaded.skills : loaded;
}

type FolderEntry = { file: File; rel: string; preview?: string; text?: string };
type ZipFileEntry = { rel: string; preview?: string; size: number; text?: string };

const TEXT_EXT = /\.(md|markdown|yaml|yml|txt|json|py|ts|tsx|js|jsx|sh|toml|cfg|ini)$/i;
const MAX_FILE_PREVIEW = 4000; // 每个文本文件最多 preview 4KB

export async function loadFromFileList(files: FileList | File[]): Promise<LoadedUpload> {
  const list = Array.from(files);
  if (list.length === 0) throw new Error("no files");

  // 单文件快速路径
  if (list.length === 1) {
    const f = list[0];
    if (f.name.toLowerCase().endsWith(".zip")) {
      return loadFromZip(f);
    }
    const text = await f.text();
    return {
      rawText: text,
      files: [{ path: f.name, size: f.size, preview: previewOf(text) }],
      entryFile: f.name,
      rootName: stripExt(f.name),
      packagePath: "",
    };
  }

  const withRel = list.map((f) => ({
    file: f,
    rel: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
  }));

  const rootSegment = withRel[0].rel.split("/")[0];
  const stripRoot = withRel.every((x) => x.rel.startsWith(rootSegment + "/"));
  const entries = await Promise.all(
    withRel.map(async (item) => {
      const rel = stripRoot ? item.rel.slice(rootSegment.length + 1) : item.rel;
      const isText = TEXT_EXT.test(rel);
      let preview: string | undefined;
      let text: string | undefined;
      if (isText && item.file.size < 1024 * 200) {
        const content = await item.file.text();
        preview = previewOf(content);
        if (isSkillMd(rel)) {
          text = content;
        }
      }
      return {
        file: item.file,
        rel,
        preview,
        text,
      };
    }),
  );

  const skillEntries = entries.filter((item) => isSkillMd(item.rel));
  if (skillEntries.length === 0) {
    throw new Error("SKILL.md not found in uploaded folder");
  }

  const topLevelSkill = skillEntries.find((item) => item.rel.toLowerCase() === "skill.md");
  if (topLevelSkill) {
    return await loadSinglePackage(entries, topLevelSkill, stripRoot ? rootSegment : "skill");
  }

  const packageGroups = groupSkillPackages(skillEntries);
  if (packageGroups.length === 1) {
    return await loadSinglePackage(entries, packageGroups[0].skillEntry, packageGroups[0].packageName);
  }

  return {
    type: "batch",
    rootName: stripRoot ? rootSegment : "skill",
    skills: await Promise.all(
      packageGroups.map((group) =>
        loadSinglePackage(entries, group.skillEntry, group.packageName),
      ),
    ),
  };
}

export async function loadFromZip(zipFile: File): Promise<LoadedUpload> {
  const zip = await JSZip.loadAsync(await zipFile.arrayBuffer());
  const entries = Object.values(zip.files).filter((e) => !e.dir);

  // zip 内单层根目录归一化
  const firstSegs = new Set(entries.map((e) => e.name.split("/")[0]));
  const hasSingleRoot = firstSegs.size === 1 && entries.every((e) => e.name.includes("/"));
  const root = hasSingleRoot ? [...firstSegs][0] : "";

  const normalized = await Promise.all(
    entries.map(async (entry): Promise<ZipFileEntry | null> => {
      const rel = root ? entry.name.slice(root.length + 1) : entry.name;
      if (!rel) return null;
      const isText = TEXT_EXT.test(rel);
      let preview: string | undefined;
      let size = 0;
      let text: string | undefined;

      if (isText) {
        text = await entry.async("string");
        size = text.length;
        preview = previewOf(text);
      } else {
        const buf = await entry.async("uint8array");
        size = buf.byteLength;
      }

      return { rel, preview, size, text };
    }),
  );

  const files: ZipFileEntry[] = normalized.filter((item): item is ZipFileEntry => item !== null);
  const skillEntries = files.filter((item) => isSkillMd(item.rel));
  if (skillEntries.length === 0) {
    throw new Error("SKILL.md not found in uploaded zip");
  }

  const topLevelSkill = skillEntries.find((item) => item.rel.toLowerCase() === "skill.md");
  if (topLevelSkill) {
    return loadSinglePackageFromZip(files, topLevelSkill, root || stripExt(zipFile.name));
  }

  const packageGroups = groupSkillPackages(skillEntries);
  if (packageGroups.length === 1) {
    return loadSinglePackageFromZip(files, packageGroups[0].skillEntry, packageGroups[0].packageName);
  }

  return {
    type: "batch",
    rootName: root || stripExt(zipFile.name),
    skills: packageGroups.map((group) =>
      loadSinglePackageFromZip(files, group.skillEntry, group.packageName),
    ),
  };
}

function groupSkillPackages<T extends { rel: string }>(
  entries: T[],
): Array<{ packageName: string; skillEntry: T }> {
  const byRoot = new Map<string, Array<{ packageName: string; skillEntry: T }>>();
  for (const entry of entries) {
    const packageDir = dirname(entry.rel);
    const group = byRoot.get(packageDir) ?? [];
    group.push({ packageName: basename(packageDir) || "skill", skillEntry: entry });
    byRoot.set(packageDir, group);
  }

  const groups: Array<{ packageName: string; skillEntry: T }> = [];
  for (const [packageDir, items] of byRoot.entries()) {
    if (items.length > 1) {
      throw new Error(
        packageDir === "."
          ? "Multiple top-level SKILL.md files found. Please upload a folder with one root package or nested package directories."
          : `Multiple SKILL.md files found in ${packageDir}. Each package must contain a single SKILL.md.`,
      );
    }
    groups.push(items[0]);
  }

  return groups.sort((a, b) => a.skillEntry.rel.localeCompare(b.skillEntry.rel));
}

async function loadSinglePackage(
  entries: FolderEntry[],
  rootEntry: FolderEntry,
  rootName: string,
): Promise<LoadedSkill> {
  const packageRoot = dirname(rootEntry.rel);
  const pathPrefix = packageRoot === "." ? "" : `${packageRoot}/`;
  const fileRecords: SkillFile[] = [];
  let entryText = rootEntry.text ?? "";
  let entryPath = "";

  for (const { file, rel, preview, text } of entries) {
    if (!isUnderPackageRoot(rel, packageRoot)) continue;
    const path = stripPrefix(rel, pathPrefix);
    const isText = TEXT_EXT.test(path);
    let filePreview = preview;

    if (isText && filePreview === undefined && file.size < 1024 * 200) {
      const content = await file.text();
      filePreview = previewOf(content);
      if (rel === rootEntry.rel) {
        entryText = content;
        entryPath = path;
      }
    }

    if (rel === rootEntry.rel) {
      entryPath = path;
    }

    fileRecords.push({ path, size: file.size, preview: filePreview });
  }

  if (!entryText) {
    throw new Error("SKILL.md not found in package");
  }

  return {
    rawText: entryText,
    files: fileRecords,
    entryFile: entryPath,
    rootName: rootName || stripExt(packageRoot),
    packagePath: packageRoot === "." ? "" : packageRoot,
  };
}

function loadSinglePackageFromZip(
  entries: ZipFileEntry[],
  rootEntry: ZipFileEntry,
  rootName: string,
): LoadedSkill {
  const packageRoot = dirname(rootEntry.rel);
  const pathPrefix = packageRoot === "." ? "" : `${packageRoot}/`;
  const fileRecords: SkillFile[] = [];
  let entryText = "";
  let entryPath = "";

  for (const { rel, preview, size, text } of entries) {
    if (!isUnderPackageRoot(rel, packageRoot)) continue;
    const path = stripPrefix(rel, pathPrefix);
    if (isSkillMd(rel) && rel === rootEntry.rel && text !== undefined) {
      entryText = text;
      entryPath = path;
    }
    fileRecords.push({ path, size, preview });
  }

  if (!entryText) {
    throw new Error("SKILL.md not found in package");
  }

  return {
    rawText: entryText,
    files: fileRecords,
    entryFile: entryPath,
    rootName: rootName || stripExt(packageRoot),
    packagePath: packageRoot === "." ? "" : packageRoot,
  };
}

function isSkillMd(path: string): boolean {
  return /(^|\/)SKILL\.md$/i.test(path);
}

function dirname(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "." : path.slice(0, idx);
}

function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

function isUnderPackageRoot(path: string, packageRoot: string): boolean {
  return packageRoot === "." ? !path.includes("/") : path.startsWith(`${packageRoot}/`);
}

function stripPrefix(path: string, prefix: string): string {
  return prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function previewOf(text: string): string {
  return text.length <= MAX_FILE_PREVIEW ? text : text.slice(0, MAX_FILE_PREVIEW) + "\n…(truncated)";
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}
