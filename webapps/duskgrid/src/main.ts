import './ui/styles.css';
import { DuskGridApp } from './app';

const canvas = document.getElementById('viewport');
const hudRoot = document.getElementById('hud-root');

if (!(canvas instanceof HTMLCanvasElement) || !(hudRoot instanceof HTMLElement)) {
  throw new Error('DuskGrid mount elements (#viewport, #hud-root) not found');
}

const app = new DuskGridApp(canvas, hudRoot);
void app.init();
