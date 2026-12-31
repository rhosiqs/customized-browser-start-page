// The single in-memory copy of profiles, the active profile's settings and history; every change goes through
// update() or a profile action so it is saved and re-rendered.
import { buildBackup, clone, createId, defaultSettings, emptyHistory, isEqual, keepSharedFrom, nextProfileName, normalizeProfiles, recordHistory, uniqueProfileName } from './core.js';
import { loadHistory, loadProfiles, loadSettings, removeSettings, saveHistory, saveProfiles, saveSettings } from './storage.js';

const listeners = new Set();

export const store = {
  profiles: null,
  settings: null,
  history: null
};

export async function initStore() {
  [store.profiles, store.history] = await Promise.all([loadProfiles(), loadHistory()]);
  store.settings = await loadSettings(store.profiles.active);
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Called with the error when the browser refuses a save (its storage is full, for example).
const failureListeners = new Set();
export function onSaveFailed(listener) {
  failureListeners.add(listener);
}

// Waits for a write; true when it was stored. A failure is reported, never thrown.
async function stored(write) {
  try {
    await write;
    return true;
  } catch (error) {
    failureListeners.forEach((listener) => listener(error));
    return false;
  }
}

function notify() {
  listeners.forEach((listener) => listener(store.settings));
}

// update(draft => { draft.x = y }) or update(nextSettings). The page shows the change at once; the promise tells
// whether it was stored. When it wasn't, the page goes back to what is stored.
export async function update(change) {
  let next;
  if (typeof change === 'function') {
    next = clone(store.settings);
    change(next);
  } else {
    next = clone(change);
  }
  const profileId = store.profiles.active;
  store.settings = next;
  const saving = saveSettings(profileId, next);
  notify();
  if (await stored(saving)) return true;
  if (store.settings === next) {
    const kept = await loadSettings(profileId);
    if (store.settings === next) {
      store.settings = kept;
      notify();
    }
  }
  return false;
}

// Settings saved by another tab replace ours without writing back. Shared items change in every profile, so a
// change to them reloads the profile in use as well.
export async function reloadFromOtherTab() {
  const before = store.settings;
  const settings = await loadSettings(store.profiles.active);
  // A change or a profile switch made here while reading wins.
  if (store.settings !== before || isEqual(settings, before)) return;
  store.settings = settings;
  notify();
}

export function activeProfile() {
  return store.profiles.list.find((p) => p.id === store.profiles.active);
}

function setProfiles(profiles) {
  store.profiles = profiles;
  stored(saveProfiles(profiles));
}

export async function switchProfile(id) {
  if (id === store.profiles.active || !store.profiles.list.some((p) => p.id === id)) return;
  const settings = await loadSettings(id);
  setProfiles({ ...store.profiles, active: id });
  store.settings = settings;
  notify();
}

// A new profile starts from the defaults, or from a copy of the current one; it becomes the active profile.
// Either way it shows the shared shortcuts and launchers. Returns null, with nothing changed, when it can't be stored.
export async function createProfile({ copy = false } = {}) {
  const profile = { id: createId('pf'), name: nextProfileName(store.profiles.list) };
  const settings = copy ? clone(store.settings) : keepSharedFrom(defaultSettings(), store.settings);
  if (!await stored(saveSettings(profile.id, settings))) return null;
  setProfiles({ active: profile.id, list: [...store.profiles.list, profile] });
  store.settings = settings;
  notify();
  return profile;
}

// A backup of the profile in use or of every profile, as saved (see buildBackup). The profile in use comes from
// memory, the others from storage.
export async function backupOf(scope) {
  const profiles = scope === 'all' ? store.profiles.list : [activeProfile()];
  const entries = [];
  for (const profile of profiles) {
    const settings = profile.id === store.profiles.active ? clone(store.settings) : await loadSettings(profile.id);
    entries.push({ name: profile.name, icon: profile.icon, settings });
  }
  return buildBackup(entries);
}

// Separate import: each entry { name, icon?, settings } (settings already normalized and without shared flags)
// becomes a new profile with its own name, made unique if taken. The profile in use stays active. Like any new
// profile, each one shows the items shown on all profiles. Returns the names given, or null, with nothing added, when
// they can't all be stored.
export async function importProfiles(entries) {
  const list = [...store.profiles.list];
  for (const entry of entries) {
    const profile = { id: createId('pf'), name: uniqueProfileName(entry.name, list.map((p) => p.name)), ...(entry.icon ? { icon: entry.icon } : {}) };
    list.push(profile);
    if (!await stored(saveSettings(profile.id, keepSharedFrom(entry.settings, store.settings)))) {
      list.slice(store.profiles.list.length).forEach((p) => removeSettings(p.id));
      return null;
    }
  }
  setProfiles(normalizeProfiles({ ...store.profiles, list }));
  notify();
  return store.profiles.list.slice(store.profiles.list.length - entries.length).map((p) => p.name);
}

// A name another profile already has gets a number.
export function renameProfile(id, name) {
  if (!String(name ?? '').trim()) return;
  const clean = uniqueProfileName(name, store.profiles.list.filter((p) => p.id !== id).map((p) => p.name));
  setProfiles({ ...store.profiles, list: store.profiles.list.map((p) => (p.id === id ? { ...p, name: clean } : p)) });
  notify();
}

// icon is an icon object (see normalizeIcon), or null for the default first-letter icon.
export function setProfileIcon(id, icon) {
  const list = store.profiles.list.map((p) => (p.id === id ? { id: p.id, name: p.name, ...(icon ? { icon } : {}) } : p));
  setProfiles(normalizeProfiles({ ...store.profiles, list }));
  notify();
}

// Only a profile that is not in use can be removed, so there is always one left.
export function deleteProfile(id) {
  if (id === store.profiles.active) return;
  setProfiles({ ...store.profiles, list: store.profiles.list.filter((p) => p.id !== id) });
  removeSettings(id);
  notify();
}

// Another tab changed the profile list; follow its active profile unless told to keep ours.
export async function profilesFromOtherTab(profiles, { keepActive = false } = {}) {
  const active = keepActive && profiles.list.some((p) => p.id === store.profiles.active) ? store.profiles.active : profiles.active;
  if (active !== store.profiles.active) store.settings = await loadSettings(active);
  store.profiles = { ...profiles, active };
  notify();
}

export function rememberQuery(box, query) {
  store.history = recordHistory(store.history, box, query);
  stored(saveHistory(store.history));
}

// Returns a function that puts the cleared history back.
export function clearHistory() {
  const before = store.history;
  store.history = emptyHistory();
  stored(saveHistory(store.history));
  return () => {
    store.history = before;
    stored(saveHistory(before));
  };
}
