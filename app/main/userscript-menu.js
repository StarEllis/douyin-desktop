'use strict';

/**
 * The userscript's menu commands, its load state, and when the app menu needs rebuilding.
 *
 * This lives apart from the menu template itself to keep the dependency graph acyclic:
 * importing a config file has to clear these commands and ask for a rebuild, while the
 * menu template has to read them. Keeping the state here means neither module has to
 * know about the other.
 *
 * `buildMenu` is injected by menu.js rather than imported, for the same reason.
 */

const log = require('../diagnostics/logger');

/** Rebuild at most this often; the userscript registers commands in bursts on load. */
const REBUILD_DEBOUNCE_MS = 30;

/**
 * webContents -> (id -> { id, name }).
 *
 * Per page, because every main window runs its own copy of the script and numbers its own
 * commands: an id from one window means nothing in another.
 */
const commands = new Map();
let loadState = null;
let buildMenu = null;
let rebuildTimer = null;

/** menu.js hands its template builder over at load time. */
function setMenuBuilder(builder) {
  buildMenu = builder;
}

function scheduleMenuRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    try {
      buildMenu?.();
    } catch (error) {
      log.error('重建菜单失败', { error: String((error && error.message) || error) });
    }
  }, REBUILD_DEBOUNCE_MS);
  // Same rule as every other timer the app arms: a pending one must not be the reason
  // the process stays alive.
  if (rebuildTimer.unref) rebuildTimer.unref();
}

function registerCommand(contents, command) {
  if (!command?.id || !command?.name) return;
  if (!commands.has(contents)) commands.set(contents, new Map());
  commands.get(contents).set(command.id, { id: command.id, name: String(command.name) });
  scheduleMenuRebuild();
}

function unregisterCommand(contents, id) {
  commands.get(contents)?.delete(id);
  scheduleMenuRebuild();
}

/** Forget one page's commands, or every page's when called without one. */
function clearCommands(contents) {
  if (contents) commands.delete(contents);
  else commands.clear();
}

function listCommands(contents) {
  return [...(commands.get(contents)?.values() || [])];
}

/** Would the menu read the same for both pages? */
function hasSameCommands(a, b) {
  const names = (contents) => JSON.stringify(listCommands(contents).map((item) => item.name));
  return a === b || names(a) === names(b);
}

/**
 * Record whether the bundled userscript injected successfully.
 *
 * Surfaced in the menu rather than only in the console, because a failed injection looks
 * to the user like "the settings do nothing".
 */
function setLoadState(state) {
  loadState = { ok: Boolean(state?.ok), message: state?.message };
  if (!loadState.ok) log.error('内置脚本加载失败', { message: state?.message });
  scheduleMenuRebuild();
}

function getLoadState() {
  return loadState;
}

function resetLoadState() {
  loadState = null;
}

module.exports = {
  REBUILD_DEBOUNCE_MS,
  clearCommands,
  getLoadState,
  hasSameCommands,
  listCommands,
  registerCommand,
  resetLoadState,
  scheduleMenuRebuild,
  setLoadState,
  setMenuBuilder,
  unregisterCommand,
};
