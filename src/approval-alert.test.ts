// @vitest-environment happy-dom
import alertPage from '../approval-alert.html?raw';
import {afterEach, expect, it, vi} from 'vitest';

const {invoke, listen} = vi.hoisted(() => ({invoke: vi.fn(), listen: vi.fn()}));
vi.mock('@tauri-apps/api/core', () => ({invoke}));
vi.mock('@tauri-apps/api/event', () => ({listen}));
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.resetModules();
  vi.clearAllMocks();
});

it('expands even a short ready command before approval and keeps the displayed target in a burst', async () => {
  let ready = false;
  let first = true;
  const plan = () => ({
    id: first ? 'one' : 'two', digest: first ? 'digest-one' : 'digest-two',
    clientName: 'Fixture', repository: '/tmp/work',
    operationTitle: ready ? 'Stage changes' : null, impact: ready ? '1 file' : null, branch: ready ? 'feature' : null, summary: 'Stage example', command: 'git add example.txt', canApprove: ready, previewReady: ready
  });
  invoke.mockImplementation(async (command: string) => {
    if (command === 'approval_alert_status') return {plan: plan(), pending: first ? 2 : 1};
    if (command === 'approval_alert_summary') return {steps:[], review:{command:'git add example.txt', stdin:null, risks:[]}};
    if (command === 'decide_approval_alert') first = false;
  });
  document.body.innerHTML = new DOMParser().parseFromString(alertPage, 'text/html').body.innerHTML;
  await import('./approval-alert');
  const approve = document.querySelector<HTMLButtonElement>('#alert-approve')!;
  await vi.waitFor(() => expect(document.querySelector('#alert-status')?.textContent).toContain('Preparing'));
  expect(approve.disabled).toBe(true);
  ready = true;
  listen.mock.calls[0][1]();
  await vi.waitFor(() => expect(document.querySelector('#alert-title')?.textContent).toBe('Stage changes'));
  expect(approve.hidden).toBe(true);
  document.querySelector<HTMLButtonElement>('#alert-review')!.click();
  await vi.waitFor(() => expect(approve.disabled).toBe(false));
  expect(document.querySelector('#alert-title')?.textContent).toBe('Stage changes');
  expect(document.querySelector('#alert-impact')?.textContent).toBe('1 file');
  expect(document.querySelector('#alert-branch')?.textContent).toBe('feature');
  expect(invoke).toHaveBeenCalledWith('approval_alert_status', {planId: 'one'});
  approve.click();
  await vi.waitFor(() => expect(document.querySelector('#alert-count')?.textContent).toBe(''));
  expect(invoke).toHaveBeenCalledWith('decide_approval_alert', {planId:'one',digest:'digest-one',approve:true,expanded:true});
  document.querySelector<HTMLButtonElement>('#alert-details')!.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('open_approval_from_alert', {planId:'two'}));
});

it('requires the full window when the command cannot fit and dismisses without deciding', async () => {
  let truncated = true;
  let deny = false;
  const decision = {id:'render',digest:'v1',clientName:'AI',repository:'/tmp/demo',summary:'Review command',
    command:'git add -- file',canApprove:true,previewReady:true};
  invoke.mockImplementation(async (command: string, args) => {
    if (command === 'approval_alert_status') return {plan: {...decision,truncated},pending:1};
    if (command === 'decide_approval_alert') deny = args.approve === false;
  });
  document.body.innerHTML = new DOMParser().parseFromString(alertPage, 'text/html').body.innerHTML;
  await import('./approval-alert');
  const approve = document.querySelector<HTMLButtonElement>('#alert-approve')!;
  await vi.waitFor(() => expect(document.querySelector('#alert-command')?.textContent).toContain('…'));
  expect(approve.disabled).toBe(true);
  truncated = false;
  Object.defineProperty(document.querySelector('#alert-command'), 'scrollHeight', {value: 100});
  listen.mock.calls[0][1]();
  await vi.waitFor(() => expect(document.querySelector('#alert-command')?.textContent).toBe(decision.command));
  expect(approve.disabled).toBe(true);
  document.querySelector<HTMLButtonElement>('#alert-dismiss')!.click();
  expect(invoke).toHaveBeenCalledWith('dismiss_approval_alert', {onlyIfEmpty:false});
  expect(invoke.mock.calls.some(([name])=>name==='decide_approval_alert')).toBe(false);
  document.querySelector<HTMLButtonElement>('#alert-deny')!.click();
  await vi.waitFor(()=>expect(deny).toBe(true));
});

