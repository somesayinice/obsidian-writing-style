import { type ChangeSet, StateEffect, StateField } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { type FileSystemAdapter, MarkdownView, Menu, Notice, Platform, Plugin, debounce, editorInfoField, normalizePath, setIcon, setTooltip } from "obsidian";
import { type Files, openZip, stripTop } from "./archive.ts";
import { type Level, type Source, type WordList, buildConfig, partsInUse, safeName } from "./config.ts";
import { editorExtension, marks, setMarks } from "./editor.ts";
import { Library, webAddress } from "./library.ts";
import { InstallModal, PartsModal } from "./modals.ts";
import { VERSION } from "./release.ts";
import { DEFAULT_SETTINGS, type StyleCheckSettings, StyleCheckSettingsTab } from "./settings.ts";
import { type Mark, isAboutNote, marksFrom, propertyLines, sectionAround } from "./text.ts";
import { type Config, type Disk, type Vale, type ValeAlert, ValeError, newer } from "./vale.ts";
import { type Package, get, getVale, knownPackage } from "./web.ts";

/** One check in progress. Edits made in the meantime are collected in `changes`. */
interface Run {
  stop: AbortController;
  changes: ChangeSet | null;
}

/** The finished config, in the plugin's data folder. */
const CONFIG = ".vale.ini";
/** Above this many characters, checks while typing read only the section. */
const LONG_NOTE = 60_000;
/** How often, and how far apart, to look whether a note's text has loaded. */
const LOAD_TRIES = 25;
const LOAD_WAIT_MS = 120;
/** How long to wait before trying a failed download again by itself. */
const RETRY_MS = 5 * 60_000;

/** What Vale says about the note as a whole, such as its reading grade. */
const setAboutNote = StateEffect.define<ValeAlert[]>();
const aboutNote = StateField.define<ValeAlert[]>({
  create: () => [],
  update: (now, tr) => tr.effects.reduce((v, e) => (e.is(setAboutNote) ? e.value : v), now)
});

export default class StyleCheckPlugin extends Plugin {
  declare settings: StyleCheckSettings;
  vale!: Vale;
  library!: Library;
  private disk!: Disk;
  /** Only on a computer: the way to the rest of its files. */
  private computer: typeof import("./desktop.ts") | null = null;
  private status!: HTMLElement;
  private runs = new Map<EditorView, Run>();
  private lastError = "";
  private preparing: Promise<{ config: Config; problems: string[] }> | null = null;
  /** When each download last failed. */
  private failed = new Map<string, number>();

  async onload(): Promise<void> {
    await this.loadSettings();
    await this.setUp();
    this.addSettingTab(new StyleCheckSettingsTab(this.app, this));
    this.registerEditorExtension([aboutNote, editorExtension(this)]);

    this.status = this.addStatusBarItem();
    this.status.addClass("mod-clickable", "sc-status");
    this.registerDomEvent(this.status, "click", (e) => this.menu(e));
    const { workspace } = this.app;
    // No single event covers a new tab, a split, a restored window and a switch
    // from reading to editing. Each of them only asks for a look around.
    for (const event of ["active-leaf-change", "file-open", "layout-change"] as const) {
      this.registerEvent(
        workspace.on(event as "layout-change", () => {
          this.showStatus();
          this.lookAround();
        })
      );
    }
    workspace.onLayoutReady(() => this.lookAround());
    this.showStatus();
    // Phones have no status bar, so its menu gets a place of its own.
    if (Platform.isMobile) this.addRibbonIcon("eye", "Writing style", (e) => this.menu(e));

    // The ids are the original ones, so that existing hotkeys keep working.
    this.addCommand({
      id: "sccheck-text",
      name: "Check writing style",
      editorCallback: () => void this.checkActive()
    });
    this.addCommand({ id: "scautocheck-text", name: "Toggle automatic writing style check", callback: () => void this.toggleAuto() });
    this.addCommand({ id: "scopencheck-text", name: "Toggle checking notes when they open", callback: () => void this.toggleOpen() });
    this.addCommand({ id: "scclear", name: "Clear suggestions", editorCallback: () => this.clear() });
  }

  onunload(): void {
    for (const run of this.runs.values()) run.stop.abort();
    this.runs.clear();
    this.vale.stop();
  }

