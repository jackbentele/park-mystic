import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { App } from './ui/app.ts';

void new App().boot();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      // Offline support is a bonus; the app works without it.
    });
  });
}
