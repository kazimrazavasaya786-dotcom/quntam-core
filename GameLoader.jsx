'use client';
import { useEffect } from 'react';
import scripts from './scripts';

const load = (src) => new Promise((resolve) => {
  const el = document.createElement('script');
  el.src = src;
  el.onload = resolve;
  el.onerror = () => { console.warn('Could not load', src); resolve(); };
  document.body.appendChild(el);
});

export default function GameLoader() {
  useEffect(() => {
    if (window.__gameStarted) return;   // the game must only start once
    window.__gameStarted = true;
    (async () => {
      for (const src of scripts) await load(src);
      // The game starts on this event, which has already passed by now, so send it again
      document.dispatchEvent(new Event('DOMContentLoaded'));
    })();
  }, []);
  return null;
}
