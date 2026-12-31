// Settings dialog. Edits stay in a draft until Save; appearance changes preview live and revert on Discard or close.
import {
  ACCENTS, BACKGROUND_IMAGE_LIMIT, BLOCKS, FORMATS, NAME_MAX, PROFILE_NAME_MAX, SEARCH_BOXES, ZONE_ABBREVIATION_LIST,
  backupFileName, blankLauncher, changedSharedItems, clockLabel, clone, createId, findZone, hostOf, isEqual, isValidEngineUrl, mergeEdits,
  moveItem, normalizeHttpUrl, normalizeSettings, profileIcon, serialize, sharedEditPrompt
} from './core.js';
import { CITIES } from './cities.js';
import { applyAppearance, isDark, previewAppearance } from './appearance.js';
import { h, icon, readImageFile, segmented, showModal } from './dom.js';
import { requestBookmarkAccess } from './bookmarks.js';
import { openIconPicker } from './icon-picker.js';
import { pickImportFile } from './import-review.js';
import { openShortcutEditor, suggestSiteName } from './shortcut-editor.js';
import { activeProfile, backupOf, clearHistory, createProfile, deleteProfile, renameProfile, setProfileIcon, store, subscribe, switchProfile, update } from './state.js';
import { badge, colorChoice, iconButton, inlineText, launcherFaceStyle, launcherMark, sortHandle, stepper, toast } from './widgets.js';

// The sections, listed down the left of the dialog. Each groups what used to be separate tabs: Appearance has
// the colors and the page layout, Search the engines and the history, Links the shortcuts and the launchers,
// Profiles the profiles and backups.
const TABS = [
  { name: 'Appearance', icon: 'contrast' },
  { name: 'Search', icon: 'search' },
  { name: 'Clocks', icon: 'clock' },
  { name: 'Links', icon: 'link' },
  { name: 'Profiles', icon: 'user' }
];
// Background presets per theme; the first two are the picker's base colors.
const PRESETS = {
  light: ['#f3f2f2', '#eae9e9', '#fff3e4', '#ffe3bf', '#e8f3ea'],
  dark: ['#1d1c1b', '#282725', '#3a270d', '#2b2117', '#213324']
};

const insertAt = (list, index, item) => [...list.slice(0, index), item, ...list.slice(index)];

