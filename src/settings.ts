import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import type StyleCheckPlugin from "./index.ts";
import type { ValeSeverity } from "./vale.ts";

export interface StyleCheckSettings {
  shouldAutoCheck: boolean;
  baseStyle: string;
  enabledPackages: string[];
  minAlertLevel: ValeSeverity;
  ignoreRules: string[];
  /** Empty: look in the usual places. */
  valePath: string;
  /** Empty: the plugin keeps its own. */
  configPath: string;
}

export const DEFAULT_SETTINGS: StyleCheckSettings = {
  shouldAutoCheck: false,
  baseStyle: "",
  enabledPackages: ["write-good", "proselint"],
  minAlertLevel: "suggestion",
  ignoreRules: ["write-good.E-Prime"],
  valePath: "",
  configPath: ""
};

const BASE_STYLES = {
  "": "None",
  Google: "Google developer documentation",
  Microsoft: "Microsoft Writing Style Guide",
  RedHat: "Red Hat documentation"
};

const PACKAGES: [string, string][] = [
  ["write-good", "Passive voice, weak adverbs, weasel words, wordy phrases and clichés."],
  ["proselint", "Advice from well-known editors on usage, clichés, jargon and typography."],
  ["alex", "Words that may be insensitive. It also flags words such as “he”, “man” and “boy”."],
  ["Joblint", "Common problems in tech job posts."],
  ["Hugo", "Lets Vale read the markup of the Hugo site generator. Adds no rules."]
];

export class StyleCheckSettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: StyleCheckPlugin
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl, plugin } = this;
    const { settings } = plugin;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Check as I write")
      .setDesc("Checks after each pause of a second. When this is off, use the eye in the status bar.")
      .addToggle((t) =>
        t.setValue(settings.shouldAutoCheck).onChange(async (v) => {
          settings.shouldAutoCheck = v;
          await plugin.saveSettings();
        })
      );

    new Setting(containerEl).setName("Rules").setHeading();
    if (settings.configPath) {
      new Setting(containerEl).setName("From your own Vale config").setDesc("Your config file decides which rules run. The plugin never changes it. Clear its path below to choose rules here.");
    } else {
      new Setting(containerEl)
        .setName("Style guide")
        .setDesc("A full house style to start from. All three are written for technical documentation.")
        .addDropdown((d) =>
          d
            .addOptions(BASE_STYLES)
            .setValue(settings.baseStyle)
            .onChange(async (v) => {
              settings.baseStyle = v;
              await plugin.saveSettings();
            })
        );
      for (const [name, about] of PACKAGES) {
        new Setting(containerEl)
          .setName(name)
          .setDesc(about)
          .addToggle((t) =>
            t.setValue(settings.enabledPackages.includes(name)).onChange(async (v) => {
              settings.enabledPackages = settings.enabledPackages.filter((p) => p !== name).concat(v ? name : []);
              await plugin.saveSettings();
            })
          );
      }
      new Setting(containerEl)
        .setName("Show")
        .setDesc("How serious an issue must be.")
        .addDropdown((d) =>
          d
            .addOptions({ suggestion: "Everything", warning: "Warnings and errors", error: "Errors only" })
            .setValue(settings.minAlertLevel)
            .onChange(async (v) => {
              settings.minAlertLevel = v as ValeSeverity;
              await plugin.saveSettings();
            })
        );
    }

    new Setting(containerEl)
      .setName("Rules to leave out")
      .setDesc("One on each line. “Turn off” in the advice box adds to this list.")
      .setClass("sc-settings")
      .addTextArea((t) =>
        t
          .setPlaceholder("write-good.E-Prime")
          .setValue(settings.ignoreRules.join("\n"))
          .onChange(async (v) => {
            settings.ignoreRules = v.split("\n").map((r) => r.trim()).filter(Boolean);
            await plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Vale").setHeading();
    new Setting(containerEl)
      .setName("Where Vale is")
      .setDesc("Leave this empty to use the newest Vale on this computer. In a vault that syncs, a path set here applies to all your computers.")
      .addText((t) =>
        t
          .setPlaceholder("Found by itself")
          .setValue(settings.valePath)
          .onChange(async (v) => {
            settings.valePath = unquote(v);
            await plugin.saveSettings();
          })
      )
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          try {
            const { path, version } = await plugin.vale.which();
            new Notice(`Using Vale ${version} at ${path}`);
          } catch (e) {
            new Notice((e as Error).message, 12_000);
          }
        })
      );
    const own = new Setting(containerEl)
      .setName("Your own Vale config")
      .setDesc("The full path of a .vale.ini file. Leave this empty to use the choices above.")
      .addText((t) => {
        t.setValue(settings.configPath).onChange(async (v) => {
          settings.configPath = unquote(v);
          await plugin.saveSettings();
        });
        // Not on each letter, which would move the box from under the cursor.
        t.inputEl.addEventListener("blur", () => own.settingEl.isConnected && this.display());
      });
  }
}

/** Windows puts quotes around a path when you choose “Copy as path”. */
const unquote = (path: string) => path.trim().replace(/^"(.*)"$/, "$1");
