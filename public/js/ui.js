import { $, html, setHtml } from './lib.js';

export function toast(message, kind = '', ms = 5200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

let lastFocus = null;
export function showModal(content) {
  lastFocus = document.activeElement;
  setHtml($('#modalRoot'), html`<div class="modal" data-modal-backdrop><div class="modal-card" role="dialog" aria-modal="true">${content}</div></div>`);
  $('#modalRoot').querySelector('input,textarea,button')?.focus();
}
export function closeModal() {
  $('#modalRoot').innerHTML = '';
  lastFocus?.focus?.();
}
export const modalOpen = () => Boolean($('#modalRoot').firstChild);

document.addEventListener('click', e => { if (e.target.matches?.('[data-modal-backdrop]')) closeModal(); });
