import { type ChangeSet, type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, type Tooltip, ViewPlugin, type ViewUpdate, showTooltip, tooltips } from "@codemirror/view";
import { setIcon } from "obsidian";
import type StyleCheckPlugin from "./index.ts";
import { type Mark, fixes } from "./text.ts";
import type { ValeAlert } from "./vale.ts";

/** Replaces the marks in a range with new ones. */
export const setMarks = StateEffect.define<{ from: number; to: number; marks: Mark[] }>();
/** Takes one mark away, and keeps it away. */
const ignoreMark = StateEffect.define<{ from: number; to: number }>();
/** Takes away every mark of a rule. */
const dropRule = StateEffect.define<string>();

const CLASS = { suggestion: "sc-style", warning: "sc-minor", error: "sc-major" };
const alertOf = (d: Decoration) => d.spec.alert as ValeAlert;

/** Places the writer has said to leave alone. They move with the text. */
const ignored = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    set = keepUntouched(set, tr.changes);
    for (const e of tr.effects) if (e.is(ignoreMark)) set = set.update({ add: [Decoration.mark({}).range(e.value.from, e.value.to)] });
    return set;
  }
});

export const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    set = keepUntouched(set, tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMarks)) {
        const { from, to, marks: fresh } = e.value;
        const skip = new Set<string>();
        tr.state.field(ignored).between(from, to, (a, b) => void skip.add(`${a},${b}`));
        set = set.update({
          filter: (a, b) => b <= from || a >= to,
          add: fresh.filter((m) => !skip.has(`${m.from},${m.to}`)).map((m) => Decoration.mark({ class: `sc-underline ${CLASS[m.alert.Severity] ?? "sc-style"}`, alert: m.alert }).range(m.from, m.to)),
          sort: true
        });
      } else if (e.is(ignoreMark)) set = set.update({ filter: (a, b) => a !== e.value.from || b !== e.value.to });
      else if (e.is(dropRule)) set = set.update({ filter: (_a, _b, d) => alertOf(d).Check !== e.value });
    }
    return set;
  },
  provide: (f) => EditorView.decorations.from(f)
});

/** Moves marks with the text, and drops the ones whose own words changed. */
function keepUntouched(set: DecorationSet, changes: ChangeSet): DecorationSet {
  if (changes.empty || !set.size) return set;
  return set.update({ filter: (from, to) => !rewrites(changes, from, to) }).map(changes);
}

/** True when an edit changes the words in a range, or adds letters to either end. */
function rewrites(changes: ChangeSet, from: number, to: number): boolean {
  let hit = false;
  changes.iterChanges((a, b, _a, _b, inserted) => {
    const text = inserted.toString();
    if (a < to && b > from) hit = true;
    else if (a === to && /^[\p{L}\p{N}]/u.test(text)) hit = true;
    else if (b === from && /[\p{L}\p{N}]$/u.test(text)) hit = true;
  });
  return hit;
}

/** The mark at the caret. The shortest one, if they are nested. */
function markAt(state: EditorState): Mark | null {
  const { main, ranges } = state.selection;
  if (ranges.length > 1) return null;
  let found: Mark | null = null;
  state.field(marks).between(main.from, main.to, (from, to, d) => {
    if (!found || to - from < found.to - found.from) found = { from, to, alert: alertOf(d) };
  });
  return found;
}

/**
 * The box with the advice. It opens when the writer goes to a mark, and never
 * by itself when a check finishes, so it does not get in the way of typing.
 */
function popup(plugin: StyleCheckPlugin): Extension {
  return StateField.define<Tooltip | null>({
    create: () => null,
    update(tip, tr) {
      if (tr.docChanged) return null;
      if (tr.selection) {
        const m = markAt(tr.state);
        if (!m) return null;
        return tip?.pos === m.from && tip.end === m.to ? tip : { pos: m.from, end: m.to, above: false, create: (view) => ({ dom: advice(plugin, view, m) }) };
      }
      if (tip && tr.effects.some((e) => e.is(setMarks) || e.is(ignoreMark) || e.is(dropRule))) {
        const m = markAt(tr.state);
        return m && m.from === tip.pos && m.to === tip.end ? tip : null;
      }
      return tip;
    },
    provide: (f) => showTooltip.from(f)
  });
}

function advice(plugin: StyleCheckPlugin, view: EditorView, m: Mark): HTMLElement {
  const { alert, from, to } = m;
  const root = createDiv({ cls: `sc-popup ${CLASS[alert.Severity] ?? "sc-style"}` });
  root.createDiv({ cls: "sc-message", text: alert.Message });
  const source = root.createDiv({ cls: "sc-source" });
  if (/^https?:/.test(alert.Link ?? "")) source.createEl("a", { text: alert.Check, href: alert.Link });
  else source.setText(alert.Check);

  const options = fixes(alert);
  if (options.length) {
    const row = root.createDiv({ cls: "sc-fixes" });
    for (const insert of options) {
      row.createEl("button", { text: insert || "Remove" }, (b) => {
        b.onclick = () => {
          // Taking a word out also takes out the space after it.
          const end = insert || view.state.sliceDoc(to, to + 1) !== " " ? to : to + 1;
          view.dispatch({ changes: { from, to: end, insert }, userEvent: "input.style" });
          view.focus();
        };
      });
    }
  }
  const action = (icon: string, text: string, run: () => void) =>
    root.createEl("button", { cls: "sc-action" }, (b) => {
      setIcon(b.createSpan(), icon);
      b.createSpan({ text });
      b.onclick = () => {
        run();
        view.focus();
      };
    });
  action("x", "Ignore here", () => view.dispatch({ effects: ignoreMark.of({ from, to }) }));
  action("eye-off", `Turn off ${alert.Check}`, () => {
    view.dispatch({ effects: dropRule.of(alert.Check) });
    void plugin.ignoreRule(alert.Check);
  });
  return root;
}

/** Waits for a pause in the writing, one timer for each editor. */
function autoCheck(plugin: StyleCheckPlugin): Extension {
  return ViewPlugin.fromClass(
    class {
      private timer = 0;
      constructor(private view: EditorView) {}
      update(u: ViewUpdate) {
        plugin.trackChanges(this.view, u);
        if (!u.docChanged) return;
        // Text that loads or syncs in is not the writer's own edit.
        if (!u.transactions.some((t) => ["input", "delete", "move", "undo", "redo"].some((e) => t.isUserEvent(e)))) return plugin.textLoaded(this.view);
        if (!plugin.settings.shouldAutoCheck) return;
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void plugin.check(this.view, { automatic: true }), 1000);
      }
      destroy() {
        window.clearTimeout(this.timer);
        plugin.forget(this.view);
      }
    }
  );
}

// The pane cuts off whatever sticks out of it, so the box must fit inside.
const insidePane = tooltips({ tooltipSpace: (view) => view.scrollDOM.getBoundingClientRect() });

export const editorExtension = (plugin: StyleCheckPlugin): Extension => [insidePane, ignored, marks, popup(plugin), autoCheck(plugin)];
