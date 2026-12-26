import './utilities.css';
import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { framedByOtherSite, showFramedNotice } from './lib/framing';

const target = document.getElementById('app')!;
const framed = framedByOtherSite(window);
if (framed) showFramedNotice(target, location.origin + location.pathname);
const app = framed ? null : mount(App, { target });

export default app;
