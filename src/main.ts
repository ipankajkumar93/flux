import './utilities.css';
import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { startPrivacy } from './lib/privacy';
import { framedByOtherSite, showFramedNotice } from './lib/framing';

const target = document.getElementById('app')!;
const framed = framedByOtherSite(window);
if (framed) showFramedNotice(target, location.origin + location.pathname);
else {
  // With the eye closed the first screen waits until private values are hidden.
  void startPrivacy().then(() => mount(App, { target }));
}
