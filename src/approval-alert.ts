import {invoke} from '@tauri-apps/api/core';
import {createIcons, GitBranch, Maximize2, Minimize2} from 'lucide';
import {listen} from '@tauri-apps/api/event';
import {applyAppearance, appearanceKey, parseAppearance} from './appearance';
import './base.css';
import './approval-alert.css';

interface AlertPlan {
  id: string;
  digest: string;
  repository: string;
  summary: string;
  command: string;
  canApprove: boolean;
  previewReady: boolean;
  truncated: boolean;
  operationTitle?: string;
  impact?: string;
  branch?: string;
  riskTitle?: string;
}
interface ExpandedReview {
  command: string;
  stdin: string | null;
  risks: {title: string; detail: string}[];
}
interface AlertState { plan: AlertPlan | null; pending: number }

createIcons({icons: {GitBranch, Maximize2, Minimize2}, attrs: {width: 13, height: 13, 'stroke-width': 1.6}});
applyAppearance(parseAppearance(localStorage.getItem(appearanceKey)));
const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const details = button('alert-details'), deny = button('alert-deny'), approve = button('alert-approve');
const more = button('alert-more');
const reviewButton = button('alert-review');
let plan: AlertPlan | null = null;
let busy = false, refreshing = false, queued = false, disposed = false;
let timer: number | undefined;
let suspended = false;
function suspend() {
  suspended = true;
  displaySummary(false);
  more.disabled = details.disabled = deny.disabled = approve.disabled = true;
  window.clearTimeout(timer);
}
let actionError = '';
let decisionVersion = 0;
let lastState: AlertState = {plan: null, pending: 0};
let review: ExpandedReview | null = null;
function draw(state: AlertState) {
  lastState = state;
  const next = state.plan;
  if (next?.id !== plan?.id || next?.digest !== plan?.digest) {
    actionError = '';
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    pointerTarget = undefined;
  }
  plan = next;
  expand.disabled = busy || !next || resizing;
  updateSummary();
  element('alert-count').textContent = state.pending > 1 ? state.pending + ' waiting' : '';
  element('alert-context').textContent = next?.repository.split('/').filter(Boolean).pop() || next?.repository || '';
  element('alert-branch').textContent = next?.branch?.replace(/^refs\/heads\//, '') || '';
  element('alert-branch').title = next?.branch || '';
  element('alert-branch').parentElement!.hidden = !next?.branch;
  const compactBranch = element('compact-branch');
  compactBranch.textContent = element('alert-branch').textContent;
  compactBranch.title = next?.branch || '';
  compactBranch.parentElement!.hidden = !next?.branch;
  element('alert-impact').textContent = next?.impact || '';
  element('alert-impact').title = next?.impact || '';
  element('alert-context').title = next?.repository || '';
  const title = next?.operationTitle || next?.summary || 'Review request';
  element('alert-title').textContent = title;
  element('alert-title').title = title;
  element('compact-purpose').textContent = !next?.impact && !next?.riskTitle && next?.summary !== title ? next?.summary || '' : '';
  element('alert-command-label').textContent = review ? 'Exact command' : next?.truncated ? 'Command excerpt' : 'Command';
  const shownCommand = review?.command ?? ((next?.command || '') + (next?.truncated ? '…' : ''));
  if (element('alert-command').textContent !== shownCommand) element('alert-command').textContent = shownCommand;
  const status = element('alert-status');
  element('alert-risk').textContent = next?.riskTitle || '';
  status.textContent = actionError || (next && !next.previewReady && !next.riskTitle ? 'Preparing Git details…' : '');
  more.disabled = details.disabled = deny.disabled = busy || !next;
  approve.disabled = busy || resizing || !expanded || !review;
  const expandLabel = expanded ? 'Collapse request summary' : 'Expand request summary';
  expand.title = expandLabel;
  expand.setAttribute('aria-label', expandLabel);
  element('alert-details-label').textContent = 'Open details';
  reviewButton.hidden = expanded;
  reviewButton.disabled = !next || busy || resizing || suspended;
  approve.hidden = !reviewButton.hidden;
  approve.title = review ? 'Approve the entire command' : '';
}
const expand = button('alert-expand');
let expanded = false, resizing = false;
let summaryKey = '';
let summaryGeneration = 0;
function displaySummary(value: boolean) {
  expanded = value;
  expand.setAttribute('aria-expanded', String(value));
  element('alert-summary').hidden = !value;
  draw(lastState);
}

function updateSummary() {
  const target = plan;
  const key = expanded && target ? JSON.stringify([target.id, target.digest, target.previewReady]) : '';
  if (key === summaryKey) return;
  summaryKey = key;
  const generation = ++summaryGeneration;
  review = null;
  const input = element('alert-input') as HTMLDetailsElement;
  const risks = element('alert-risk-details') as HTMLDetailsElement;
  input.hidden = risks.hidden = true;
  input.open = risks.open = false;
  input.querySelector('pre')!.textContent = '';
  risks.querySelector('ul')!.replaceChildren();
  const list = element('alert-steps'), note = element('alert-summary-note');
  list.replaceChildren();
  more.hidden = true;
  element('alert-purpose').textContent = expanded && target?.operationTitle && target.operationTitle !== target.summary ? target?.summary || '' : '';
  note.textContent = '';
  if (!expanded || !target) return;
  note.textContent = target.previewReady ? 'Loading actions…' : 'Preparing actions…';
  if (!target.previewReady) return;
  void invoke<{steps: {title: string; detail: string}[]; omittedSteps: number; unclassifiedSteps: number; review?: ExpandedReview | null}>(
    'approval_alert_summary', {planId: target.id, digest: target.digest}
  ).then(summary => {
    if (generation !== summaryGeneration || disposed || suspended) return;
    review = summary.review ?? null;
    if (review) {
      if (review.stdin != null) {
        input.querySelector('pre')!.textContent = review.stdin;
        input.hidden = false;
      }
      for (const risk of review.risks) {
        const row = document.createElement('li');
        row.textContent = risk.title + ' — ' + risk.detail;
        risks.querySelector('ul')!.append(row);
      }
      risks.hidden = !review.risks.length;
    }
    draw(lastState);
    for (const step of summary.steps) {
      const row = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = step.title;
      row.append(title);
      if (step.detail) {
        const detail = document.createElement('span');
        detail.textContent = step.detail;
        row.append(detail);
      }
      list.append(row);
    }
    if (summary.omittedSteps || summary.unclassifiedSteps) {
      const labels = [];
      if (summary.omittedSteps) labels.push(`+${summary.omittedSteps} more`);
      if (summary.unclassifiedSteps) labels.push(`${summary.unclassifiedSteps} ${summary.unclassifiedSteps === 1 ? 'step without a summary' : 'steps without a summary'}`);
      more.textContent = labels.join(' · ') + ' · View details ↗';
      more.hidden = false;
      note.textContent = '';
    } else {
      note.textContent = summary.steps.length ? '' : 'No structured actions available.';
    }
  }).catch(() => {
    if (generation === summaryGeneration) {
      note.textContent = 'Action summary unavailable. Retrying…';
      summaryKey = 'retry';
    }
  });
}
reviewButton.onclick = () => {
  if (!expanded) expand.click();
};
expand.onclick = async () => {
  if (!plan || busy || resizing || suspended) return;
  resizing = expand.disabled = approve.disabled = true;
  const value = !expanded;
  try {
    await invoke('set_approval_alert_expanded', {expanded: value});
    if (!suspended && !disposed) displaySummary(value);
  } catch (error) {
    actionError = String(error);
    element('alert-status').textContent = actionError;
  } finally {
    resizing = false;
    expand.disabled = !plan || suspended;
    void refresh();
  }
};
async function refresh() {
  if (disposed || suspended) return;
  window.clearTimeout(timer);
  if (refreshing || busy) { queued = true; return; }
  refreshing = true;
  const version = decisionVersion;
  try {
    const state = await invoke<AlertState>('approval_alert_status', {planId: plan?.id ?? null});
    if (disposed || busy || suspended || version !== decisionVersion) return;
    draw(state);
    if (!plan && await invoke<boolean>('dismiss_approval_alert', {onlyIfEmpty: true}) && !queued) suspend();
  } catch (error) {
    approve.disabled = deny.disabled = true;
    element('alert-status').textContent = String(error);
  } finally {
    refreshing = false;
    if (!disposed && !suspended && !busy) {
      const delay = queued ? 0 : !plan?.previewReady ? 350 : 2000;
      queued = false;
      timer = window.setTimeout(refresh, delay);
    }
  }
}
let pointerTarget: string | undefined;
for (const control of [details, more, deny, approve]) {
  control.onpointerdown = () => { pointerTarget = plan?.id; };
  control.onclick = async event => {
    const target = plan;
    if (!target || busy || control.disabled || (event.detail > 0 && pointerTarget !== target.id)) return;
    if (control === approve && (resizing || suspended || !expanded || !review)) return;
    decisionVersion++;
    busy = true;
    more.disabled = details.disabled = deny.disabled = approve.disabled = true;
    try {
      if (control === details || control === more) await invoke('open_approval_from_alert', {planId: target.id});
      else await invoke('decide_approval_alert', {planId: target.id, digest: target.digest, approve: control === approve, ...(expanded && control === approve ? {expanded: true} : {})});
      actionError = '';
    } catch (error) {
      actionError = String(error);
    } finally {
      busy = false;
      void refresh();
    }
  };
}
button('alert-dismiss').onclick = () => { void invoke('dismiss_approval_alert', {onlyIfEmpty: false}).catch(error => {
  element('alert-status').textContent = String(error);
}); };
window.addEventListener('pagehide', () => { disposed = true; window.clearTimeout(timer); });
async function start() {
  const subscriptions = Promise.all([
    listen('ai-alert-requested', () => { suspended = false; void refresh(); }),
    listen('ai-alert-dismissed', suspend),
    listen<string>('ai-alert-updated', ({payload}) => {
      if (!plan || payload === plan.id) void refresh();
    }),
  ]);
  // Fetch authoritative state concurrently with event registration. Refresh once more
  // if an arrival happens while the first read is in flight.
  await Promise.all([refresh(), subscriptions.then(() => invoke('frontend_ready'))]);
}
void start().catch(error => { element('alert-status').textContent = String(error); });