  /** A phone cannot run programs or read its files at once, so it gets other parts. */
  private async setUp(): Promise<void> {
    const { adapter } = this.app.vault;
    if (Platform.isMobile) {
      const [{ PhoneDisk }, { PhoneVale }] = await Promise.all([import("./phone-disk.ts"), import("./mobile.ts")]);
      const disk = new PhoneDisk(adapter, this.dataDir());
      this.disk = disk;
      this.vale = new PhoneVale(disk);
      this.library = new Library(disk);
      return;
    }
    const computer = await import("./desktop.ts");
    this.computer = computer;
    const root = (adapter as FileSystemAdapter).getFullPath(this.dataDir());
    this.disk = new computer.ComputerDisk(root);
    this.vale = new computer.ComputerVale(() => this.settings.valePath, root, getVale);
    this.library = new Library(this.disk);
    await this.library.open();
  }

  /** The writer's own config file. It has a path on a computer, so a phone cannot use it. */
  get ownConfig(): string {
    return this.computer ? this.settings.configPath : "";
  }

  // Notes that open

  /** The note that each editor was last checked for on opening. */
  private seen = new WeakMap<EditorView, string>();

  /** Checks every note on screen that has not been checked since it opened. */
  private lookAround = debounce(
    () => {
      if (!this.settings.checkOnOpen) return;
      this.app.workspace.iterateAllLeaves((leaf) => {
        // Tabs in the background are checked when the writer goes to them.
        if (leaf.view instanceof MarkdownView && leaf.view.containerEl.isShown()) void this.checkOpened(leaf.view);
      });
    },
    100,
    true
  );

  private async checkOpened(view: MarkdownView): Promise<void> {
    const { file } = view;
    const cm = editorOf(view);
    if (!file || !cm || this.seen.get(cm) === file.path) return;
    this.seen.set(cm, file.path);
    // Obsidian says that a note is open before its text is in the editor.
    for (let i = 0; i < LOAD_TRIES; i++) {
      const text = (await this.app.vault.cachedRead(file)).replace(/\r\n?/g, "\n");
      if (view.file !== file || editorOf(view) !== cm) return void this.seen.delete(cm);
      if (cm.state.doc.toString() === text) break;
      await new Promise((done) => window.setTimeout(done, LOAD_WAIT_MS));
    }
    if (view.file === file && editorOf(view) === cm) await this.check(cm, { automatic: true, all: true });
  }

  /** The text was replaced from outside: another note, or a change that synced in. */
  textLoaded(view: EditorView): void {
    if (!this.settings.checkOnOpen) return;
    this.seen.delete(view);
    this.lookAround();
  }

  private async toggleOpen(): Promise<void> {
    this.settings.checkOnOpen = !this.settings.checkOnOpen;
    await this.saveSettings();
    new Notice(this.settings.checkOnOpen ? "Checking notes when you open them." : "Not checking notes when you open them.");
    this.openSettingChanged();
  }

  /** Checks what is on screen at once when the option is turned on. */
  openSettingChanged(): void {
    this.seen = new WeakMap();
    this.lookAround();
  }

  /** The editor in front, or null in reading view. */
  private editor(): EditorView | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    return view ? editorOf(view) : null;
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
    view.dispatch({ effects: [setMarks.of({ from: 0, to: view.state.doc.length, marks: [] }), setAboutNote.of([])] });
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
  async check(view: EditorView, options: { automatic?: boolean; all?: boolean; quiet?: boolean; range?: { from: number; to: number } } = {}): Promise<void> {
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
    const whole = from === 0 && to === doc.length;
    const progress = Platform.isMobile && !options.automatic ? new PhoneProgress() : null;

    try {
      const { config } = await this.prepare();
      const result = run.stop.signal.aborted ? null : await this.vale.lint(config, text, run.stop.signal);
      if (!result || this.runs.get(view) !== run || this.fileOf(view) !== file) return;
      this.lastError = "";
      const known = new Set(this.dictionary());
      const properties = from === 0 ? propertyLines(doc) : 0;
      const alerts = result.alerts.filter((a) => !known.has(a.Match) && (!this.ownConfig || this.settings.rules[a.Check] !== "off"));
      let found = marksFrom(text, alerts.filter((a) => !isAboutNote(a) && a.Line > properties), from);
      if (options.range) found = found.filter((m) => m.from < range.to && m.to > range.from);
      const { changes } = run;
      const at = (p: number, side: -1 | 1) => (changes ? changes.mapPos(p, side) : p);
      if (changes) found = found.flatMap((m): Mark[] => (changes.touchesRange(m.from, m.to) ? [] : [{ ...m, from: at(m.from, 1), to: at(m.to, -1) }])).filter((m) => m.to > m.from);
      const effects: StateEffect<unknown>[] = [setMarks.of({ from: at(range.from, -1), to: at(range.to, 1), marks: found })];
      if (whole) effects.push(setAboutNote.of(alerts.filter(isAboutNote)));
      view.dispatch({ effects });
      progress?.found(found.length + (whole ? alerts.filter(isAboutNote).length : 0));
    } catch (e) {
      const { message, install } = this.explain(e as Error);
      // While typing, say a thing once and not every second.
      if (!options.quiet && (!options.automatic || message !== this.lastError)) {
        if (install && !options.automatic) this.offerInstall(message, () => void this.check(view, options));
        else this.tell(message, install);
      }
      this.lastError = options.quiet ? "" : message;
    } finally {
      progress?.end();
      if (this.runs.get(view) === run) this.runs.delete(view);
      this.showStatus();
    }
  }

