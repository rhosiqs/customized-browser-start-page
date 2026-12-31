// Applies theme, accent and background from settings to the page root and stage.
import { normalizeHex, readableOn } from './core.js';

export function isDark(settings) {
  return settings.theme === 'dark' || (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

// Settings the open Settings dialog is trying out. While set, they are what the page shows, whatever re-renders it.
let preview = null;
// The background image the stage has now: setting it again makes the browser read the whole data URL again.
let shownImage = '';

// Shows these settings until the preview ends (null).
export function previewAppearance(settings) {
  preview = settings;
  if (settings) show(settings);
}

export function applyAppearance(settings) {
  show(preview || settings);
}

function show(settings) {
  const root = document.documentElement;
  root.classList.toggle('theme-dark', isDark(settings));
  root.classList.toggle('theme-light', !isDark(settings));
  for (const accent of ['green', 'brown', 'ink']) root.classList.toggle(`acc-${accent}`, settings.accent === accent);
  // A custom #HEX accent is the same in both themes, with text picked for contrast.
  const custom = normalizeHex(settings.accent);
  if (custom) {
    root.style.setProperty('--acc', custom);
    root.style.setProperty('--on-acc', readableOn(custom));
  } else {
    root.style.removeProperty('--acc');
    root.style.removeProperty('--on-acc');
  }

  const stage = document.getElementById('stage');
  const bg = settings.background;
  const colors = bg[isDark(settings) ? 'dark' : 'light'];
  stage.classList.remove('bg-solid', 'bg-gradient', 'bg-image');
  stage.style.removeProperty('--solid');
  stage.style.removeProperty('--grad-from');
  stage.style.removeProperty('--grad-to');
  const image = bg.type === 'image' ? bg.image : '';
  if (image !== shownImage) {
    shownImage = image;
    stage.style.backgroundImage = image ? `url("${cssString(image)}")` : '';
  }
  if (image) {
    stage.classList.add('bg-image');
  } else if (bg.type === 'gradient') {
    stage.classList.add('bg-gradient');
    stage.style.setProperty('--grad-from', colors.from);
    stage.style.setProperty('--grad-to', colors.to);
  } else {
    stage.classList.add('bg-solid');
    if (colors.solid) stage.style.setProperty('--solid', colors.solid);
  }
}

// Escapes a value for a double-quoted CSS string (defense in depth; core.js already validates images).
function cssString(value) {
  return String(value).replace(/[\\"]/g, '\\$&').replace(/[\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `);
}
