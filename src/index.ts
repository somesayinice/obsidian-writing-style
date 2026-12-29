import type { ChangeSet } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { isAbsolute } from "node:path";
import { FileSystemAdapter, MarkdownView, Menu, Notice, Plugin, editorInfoField, normalizePath, setIcon, setTooltip } from "obsidian";
import { editorExtension, marks, setMarks } from "./editor.ts";
import { DEFAULT_SETTINGS, type StyleCheckSettings, StyleCheckSettingsTab } from "./settings.ts";
import { type Mark, marksFrom, sectionAround } from "./text.ts";
import { Vale } from "./vale.ts";

/** One check in progress. Edits made in the meantime are collected in `changes`. */
interface Run {
  stop: AbortController;
  changes: ChangeSet | null;
}

/** Above this many characters, checks while typing read only the section. */
const LONG_NOTE = 60_000;

export default class StyleCheckPlugin extends Plugin {
  declare settings: StyleCheckSettings;
  vale!: Vale;
  private status!: HTMLElement;
  private runs = new Map<EditorView, Run>();
  private lastError = "";

  async onload(): Promise<void> {
    await this.loadSettings();
    const dataDir = this.dataDir();
    this.vale = new Vale(
      () => ({
        program: this.settings.valePath,
        ownConfig: this.settings.configPath,
        dataDir,
        packages: [this.settings.baseStyle, ...this.settings.enabledPackages].filter(Boolean),
        minAlertLevel: this.settings.minAlertLevel
      }),
      () => new Notice("Writing Style is downloading its rules. This happens once.")
    );
    this.addSettingTab(new StyleCheckSettingsTab(this.app, this));
    this.registerEditorExtension(editorExtension(this));

    this.status = this.addStatusBarItem();
    this.status.addClass("mod-clickable", "sc-status");
    this.registerDomEvent(this.status, "click", (e) => this.menu(e));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.showStatus()));
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.showStatus();
        const view = this.editor();
        if (view && this.settings.shouldAutoCheck) void this.check(view, { automatic: true, all: true });
      })
    );
    this.showStatus();

    // The ids are the original ones, so that existing hotkeys keep working.
    this.addCommand({
      id: "sccheck-text",
      name: "Check writing style",
      editorCallback: () => void this.checkActive()
    });
    this.addCommand({ id: "scautocheck-text", name: "Toggle automatic writing style check", callback: () => void this.toggleAuto() });
    this.addCommand({ id: "scclear", name: "Clear suggestions", editorCallback: () => this.clear() });
  }

  onunload(): void {
    for (const run of this.runs.values()) run.stop.abort();
    this.runs.clear();
  }

  /** The editor in front, or null in reading view. */
  private editor(): EditorView | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.getMode() !== "source") return null;
    return (view.editor as unknown as { cm: EditorView }).cm;
  }

  private async checkActive(): Promise<void> {
    const view = this.editor();
    if (!view) return void new Notice("Open a note in editing view to check it.");
    const { from, to } = view.state.selection.main;
    await this.check(view, from === to ? {} : { range: { from, to } });
  }

  private clear(): void {
    const view = this.editor();
    if (!view) return;
    this.forget(view);
    view.dispatch({ effects: setMarks.of({ from: 0, to: view.state.doc.length, marks: [] }) });
    this.showStatus();
  }

  private async toggleAuto(): Promise<void> {
    this.settings.shouldAutoCheck = !this.settings.shouldAutoCheck;
    await this.saveSettings();
    new Notice(this.settings.shouldAutoCheck ? "Checking as you write." : "Checking only when you ask.");
    const view = this.editor();
    if (view && this.settings.shouldAutoCheck) await this.check(view, { all: true });
  }

  /** Checks a note, or part of it, and marks what Vale finds. */
  async check(view: EditorView, options: { automatic?: boolean; all?: boolean; range?: { from: number; to: number } } = {}): Promise<void> {
    this.runs.get(view)?.stop.abort();
    const run: Run = { stop: new AbortController(), changes: null };
    this.runs.set(view, run);
    this.showStatus();

    const file = this.fileOf(view);
    const doc = view.state.doc.toString();
    let range = options.range ?? { from: 0, to: doc.length };
    if (options.automatic && !options.all && doc.length > LONG_NOTE) range = sectionAround(doc, view.state.selection.main.head);
    // Whole lines, because Vale reads Markdown and needs to see how a line starts.
    const from = view.state.doc.lineAt(range.from).from;
    const to = view.state.doc.lineAt(range.to).to;
    const text = doc.slice(from, to);

    try {
      const alerts = await this.vale.lint(text, run.stop.signal);
      this.lastError = "";
      if (!alerts || this.runs.get(view) !== run || this.fileOf(view) !== file) return;
      const skip = new Set(this.settings.ignoreRules);
      const known = new Set(this.dictionary());
      let found = marksFrom(text, alerts.filter((a) => !skip.has(a.Check) && !known.has(a.Match)), from);
      if (options.range) found = found.filter((m) => m.from < range.to && m.to > range.from);
      const { changes } = run;
      const at = (p: number, side: -1 | 1) => (changes ? changes.mapPos(p, side) : p);
      if (changes) found = found.flatMap((m): Mark[] => (changes.touchesRange(m.from, m.to) ? [] : [{ ...m, from: at(m.from, 1), to: at(m.to, -1) }])).filter((m) => m.to > m.from);
      view.dispatch({ effects: setMarks.of({ from: at(range.from, -1), to: at(range.to, 1), marks: found }) });
    } catch (e) {
      const message = (e as Error).message;
      // While typing, say a thing once and not every second.
      if (!options.automatic || message !== this.lastError) new Notice(message, 12_000);
      this.lastError = message;
    } finally {
      if (this.runs.get(view) === run) this.runs.delete(view);
      this.showStatus();
    }
  }

  /** Remembers what changed while Vale was reading. */
  trackChanges(view: EditorView, update: ViewUpdate): void {
    const run = this.runs.get(view);
    if (run && update.docChanged) run.changes = run.changes ? run.changes.compose(update.changes) : update.changes;
  }

  /** Gives up a check whose editor closed or was cleared. */
  forget(view: EditorView): void {
    this.runs.get(view)?.stop.abort();
    this.runs.delete(view);
  }

  async ignoreRule(rule: string): Promise<void> {
    if (!this.settings.ignoreRules.includes(rule)) this.settings.ignoreRules.push(rule);
    await this.saveSettings();
    this.showStatus();
  }

  private fileOf(view: EditorView): string | undefined {
    return view.state.field(editorInfoField, false)?.file?.path;
  }

  /** Words added to Obsidian's own spelling dictionary. */
  private dictionary(): string[] {
    const { vault } = this.app as unknown as { vault: { getConfig?(key: string): unknown } };
    const words = vault.getConfig?.("spellcheckDictionary");
    return Array.isArray(words) ? words : [];
  }

  private showStatus(): void {
    const view = this.editor();
    const busy = view !== null && this.runs.has(view);
    const count = view?.state.field(marks, false)?.size ?? 0;
    this.status.empty();
    setIcon(this.status.createSpan({ cls: busy ? "sc-loading" : "" }), busy ? "loader" : "eye");
    if (!busy && count) this.status.createSpan({ text: String(count) });
    setTooltip(this.status, busy ? "Checking writing style" : `Writing style: ${count === 1 ? "1 suggestion" : `${count} suggestions`}`, { placement: "top" });
  }

  private menu(e: MouseEvent): void {
    const auto = this.settings.shouldAutoCheck;
    new Menu()
      .addItem((i) => i.setTitle("Check this note").setIcon("eye").onClick(() => void this.checkActive()))
      .addItem((i) => i.setTitle("Check as I write").setIcon("pencil").setChecked(auto).onClick(() => void this.toggleAuto()))
      .addItem((i) => i.setTitle("Clear suggestions").setIcon("eraser").onClick(() => this.clear()))
      .showAtMouseEvent(e);
  }

  /** The plugin's own folder for Vale's config and rules. */
  private dataDir(): string {
    const { adapter, configDir } = this.app.vault;
    if (!(adapter instanceof FileSystemAdapter)) throw new Error("Writing Style needs the desktop app.");
    return adapter.getFullPath(normalizePath(`${this.manifest.dir ?? `${configDir}/plugins/${this.manifest.id}`}/data`));
  }

  private async loadSettings(): Promise<void> {
    const saved = ((await this.loadData()) ?? {}) as Partial<StyleCheckSettings> & Record<string, unknown>;
    if ("saveValeConfig" in saved) {
      // Version 1.0.0 saved the paths it had worked out for one computer. In a
      // vault that syncs, they are wrong on the others.
      const config = saved.configPath ?? "";
      if (!isAbsolute(config) || /[\\/]obsidian-writing-style[\\/]data[\\/]\.vale\.ini$/.test(config)) saved.configPath = "";
      if (!isAbsolute(saved.valePath ?? "")) saved.valePath = "";
    }
    delete saved.saveValeConfig;
    delete saved.glassBg;
    this.settings = { ...structuredClone(DEFAULT_SETTINGS), ...saved };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
