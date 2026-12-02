import { html, $, getJson, postJson } from './lib.js';
import { showModal, closeModal, toast } from './ui.js';
import { state, loadSource } from './panels.js';

let current = null;   // { id, threadId, subject, from, body }
let draft = null;     // reply text once drafted

export const hasPendingDraft = () => Boolean(draft !== null && current);

function view({ loading = false, error = '', drafting = false } = {}) {
  if (loading) return html`<h3>Opening message…</h3><div class="skel"></div><div class="skel w60"></div>`;
  if (error) return html`<h3>Couldn’t open the message</h3><p class="muted">${error}</p><div class="modal-actions"><button class="btn" data-mail="close">Close</button></div>`;
  return html`<h3>${current.subject || '(no subject)'}</h3>
    <div class="muted">From ${current.from}${current.date ? ' · ' + current.date : ''}</div>
    <div class="mail-body">${current.body || '(no text content)'}</div>
    ${draft === null ? html`
      <label class="muted" for="mailIntent">Tell Jarvis what the reply should say (optional)</label>
      <input class="input" id="mailIntent" placeholder="e.g. Acknowledge, and ask for the report by Friday" maxlength="300">
      <div class="modal-actions"><button class="btn" data-mail="close">Close</button><button class="btn primary" data-mail="draft" ${drafting ? 'disabled' : ''}>${drafting ? 'Drafting…' : '✦ Draft reply'}</button></div>`
    : html`
      <label class="muted" for="mailDraft">Reply — edit freely before sending</label>
      <textarea class="input" id="mailDraft" maxlength="6000">${draft}</textarea>
      <div class="modal-actions"><button class="btn danger" data-mail="discard">Discard</button><button class="btn" data-mail="redraft">↻ Redraft</button><button class="btn primary" data-mail="send">Send reply</button></div>`}`;
}
const render = opts => showModal(view(opts));

export async function openEmail(id, { autoDraft = false, intent = '' } = {}) {
  draft = null; current = null;
  render({ loading: true });
  try {
    const d = await getJson(`/api/emails/${encodeURIComponent(id)}/body`);
    if (!d || d.error) throw new Error(d?.error || 'Unknown error');
    const meta = (state.inbox?.data?.emails || []).find(e => e.id === id);
    current = { ...d, id, threadId: d.threadId || meta?.threadId };
    render();
    if (autoDraft) await draftReply(intent);
  } catch (e) { render({ error: e.message }); }
}

export async function draftReply(intent = '') {
  if (!current) return false;
  render({ drafting: true });
  try {
    const d = await postJson('/api/emails/draft-reply', { emailSubject: current.subject, emailFrom: current.from, emailBody: current.body, intent });
    if (!d || d.error || !d.draft) throw new Error(d?.error || 'No draft was returned');
    draft = d.draft;
    render();
    return true;
  } catch (e) { draft = null; render(); toast(`Couldn’t draft a reply: ${e.message}`, 'err'); return false; }
}

export async function sendReply() {
  if (!current || draft === null) return false;
  const body = $('#mailDraft')?.value ?? draft;
  if (!body.trim()) { toast('The reply is empty.', 'err'); return false; }
  const subject = /^re:/i.test(current.subject) ? current.subject : `Re: ${current.subject}`;
  try {
    const r = await postJson('/api/emails/send-reply', { emailId: current.id, threadId: current.threadId, to: current.from, subject, body });
    if (!r?.success) throw new Error(r?.error || 'Send failed');
    toast('Reply sent.', 'ok');
    closeModal(); current = null; draft = null;
    loadSource('inbox');
    return true;
  } catch (e) { toast(`Not sent: ${e.message}`, 'err'); return false; }
}

export function cancelDraft() { draft = null; current = null; closeModal(); }

document.addEventListener('click', e => {
  const a = e.target.closest?.('[data-mail]')?.dataset.mail;
  if (!a) return;
  if (a === 'close') { current = null; draft = null; closeModal(); }
  else if (a === 'draft') draftReply($('#mailIntent')?.value || '');
  else if (a === 'redraft') { draft = null; render(); }
  else if (a === 'discard') { draft = null; render(); }
  else if (a === 'send') sendReply();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#modalRoot').firstChild) { current = null; draft = null; closeModal(); } });
