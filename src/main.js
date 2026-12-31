// Entry point for the new tab page: loads settings, renders the blocks, and wires page-wide keys and sync.
import { clockLabel, clockParts, isEqual, relativeZone } from './core.js';
import { applyAppearance } from './appearance.js';
import { closeBookmarkPopups, fitBookmarks, renderBookmarks } from './bookmarks.js';
import { closeDockPopups, renderDock } from './dock.js';
import { closeAllModals, h, isModalOpen } from './dom.js';
import { closeSearchPopups, focusWebSearch, searchBlock } from './search.js';
import { closeShortcutPopover, shortcutsBlock } from './shortcuts.js';
import { activeProfile, initStore, onSaveFailed, profilesFromOtherTab, reloadFromOtherTab, store, subscribe } from './state.js';
import { onStorageChanged } from './storage.js';
import { toast } from './widgets.js';

const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const clockEls = { section: null, local: null, seconds: null, am: null, pm: null, date: null, world: [] };

// The dock wraps to more lines in a narrow window; the page keeps that much room free below its blocks.
function trackDockHeight() {
  const dock = document.getElementById('dock');
  new ResizeObserver(() => {
    document.getElementById('stage').style.setProperty('--dock-height', `${dock.offsetHeight}px`);
  }).observe(dock);
}

function clocksBlock() {
  const { clocks } = store.settings;
  clockEls.local = h('span.time');
  clockEls.seconds = h('span.seconds');
  clockEls.am = h('span', {}, 'AM');
  clockEls.pm = h('span', {}, 'PM');
  clockEls.date = h('span.date');
  clockEls.world = clocks.world.map((clock) => ({ clock, kicker: h('span.kicker'), time: h('span.time'), rel: h('span.rel') }));
  clockEls.section ||= h('section.clocks', { 'aria-label': 'Clocks' });
  clockEls.section.replaceChildren(
    h('div.clock-local', {},
      h('span.kicker', {}, `${localTz.split('/').pop().replace(/_/g, ' ').toUpperCase()} · LOCAL`),
      h('span.time-row', {},
        clocks.hour12 ? h('span.period', {}, clockEls.am, clockEls.pm) : null,
        clockEls.local, clockEls.seconds),
      clockEls.date),
    h('div.world', {}, ...clocks.world.map((clock, i) => h('div.world-clock', {},
      clockEls.world[i].kicker,
      clockEls.world[i].time,
      clockEls.world[i].rel))));
  tick();
  return clockEls.section;
}

function tick() {
  if (!clockEls.local) return;
  const now = new Date();
  const { showSeconds, hour12 } = store.settings.clocks;
  // Hours and minutes large; seconds (when on) set smaller beside them; in 12-hour mode the current period on the left (AM at the top, PM at the bottom).
  const local = clockParts(now, localTz, hour12);
  clockEls.local.textContent = local.hm;
  clockEls.seconds.textContent = showSeconds ? `:${local.ss}` : '';
  clockEls.am.className = local.period === 'AM' ? 'on' : '';
  clockEls.pm.className = local.period === 'PM' ? 'on' : '';
  clockEls.date.textContent = new Intl.DateTimeFormat('en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: localTz }).format(now);
  for (const { clock, kicker, time, rel } of clockEls.world) {
    // Unlabeled clocks show the live zone name, which follows daylight saving (PDT ↔ PST).
    kicker.textContent = clockLabel(clock, now).toUpperCase();
    const parts = clockParts(now, clock.tz, hour12);
    time.textContent = parts.period ? `${parts.hm} ${parts.period}` : parts.hm;
    rel.textContent = relativeZone(now, clock.tz, localTz);
  }
}

function render() {
  applyAppearance(store.settings);
  const builders = { clocks: clocksBlock, search: searchBlock, shortcuts: shortcutsBlock };
  const page = document.getElementById('page');
  const blocks = store.settings.layout.blocks.map((block) => builders[block]());
  // Blocks are long-lived elements; only re-order them when the layout changed, so focus and typed text survive.
  if (blocks.some((block, i) => page.children[i] !== block) || page.children.length !== blocks.length) page.replaceChildren(...blocks);
  renderBookmarks(document.getElementById('bookmarks'), store.settings.layout.showBookmarks);
  renderDock(document.getElementById('dock'));
}

// Chrome keeps the caret in the address bar on a new tab even though the web search box holds the page's focus,
// so the box's focus ring follows whether the page itself has focus.
function trackPageFocus() {
  document.documentElement.classList.toggle('page-focused', document.hasFocus());
}

function wireGlobalEvents() {
  trackDockHeight();
  window.addEventListener('resize', fitBookmarks);
  window.addEventListener('focus', trackPageFocus);
  window.addEventListener('blur', trackPageFocus);
  document.addEventListener('focusin', trackPageFocus);
  trackPageFocus();

  // A press outside an open popup (engine menu, suggestions, flyout, tile editor) closes it.
  document.addEventListener('mousedown', (event) => {
    if (isModalOpen()) return;
    const keep = event.target.closest?.('[data-keep]')?.dataset.keep || '';
    closeSearchPopups(keep);
    closeDockPopups(keep);
    closeShortcutPopover(keep);
    closeBookmarkPopups(keep);
  });

  // "/" jumps to web search unless the user is typing somewhere.
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || isModalOpen() || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    focusWebSearch();
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (store.settings.theme === 'system') render();
  });
}

async function start() {
  await initStore();
  subscribe(render);
  onSaveFailed((error) => {
    const full = /quota/i.test(`${error?.name} ${error?.message}`);
    toast(full ? 'Not saved: the storage for this page is full. Remove a background image, uploaded icons or a profile.' : 'Not saved: the browser refused to store the change.', null, 8000);
  });
  onStorageChanged({
    onProfiles: (profiles) => {
      if (isEqual(profiles, store.profiles)) return;
      // An open dialog keeps editing the profile it opened on. If that profile is gone, so is what it was editing.
      if (isModalOpen() && !profiles.list.some((p) => p.id === store.profiles.active)) {
        const { name } = activeProfile();
        closeAllModals();
        toast(`The ${name} profile was deleted in another tab.`);
      }
      profilesFromOtherTab(profiles, { keepActive: isModalOpen() });
    },
    // Always followed, also under an open dialog, so nothing saved here is based on old settings. Settings merges its
    // draft over them when it saves (mergeEdits).
    onSettings: (profileId) => {
      if (profileId === store.profiles.active) reloadFromOtherTab();
    },
    onShared: reloadFromOtherTab
  });
  wireGlobalEvents();
  render();
  setInterval(tick, 1000);
  focusWebSearch();
}

start();
