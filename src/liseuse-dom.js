// Les éléments de la liseuse, partagés par ses modules.

export const view = document.getElementById("liseuse");
export const scroller = document.getElementById("liseuse-body");
export const pageLabel = document.getElementById("liseuse-page");
export const statusEl = document.getElementById("liseuse-status");
export const listenBtn = document.getElementById("liseuse-listen");
export const modeGroup = document.getElementById("liseuse-mode");
export const openBtns = document.querySelectorAll("[data-open-liseuse]");