export function openSettings({ tab = 'Appearance', launcherId = null, addLauncher = false, renameProfile: startRename = false } = {}) {
  const ui = { tab: TABS.some((t) => t.name === tab) ? tab : 'Appearance', links: launcherId || addLauncher ? 'launchers' : 'shortcuts', engineBox: 'web', format: 'json', scope: 'current', expanded: launcherId, saved: clone(store.settings) };
  let draft = clone(store.settings);
  if (addLauncher) {
    const fresh = blankLauncher();
    draft.launchers.push(fresh);
    ui.expanded = fresh.id;
  }

  const dirty = () => !isEqual(draft, ui.saved);
  const canClose = () => !dirty() || window.confirm('Discard unsaved settings changes?');
  // Run when the dialog closes.
  const cleanUp = [];

  showModal({
    labelledBy: 'set-title',
    className: 'settings',
    canClose,
    onClose: () => {
      cleanUp.forEach((fn) => fn());
      previewAppearance(null);
      applyAppearance(store.settings);
    },
    build(dialog, close) {
      const tabs = h('div.tabs', { role: 'tablist', 'aria-label': 'Settings sections' });
      const panel = h('div.dialog-body', { role: 'tabpanel', id: 'settings-panel', tabindex: '-1' });
      const status = h('span.status', { role: 'status' });
      // Names the profile these settings belong to.
      const kicker = h('span.kicker');
      const showProfile = () => { kicker.textContent = `${activeProfile().name.toUpperCase()} PROFILE`; };
      const discard = h('button.btn.outline', { type: 'button' }, 'Discard');
      const save = h('button.btn.primary', { type: 'button' }, 'Save');

      // What stops Save: the section it is in, what to say, and how to get to it. show() opens the right list and
      // returns the control to fix.
      const problems = () => {
        const found = [];
        for (const [box, meta] of Object.entries(SEARCH_BOXES)) {
          for (const engine of draft.engines[box].list) {
            if (engine.name.trim() && isValidEngineUrl(engine.url)) continue;
            found.push({
              tab: 'Search', text: `The ${meta.kicker} engine “${engine.name}” needs an address with %s.`,
              show: () => { ui.engineBox = box; return `[data-engine-id="${CSS.escape(engine.id)}"] .sub .inline-text`; }
            });
          }
        }
        for (const group of draft.launchers) {
          group.links.forEach((link, i) => {
            const named = Boolean(link.name.trim());
            if (named && normalizeHttpUrl(link.url).ok) return;
            found.push({
              tab: 'Links', text: `A link in ${group.name} needs ${named ? 'an address' : 'a name'}.`,
              show: () => {
                ui.links = 'launchers';
                ui.expanded = group.id;
                return `.launcher-editor [data-link-index="${i}"] .${named ? 'link-url' : 'link-name'}`;
              }
            });
          });
        }
        return found;
      };
      const showProblem = (problem) => {
        const selector = problem.show();
        openTab(problem.tab);
        const target = panel.querySelector(selector);
        target?.scrollIntoView({ block: 'center' });
        if (target?.matches('input')) target.focus();
        else target?.click();
      };

      let shownStatus = '';
      const touch = () => {
        const changed = dirty();
        const blocking = changed ? problems() : [];
        // What stops Save is said here, next to the button it disables, and marked on its section; a click goes there.
        const [problem] = blocking;
        const text = problem?.text || (changed ? 'Unsaved changes' : 'All changes saved');
        if (text !== shownStatus) {
          shownStatus = text;
          status.className = `status${changed ? ' dirty' : ''}`;
          status.replaceChildren(h('span.dot', { 'aria-hidden': 'true' }), problem
            ? h('button.status-link', { type: 'button', title: 'Show it', onclick: () => { const [first] = problems(); if (first) showProblem(first); } }, text)
            : text);
        }
        for (const [name, button] of tabButtons) {
          const bad = blocking.some((p) => p.tab === name);
          button.querySelector('.tab-mark').hidden = !bad;
        }
        discard.disabled = !changed;
        save.disabled = !changed || blocking.length > 0;
        previewAppearance(draft);
      };

      const requestClose = () => { if (canClose()) close(); };

      // The section list stays; choosing a section only moves the marks, so focus stays on it.
      const tabButtons = new Map(TABS.map(({ name, icon: mark }) => [name, h('button.tab', {
        type: 'button', role: 'tab', id: `tab-${name}`, 'aria-controls': 'settings-panel',
        onclick: () => openTab(name),
        onkeydown: (event) => {
          const names = TABS.map((t) => t.name);
          const i = names.indexOf(name);
          // Up and down follow the list at the side, left and right the row it becomes in a narrow window.
          const next = {
            ArrowDown: names[(i + 1) % names.length], ArrowRight: names[(i + 1) % names.length],
            ArrowUp: names.at(i - 1), ArrowLeft: names.at(i - 1), Home: names[0], End: names.at(-1)
          }[event.key];
          if (!next) return;
          event.preventDefault();
          openTab(next);
          tabButtons.get(next).focus();
        }
      }, icon(mark, 18), h('span.tab-name', {}, name), h('span.tab-mark', { hidden: true }, icon('alert', 16, 2.2), h('span.sr-only', {}, 'Needs a fix')))]));
      tabs.append(...tabButtons.values());
      const openTab = (name) => {
        ui.tab = name;
        for (const [key, button] of tabButtons) {
          button.setAttribute('aria-selected', String(key === name));
          button.tabIndex = key === name ? 0 : -1;
        }
        panel.setAttribute('aria-labelledby', `tab-${name}`);
        renderPanel();
        panel.scrollTop = 0;
      };
      const sideways = window.matchMedia('(max-width: 800px)');
      const orient = () => tabs.setAttribute('aria-orientation', sideways.matches ? 'horizontal' : 'vertical');
      orient();
      sideways.addEventListener('change', orient);
      cleanUp.push(() => sideways.removeEventListener('change', orient));

      // The control to focus after a re-render: the same one by its data-focus-key, else its neighbour (the other end of
      // a stepper, the row before a removed last row), else the section itself, so the keyboard never leaves the dialog.
      const refocus = (key) => {
        const find = (k) => panel.querySelector(`[data-focus-key="${CSS.escape(k)}"]:not(:disabled)`);
        const [, start, number] = /^(.*:)(-?\d+)$/.exec(key) || [];
        const neighbour = !start ? null : start.startsWith('remove-') ? find(`${start}${number - 1}`) : find(`${start}${-number}`);
        ((key && find(key)) || neighbour || panel).focus({ preventScroll: true });
      };
      const renderPanel = () => {
        const builders = { Appearance: appearanceSection, Search: searchSection, Clocks: clocksSection, Links: linksSection, Profiles: profilesSection };
        const scroll = panel.scrollTop;
        const focused = panel.contains(document.activeElement) ? document.activeElement : null;
        panel.replaceChildren(...builders[ui.tab]().flat().filter(Boolean));
        panel.scrollTop = scroll;
        if (focused) refocus(focused.dataset.focusKey || '');
        touch();
      };

      // Icons are kept between re-renders: moving or renaming one row doesn't load every website icon again.
      // look is what the icon is drawn from; a change to it draws a new one.
      const icons = new Map();
      const keepIcon = (key, look, draw) => {
        const kept = icons.get(key);
        if (kept && isEqual(kept.look, look)) return kept.el;
        const el = draw();
        icons.set(key, { look, el });
        return el;
      };

      // Takes away the "Removed …, Undo" toast once the draft it belongs to is saved, dropped or replaced.
      let dismissUndo = () => {};
      cleanUp.push(() => dismissUndo());
      const removed = (name, undo) => {
        dismissUndo = toast(`Removed ${name}`, { label: 'Undo', run: () => { change(undo); panel.focus({ preventScroll: true }); } });
      };
      const resetDraft = () => {
        dismissUndo();
        ui.saved = clone(store.settings);
        draft = clone(store.settings);
      };

      // Another tab saved this profile: with nothing edited here the dialog just shows the new settings. An edited
      // draft stays as it is and is merged over them on Save.
      let seen = store.settings;
      cleanUp.push(subscribe(() => {
        if (store.settings === seen) return;
        seen = store.settings;
        const typing = panel.contains(document.activeElement) && document.activeElement.matches('input');
        if (dirty() || typing || dialog.closest('[inert]')) return;
        resetDraft();
        renderPanel();
      }));

      // Re-render the panel after a structural change; text edits only call touch().
      const change = (fn) => { fn(); renderPanel(); };
      // A name or address edited in place. Re-rendering would drop a click that ended the edit on another
      // control, so the panel is rebuilt only when the edit ended on empty space.
      const editText = (fn) => (value, how) => { fn(value); if (how === 'blank') renderPanel(); else touch(); };
      const checkUrl = (value) => { const check = normalizeHttpUrl(value); return check.ok ? { ok: true, value: check.url } : { ok: false, msg: check.msg }; };

      // The pieces every section is built from.
      const groupHead = (title, ...actions) => h('div.group-head', {}, h('h2', {}, title), actions.length ? h('div.inline', {}, ...actions) : null);
      const addButton = (label, onclick, primary = false) => h(`button.btn.small.${primary ? 'primary' : 'outline'}`, { type: 'button', onclick }, icon('plus', 14, 2.2), label);
      const toggle = ({ on, label, key, describedBy = null, onclick }) => h('button.switch', {
        type: 'button', role: 'switch', 'aria-checked': String(Boolean(on)), 'aria-describedby': describedBy, dataset: { focusKey: key }, onclick
      }, h('span.track', { 'aria-hidden': 'true' }, h('span.knob')), label);
      // key names the list and the row's place in it (see refocus).
      const removeButton = (label, key, onclick, props = {}) => h('button.icon-btn', {
        type: 'button', 'aria-label': label, title: 'Remove', dataset: { focusKey: `remove-${key}` }, onclick, ...props
      }, icon('trash', 16));
      // A warning on the row it is about; sync() shows or hides it after an edit in place.
      const rowWarning = (text, isBad) => {
        const el = h('span.row-msg', { hidden: !isBad() }, icon('alert', 14, 2.2), text);
        el.sync = () => { el.hidden = !isBad(); };
        return el;
      };
      // Starts editing the text at `selector` (a new row's name), as if it had been clicked.
      const startEdit = (selector) => panel.querySelector(selector)?.click();

      // ---------- Appearance: colors, then the page layout ----------
      const appearanceSection = () => {
        const bg = draft.background;
        const shown = bg[isDark(draft) ? 'dark' : 'light'];
        const colors = h('div.form-grid', {},
          h('span.field-label', { id: 'lbl-theme' }, 'Theme'),
          segmented({
            labelledBy: 'lbl-theme', focusKey: 'theme', value: draft.theme,
            options: [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System' }],
            onChange: (value) => change(() => { draft.theme = value; })
          }),
          h('span.field-label', { id: 'lbl-acc' }, 'Accent'),
          colorChoice({
            label: 'Accent', focusKey: 'accent', value: draft.accent,
            options: Object.entries(ACCENTS).map(([key, accent]) => ({ value: key, label: accent.label, fill: accent.preview, fg: '#f3f2f2' })),
            onChange: (value) => change(() => { draft.accent = value; })
          }),
          h('span.field-label', { id: 'lbl-bg' }, 'Background'),
          segmented({
            labelledBy: 'lbl-bg', focusKey: 'bg-type', value: bg.type,
            options: [
              { value: 'solid', content: [h('span.bg-preview', { 'aria-hidden': 'true', style: { background: shown.solid || 'var(--bg)' } }), 'Solid'] },
              { value: 'gradient', content: [h('span.bg-preview', { 'aria-hidden': 'true', style: { background: `linear-gradient(165deg, ${shown.from}, ${shown.to})` } }), 'Gradient'] },
              { value: 'image', content: [h('span.bg-preview', { 'aria-hidden': 'true', style: { background: 'repeating-linear-gradient(45deg, var(--surface) 0 8px, var(--control) 8px 9px)' } }), 'Image'] }
            ],
            onChange: (value) => change(() => { bg.type = value; })
          })
        );
        if (bg.type === 'solid') {
          colors.append(...colorRow('light', ['solid']), ...colorRow('dark', ['solid']));
        } else if (bg.type === 'gradient') {
          colors.append(...colorRow('light', ['from', 'to']), ...colorRow('dark', ['from', 'to']));
        } else {
          const note = h('span.note', { 'aria-live': 'polite' }, bg.image ? 'Image stored in this browser.' : 'No image yet. JPG, PNG, WebP or GIF up to 3 MB.');
          colors.append(
            h('span.field-label.sub', {}, 'Image'),
            h('div.inline', {},
              h('label.btn.outline.small', { class: 'file-btn' }, 'Choose image',
                h('input', {
                  type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif',
                  onchange: async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    try {
                      const image = await readImageFile(file, BACKGROUND_IMAGE_LIMIT);
                      change(() => { bg.image = image; });
                    } catch (error) {
                      note.textContent = error.message;
                    }
                  }
                })),
              bg.image ? h('button.btn.small', { type: 'button', onclick: () => change(() => { bg.image = ''; }) }, 'Remove image') : null,
              note)
          );
        }

        const blocks = draft.layout.blocks;
        const { rows, perRow } = draft.layout;
        const layout = h('div.form-grid', {},
          h('span.field-label.top', {}, 'Block order'),
          h('ol.block-list', {}, ...blocks.map((block, i) => h('li', { dataset: { sortRow: '' } },
            sortHandle({ item: block, index: i, count: blocks.length, label: BLOCKS[block], onMove: (from, to) => change(() => { draft.layout.blocks = moveItem(blocks, from, to); }) }),
            h('span.num', {}, String(i + 1).padStart(2, '0')),
            h('span.title', {}, BLOCKS[block])))),
          h('span.field-label', {}, 'Shortcut grid'),
          h('div.inline', { style: { gap: '10px' } },
            stepper({ value: rows, min: 1, max: 4, label: 'rows', focusKey: 'rows', onChange: (n) => change(() => { draft.layout.rows = n; }) }),
            h('span.note', {}, rows === 1 ? 'row of' : 'rows of'),
            stepper({ value: perRow, min: 4, max: 12, label: 'shortcuts per row', focusKey: 'per-row', onChange: (n) => change(() => { draft.layout.perRow = n; }) }),
            h('span.note', {}, `Up to ${rows * perRow} per page`)),
          h('span.field-label', {}, 'Category row'),
          toggle({
            on: draft.layout.showCategories, key: 'categories', label: 'Show categories, Edit and Add above shortcuts',
            onclick: () => change(() => { draft.layout.showCategories = !draft.layout.showCategories; })
          }),
          h('span.field-label.top', {}, 'Bookmarks bar'),
          h('div.stack', {},
            toggle({
              on: draft.layout.showBookmarks, key: 'bookmarks', label: 'Show browser bookmarks at the top',
              onclick: async () => {
                // Turning it on asks Chrome for access to bookmarks (once); without it the bar stays off.
                if (!draft.layout.showBookmarks && !await requestBookmarkAccess()) {
                  toast('The bookmarks bar needs access to your bookmarks.');
                  return;
                }
                change(() => { draft.layout.showBookmarks = !draft.layout.showBookmarks; });
              }
            }),
            h('span.note', {}, 'Chrome’s own bar can’t be hidden from here: Ctrl+Shift+B (⌘+Shift+B on Mac).')));
        return [groupHead('Colors'), colors, groupHead('Layout'), layout];
      };

      // One row per theme: the solid color, or the gradient's start and end.
      const colorRow = (theme, keys) => {
        const colors = draft.background[theme];
        const name = theme === 'light' ? 'Light theme' : 'Dark theme';
        const part = { solid: ' color', from: ' start', to: ' end' };
        return [
          h('span.field-label.sub', {}, name),
          h('div.inline', {},
            ...keys.map((key) => colorChoice({
              label: `${name}${part[key]}`, focusKey: `bg-${theme}-${key}`, value: colors[key],
              options: PRESETS[theme].map((hex) => ({ value: hex, label: hex, fill: hex })),
              onChange: (value) => change(() => { colors[key] = value; })
            })),
            keys[0] === 'solid' && colors.solid ? h('button.btn.small', { type: 'button', onclick: () => change(() => { colors.solid = ''; }) }, 'Use theme color') : null)
        ];
      };

      // ---------- Search: engines per box, then the history ----------
      const searchSection = () => {
        const box = ui.engineBox;
        const group = draft.engines[box];
        const list = group.list;
        const checkEngineUrl = (value) => (isValidEngineUrl(value.trim())
          ? { ok: true, value: value.trim() }
          : { ok: false, msg: 'The address must start with http(s):// and contain %s.' });
        const rows = list.map((engine, i) => {
          const isDefault = group.default === engine.id;
          const warning = rowWarning('Needs http(s):// and %s where the search goes.', () => !engine.name.trim() || !isValidEngineUrl(engine.url));
          const edited = (fn) => (value, how) => { fn(value); warning.sync(); if (how === 'blank') renderPanel(); else touch(); };
          return h('li', { dataset: { sortRow: '', engineId: engine.id } },
            sortHandle({ item: engine, index: i, count: list.length, label: engine.name, onMove: (from, to) => change(() => { group.list = moveItem(list, from, to); }) }),
            h('span.grow', {},
              inlineText({
                value: engine.name, maxlength: NAME_MAX.engine, label: `Name of ${engine.name}: click to rename`, className: 'title', onCommit: edited((value) => { engine.name = value; }),
                // A new engine has no address yet: Enter in its name moves on to it.
                onEnter: () => { if (!isValidEngineUrl(engine.url)) startEdit(`[data-engine-id="${CSS.escape(engine.id)}"] .sub .inline-text`); }
              }),
              h('span.sub', {},
                inlineText({ value: engine.url, type: 'url', check: checkEngineUrl, label: `Address of ${engine.name}: click to change`, onCommit: edited((value) => { engine.url = value; }) })),
              warning),
            h('button.pill', {
              type: 'button', 'aria-pressed': String(isDefault), dataset: { focusKey: `default-${engine.id}` },
              'aria-label': isDefault ? `${engine.name} is the default` : `Make ${engine.name} the default`,
              onclick: () => change(() => { group.default = engine.id; })
            }, isDefault ? 'Default' : 'Make default'),
            removeButton(`Remove ${engine.name}`, `engine:${i}`, () => {
              change(() => {
                group.list = list.filter((e) => e.id !== engine.id);
                if (isDefault) group.default = group.list[0].id;
              });
              removed(engine.name, () => { group.list = insertAt(group.list, i, engine); if (isDefault) group.default = engine.id; });
            }, { disabled: list.length === 1 }));
        });
        return [
          groupHead('Engines', addButton('Add engine', () => {
            const fresh = { id: createId('en'), name: 'New engine', url: 'https://' };
            change(() => { group.list.push(fresh); });
            startEdit(`[data-engine-id="${CSS.escape(fresh.id)}"] .title .inline-text`);
          })),
          segmented({
            label: 'Search box', focusKey: 'box', value: box,
            options: Object.entries(SEARCH_BOXES).map(([key, meta]) => ({ value: key, label: meta.kicker })),
            onChange: (value) => change(() => { ui.engineBox = value; })
          }),
          h('ul.list', {}, ...rows),
          h('span.note', {}, 'Click a name or address to change it. %s marks where your search goes.'),
          h('div.stack', {},
            toggle({
              on: group.shared, key: 'engines-shared', describedBy: 'engines-shared-note', label: `Same ${SEARCH_BOXES[box].kicker} engines on all profiles`,
              onclick: () => change(() => { if (group.shared) delete group.shared; else group.shared = true; })
            }),
            h('span.note', { id: 'engines-shared-note' }, group.shared
              ? 'Changes to this list and its default apply to every profile.'
              : 'Off: this list and its default belong to the profile in use only.')),
          groupHead('History'),
          h('div.between', {},
            h('span.note', {}, 'Past searches are used for suggestions and kept on this device, for all profiles.'),
            h('button.btn.outline.small', { type: 'button', onclick: () => { const putBack = clearHistory(); toast('Search history cleared', { label: 'Undo', run: putBack }); } }, 'Clear history'))
        ];
      };

      // ---------- Clocks ----------
      const clocksSection = () => {
        const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
        const add = h('input.input.compact', { id: 'add-tz', type: 'text', placeholder: 'Add a city or time zone, e.g. Paris, PDT or CET', list: 'tz-list', style: { flex: 1, minWidth: 0, height: '44px' } });
        const addMsg = h('span.msg.bad', { 'aria-live': 'polite' });
        const addClock = () => {
          if (!add.value.trim()) return;
          const found = findZone(add.value, zones);
          if (!found) { addMsg.textContent = `No city or time zone found for “${add.value.trim()}”. Try a larger city nearby, an abbreviation like PDT, or a zone like Asia/Taipei.`; return; }
          // Two cities in one zone (Boston, New York) can both be listed.
          const listed = draft.clocks.world.find((c) => c.tz === found.tz && c.city.toLowerCase() === found.city.toLowerCase());
          if (listed) { addMsg.textContent = `${clockLabel(listed, new Date())} (${found.tz}) is already listed.`; return; }
          // Without a label the clock shows its live abbreviation (or city); the user can rename it in the list.
          change(() => { draft.clocks.world.push(found); });
          panel.querySelector('#add-tz')?.focus();
        };
        add.addEventListener('input', () => { addMsg.textContent = ''; });
        add.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); addClock(); } });
        const world = draft.clocks.world;
        return [
          groupHead('Main clock'),
          h('div.form-grid', {},
            h('span.field-label', { id: 'hour-format' }, 'Time format'),
            segmented({
              labelledBy: 'hour-format', focusKey: 'hour-format', value: draft.clocks.hour12 ? '12' : '24',
              options: [{ value: '24', label: '24-hour' }, { value: '12', label: '12-hour' }],
              onChange: (value) => change(() => { draft.clocks.hour12 = value === '12'; })
            }),
            h('span.field-label', {}, 'Seconds'),
            toggle({ on: draft.clocks.showSeconds, key: 'seconds', label: 'Show seconds', onclick: () => change(() => { draft.clocks.showSeconds = !draft.clocks.showSeconds; }) })),
          groupHead('World clocks'),
          h('div', { style: { display: 'flex', gap: '8px' } },
            h('label.sr-only', { for: 'add-tz' }, 'Add a time zone'),
            add,
            h('button.btn.outline', { type: 'button', onclick: addClock }, icon('plus', 14, 2.2), 'Add clock')),
          addMsg,
          world.length ? h('ul.list', {}, ...world.map((clock, i) => {
            const zoneName = () => clockLabel({ ...clock, city: '' }, new Date());
            const shown = clockLabel(clock, new Date());
            return h('li', { dataset: { sortRow: '' } },
              sortHandle({ item: clock, index: i, count: world.length, label: shown, onMove: (from, to) => change(() => { draft.clocks.world = moveItem(world, from, to); }) }),
              h('span.grow', {},
                // An emptied name goes back to the zone's own name.
                inlineText({
                  value: clock.city, maxlength: NAME_MAX.clock, display: (value) => value || zoneName(), check: (value) => ({ ok: true, value: value.trim() }), className: 'title',
                  label: `Name of the ${clock.tz} clock: click to rename`, onCommit: editText((value) => { clock.city = value; })
                }),
                h('span.sub', {}, clock.tz)),
              removeButton(`Remove ${shown}`, `clock:${i}`, () => {
                change(() => { draft.clocks.world = world.filter((c) => c !== clock); });
                removed(shown, () => { draft.clocks.world = insertAt(draft.clocks.world, i, clock); });
              }));
          })) : h('p.note', {}, 'No world clocks. Only the local clock is shown.'),
          world.length ? h('span.note', {}, 'Click a name to rename it; clear it to show the zone’s own name.') : null,
          h('datalist', { id: 'tz-list' },
            ...ZONE_ABBREVIATION_LIST.map(([name, tz]) => h('option', { value: name, label: tz })),
            ...CITIES.map(([name, tz]) => h('option', { value: name, label: tz })),
            ...zones.map((z) => h('option', { value: z })))
        ];
      };

      // ---------- Links: shortcuts and launchers, one list at a time ----------
      const linksSection = () => {
        const launchers = ui.links === 'launchers';
        const kinds = segmented({
          label: 'Kind of link', value: ui.links,
          options: [{ value: 'shortcuts', label: `Shortcuts (${draft.shortcuts.length})` }, { value: 'launchers', label: `Launchers (${draft.launchers.length})` }],
          focusKey: 'links',
          onChange: (value) => { ui.links = value; renderPanel(); panel.scrollTop = 0; }
        });
        const { actions, body } = launchers ? launcherList() : shortcutList();
        return [h('div.between', {}, kinds, h('div.inline', {}, ...actions)), ...body];
      };

      // The shortcut editor opens over Settings and edits the draft, so changes wait for Save.
      const shortcutList = () => {
        const list = draft.shortcuts;
        const edit = (id) => openShortcutEditor(id, {
          shortcuts: draft.shortcuts,
          commit: (fn) => {
            change(() => fn(draft.shortcuts));
            // The editor closes right after; then put focus back on the edited row.
            const target = id || draft.shortcuts[draft.shortcuts.length - 1]?.id;
            queueMicrotask(() => (panel.querySelector(`[data-edit-id="${CSS.escape(target || '')}"]`) || panel.querySelector('.btn.primary'))?.focus());
          }
        });
        const items = list.map((item, i) => h('li', { dataset: { sortRow: '' } },
          sortHandle({ item, index: i, count: list.length, label: item.name, onMove: (from, to) => change(() => { draft.shortcuts = moveItem(list, from, to); }) }),
          // Clicking the icon opens the icon picker; the change waits for Save like the rest of the draft.
          iconButton({
            mark: keepIcon(item.id, { name: item.name, url: item.url, icon: item.icon }, () => badge(item)),
            label: `Change icon of ${item.name}`,
            onclick: () => openIconPicker({
              icon: item.icon, name: item.name, url: item.url,
              onApply: (next) => { change(() => { item.icon = next; }); panel.querySelector(`[data-icon-id="${CSS.escape(item.id)}"]`)?.focus(); }
            })
          }, { dataset: { iconId: item.id } }),
          h('span.grow', {},
            inlineText({ value: item.name, maxlength: NAME_MAX.shortcut, label: `Name of ${item.name}: click to rename`, className: 'title', onCommit: editText((value) => { item.name = value; }) }),
            h('span.sub', {}, `${item.category || 'No category'} · `,
              inlineText({ value: item.url, type: 'url', display: hostOf, check: checkUrl, label: `Address of ${item.name}: click to change`, onCommit: editText((value) => { item.url = value; }) }),
              item.shared ? ' · All profiles' : '')),
          h('button.btn.small.quiet-outline', { type: 'button', 'aria-label': `Edit ${item.name} shortcut`, dataset: { editId: item.id }, onclick: () => edit(item.id) }, 'Edit'),
          removeButton(`Remove ${item.name} shortcut`, `shortcut:${i}`, () => {
            if (item.shared && !window.confirm(`${item.name} shows on all profiles. Remove it from every profile?`)) return;
            change(() => { draft.shortcuts = draft.shortcuts.filter((s) => s.id !== item.id); });
            removed(item.name, () => { draft.shortcuts = insertAt(draft.shortcuts, i, item); });
          })));
        return {
          actions: [addButton('Add shortcut', () => edit(null), true)],
          body: [
            h('span.note', {}, 'Tiles under the search boxes. Click an icon, name or address to change it; Edit has the group and sharing.'),
            list.length ? h('ul.list', {}, ...items) : h('p.note', {}, 'No shortcuts yet.')
          ]
        };
      };

      const launcherList = () => {
        const groups = draft.launchers;
        const items = groups.map((group, i) => {
          const expanded = ui.expanded === group.id;
          // The whole row opens the links, not just the arrow button; its own controls keep their jobs.
          const toggleLinks = () => change(() => { ui.expanded = expanded ? null : group.id; });
          return h(`li.opens${expanded ? '.expanded' : ''}`, {
            dataset: { sortRow: '', launcherId: group.id },
            onclick: (event) => { if (!event.target.closest('button, input, a, .inline-edit, .launcher-editor')) toggleLinks(); }
          },
            sortHandle({ item: group, index: i, count: groups.length, label: group.name, onMove: (from, to) => change(() => { draft.launchers = moveItem(groups, from, to); }) }),
            iconButton({
              mark: keepIcon(group.id, { name: group.name, url: group.links[0]?.url, icon: group.icon }, () => h('span.badge.launcher-face', {
                'aria-hidden': 'true', style: { width: '40px', height: '40px', fontSize: '13px', ...launcherFaceStyle(group.icon) }
              }, launcherMark(group))),
              label: `Change icon of ${group.name}`,
              onclick: () => openIconPicker({
                icon: group.icon, name: group.name, url: group.links[0]?.url || '',
                onApply: (next) => { change(() => { group.icon = next; }); panel.querySelector(`[data-icon-id="${CSS.escape(group.id)}"]`)?.focus(); }
              })
            }, { dataset: { iconId: group.id } }),
            h('span.grow', {},
              inlineText({ value: group.name, maxlength: NAME_MAX.launcher, label: `Name of ${group.name}: click to rename`, className: 'title', onCommit: editText((value) => { group.name = value; }) }),
              h('span.sub', {}, `${group.links.length} link${group.links.length === 1 ? '' : 's'}${group.shared ? ' · All profiles' : ''}`)),
            h('button.icon-btn.fold', {
              type: 'button', 'aria-expanded': String(expanded), 'aria-label': `${expanded ? 'Hide' : 'Show'} the links of ${group.name}`,
              title: expanded ? 'Hide links' : 'Show links', dataset: { focusKey: `links-${group.id}` },
              onclick: toggleLinks
            }, icon('chevronDown', 16, 2.2)),
            removeButton(`Remove ${group.name} launcher`, `launcher:${i}`, () => {
              if (group.shared && !window.confirm(`${group.name} shows on all profiles. Remove it from every profile?`)) return;
              change(() => { draft.launchers = draft.launchers.filter((g) => g.id !== group.id); if (expanded) ui.expanded = null; });
              removed(group.name, () => { draft.launchers = insertAt(draft.launchers, i, group); if (expanded) ui.expanded = group.id; });
            }),
            expanded ? launcherLinks(group) : null);
        });
        return {
          actions: [addButton('Add launcher', () => {
            const fresh = blankLauncher();
            change(() => { draft.launchers.push(fresh); ui.expanded = fresh.id; });
            startEdit(`[data-launcher-id="${CSS.escape(fresh.id)}"] .title .inline-text`);
          }, true)],
          body: [
            h('span.note', {}, 'Buttons in the bottom dock; each opens a list of links. Click a launcher to edit its links; click its icon or name to change those.'),
            groups.length ? h('ul.list', {}, ...items) : h('p.note', {}, 'No launchers yet.')
          ]
        };
      };

      // A launcher's links, under its row: each a website icon, a name field and an address field, plus the sharing
      // switch. They are plain fields, not text edited in place, so a new link is typed straight in.
      const launcherLinks = (group) => {
        const links = group.links.map((link, i) => {
          const mark = h('span.link-mark');
          const showMark = () => { const check = normalizeHttpUrl(link.url); const look = { name: link.name, url: check.ok ? check.url : '' }; mark.replaceChildren(keepIcon(link, look, () => badge(look))); };
          // The footer names what blocks Save; here the address field is marked once it holds something that isn't one.
          const edited = () => { url.setAttribute('aria-invalid', String(Boolean(link.url.trim()) && !normalizeHttpUrl(link.url).ok)); touch(); };
          // While the name is empty it is filled in from the address, as in the shortcut editor; typing a name stops that.
          let unnamed = !link.name.trim();
          let lookup = null;
          const suggestName = () => {
            clearTimeout(lookup);
            const check = normalizeHttpUrl(link.url);
            if (!unnamed || !check.ok || !new URL(check.url).hostname.includes('.')) return;
            lookup = setTimeout(async () => {
              const found = await suggestSiteName(check.url);
              if (!unnamed || !found || normalizeHttpUrl(link.url).url !== check.url || !group.links.includes(link)) return;
              link.name = found;
              // The row may have been redrawn while the website was read.
              if (name.isConnected) { name.value = found; showMark(); edited(); } else renderPanel();
            }, 500);
          };
          const name = h('input.input.tight.link-name', {
            type: 'text', value: link.name, maxlength: NAME_MAX.link, placeholder: 'Name', 'aria-label': `Name of link ${i + 1}`, spellcheck: 'false', autocomplete: 'off',
            oninput: () => { link.name = name.value; unnamed = !name.value.trim(); edited(); },
            onchange: showMark,
            onkeydown: (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); url.focus(); } }
          });
          const url = h('input.input.tight.link-url', {
            type: 'text', inputmode: 'url', value: link.url, placeholder: 'example.com', 'aria-label': `Address of ${link.name || `link ${i + 1}`}`, spellcheck: 'false', autocomplete: 'off',
            oninput: () => { link.url = url.value; edited(); suggestName(); },
            // A finished address is shown as it will be saved, and its website icon appears.
            onchange: () => { const check = normalizeHttpUrl(link.url); if (check.ok) { link.url = check.url; url.value = check.url; } showMark(); edited(); }
          });
          showMark();
          url.setAttribute('aria-invalid', String(Boolean(link.url.trim()) && !normalizeHttpUrl(link.url).ok));
          return h('div.link-row', { dataset: { sortRow: '', linkIndex: i } },
            sortHandle({ item: link, index: i, count: group.links.length, label: link.name || 'link', onMove: (from, to) => change(() => { group.links = moveItem(group.links, from, to); }) }),
            mark, name, url,
            h('button.icon-btn.small', {
              type: 'button', 'aria-label': `Remove ${link.name || `link ${i + 1}`}`, title: 'Remove', dataset: { focusKey: `remove-link:${i}` },
              onclick: () => {
                change(() => { group.links = group.links.filter((l) => l !== link); });
                // An empty new row has nothing to bring back.
                if (link.name || link.url) removed(link.name || 'the link', () => { group.links = insertAt(group.links, i, link); });
              }
            }, icon('close', 14, 2.2)));
        });
        return h('div.launcher-editor', {},
          ...(links.length ? links : [h('p.note', { style: { margin: 0 } }, 'No links yet.')]),
          h('div.between', {},
            h('button.btn.outline.small', {
              type: 'button',
              onclick: () => {
                change(() => { group.links.push({ name: '', url: '' }); });
                panel.querySelector(`.launcher-editor [data-link-index="${group.links.length - 1}"] .link-name`)?.focus();
              }
            }, icon('plus', 14, 2.2), 'Add link'),
            toggle({
              on: group.shared, key: `shared-${group.id}`, label: 'Show on all profiles',
              onclick: () => change(() => { if (group.shared) delete group.shared; else group.shared = true; })
            })));
      };

      // ---------- Profiles, then backups ----------
      // Profile actions apply at once. Switching or adding one loads its settings into this dialog.
      const loadProfile = async (action, { rename = false } = {}) => {
        if (!canClose()) return;
        // A profile that couldn't be stored changes nothing (the page says so), so the draft stays.
        if (await action() === null) return;
        resetDraft();
        showProfile();
        renderPanel();
        if (rename) renameActive();
      };
      // A new profile starts with its name being edited, like a new launcher or engine.
      const renameActive = () => startEdit(`[data-profile-id="${CSS.escape(store.profiles.active)}"] .title .inline-text`);

      const profilesSection = () => {
        const { list, active } = store.profiles;
        const items = list.map((profile) => {
          const on = profile.id === active;
          // The icon is a button: clicking it opens the icon picker. Icon changes apply at once, like the other profile actions.
          const mark = profileIcon(profile);
          const refocus = () => { renderPanel(); panel.querySelector(`[data-profile-icon="${profile.id}"]`)?.focus(); };
          const pickIcon = iconButton({
            mark: badge({ name: profile.name, url: '', icon: mark }, `profile${on ? ' on' : ''}`),
            label: `Change icon of the ${profile.name} profile`,
            onclick: () => openIconPicker({
              icon: mark, name: profile.name, allowNone: true, neutral: true, requireUrl: true,
              onApply: (next) => { setProfileIcon(profile.id, next); refocus(); },
              onReset: () => { setProfileIcon(profile.id, null); refocus(); }
            })
          });
          pickIcon.dataset.profileIcon = profile.id;
          return h('li', { dataset: { profileId: profile.id } },
            pickIcon,
            h('span.grow', {},
              inlineText({
                value: profile.name, maxlength: PROFILE_NAME_MAX, className: 'title', label: `Name of the ${profile.name} profile: click to rename`,
                onCommit: (value, how) => {
                  renameProfile(profile.id, value);
                  showProfile();
                  // The stored name can differ from what was typed (a name already in use gets a number).
                  const stored = store.profiles.list.find((p) => p.id === profile.id).name;
                  if (how === 'blank' || stored !== value) renderPanel();
                }
              })),
            on
              ? h('span.tag', {}, 'In use')
              : h('button.btn.small.quiet-outline', { type: 'button', 'aria-label': `Use ${profile.name} profile`, onclick: () => loadProfile(() => switchProfile(profile.id)) }, 'Use'),
            on ? null : h('button.icon-btn', {
              type: 'button', 'aria-label': `Delete ${profile.name} profile`, title: 'Delete profile',
              onclick: () => {
                if (!window.confirm(`Delete the ${profile.name} profile and all its settings?`)) return;
                deleteProfile(profile.id);
                renderPanel();
                toast(`Deleted ${profile.name}`);
              }
            }, icon('trash', 16)));
        });

        const meta = FORMATS[ui.format];
        const all = ui.scope === 'all' && list.length > 1;
        const fileName = backupFileName({ profileName: all ? null : activeProfile().name, extension: meta.ext });
        return [
          groupHead('Profiles',
            h('button.btn.small.outline', { type: 'button', onclick: () => loadProfile(() => createProfile({ copy: true }), { rename: true }) }, 'Duplicate current'),
            addButton('New profile', () => loadProfile(() => createProfile(), { rename: true }), true)),
          h('span.note', {}, 'Each profile keeps its own settings; the other sections edit the one in use. Switching, renaming and deleting apply right away.'),
          h('ul.list', {}, ...items),
          groupHead('Backup'),
          h('div.form-grid', {},
            h('span.field-label', { id: 'lbl-scope' }, 'Export'),
            segmented({
              labelledBy: 'lbl-scope', focusKey: 'scope', value: all ? 'all' : 'current',
              options: [{ value: 'current', label: `This profile (${activeProfile().name})` }, { value: 'all', label: `All profiles (${list.length})` }],
              onChange: (value) => change(() => { ui.scope = value; })
            }),
            h('span.field-label', { id: 'lbl-fmt' }, 'Format'),
            segmented({
              labelledBy: 'lbl-fmt', focusKey: 'format', value: ui.format,
              options: Object.entries(FORMATS).map(([key, f]) => ({ value: key, label: f.label })),
              onChange: (value) => change(() => { ui.format = value; })
            }),
            h('span'),
            h('div.stack', {},
              h('button.btn.primary', {
                type: 'button',
                onclick: async () => {
                  const blob = new Blob([serialize(await backupOf(all ? 'all' : 'current'), ui.format)], { type: meta.mime });
                  const link = h('a', { href: URL.createObjectURL(blob), download: fileName });
                  document.body.append(link);
                  link.click();
                  link.remove();
                  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                  toast(`Exported ${fileName}`);
                }
              }, `Export ${fileName}`),
              dirty() ? h('span.note', {}, 'Export uses your saved settings. Save first to include unsaved changes.') : null),
            h('span.field-label.top', {}, 'Import'),
            h('div.stack', {},
              h('button.btn.outline', {
                type: 'button',
                onclick: () => {
                  if (dirty() && !window.confirm('Importing a file discards your unsaved settings changes. Choose a file?')) return;
                  pickImportFile();
                }
              }, 'Import file…'),
              h('span.note', {}, 'JSON, YAML, TOML or text. You review the file before anything changes, and choose which of its profiles to import.')))
        ];
      };

      // Save and Discard turn themselves off, so focus moves to the section.
      const settle = () => {
        resetDraft();
        renderPanel();
        panel.focus({ preventScroll: true });
      };
      discard.addEventListener('click', settle);
      save.addEventListener('click', async () => {
        if (problems().length) return;
        // Launcher links typed without a scheme are stored as full https URLs.
        draft.launchers.forEach((g) => { g.links = g.links.map((l) => ({ name: l.name.trim(), url: normalizeHttpUrl(l.url).url })); });
        // Another tab may have saved since the draft was made: only what was changed here goes over it.
        const next = normalizeSettings(mergeEdits(ui.saved, draft, store.settings), { mergeDuplicates: false }).settings;
        // Changes to items shown on all profiles reach every profile, so ask first (removals asked when clicked).
        const sharedNames = changedSharedItems(store.settings, next);
        if (sharedNames.length && !window.confirm(sharedEditPrompt(sharedNames))) return;
        // A failed save is reported by the page; the draft stays unsaved.
        if (!await update(next)) return;
        settle();
        toast('Settings saved');
      });

      dialog.append(
        h('div.dialog-head', {},
          h('div.titles', {}, kicker, h('h1', { id: 'set-title' }, 'Settings')),
          h('button.close-btn', { type: 'button', 'aria-label': 'Close settings', onclick: requestClose }, icon('close'))),
        h('div.settings-main', {}, tabs, panel),
        h('div.dialog-foot', {}, status, discard, save)
      );
      showProfile();
      openTab(ui.tab);
      // Opened for one launcher: a new one starts with its name being edited, an existing one with its links open.
      if (addLauncher) startEdit('.list li.expanded .title .inline-text');
      else if (startRename) renameActive();
      else if (ui.expanded) panel.querySelector('.list li.expanded [aria-expanded]')?.focus();
    }
  });
}
