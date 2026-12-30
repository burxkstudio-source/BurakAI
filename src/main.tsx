import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary, clearCachesAndReload} from './components/ErrorBoundary.tsx';
import './index.css';

// Recover once if a freshly deployed Cloudflare Pages version replaced an old JS chunk hash
window.addEventListener('vite:preloadError', (event) => {
  const flag = 'burakai_preload_reload_once';
  if (!sessionStorage.getItem(flag)) {
    sessionStorage.setItem(flag, '1');
    event.preventDefault();
    void clearCachesAndReload();
  }
});

// Clear one-shot reload guards once the app boots cleanly
window.addEventListener('load', () => {
  window.setTimeout(() => {
    try {
      sessionStorage.removeItem('burakai_preload_reload_once');
      sessionStorage.removeItem('burakai_chunk_reload_once');
    } catch {
      // ignore
    }
  }, 4000);
});

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
