# Obsidian Writing Style Plugin

This [Obsidian](https://obsidian.md/) plugin helps you write like a pro by highlighting problematic words and phrases in your writing:

![Screenshot of the Obsidian Writing Style plugin highlighting style problems in a Note](screenshots/obsidian-writing-style.png)

> **Note**
>
> **This is a modified version** of [michenriksen/obsidian-writing-style](https://github.com/michenriksen/obsidian-writing-style) 1.0.0-beta, repaired on 29 December 2026 for current Obsidian and Vale. See [what changed](#what-changed-in-110). It needs Obsidian 1.8 or later on a computer, because Vale does not run on phones.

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

Clicking the icon reveals a menu where it's possible to trigger a writing style check of the current document. It's also possible to toggle automatic checking as you write.

Click underlined words to see the advice. From there you can apply a fix, ignore that one place, or turn the rule off.

### Configuring

The plugin starts with the [write-good](https://github.com/errata-ai/write-good) and [proselint](https://github.com/errata-ai/proselint) rules. In the settings you can add others, or start from the Google, Microsoft or Red Hat style guide. Those three are written for technical documentation.

If you already have a `.vale.ini`, put its full path in the settings. The plugin then uses your rules and never changes the file.

## Installation

1. Install [Vale](https://vale.sh) 3 or later. On Windows: `winget install -e --id errata-ai.Vale`. On a Mac: `brew install vale`. A new Vale works best, because the downloadable rules are written for it.
2. In your vault, open the hidden folder `.obsidian/plugins` and make a folder called `obsidian-writing-style`.
3. Put `main.js`, `manifest.json` and `styles.css` in it.
4. In Obsidian, open **Settings → Community plugins**, reload the list, and turn on **Writing Style**.

To build from source: `npm install`, `npm test`, `npm run build`.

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
- The plugin is marked as desktop only. Support for Obsidian's old editor, which is gone, was removed.
- `package.json` said MIT. The license has always been the AGPL in `LICENSE.md`, so it now says that.

## Thanks and Credits

This plugin was meant as a quick thing to _scratch my own itch._ I would like to thank and give credit to the following people and projects for making it possible to put this together so easily:

- Thanks to [Joseph Kato](https://github.com/jdkato) and his excellent [Vale](https://vale.sh/) project, which does all the heavy lifting of parsing Markdown and finding the style problems.

- Thanks to [Clemens](https://github.com/Clemens-E) and his [Obsidian LanguageTool Plugin](https://github.com/Clemens-E/obsidian-languagetool-plugin) which I forked for this project. Clemens did all the hard work of implementing the text highlighting, tooltips, and general UI. If you want even more powerful writing style checks, and don’t mind paying for a service to do it, I would highly recommend checking out his plugin.
