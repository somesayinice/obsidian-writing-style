import { type App, Menu, Notice, Platform, PluginSettingTab, Setting, debounce, setIcon } from "obsidian";
import type { Level, Skip, Source } from "./config.ts";
import { partsInUse } from "./config.ts";
import type StyleCheckPlugin from "./index.ts";
import { ConfigModal, LibraryModal, PartsModal, RulesModal, SkipModal, TextModal, VocabularyModal, WordListModal, confirm, pickFiles } from "./modals.ts";
import { VERSION } from "./release.ts";
import { ValeError, type ValeSeverity } from "./vale.ts";

export interface StyleCheckSettings {
  shouldAutoCheck: boolean;
  checkOnOpen: boolean;
  minAlertLevel: ValeSeverity;
  sources: Source[];
  /** On or off, for the vocabularies that the writer has switched. */
  vocabularies: Record<string, boolean>;
  spelling: boolean;
  repetition: boolean;
  skip: Skip;
  rules: Record<string, Level>;
  /** More lines for Vale's config, as the writer typed them. */
  extra: string;
  /** Empty: look in the usual places. */
  valePath: string;
  /** Empty: the plugin keeps its own. */
  configPath: string;
}

export const DEFAULT_SETTINGS: StyleCheckSettings = {
  shouldAutoCheck: false,
  checkOnOpen: false,
  minAlertLevel: "suggestion",
  sources: [
    { id: "write-good", kind: "library", on: true },
    { id: "proselint", kind: "library", on: true }
  ],
  vocabularies: {},
  spelling: false,
  repetition: false,
  skip: { quotes: false, quoted: false, headings: false, lists: false, tables: false, obsidian: true, patterns: [] },
  rules: { "write-good.E-Prime": "off" },
  extra: "",
  valePath: "",
  configPath: ""
};

const TRASH = Platform.isMobile ? "Its files go to your vault's trash." : "Its files go to your computer's trash.";

/** Plainer than the library's own words, and known before it has been read. */
const ABOUT: Record<string, string> = {
  "write-good": "Passive voice, weak adverbs, weasel words and wordy phrases.",
  proselint: "Advice from well-known editors on usage, clichés and jargon.",
  alex: "Words that may be insensitive. Also flags “he”, “man” and “boy”.",
  Google: "Google's guide for technical documentation.",
  Microsoft: "Microsoft's guide for technical documentation.",
  RedHat: "Red Hat's guide for technical documentation."
};

const SKIP_NAMES: [keyof Omit<Skip, "patterns">, string][] = [
  ["quotes", "block quotes"],
  ["quoted", "words in quotation marks"],
  ["headings", "headings"],
  ["lists", "lists"],
  ["tables", "tables"],
  ["obsidian", "Obsidian markup"]
];

export class StyleCheckSettingsTab extends PluginSettingTab {
  private plugin: StyleCheckPlugin;
  private advancedOpen = false;

  constructor(app: App, plugin: StyleCheckPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl, plugin } = this;
    const { settings } = plugin;
    const scroll = containerEl.scrollTop;
    containerEl.empty();
    containerEl.addClass("sc-tab");
    if (!plugin.library.isOpen) {
      containerEl.createDiv({ cls: "sc-hint", text: "Reading your styles…" });
      plugin.library.open().then(
        () => containerEl.isShown() && this.display(),
        (e: Error) => containerEl.setText(`Your styles could not be read. ${e.message}`)
      );
      return;
    }
    void this.missing(containerEl.createDiv());

    new Setting(containerEl)
      .setName("Check as I write")
      .setDesc("Checks after each pause of a second.")
      .addToggle((t) => t.setValue(settings.shouldAutoCheck).onChange((v) => this.save({ shouldAutoCheck: v })));
    new Setting(containerEl)
      .setName("Check when I open a note")
      .setDesc("Checks each note as it comes on screen, before you change anything. Reading view cannot show the marks.")
      .addToggle((t) => t.setValue(settings.checkOnOpen).onChange((v) => this.save({ checkOnOpen: v })));

