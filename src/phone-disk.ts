import type { DataAdapter } from "obsidian";
import type { Files } from "./archive.ts";
import { type Disk, ValeError } from "./vale.ts";

/** How many files to read at the same time. */
const AT_ONCE = 16;

/**
 * The data folder on a phone, where every look at a file takes a while. All of
 * it is read once, and changes are written behind the writer's back.
 */
export class PhoneDisk implements Disk {
  /** Goes up with each change. */
  changes = 0;
  private files = new Map<string, Uint8Array>();
  private opening: Promise<void> | null = null;
  private writing: Promise<unknown> = Promise.resolve();
  private failed: Error | null = null;
  private adapter: DataAdapter;
  private root: string;

  constructor(adapter: DataAdapter, root: string) {
    this.adapter = adapter;
    this.root = root;
  }

  open(): Promise<void> {
    return (this.opening ??= this.readAll().catch((e) => {
      this.opening = null;
      throw e;
    }));
  }

  private async readAll(): Promise<void> {
    if (!(await this.adapter.exists(this.root))) return;
    const paths: string[] = [];
    const look = async (dir: string): Promise<void> => {
      const { files, folders } = await this.adapter.list(dir);
      paths.push(...files);
      await Promise.all(folders.map(look));
    };
    await look(this.root);
    const next = async (): Promise<void> => {
      for (let path = paths.pop(); path; path = paths.pop()) this.files.set(path.slice(this.root.length + 1), new Uint8Array(await this.adapter.readBinary(path)));
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
  }

  exists(path: string): boolean {
    return this.files.has(path) || [...this.files.keys()].some((p) => p.startsWith(`${path}/`));
  }

  list(dir: string): { folders: string[]; files: string[] } {
    const folders = new Set<string>();
    const files: string[] = [];
    for (const path of this.files.keys()) {
      if (!path.startsWith(`${dir}/`)) continue;
      const [name, more] = path.slice(dir.length + 1).split("/", 2);
      if (name.startsWith(".")) continue;
      if (more === undefined) files.push(name);
      else folders.add(name);
    }
    return { folders: [...folders], files };
  }

  read(path: string): string | null {
    const data = this.files.get(path);
    return data ? new TextDecoder().decode(data) : null;
  }

  write(path: string, data: string | Uint8Array): void {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    this.files.set(path, bytes);
    this.changes++;
    this.later(async () => {
      const parts = `${this.root}/${path}`.split("/").slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const dir = parts.slice(0, i).join("/");
        if (!(await this.adapter.exists(dir))) await this.adapter.mkdir(dir);
      }
      // A copy, because these bytes can be a part of a bigger piece.
      await this.adapter.writeBinary(`${this.root}/${path}`, bytes.slice().buffer as ArrayBuffer);
    });
  }

  remove(path: string): void {
    for (const p of [...this.files.keys()]) if (p === path || p.startsWith(`${path}/`)) this.files.delete(p);
    this.changes++;
    this.later(async () => {
      const full = `${this.root}/${path}`;
      const what = await this.adapter.stat(full);
      if (what?.type === "folder") await this.adapter.rmdir(full, true);
      else if (what) await this.adapter.remove(full);
    });
  }

  all(dir: string): Files {
    const found: Files = {};
    for (const [path, data] of this.files) if (path.startsWith(`${dir}/`)) found[path.slice(dir.length + 1)] = data;
    return found;
  }

  /** One after the other, so that a file is not removed while it is being written. */
  private later(run: () => Promise<void>): void {
    this.writing = this.writing.then(run).catch((e) => (this.failed = e as Error));
  }

  async saved(): Promise<void> {
    await this.writing;
    const e = this.failed;
    this.failed = null;
    if (e) throw new ValeError(`Some files could not be saved on this device: ${e.message}`);
  }
}
