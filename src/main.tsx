import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SettingsApp } from '@/components/settings/SettingsApp';
import { isTauriRuntime } from '@/lib/tauri-bridge';
import './index.css';

const WebDemoShell = lazy(() => import('@/demo/WebDemoShell'));

const params = new URLSearchParams(window.location.search);
const isSettingsView =
  params.get('view') === 'settings' ||
  (window as unknown as { __ISLAND_SETTINGS__?: boolean }).__ISLAND_SETTINGS__ === true;
const isStandaloneIsland = isTauriRuntime() || params.get('view') === 'island';

if (isSettingsView) {
  document.documentElement.setAttribute('data-view', 'settings');
  document.title = 'IslandAI — 设置与联调';
} else if (isStandaloneIsland) {
  document.documentElement.removeAttribute('data-view');
  document.title = 'IslandAI';
} else {
  document.documentElement.setAttribute('data-view', 'demo');
  document.title = 'IslandAI — Cross-Platform AI Dynamic Island | Live Demo';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isSettingsView ? (
      <SettingsApp />
    ) : isStandaloneIsland ? (
      <App />
    ) : (
      <Suspense fallback={null}>
        <WebDemoShell />
      </Suspense>
    )}
  </StrictMode>,
);
