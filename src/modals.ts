import { type App, Modal, Notice, Setting, SuggestModal } from "obsidian";
import { type Files, openZip, wanted } from "./archive.ts";
import { type Level, type Source, partsInUse, safeName } from "./config.ts";
import type StyleCheckPlugin from "./index.ts";
import { ValeError, type ValeSeverity } from "./vale.ts";
import { type Package, readLibrary } from "./web.ts";

const LEVELS = { suggestion: "Suggestion", warning: "Warning", error: "Error" };

/** A form with a Save button, that stays open and says why when saving fails. */
abstract class Form extends Modal {
  private error!: HTMLElement;

  protected finish(label: string, run: () => Promise<void> | void): void {
    this.error = this.contentEl.createDiv({ cls: "sc-verdict sc-bad", attr: { role: "alert" } });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(label)
          .setCta()
          .onClick(async () => {
            this.error.empty();
            b.setDisabled(true);
            try {
              await run();
              this.close();
            } catch (e) {
              this.error.setText((e as Error).message);
            }
            b.setDisabled(false);
          })
          .then((save) => {
            // Enter saves, except in a box with many lines.
            this.contentEl.addEventListener("keydown", (e) => {
              if (e.key !== "Enter" || e.isComposing || (e.target as HTMLElement).tagName !== "INPUT") return;
              e.preventDefault();
              save.buttonEl.click();
            });
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class LibraryModal extends SuggestModal<Package> {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private done: () => void
  ) {
    super(app);
    this.setPlaceholder("Search styles, such as prose, fiction or readability");
    this.emptyStateText = "Nothing in the library matches.";
    this.limit = 200;
    this.modalEl.addClass("sc-library");
  }

  async getSuggestions(query: string): Promise<Package[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    try {
      return (await readLibrary()).filter((p) => {
        const text = `${p.name} ${p.description} ${p.tags.join(" ")}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
    } catch (e) {
      this.emptyStateText = (e as Error).message;
      return [];
    }
  }

  renderSuggestion(p: Package, el: HTMLElement): void {
    const has = this.plugin.settings.sources.some((s) => s.id === p.name);
    const head = el.createDiv({ cls: "sc-package" });
    head.createSpan({ cls: "sc-package-name", text: p.name });
    if (has) head.createSpan({ cls: "sc-hint", text: "Added" });
    else if (p.deprecated) head.createSpan({ cls: "sc-hint", text: p.deprecated.by ? `Replaced by ${p.deprecated.by}` : "No longer kept up" });
    el.createDiv({ cls: "sc-hint", text: p.description });
  }

  async onChooseSuggestion(p: Package): Promise<void> {
    if (this.plugin.settings.sources.some((s) => s.id === p.name)) return void new Notice(`${p.name} is already in your list.`);
    const busy = new Notice(`Downloading ${p.name}…`, 0);
    try {
      const source = await this.plugin.addPackage(p);
      if (this.plugin.library.installed[p.name].styles.length > 1) new PartsModal(this.app, this.plugin, source, this.done).open();
    } catch (e) {
      new Notice(`${p.name} could not be added. ${(e as Error).message}`, 12_000);
    }
    busy.hide();
    this.done();
  }
}

/** Chooses among the styles of a bundle. */
export class PartsModal extends Form {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private source: Source,
    private done: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { source, plugin } = this;
    const has = plugin.library.installed[source.id];
    this.setTitle(`Styles in ${source.id}`);
    const on = new Set(partsInUse(source, has));
    for (const name of has.styles) {
      const rules = plugin.library.rules(name).map((r) => r.name.slice(name.length + 1));
      new Setting(this.contentEl)
        .setName(name)
        .setDesc(rules.length > 6 ? `${rules.slice(0, 5).join(", ")} and ${rules.length - 5} more rules` : rules.join(", "))
        .addToggle((t) => t.setValue(on.has(name)).onChange((v) => void (v ? on.add(name) : on.delete(name))));
    }
    this.finish("Save", async () => {
      if (!on.size) throw new ValeError(`Choose at least one, or turn ${source.id} off in the list.`);
      source.parts = has.styles.filter((s) => on.has(s));
      await plugin.settingsChanged();
      this.done();
    });
  }
}

export class WordListModal extends Form {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private source: Source | null,
    private done: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { source, plugin } = this;
    let name = source?.id ?? "";
    const list = { level: "warning" as ValeSeverity, lines: "", ...source?.list };
    this.setTitle(source ? `Edit ${source.id}` : "New word list");
    if (!source)
      new Setting(this.contentEl).setName("Name").addText((t) => {
        t.setPlaceholder("My-words").onChange((v) => (name = v));
        window.setTimeout(() => t.inputEl.focus());
      });
    new Setting(this.contentEl).setName("Show as").addDropdown((d) => d.addOptions(LEVELS).setValue(list.level).onChange((v) => (list.level = v as ValeSeverity)));
    new Setting(this.contentEl)
      .setName("Words and phrases")
      .setDesc("One on each line. Write “phrase = better phrase” to offer a replacement. End a word with * for any ending.")
      .setClass("sc-wide")
      .addTextArea((t) => {
        t.setPlaceholder("at the end of the day\nimpact*\nutilize = use").setValue(list.lines).onChange((v) => (list.lines = v));
        t.inputEl.setAttribute("aria-label", "Words and phrases");
      });
    this.finish("Save", async () => {
      if (!list.lines.trim()) throw new ValeError("Add at least one word or phrase.");
      await plugin.saveWordList(source, name, list);
      this.done();
    });
  }
}

export class VocabularyModal extends Form {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private name: string | null,
    private done: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { plugin } = this;
    const { library } = plugin;
    const old = this.name;
    let name = old ?? "";
    const v = old ? library.readVocabulary(old) : { accept: "", reject: "" };
    this.setTitle(old ? `Edit ${old}` : "New vocabulary");
    if (!old)
      new Setting(this.contentEl).setName("Name").addText((t) => {
        t.setPlaceholder("Theology").onChange((x) => (name = x));
        window.setTimeout(() => t.inputEl.focus());
      });
    const box = (title: string, about: string, key: "accept" | "reject", example: string) =>
      new Setting(this.contentEl)
        .setName(title)
        .setDesc(about)
        .setClass("sc-wide")
        .addTextArea((t) => {
          t.setPlaceholder(example).setValue(v[key]).onChange((x) => (v[key] = x));
          t.inputEl.setAttribute("aria-label", title);
          t.inputEl.spellcheck = false;
        });
    box("Accept", "One term on each line, spelled the way you want it. Most rules leave these alone, and other spellings of them are flagged.", "accept", "Van Til\nperichoresis");
    box("Avoid", "One term on each line. These are flagged as errors.", "reject", "Vantil");
    this.finish("Save", async () => {
      const id = old ?? safeName(name);
      if (!id) throw new ValeError("Give the vocabulary a name.");
      if (!old && library.vocabularies.some((x) => x.toLowerCase() === id.toLowerCase())) throw new ValeError(`There is already a vocabulary called “${id}”.`);
      if (!v.accept.trim() && !v.reject.trim()) throw new ValeError("Add at least one term.");
      library.saveVocabulary(id, v);
      if (!old) plugin.settings.vocabularies[id] = true;
      await plugin.settingsChanged();
      this.done();
    });
  }
}

/** Changes the level of single rules. */
export class RulesModal extends Modal {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private done: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { plugin, contentEl } = this;
    const { rules } = plugin.settings;
    this.setTitle("Single rules");
    const all = plugin.rulesInUse();
    // Rules of styles that are off now still show, so that they can be reset.
    const known = new Set(all.map((r) => r.name));
    for (const name of Object.keys(rules)) if (!known.has(name)) all.push({ name, level: "", message: "Its style is not in use." });
    let query = "";
    const search = new Setting(contentEl).setClass("sc-wide").addSearch((s) =>
      s.setPlaceholder(`Search ${all.length} rules`).onChange((v) => {
        query = v.toLowerCase();
        list();
      })
    );
    search.settingEl.addClass("sc-search");
    const box = contentEl.createDiv({ cls: "sc-rules" });
    const row = (into: HTMLElement, r: (typeof all)[number]) =>
      new Setting(into)
        .setName(r.name)
        .setDesc(r.message.replace(/%s/g, "…"))
        .addDropdown((d) =>
          d
            .addOptions({ "": r.level ? `As it comes (${r.level})` : "As it comes", off: "Off", ...LEVELS })
            .setValue(rules[r.name] ?? "")
            .onChange((v) => {
              if (v) rules[r.name] = v as Level;
              else delete rules[r.name];
              void plugin.settingsChanged();
            })
        );
    let round = 0;
    const list = () => {
      const mine = ++round;
      box.empty();
      box.scrollTop = 0;
      const found = all.filter((r) => `${r.name} ${r.message}`.toLowerCase().includes(query));
      if (!found.length) return void box.createDiv({ cls: "sc-hint", text: all.length ? "No rule matches." : "Turn on a style and check a note once. Its rules then appear here." });
      // The changed ones come first, and then each style with all of its rules.
      const groups = new Map<string, typeof all>();
      const put = (name: string, r: (typeof all)[number]) => groups.set(name, [...(groups.get(name) ?? []), r]);
      for (const r of found) if (r.name in rules) put("Changed by you", r);
      for (const r of found) if (!(r.name in rules)) put(r.name.split(".")[0], r);
      const steps = [...groups].flatMap(([name, own]) => [(el: HTMLElement) => void new Setting(el).setName(`${name} (${own.length})`).setHeading(), ...own.map((r) => (el: HTMLElement) => void row(el, r))]);
      // All of them are listed. A few at a time, so that the window opens at once.
      const draw = (from: number) => {
        if (mine !== round || !box.isConnected) return;
        // Built outside the page, so that it is laid out once and not for each row.
        const batch = createDiv();
        for (const step of steps.slice(from, from + 80)) step(batch);
        box.append(...Array.from(batch.childNodes));
        if (from + 80 < steps.length) window.setTimeout(() => draw(from + 80));
      };
      draw(0);
    };
    list();
  }

  onClose(): void {
    this.contentEl.empty();
    this.done();
  }
}

export class SkipModal extends Modal {
  private typed = false;

  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private done: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { plugin, contentEl } = this;
    const { skip } = plugin.settings;
    this.setTitle("Text to skip");
    contentEl.createEl("p", { cls: "sc-hint", text: "Code and note properties are always skipped." });
    const row = (key: "quotes" | "quoted" | "headings" | "lists" | "tables" | "obsidian", name: string, about = "") =>
      new Setting(contentEl)
        .setName(name)
        .setDesc(about)
        .addToggle((t) =>
          t.setValue(skip[key]).onChange((v) => {
            skip[key] = v;
            void plugin.settingsChanged();
          })
        );
    row("quotes", "Block quotes", "Lines that start with >");
    row("quoted", "Words in quotation marks", "Within one paragraph");
    row("headings", "Headings");
    row("lists", "Lists");
    row("tables", "Tables");
    row("obsidian", "Obsidian markup", "%%comments%%, link targets, #tags, $math$ and ((citations))");
    new Setting(contentEl)
      .setName("Anything else")
      .setDesc("One regular expression on each line. Text that matches is skipped.")
      .setClass("sc-wide")
      .addTextArea((t) => {
        t.setPlaceholder("\\{[^}]+\\}")
          .setValue(skip.patterns.join("\n"))
          .onChange((v) => {
            skip.patterns = v.split("\n").map((p) => p.trim()).filter(Boolean);
            this.typed = true;
            void plugin.settingsChanged(true);
          });
        t.inputEl.spellcheck = false;
        t.inputEl.setAttribute("aria-label", "Patterns to skip");
      });
  }

  onClose(): void {
    this.contentEl.empty();
    this.done();
    // A pattern that does not work stops every check, so say so now.
    if (this.typed) void this.plugin.testConfig().then((problems) => problems.length && new Notice(problems.join("\n"), 12_000));
  }
}

export class TextModal extends Form {
  constructor(
    app: App,
    private title: string,
    private about: string,
    private example: string,
    private label: string,
    private run: (value: string) => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    let value = "";
    this.setTitle(this.title);
    new Setting(this.contentEl)
      .setDesc(this.about)
      .setClass("sc-wide")
      .addText((t) => {
        t.setPlaceholder(this.example).onChange((v) => (value = v));
        t.inputEl.setAttribute("aria-label", this.about);
        window.setTimeout(() => t.inputEl.focus());
      });
    this.finish(this.label, () => this.run(value));
  }
}

/** Asks before anything is downloaded, because it is a program and not a small one. */
export class InstallModal extends Form {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin,
    private why: string,
    private done: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { vale } = this.plugin;
    this.setTitle("Install Vale?");
    this.contentEl.createEl("p", { text: this.why });
    if (!vale.installBytes) return void this.contentEl.createEl("p", { text: "There is no ready-made Vale for this kind of device. You can build it yourself, and set its path in the settings." });
    this.contentEl.createEl("p", {
      cls: "sc-hint",
      text: `Vale is the free program that reads your notes and finds what the styles describe. The download is ${Math.round(vale.installBytes / 1e6)} MB, from Vale's own page on GitHub. Your notes stay on this device.`
    });
    this.finish("Install", async () => {
      const busy = new Notice("Installing Vale…", 0);
      try {
        await vale.install();
        const { version, where } = await vale.which();
        new Notice(`Vale ${version} is ${where}.`);
      } finally {
        busy.hide();
      }
      this.done();
    });
  }
}

export class ConfigModal extends Modal {
  constructor(
    app: App,
    private config: string
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("The config that Vale gets");
    this.contentEl.createEl("pre", { cls: "sc-config", text: this.config });
    new Setting(this.contentEl).addButton((b) =>
      b.setButtonText("Copy").onClick(async () => {
        await navigator.clipboard.writeText(this.config);
        b.setButtonText("Copied");
      })
    );
  }
}

export function confirm(app: App, title: string, text: string, label: string): Promise<boolean> {
  return new Promise((resolve) => {
    const m = new Modal(app);
    let yes = false;
    m.setTitle(title);
    m.contentEl.createEl("p", { text });
    new Setting(m.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => m.close()))
      .addButton((b) =>
        b
          .setButtonText(label)
          .setWarning()
          .onClick(() => {
            yes = true;
            m.close();
          })
      );
    m.onClose = () => resolve(yes);
    m.open();
  });
}

/** Asks for a folder or a zip file, and reads what is in it. */
export function pickFiles(doc: Document, folder: boolean): Promise<{ files: Files; name: string } | null> {
  return new Promise((resolve, reject) => {
    const input = doc.createElement("input");
    input.type = "file";
    input.className = "sc-file";
    if (folder) input.webkitdirectory = true;
    else input.accept = ".zip";
    input.addEventListener("cancel", () => {
      input.remove();
      resolve(null);
    });
    input.addEventListener("change", async () => {
      input.remove();
      try {
        const picked = Array.from(input.files ?? []);
        if (!picked.length) return resolve(null);
        if (!folder) return resolve({ files: openZip(new Uint8Array(await picked[0].arrayBuffer())), name: picked[0].name.replace(/\.zip$/i, "") });
        const use = picked.filter((f) => wanted(f.name));
        if (use.length > 3000 || use.reduce((n, f) => n + f.size, 0) > 60_000_000) throw new ValeError("That folder is too big for a set of writing rules.");
        const files: Files = {};
        for (const f of use) files[f.webkitRelativePath] = new Uint8Array(await f.arrayBuffer());
        resolve({ files, name: picked[0].webkitRelativePath.split("/")[0] });
      } catch (e) {
        reject(e as Error);
      }
    });
    // It has to be in the page for some versions to open the dialog.
    doc.body.appendChild(input);
    input.click();
  });
}
