import './styles.css';
import { BrowserApp } from './app';

const root = document.getElementById('app');
if (root) {
  new BrowserApp(root);
}
