'use strict';

/**
 * Keep enough Chromium disk/media cache for a seek to reuse already downloaded
 * ranges after a navigation. These switches must be applied before app.ready.
 */
const MEDIA_CACHE_SWITCHES = Object.freeze({
  'disk-cache-size': 512 * 1024 * 1024,
  'media-cache-size': 256 * 1024 * 1024,
});

function applyMediaCacheSwitches(commandLine) {
  Object.entries(MEDIA_CACHE_SWITCHES).forEach(([name, size]) => {
    commandLine.appendSwitch(name, String(size));
  });
  return MEDIA_CACHE_SWITCHES;
}

module.exports = { MEDIA_CACHE_SWITCHES, applyMediaCacheSwitches };
