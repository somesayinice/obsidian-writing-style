# Obsidian Writing Style Plugin

This [Obsidian](https://obsidian.md/) plugin helps you write like a pro by highlighting problematic words and phrases in your writing:

![Screenshot of the Obsidian Writing Style plugin highlighting style problems in a Note](screenshots/obsidian-writing-style.png)

> **Note**
>
> **This is a modified version** of [michenriksen/obsidian-writing-style](https://github.com/michenriksen/obsidian-writing-style) 1.0.0-beta, changed on 29 December 2026 for current Obsidian and Vale. See [what changed](#what-changed-in-140). It needs Obsidian 1.8 or later, on a computer, phone or tablet.

The plugin uses the open-source [Vale](https://vale.sh) writing style linter to give you suggestions and warnings on much more than just spelling mistakes:

- Use of passive voice like _“The ball was kicked”_
- Use of wordy phrases and unnecessary words like _“by means of”_ or _“along the lines of”_
- Weasel words like _Many,_ _Exactly,_ or _Usually_
- Condescending language like _Simply_, _Obviously_, or “_everyone knows”_
- Use of clichés like _“been there, done that”_ or _“boils down to”_
- Insensitive, inconsiderate writing like gendered proverbs, ableist language, intolerant phrasing, and profanities
- And much more!

## Usage

Once installed, the plugin adds an icon in the shape of an eye in the bottom status bar:

![Screenshot of the Obsidian Writing Style plugin in the status bar](screenshots/obsidian-writing-style-usage-1.png)

Click it to check the current note, or to choose when notes are checked by themselves: as you write, when you open them, or both. Checking on opening covers every note on screen, also in splits and after a restart. Notes in background tabs are checked when you go to them.

Phones have no status bar. There, the eye is in Obsidian's ribbon menu, and “Check writing style” can be added to the toolbar.

Click or tap underlined words to see the advice. From there you can apply a fix, ignore that one place, or turn the rule off.

### Styles

A style is a set of rules. The plugin starts with [write-good](https://github.com/vale-cli/write-good) and [proselint](https://github.com/vale-cli/proselint).

- **Browse library** lists every package in [Vale's library](https://github.com/vale-cli/packages). Some hold several styles, and you choose which ones to use.
- **Add your own** takes a word list that you write, a folder or zip of Vale rules, or a link to a zip or a GitHub repository. You can also put style folders in Vale's folder by hand (**Advanced → Open folder**). They then show up in the list, turned off.

In a word list, write one phrase on each line:

```
at the end of the day
impact*
utilize = use
```

### Vocabularies

A vocabulary holds terms to accept and terms to avoid. Most rules leave accepted terms alone, and other spellings of them are flagged. Importing a folder that has an `accept.txt` or `reject.txt` adds it as a vocabulary.

### Exceptions

Choose what to skip (block quotes, quotations, headings, lists, tables, Obsidian's own markup, or your own patterns), and turn single rules off or change how serious they are.

### Extra Vale settings

Under **Advanced** there is a box for any other lines of a [`.vale.ini`](https://vale.sh/docs) file. They are added to your choices, and win where the two disagree. Vale checks them as you type.

```
write-good.Passive = NO
TokenIgnores = (\{[^}]+\})
```

`StylesPath` and `Packages` are left to the plugin. If you already have a whole `.vale.ini`, give its path under **Your own config file**. The plugin then uses only that, and never changes it.

## Installation

1. In your vault, open the hidden folder `.obsidian/plugins` and make a folder called `obsidian-writing-style`.
2. Put `main.js`, `manifest.json` and `styles.css` in it, from a release or from a build of your own.
3. In Obsidian, open **Settings → Community plugins**, reload the list, and turn on **Writing Style**.
4. Check a note. If there is no Vale, the plugin offers to install it.

### Vale

The plugin needs [Vale](https://vale.sh) 3 or later, and uses the newest one that it finds.

- **On a computer**, it can download Vale's official program for Windows, macOS or Linux (about 14 MB). It goes into a folder of the plugin's own, outside your vault, and needs no administrator:
  - Windows: `%LOCALAPPDATA%\obsidian-writing-style`
  - macOS: `~/Library/Application Support/obsidian-writing-style`
  - Linux: `~/.local/share/obsidian-writing-style`

  You can also install Vale yourself, for example with `winget install -e --id errata-ai.Vale` or `brew install vale`.
- **On a phone or tablet**, it downloads Vale's official browser build (about 8 MB) and runs it inside Obsidian. It is stored on the device and not in your vault. The same styles, vocabularies and extra settings work there.

Nothing is downloaded until you say so, and a download is used only if its checksum is the one written in [`src/release.ts`](src/release.ts). **Settings → Advanced** has a button to remove it again.

What is different on a phone or tablet:

- Your own config file cannot be used, because its path is on a computer. The plugin uses the styles and choices in its settings instead.
- `Lang`, and sections with conditions such as `[*.md && …]`, are not supported.
- The first check after a while takes some seconds, because Vale has to start.
- Vale uses several hundred megabytes of memory while it runs. It is let go after five minutes without a check, but an old phone may not manage.

### What the plugin gets from the web

Your notes never leave your device. The plugin contacts GitHub for Vale itself, for the list of styles when you browse the library, and for the styles that you add. Styles from another web address come from that address.

## Development

`npm install`, `npm test`, `npm run build`. To move the plugin to another release of Vale, run `npm run pin-vale -- 3.33.2` with its version.

## What changed in 1.4.0

- The plugin can install Vale for you.
- It works on phones and tablets.

## What changed in 1.3.0

- “Check when I open a note” is an option of its own.
- Opening a note from an empty tab, in a split, or by leaving reading view no longer goes unnoticed. Neither does a change that syncs in.
- “Single rules” lists every rule, grouped by style.

## What changed in 1.2.0

- Every package in Vale's library can be added, and your own styles too.
- Vocabularies, spelling, doubled words, text to skip, and levels for single rules can be set.
- There is a box for extra Vale settings.
- Packages can no longer switch each other off. Vale lets a package's own settings replace yours, so the plugin now builds the config itself.
- Advice about a whole note, such as a reading grade, is in the status bar menu.
- Note properties are skipped.

## What changed in 1.1.0

- Problems are shown. Before, a missing Vale, an old Vale or a wrong path left the icon spinning with no message.
- The newest Vale on the computer is used, even when an old one comes first on the path. On Windows the path is no longer damaged, and no console window should flash.
- Paths are no longer saved for you, so a vault that syncs works on every computer.
- Your own Vale config is never overwritten.
- Marks land on the right words after an emoji, and stay right when you edit during a check.
- Checking as you write also notices deleting, pasting and undoing. In long notes it reads only the section you are in.
- The advice box no longer opens over what you are typing, and is not cut off at the edge of the pane.
- “Turn off this rule” is in the advice box.
- The menus in the settings show what is stored. The Hugo switch no longer breaks every check.
- The defaults suit general prose. Google's guide and “alex” are off unless you had them on.
- Support for Obsidian's old editor, which is gone, was removed.
- `package.json` said MIT. The license has always been the AGPL in `LICENSE.md`, so it now says that.

## Thanks and Credits

This plugin was meant as a quick thing to _scratch my own itch._ I would like to thank and give credit to the following people and projects for making it possible to put this together so easily:

- Thanks to [Joseph Kato](https://github.com/jdkato) and his excellent [Vale](https://vale.sh/) project, which does all the heavy lifting of parsing Markdown and finding the style problems.

- Thanks to [Clemens](https://github.com/Clemens-E) and his [Obsidian LanguageTool Plugin](https://github.com/Clemens-E/obsidian-languagetool-plugin) which I forked for this project. Clemens did all the hard work of implementing the text highlighting, tooltips, and general UI. If you want even more powerful writing style checks, and don’t mind paying for a service to do it, I would highly recommend checking out his plugin.

## License

[AGPL-3.0](LICENSE.md). [`NOTICE.txt`](NOTICE.txt) has the terms of the two small parts that come from other projects.