it('loads expanded actions on demand and discards late summaries after switching requests', async () => {
  let id = 'first';
  let resolveFirst!: (value: unknown) => void;
  invoke.mockImplementation(async (command, args) => {
    if (command === 'approval_alert_status') return {pending: 1, plan: {
      id, digest: id, repository: '/repo', operationTitle: 'Update pull request',
      summary: 'Clarify deployment steps', command: 'gh pr edit', previewReady: true, canApprove: false,
    }};
    if (command === 'approval_alert_summary') {
      if (args.planId === 'first') return new Promise(resolve => { resolveFirst = resolve; });
      return {steps: [{title: 'Edit PR', detail: 'repo#42'}], omittedSteps: 2, unclassifiedSteps: 14};
    }
  });
  document.body.innerHTML = new DOMParser().parseFromString(alertPage, 'text/html').body.innerHTML;
  await import('./approval-alert');
  const expand = document.querySelector<HTMLButtonElement>('#alert-expand')!;
  await vi.waitFor(() => expect(expand.disabled).toBe(false));
  expect(invoke.mock.calls.some(([name]) => name === 'approval_alert_summary')).toBe(false);
  expand.click();
  await vi.waitFor(() => expect(resolveFirst).toBeTypeOf('function'));
  expect(invoke).toHaveBeenCalledWith('set_approval_alert_expanded', {expanded: true});
  id = 'second';
  listen.mock.calls[0][1]();
  await vi.waitFor(() => expect(document.querySelector('#alert-steps')?.textContent).toContain('repo#42'));
  resolveFirst({steps: [{title: 'Old action', detail: ''}], omittedSteps: 0});
  await Promise.resolve();
  expect(document.querySelector('#alert-summary')?.textContent).not.toContain('Old action');
  expect(document.querySelector('#alert-details-label')?.textContent).toBe('Open details');
  expect(document.querySelector<HTMLButtonElement>('#alert-approve')!.hidden).toBe(false);
  const more = document.querySelector<HTMLButtonElement>('#alert-more')!;
  expect(more.textContent).toContain('+2 more · 14 steps without a summary · View details');
  expect(more.hidden).toBe(false);
  more.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('open_approval_from_alert', {planId: 'second'}));
  expect(invoke.mock.calls.some(([name]) => name === 'decide_approval_alert')).toBe(false);
  expect(document.querySelector<HTMLButtonElement>('#alert-approve')!.disabled).toBe(true);
  expand.click();
  await vi.waitFor(() => expect(expand.getAttribute('aria-expanded')).toBe('false'));
  expect(document.querySelector<HTMLElement>('#alert-summary')!.hidden).toBe(true);
  expect(invoke).toHaveBeenCalledWith('set_approval_alert_expanded', {expanded: false});
});

it('retries a failed summary and keeps a manual-review-only request actionable', async () => {
  let reads = 0;
  invoke.mockImplementation(async (name) => {
    if (name === 'approval_alert_status') return {pending: 1, plan: {
      id: 'opaque', digest: 'one', repository: '/repo', summary: 'Review maintenance command',
      command: 'git custom', canApprove: false, previewReady: true,
    }};
    if (name === 'approval_alert_summary') {
      if (++reads === 1) throw Error('Busy');
      return {steps: [], omittedSteps: 0, unclassifiedSteps: 1};
    }
  });
  document.body.innerHTML = new DOMParser().parseFromString(alertPage, 'text/html').body.innerHTML;
  await import('./approval-alert');
  const expand = document.querySelector<HTMLButtonElement>('#alert-expand')!;
  await vi.waitFor(() => expect(expand.disabled).toBe(false));
  expand.click();
  await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
  listen.mock.calls[0][1]();
  const more = document.querySelector<HTMLButtonElement>('#alert-more')!;
  await vi.waitFor(() => expect(more.hidden).toBe(false));
  expect(more.textContent).toContain('1 step without a summary');
  more.click();
  expect(invoke).toHaveBeenCalledWith('open_approval_from_alert', {planId: 'opaque'});
  expect(invoke.mock.calls.some(([name]) => name === 'decide_approval_alert')).toBe(false);
});

it('enables whole-chain approval only once the exact expanded review is available', async () => {
  const command = 'git add -- INSTALL.md && git diff --cached --check';
  const plan = {id:'chain',digest:'bound',repository:'/test',summary:'Stage and check',
    command:'git add -- INST',truncated:true,canApprove:false,previewReady:true};
  let finish!: (value: unknown) => void;
  invoke.mockImplementation(async (name) => {
    if (name === 'approval_alert_status') return {plan,pending:1};
    if (name === 'approval_alert_summary') return new Promise(resolve => { finish = resolve; });
  });
  document.body.innerHTML = new DOMParser().parseFromString(alertPage, 'text/html').body.innerHTML;
  await import('./approval-alert');
  const expand = document.querySelector<HTMLButtonElement>('#alert-expand')!;
  const approve = document.querySelector<HTMLButtonElement>('#alert-approve')!;
  await vi.waitFor(() => expect(expand.disabled).toBe(false));
  expect(approve.disabled).toBe(true);
  const reviewButton = document.querySelector<HTMLButtonElement>('#alert-review')!;
  expect(reviewButton.hidden).toBe(false);
  expect(reviewButton.textContent).toBe('Review and approve');
  expect(approve.textContent).toBe('Approve');
  reviewButton.click();
  expect(invoke.mock.calls.some(([name]) => name === 'decide_approval_alert')).toBe(false);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(approve.disabled).toBe(true);
  finish({steps:[],omittedSteps:0,unclassifiedSteps:1,review:{command,stdin:'<literal>',
    risks:[{title:'Review the command',detail:'Runs under your account.'}]}});
  await vi.waitFor(() => expect(approve.disabled).toBe(false));
  expect(approve.hidden).toBe(false);
  expect(document.querySelector('#alert-command')?.textContent).toBe(command);
  expect(document.querySelector('#alert-input pre')?.textContent).toBe('<literal>');
  expect(document.querySelector('#alert-risk-details')?.textContent).toContain('Runs under your account.');
  approve.click();
  expect(invoke).toHaveBeenCalledWith('decide_approval_alert', {planId:'chain',digest:'bound',approve:true,expanded:true});
  await vi.waitFor(() => expect(expand.disabled).toBe(false));
  expand.click();
  await vi.waitFor(() => expect(expand.getAttribute('aria-expanded')).toBe('false'));
  expect(approve.disabled).toBe(true);
  expect(document.querySelector('#alert-input pre')?.textContent).toBe('');
});