    if (plugin.ownConfig) {
      new Setting(containerEl).setName("Your own Vale config is in use").setDesc("It decides which rules run, and the plugin never changes it. To choose rules here, clear its path under Advanced.");
    } else {
      new Setting(containerEl)
        .setName("Show")
        .setDesc("How serious an issue must be.")
        .addDropdown((d) =>
          d
            .addOptions({ suggestion: "Everything", warning: "Warnings and errors", error: "Errors only" })
            .setValue(settings.minAlertLevel)
            .onChange((v) => this.save({ minAlertLevel: v as ValeSeverity }))
        );
      this.styles(containerEl);
      this.words(containerEl);
      this.tuning(containerEl);
    }
    this.advanced(containerEl);
    containerEl.scrollTop = scroll;
  }

  /** Says so at the top when there is no Vale to work with, because nothing else works then. */
  private async missing(el: HTMLElement): Promise<void> {
    const { plugin } = this;
    try {
      await plugin.vale.which();
    } catch (e) {
      const row = new Setting(el).setName("Vale is needed").setDesc((e as Error).message).setClass("sc-missing");
      if (e instanceof ValeError && e.install) row.addButton((b) => b.setButtonText("Install").setCta().onClick(() => plugin.offerInstall(e.message, () => this.display())));
    }
  }

  private async save(change: Partial<StyleCheckSettings>, how: { redraw?: boolean; quiet?: boolean } = {}): Promise<void> {
    Object.assign(this.plugin.settings, change);
    await this.plugin.settingsChanged(how.quiet);
    if (how.redraw) this.display();
  }

  // Styles

  private styles(el: HTMLElement): void {
    const { app, plugin } = this;
    const { library, settings } = plugin;
    library.reload();
    plugin.adoptLooseStyles();
    new Setting(el)
      .setName("Styles")
      .setHeading()
      .addButton((b) => b.setButtonText("Add your own").onClick((e) => this.addMenu(e)))
      .addButton((b) =>
        b
          .setButtonText("Browse library")
          .setCta()
          .onClick(() => new LibraryModal(app, plugin, () => this.display()).open())
      );
    if (!settings.sources.length) new Setting(el).setDesc("No styles yet. Browse the library, or add your own.");
    for (const s of settings.sources) {
      const has = library.installed[s.id];
      const bundle = (has?.styles.length ?? 0) > 1;
      const using = partsInUse(s, has);
      const origin = s.kind === "list" ? "Your word list." : s.kind === "import" ? (s.url ? `From ${new URL(s.url).hostname}.` : "Your own style.") : "";
      const about = [(s.kind === "library" && (ABOUT[s.id] ?? plugin.about(s.id))) || origin, bundle ? `Using ${using.length ? using.join(", ") : "none of its styles yet"}.` : ""].filter(Boolean).join(" ");
      const row = new Setting(el).setName(s.id).setDesc(about);
      row.addExtraButton((b) => {
        b.setIcon("more-horizontal").setTooltip(`Options for ${s.id}`);
        b.extraSettingsEl.addEventListener("click", (e) => this.sourceMenu(e, s, bundle));
      });
      row.addToggle((t) =>
        t.setValue(s.on).onChange(async (v) => {
          s.on = v;
          await this.save({}, { redraw: true });
          if (v && bundle && !partsInUse(s, library.installed[s.id]).length) new PartsModal(app, plugin, s, () => this.display()).open();
        })
      );
    }
  }

  private sourceMenu(e: MouseEvent, s: Source, bundle: boolean): void {
    const { app, plugin } = this;
    const redraw = () => this.display();
    const menu = new Menu();
    if (bundle) menu.addItem((i) => i.setTitle("Choose its styles").setIcon("list-checks").onClick(() => new PartsModal(app, plugin, s, redraw).open()));
    if (s.kind === "list") menu.addItem((i) => i.setTitle("Edit").setIcon("pencil").onClick(() => new WordListModal(app, plugin, s, redraw).open()));
    if (s.kind === "library" || s.url) menu.addItem((i) => i.setTitle("Download again").setIcon("refresh-cw").onClick(() => void this.attempt(() => plugin.updateSource(s))));
    const page = plugin.homepage(s);
    if (page) menu.addItem((i) => i.setTitle("Open website").setIcon("external-link").onClick(() => void window.open(page)));
    menu.addItem((i) =>
      i.setTitle("Remove").setIcon("trash-2").onClick(async () => {
        const own = s.kind !== "library" && !s.url;
        if (own && !(await confirm(app, `Remove “${s.id}”?`, TRASH, "Remove"))) return;
        await this.attempt(() => plugin.removeSource(s));
      })
    );
    menu.showAtMouseEvent(e);
  }

  private addMenu(e: MouseEvent): void {
    const { app, plugin } = this;
    const redraw = () => this.display();
    const bring = (folder: boolean) =>
      void this.attempt(async () => {
        const picked = await pickFiles(this.containerEl.ownerDocument, folder);
        if (picked) await plugin.importFiles(picked.files, picked.name);
      });
    const menu = new Menu().addItem((i) => i.setTitle("Write a word list").setIcon("list-plus").onClick(() => new WordListModal(app, plugin, null, redraw).open()));
    // Phones let you pick a file, but not a folder.
    if (!Platform.isMobile) menu.addItem((i) => i.setTitle("Import a folder of Vale rules").setIcon("folder-input").onClick(() => bring(true)));
    menu
      .addItem((i) => i.setTitle("Import a zip file").setIcon("file-archive").onClick(() => bring(false)))
      .addItem((i) =>
        i.setTitle("Get one from the web").setIcon("globe").onClick(() =>
          new TextModal(app, "Get a style from the web", "A link to a .zip file or a GitHub repository.", "https://github.com/…", "Add", async (url) => {
            await plugin.importWeb(url);
            redraw();
          }).open()
        )
      )
      .showAtMouseEvent(e);
  }

  /** Runs something that can fail, says so if it does, and redraws. */
  private async attempt(run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (e) {
      new Notice((e as Error).message, 12_000);
    }
    this.display();
  }

  // Spelling and vocabularies

  private words(el: HTMLElement): void {
    const { app, plugin } = this;
    const { settings, library } = plugin;
    const redraw = () => this.display();
    new Setting(el)
      .setName("Words")
      .setHeading()
      .addButton((b) => b.setButtonText("New vocabulary").onClick(() => new VocabularyModal(app, plugin, null, redraw).open()));
    new Setting(el)
      .setName("Spelling")
      .setDesc("Vale's American English dictionary. It accepts the words in your vocabularies.")
      .addToggle((t) => t.setValue(settings.spelling).onChange((v) => this.save({ spelling: v })));
    new Setting(el)
      .setName("Doubled words")
      .setDesc("Catches “the the”.")
      .addToggle((t) => t.setValue(settings.repetition).onChange((v) => this.save({ repetition: v })));
    const inUse = plugin.vocabulariesInUse();
    for (const name of library.vocabularies) {
      const from = settings.sources.find((s) => library.installed[s.id]?.vocabularies.includes(name));
      const { accept, reject } = library.readVocabulary(name);
      const count = (text: string) => text.split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
      new Setting(el)
        .setName(name)
        .setDesc(`Vocabulary${from ? ` from ${from.id}` : ""}: ${count(accept)} to accept, ${count(reject)} to avoid.`)
        .addExtraButton((b) => {
          b.setIcon("more-horizontal").setTooltip(`Options for ${name}`);
          b.extraSettingsEl.addEventListener("click", (e) => {
            const menu = new Menu().addItem((i) => i.setTitle("Edit").setIcon("pencil").onClick(() => new VocabularyModal(app, plugin, name, redraw).open()));
            if (!from)
              menu.addItem((i) =>
                i.setTitle("Remove").setIcon("trash-2").onClick(async () => {
                  if (!(await confirm(app, `Remove “${name}”?`, TRASH, "Remove"))) return;
                  await this.attempt(() => plugin.removeVocabulary(name));
                })
              );
            menu.showAtMouseEvent(e);
          });
        })
        .addToggle((t) =>
          t.setValue(inUse.includes(name)).onChange((v) => {
            settings.vocabularies[name] = v;
            void this.save({});
          })
        );
    }
  }

  // Rules and exceptions

  private tuning(el: HTMLElement): void {
    const { app, plugin } = this;
    const { settings } = plugin;
    const redraw = () => this.display();
    new Setting(el).setName("Exceptions").setHeading();
    const skipped = SKIP_NAMES.filter(([k]) => settings.skip[k]).map(([, n]) => n);
    if (settings.skip.patterns.length) skipped.push(settings.skip.patterns.length === 1 ? "1 pattern" : `${settings.skip.patterns.length} patterns`);
    new Setting(el)
      .setName("Text to skip")
      .setDesc(skipped.length ? `Skipping ${skipped.join(", ")}.` : "Everything is checked.")
      .addButton((b) => b.setButtonText("Choose").onClick(() => new SkipModal(app, plugin, redraw).open()));
    const changed = Object.entries(settings.rules);
    const off = changed.filter(([, l]) => l === "off").length;
    const parts = [off ? `${off} turned off` : "", changed.length - off ? `${changed.length - off} with another level` : ""].filter(Boolean);
    new Setting(el)
      .setName("Single rules")
      .setDesc(parts.length ? `${parts.join(", ")}.` : "Turn off a rule, or change how serious it is.")
      .addButton((b) => b.setButtonText("Change").onClick(() => new RulesModal(app, plugin, redraw).open()));
  }

  // Vale itself

  private advanced(parent: HTMLElement): void {
    const { app, plugin } = this;
    const { settings } = plugin;
    const el = parent.createEl("details", { cls: "sc-advanced" });
    el.open = this.advancedOpen;
    el.addEventListener("toggle", () => (this.advancedOpen = el.open));
    const summary = el.createEl("summary");
    setIcon(summary.createSpan(), "chevron-right");
    summary.createSpan({ text: "Advanced" });
    summary.createSpan({ cls: "sc-hint", text: Platform.isMobile ? "Extra Vale settings, and Vale itself" : "Extra Vale settings, your own config file, and where Vale is" });

    if (!plugin.ownConfig) {
      const extra = new Setting(el).setName("Extra Vale settings").setDesc("Lines as you would write them in a .vale.ini file. They are added to the choices above, and win where the two disagree.").setClass("sc-wide");
      const verdict = el.createDiv({ cls: "sc-verdict" });
      const test = debounce(
        async () => {
          verdict.setText("Checking…");
          const problems = await plugin.testConfig();
          if (!verdict.isConnected) return;
          verdict.empty();
          verdict.toggleClass("sc-bad", problems.length > 0);
          if (problems.length) for (const p of problems) verdict.createDiv({ text: p });
          else verdict.setText("Vale accepts these settings.");
        },
        700,
        true
      );
      extra.addTextArea((t) => {
        t.setPlaceholder("write-good.Passive = NO\nTokenIgnores = (\\{[^}]+\\})\n\n[*.md]\nproselint.Very = warning")
          .setValue(settings.extra)
          .onChange((v) => {
            void this.save({ extra: v }, { quiet: true });
            test();
          });
        t.inputEl.spellcheck = false;
        t.inputEl.setAttribute("aria-label", "Extra Vale settings");
      });
      if (settings.extra.trim()) test();
      const files = new Setting(el).setName("Vale's files").addButton((b) => b.setButtonText("Show config").onClick(() => void this.attempt(async () => new ConfigModal(app, await plugin.finishedConfig()).open())));
      if (Platform.isMobile) files.setDesc("The finished config.");
      else files.setDesc("The finished config, and the folder with all styles and vocabularies. You can also put style folders there yourself.").addButton((b) => b.setButtonText("Open folder").onClick(() => plugin.openStyles()));
    }
    if (Platform.isMobile) {
      if (settings.configPath) new Setting(el).setName("Your own config file is not in use here").setDesc("It is a file on a computer. On this device, the styles and choices above are used instead.");
      void this.installed(el.createDiv());
      return;
    }

    const own = new Setting(el)
      .setName("Your own config file")
      .setDesc("The full path of a .vale.ini file, to use it in place of everything above.")
      .addText((t) => {
        t.setValue(settings.configPath).onChange((v) => void this.save({ configPath: unquote(v) }, { quiet: true }));
        // Not on each letter, which would move the box from under the cursor.
        t.inputEl.addEventListener("blur", () => own.settingEl.isConnected && this.display());
      });
    new Setting(el)
      .setName("Where Vale is")
      .setDesc("Leave this empty to use the newest Vale on this computer. In a vault that syncs, a path set here applies to all your computers.")
      .addText((t) =>
        t
          .setPlaceholder("Found by itself")
          .setValue(settings.valePath)
          .onChange((v) => void this.save({ valePath: unquote(v) }, { quiet: true }))
      )
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          try {
            const { version, where } = await plugin.vale.which();
            new Notice(`Using Vale ${version} ${where}`);
          } catch (e) {
            new Notice((e as Error).message, 12_000);
          }
        })
      );
    void this.installed(el.createDiv());
  }

  /** The Vale that the plugin put here, and a way to take it away. */
  private async installed(el: HTMLElement): Promise<void> {
    const { vale } = this.plugin;
    if (!(await vale.installed().catch(() => false))) return;
    new Setting(el)
      .setName("Vale, installed by this plugin")
      .setDesc(Platform.isMobile ? `Version ${VERSION}, stored on this device and not in your vault.` : "In a folder of its own on this computer, and not in your vault.")
      .addButton((b) => b.setButtonText("Remove").onClick(() => void this.attempt(() => vale.uninstall())));
  }
}

/** Windows puts quotes around a path when you choose “Copy as path”. */
const unquote = (path: string) => path.trim().replace(/^"(.*)"$/, "$1");
