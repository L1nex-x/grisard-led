import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { notifyNativeAppReady } from './storage/updater';
import './index.css';

// Подтверждаем Capgo Updater, что текущий OTA-бандл успешно загрузился (защита от ложного отката)
void notifyNativeAppReady();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