  /** Asks whether to install Vale, and then goes on with what the writer wanted. */
  offerInstall(why: string, then?: () => void): void {
    new InstallModal(this.app, this, why, () => {
      this.lastError = "";
      this.lookAround();
      then?.();
    }).open();
  }

  /** Says what went wrong, with a way to install Vale if that would help. */
  private tell(message: string, install = false): void {
    const notice = new Notice(message, 12_000);
    if (install) notice.messageEl.createDiv({ cls: "sc-notice" }).createEl("button", { text: "Install Vale", cls: "mod-cta" }).addEventListener("click", () => this.offerInstall(message));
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

  private fileOf(view: EditorView): string | undefined {
    return view.state.field(editorInfoField, false)?.file?.path;
  }

  /** Words added to Obsidian's own spelling dictionary. */
  private dictionary(): string[] {
    const { vault } = this.app as unknown as { vault: { getConfig?(key: string): unknown } };
    const words = vault.getConfig?.("spellcheckDictionary");
    return Array.isArray(words) ? words : [];
  }

  // Getting Vale ready

  /** Makes sure that every style is there and that the config is up to date. */
  private prepare(): Promise<{ config: Config; problems: string[] }> {
    this.preparing ??= this.build().finally(() => (this.preparing = null));
    return this.preparing;
  }

  private async build(): Promise<{ config: Config; problems: string[] }> {
    const { settings, library, disk } = this;
    if (this.computer && this.ownConfig) {
      if (!isAbsolute(this.ownConfig)) throw new ValeError(`“${this.ownConfig}” is not a full path. Give the whole path of your Vale config in the settings, or clear it.`);
      const ini = this.computer.readText(this.ownConfig);
      if (ini === null) throw new ValeError(`There is no Vale config at ${this.ownConfig}. Check the path in the settings.`);
      return { config: { path: this.ownConfig, ini }, problems: [] };
    }
    await library.open();
    library.reload();
    const problems: string[] = [];
    let said = false;
    for (const s of settings.sources) {
      if (!s.on || library.has(s.id)) continue;
      if (Date.now() - (this.failed.get(s.id) ?? 0) < RETRY_MS) continue;
      if (s.kind !== "list" && !said) {
        await this.vale.which();
        new Notice("Writing Style is getting its styles. This happens once.");
        said = true;
      }
      try {
        await this.fetchSource(s);
      } catch (e) {
        // One style that cannot be had should not stop the others.
        this.failed.set(s.id, Date.now());
        problems.push(`${s.id} is not in use: ${(e as Error).message}`);
        new Notice(`${s.id} could not be downloaded, so it is not in use. ${(e as Error).message}`, 12_000);
      }
    }
    const { ini, problems: more } = buildConfig({ ...settings, installed: library.installed, vocabularies: this.vocabulariesInUse() });
    if (/^BasedOnStyles = $/m.test(ini) && !/^[\w-]+\.[\w-]+ = (?!NO$)/m.test(ini)) throw new ValeError("No styles are in use. Turn one on in the settings, or browse the library.");
    if (disk.read(CONFIG) !== ini) disk.write(CONFIG, ini);
    await disk.saved();
    return { config: { path: this.computer ? this.fullPath(CONFIG) : CONFIG, ini }, problems: [...problems, ...more] };
  }

  /** Brings the files of a source, for the first time or again. */
  private async fetchSource(s: Source): Promise<void> {
    if (s.kind === "list") return this.library.saveList(s);
    if (s.kind === "library") return this.library.place(s.id, await this.vale.download(s.id, s.url));
    if (!s.url) throw new ValeError("Its files are missing. Remove it and add it again.");
    const got = await this.fromWeb(s.url);
    this.library.forget(s.id);
    const { styles, vocabularies } = this.library.import(got.files, got.name, got.inside);
    this.library.adopt(s.id, styles, vocabularies);
  }

  /** Puts a failure into words that a writer can act on. */
  private explain(e: Error): { message: string; install: boolean } {
    const { problem, install } = e instanceof ValeError ? e : { problem: undefined, install: false };
    if (!problem) return { message: e.message, install };
    const say = (message: string, install = false) => ({ message, install });
    const [, style, file] = /^styles\/([^/]+)\/(.+)$/.exec(problem.path) ?? [];
    if (style) {
      const source = this.settings.sources.find((s) => this.library.installed[s.id]?.styles.includes(style));
      if (source?.kind !== "library") return say(`Your style “${style}” has a mistake in ${file}, line ${problem.line}: ${problem.text}`);
      const { version = "" } = this.vale;
      // The writer may update it in another way, so look again next time.
      void this.vale.which().catch(() => {});
      if (newer(VERSION, version)) return say(`“${source.id}” needs a newer Vale than yours (${version}). Install a new one, or turn off “${source.id}” in the settings.`, !this.settings.valePath);
      return say(`“${source.id}” does not work with your Vale (${version}). Turn it off in the settings, or download it again there.`);
    }
    const line = problem.path === CONFIG ? this.disk.read(CONFIG)?.split("\n")[problem.line - 1]?.trim() : "";
    return say(line ? `Vale does not accept “${line}”. ${problem.text}` : `${problem.text}${problem.path ? ` (${problem.path}, line ${problem.line})` : ""}`);
  }

  /** Tries the config on an empty note. Gives back what is wrong with it. */
  async testConfig(): Promise<string[]> {
    try {
      const { config, problems } = await this.prepare();
      const result = await this.vale.lint(config, "Test.\n");
      return [...problems, ...(result?.warnings ?? [])];
    } catch (e) {
      return [this.explain(e as Error).message];
    }
  }

  async finishedConfig(): Promise<string> {
    return (await this.prepare()).config.ini;
  }

  // Styles and vocabularies

  vocabulariesInUse(): string[] {
    const { settings, library } = this;
    const brought = new Set(settings.sources.filter((s) => s.on).flatMap((s) => library.installed[s.id]?.vocabularies ?? []));
    return library.vocabularies.filter((v) => settings.vocabularies[v] ?? brought.has(v));
  }

  rulesInUse(): { name: string; level: string; message: string }[] {
    const { settings, library } = this;
    const styles = settings.sources.filter((s) => s.on).flatMap((s) => partsInUse(s, library.installed[s.id]));
    const rules = [...new Set(styles)].flatMap((s) => library.rules(s));
    if (this.vocabulariesInUse().length)
      rules.push({ name: "Vale.Terms", level: "error", message: "Another spelling of a term that your vocabulary accepts." }, { name: "Vale.Avoid", level: "error", message: "A term that your vocabulary avoids." });
    if (settings.spelling) rules.push({ name: "Vale.Spelling", level: "error", message: "A word that is not in the dictionary." });
    if (settings.repetition) rules.push({ name: "Vale.Repetition", level: "error", message: "A word that is typed twice." });
    return rules;
  }

  about(id: string): string | undefined {
    return knownPackage(id)?.description;
  }

  homepage(s: Source): string | undefined {
    return s.kind === "library" ? (knownPackage(s.id)?.homepage ?? s.url?.replace(/\/releases\/.*$/, "")) : s.url;
  }

  async addPackage(p: Package): Promise<Source> {
    const source: Source = { id: p.name, kind: "library", on: true, url: p.url };
    await this.fetchSource(source);
    source.on = this.library.installed[p.name].suggested.length > 0 || this.library.installed[p.name].styles.length === 0;
    this.settings.sources.push(source);
    await this.settingsChanged();
    return source;
  }

  async updateSource(s: Source): Promise<void> {
    const busy = new Notice(`Downloading ${s.id}…`, 0);
    try {
      this.failed.delete(s.id);
      await this.fetchSource(s);
      await this.settingsChanged();
      new Notice(`${s.id} is up to date.`);
    } finally {
      busy.hide();
    }
  }

  async removeSource(s: Source): Promise<void> {
    const paths = this.library.forget(s.id);
    this.settings.sources = this.settings.sources.filter((x) => x !== s);
    await this.settingsChanged();
    for (const p of paths) await this.trash(p);
  }

  async removeVocabulary(name: string): Promise<void> {
    delete this.settings.vocabularies[name];
    await this.trash(this.library.vocabularyPath(name));
    await this.settingsChanged();
  }

  /** Moves something to the trash, so that it can be brought back. */
  private async trash(path: string): Promise<void> {
    const { adapter } = this.app.vault;
    await this.disk.saved();
    const full = `${this.dataDir()}/${path}`;
    if ((await adapter.exists(full)) && !(await adapter.trashSystem(full))) await adapter.trashLocal(full);
    this.disk.remove(path);
  }

  async saveWordList(source: Source | null, name: string, list: WordList): Promise<void> {
    if (source) {
      source.list = list;
      this.library.saveList(source);
    } else {
      const id = this.freeName(name);
      const added: Source = { id, kind: "list", on: true, list };
      this.library.saveList(added);
      this.settings.sources.push(added);
    }
    await this.settingsChanged();
  }

  private freeName(name: string): string {
    const id = safeName(name);
    if (!id) throw new ValeError("Give the list a name, with letters or numbers in it.");
    const taken = [...this.settings.sources.map((s) => s.id), ...Object.values(this.library.installed).flatMap((i) => i.styles), ...this.library.loose(), "Vale", "config"];
    if (taken.some((t) => t.toLowerCase() === id.toLowerCase())) throw new ValeError(`There is already a style called “${id}”. Pick another name.`);
    return id;
  }

  /** Adds styles and vocabularies from files on this computer or from the web. */
  async importFiles(files: Files, name: string, inside = "", url?: string): Promise<void> {
    const { styles, vocabularies } = this.library.import(files, name, inside);
    for (const v of vocabularies) this.settings.vocabularies[v] = true;
    if (styles.length) {
      const used = new Set(this.settings.sources.map((s) => s.id));
      let id = styles.length === 1 ? styles[0] : safeName(name) || styles[0];
      while (used.has(id)) id += "-2";
      this.library.adopt(id, styles, url ? vocabularies : []);
      const source: Source = { id, kind: "import", on: styles.length === 1, ...(url ? { url } : {}) };
      this.settings.sources.push(source);
      if (styles.length > 1) new PartsModal(this.app, this, source, () => void ((source.on = true), this.settingsChanged())).open();
    }
    await this.settingsChanged();
    const added = [styles.length ? `${styles.length === 1 ? "style" : "styles"} ${styles.slice(0, 5).join(", ")}` : "", vocabularies.length ? `${vocabularies.length === 1 ? "vocabulary" : "vocabularies"} ${vocabularies.join(", ")}` : ""];
    new Notice(`Added ${added.filter(Boolean).join(" and ")}.`);
  }

  async importWeb(address: string): Promise<void> {
    const got = await this.fromWeb(address);
    await this.importFiles(got.files, got.name, got.inside, address.trim());
  }

  private async fromWeb(address: string): Promise<{ files: Files; name: string; inside: string }> {
    const { url, name, inside, strip } = webAddress(address);
    const files = openZip(await get(url));
    return { files: strip ? stripTop(files) : files, name, inside };
  }

  /** Lists style folders that were put in the folder by hand. */
  adoptLooseStyles(): void {
    for (const id of this.library.loose()) {
      this.library.adopt(id, [id]);
      if (!this.settings.sources.some((s) => s.id === id)) this.settings.sources.push({ id, kind: "import", on: false });
    }
  }

  openStyles(): void {
    this.computer?.openFolder(this.fullPath("styles"));
  }

  async ignoreRule(rule: string): Promise<void> {
    this.settings.rules[rule] = "off" satisfies Level;
    await this.saveSettings();
    this.showStatus();
  }

  // The status bar

  private showStatus(): void {
    const view = this.editor();
    const busy = view !== null && this.runs.has(view);
    const count = (view?.state.field(marks, false)?.size ?? 0) + (view?.state.field(aboutNote, false)?.length ?? 0);
    this.status.empty();
    setIcon(this.status.createSpan({ cls: busy ? "sc-loading" : "" }), busy ? "loader" : "eye");
    if (!busy && count) this.status.createSpan({ text: String(count) });
    setTooltip(this.status, busy ? "Checking writing style" : `Writing style: ${suggestions(count)}`, { placement: "top" });
  }

  private menu(e: MouseEvent): void {
    const { shouldAutoCheck, checkOnOpen } = this.settings;
    const menu = new Menu();
    const notes = this.editor()?.state.field(aboutNote, false) ?? [];
    for (const a of notes.slice(0, 10)) {
      menu.addItem((i) => {
        i.setTitle(a.Message).setIcon("info").setSection("about");
        if (/^https?:/.test(a.Link ?? "")) i.onClick(() => void window.open(a.Link));
      });
    }
    menu
      .addItem((i) => i.setTitle("Check this note").setIcon("eye").setSection("do").onClick(() => void this.checkActive()))
      .addItem((i) => i.setTitle("Check as I write").setIcon("pencil").setSection("do").setChecked(shouldAutoCheck).onClick(() => void this.toggleAuto()))
      .addItem((i) => i.setTitle("Check when I open a note").setIcon("file-check").setSection("do").setChecked(checkOnOpen).onClick(() => void this.toggleOpen()))
      .addItem((i) => i.setTitle("Clear suggestions").setIcon("eraser").setSection("do").onClick(() => this.clear()))
      .showAtMouseEvent(e);
  }

  // Settings

  /** The plugin's own folder, inside the vault. */
  private dataDir(): string {
    return normalizePath(`${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/data`);
  }

  private fullPath(path: string): string {
    return (this.app.vault.adapter as FileSystemAdapter).getFullPath(`${this.dataDir()}/${path}`);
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
    if (Array.isArray(saved.enabledPackages)) {
      // Up to version 1.1 there was one style guide and a few packages.
      const ids = [saved.baseStyle, ...saved.enabledPackages].filter((x): x is string => typeof x === "string" && x !== "");
      saved.sources = [...new Set(ids)].map((id) => ({ id, kind: "library", on: true }));
      saved.rules = Object.fromEntries((Array.isArray(saved.ignoreRules) ? saved.ignoreRules : []).map((r) => [String(r), "off"]));
    }
    for (const old of ["saveValeConfig", "glassBg", "baseStyle", "enabledPackages", "ignoreRules"]) delete saved[old];
    // Up to version 1.2 both were one setting.
    saved.checkOnOpen ??= saved.shouldAutoCheck ?? false;
    const defaults = structuredClone(DEFAULT_SETTINGS);
    this.settings = { ...defaults, ...saved, skip: { ...defaults.skip, ...saved.skip } };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * Saves, and shows the difference in the note behind the settings. `quiet` is
   * for boxes being typed in, where a half-written line is not yet a mistake.
   */
  async settingsChanged(quiet = false): Promise<void> {
    await this.saveSettings();
    this.recheck(quiet);
    await this.disk.saved();
  }

  private recheck = debounce(
    (quiet: boolean) => {
      // The other notes on screen are checked with the new settings too.
      this.seen = new WeakMap();
      const leaf = this.app.workspace.getMostRecentLeaf()?.view;
      const view = leaf instanceof MarkdownView ? editorOf(leaf) : null;
      if (leaf instanceof MarkdownView && view && leaf.file) this.seen.set(view, leaf.file.path);
      this.lookAround();
      if (!view) return;
      const checked = (view.state.field(marks, false)?.size ?? 0) > 0;
      if (checked || this.settings.shouldAutoCheck || this.settings.checkOnOpen) void this.check(view, { automatic: true, all: true, quiet });
    },
    1200,
    true
  );
}

/** Without a status bar, a phone has to say in another way that a check runs and what came of it. */
class PhoneProgress {
  private notice: Notice | null = null;
  /** Most checks are done before anyone could read this. */
  private timer = window.setTimeout(() => (this.notice = new Notice("Checking…", 0)), 500);

  found(count: number): void {
    new Notice(count ? suggestions(count) : "Nothing found.", 2500);
  }

  end(): void {
    window.clearTimeout(this.timer);
    this.notice?.hide();
  }
}

const suggestions = (count: number) => (count === 1 ? "1 suggestion" : `${count} suggestions`);

function editorOf(view: MarkdownView): EditorView | null {
  return view.getMode() === "source" ? (view.editor as unknown as { cm: EditorView }).cm : null;
}

const isAbsolute = (path: string) => /^(?:[a-z]:)?[\\/]/i.test(path);
