import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import './design/fonts.css';
import './design/tokens.css';
import './design/base.css';

const rootElement = document.getElementById('root');
if (rootElement === null) {
  throw new Error('index.html is missing the #root element');
}
createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
