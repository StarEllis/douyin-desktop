'use strict';

// Runs in the 1x1 view main/on-screen.js puts in a window; see there.
const { ipcRenderer } = require('electron');

const report = () => ipcRenderer.send('sentinel-visible', document.visibilityState === 'visible');
document.addEventListener('visibilitychange', report);
report();
