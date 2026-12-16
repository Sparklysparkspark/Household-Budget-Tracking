'use strict';
// Gives the app's own "which budget?" page (a file inside the app) two functions. Budget pages, which
// come from a server, get nothing.
const { contextBridge, ipcRenderer } = require('electron');
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('budget', {
    test: (address) => ipcRenderer.invoke('budget:test', address),
    choose: (choice) => ipcRenderer.invoke('budget:choose', choice),
  });
}
