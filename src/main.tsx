import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SettingsApp } from '@/components/settings/SettingsApp';
import './index.css';

const params = new URLSearchParams(window.location.search);
const isSettingsView =
  params.get('view') === 'settings' ||
  (window as unknown as { __ISLAND_SETTINGS__?: boolean }).__ISLAND_SETTINGS__ === true;

if (isSettingsView) {
  document.documentElement.setAttribute('data-view', 'settings');
  document.title = 'IslandAI — 设置与联调';
} else {
  document.documentElement.removeAttribute('data-view');
  document.title = 'IslandAI';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isSettingsView ? <SettingsApp /> : <App />}</StrictMode>,
);
