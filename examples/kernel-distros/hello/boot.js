// SPDX-License-Identifier: Apache-2.0
import { start } from './main.js';
export const ready = start(document.querySelector('#app'));
ready.catch(error => { document.querySelector('#app').textContent = String(error); });
