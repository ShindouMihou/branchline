// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { commandDetails,commandContext } from './command-details';
import type { AiCommandDetail } from './types/ai-command-details';

it('groups structured command details by requested step and keeps unknowns explicit', () => {
  const details: AiCommandDetail[] = [
    {commandIndex:0,kind:'commit.create',title:'Commit changes',message:'Update <welcome>',files:['src/<welcome>.ts'],warnings:['Files may change before execution'],evidence:'Read from the command and current index'},
    {commandIndex:0,kind:'pr.create',title:'Create pull request',pullRequestTitle:'Improve welcome',headBranch:'feat/welcome',baseBranch:'main',body:'First line\n<script>description</script>',warnings:[],evidence:'Projected values for a prospective later action'},
    {commandIndex:0,kind:'branch.switch',title:'Switch branch',targetBranch:'next',warnings:[],evidence:''},
    {commandIndex:1,kind:'index.stage',title:'Stage files',files:['other.txt'],warnings:[],evidence:''}
  ];
  document.body.innerHTML=commandDetails(details,0);
  expect(document.querySelectorAll('.ai-command-detail')).toHaveLength(3);
  expect(document.body.textContent).toContain('Update <welcome>');
  expect(document.querySelector('.file-path')?.firstChild?.textContent).toBe('<welcome>.ts');
  expect(document.querySelector('.file-path small')?.textContent).toBe('src');
  expect(document.querySelector('[data-ai-review-path] [data-lucide]')?.getAttribute('data-lucide')).toBe('file-code-2');
  expect(document.body.textContent).toContain('First line\n<script>description</script>');
  expect(document.querySelector('script')).toBeNull();
  expect(document.querySelector('welcome')).toBeNull();
  expect(document.body.textContent).toContain('feat/welcome');
  expect(document.body.textContent).toContain('main');
  expect(document.body.textContent).toContain('Source ref needs inspection');
  expect(document.body.textContent).not.toContain('other.txt');
  expect(document.body.textContent).toContain('Files may change before execution');
  const labels=Array.from(document.querySelectorAll('.ai-command-evidence-label'),label=>label.textContent);
  expect(labels).toEqual(['Current snapshot','Projected','From command']);
});

it('shows push routes and keeps unsupported details compact', () => {
  const details: AiCommandDetail[] = [
    {commandIndex:0,kind:'remote.push',title:'Push changes',remote:'origin',sourceBranch:'feat/welcome',targetBranch:'feat/review',warnings:[],evidence:'Projected values after an earlier command'},
    {commandIndex:0,kind:'details_unavailable',title:'Review exact command',warnings:['Arguments are resolved by Git'],evidence:'Effects are not verified'}
  ];
  document.body.innerHTML=commandDetails(details,0);
  expect(document.querySelector('.ai-command-detail-push')?.textContent).toContain('origin');
  expect(document.querySelector('.ai-command-route')?.textContent).toContain('feat/welcome');
  expect(document.querySelector('.ai-command-route')?.textContent).toContain('feat/review');
  expect(document.querySelector('.ai-command-evidence-label')?.textContent).toBe('Projected');
  expect(document.querySelectorAll('.ai-command-detail')).toHaveLength(1);
  expect(document.querySelector('.ai-command-detail-unavailable summary')?.textContent).toContain('One step needs command review');
});

it('lists matching stage and commit files once, while keeping staging inspectable',()=>{
  const details:AiCommandDetail[]=[
    {commandIndex:0,kind:'index.stage',title:'Stage changes',files:['b.txt','a.txt'],warnings:[],evidence:'Projected'},
    {commandIndex:0,kind:'commit.create',title:'Commit changes',files:['a.txt','b.txt'],message:'Save changes',warnings:[],evidence:'Projected'}
  ];
  document.body.innerHTML=commandDetails(details,0);
  expect(document.querySelectorAll('.ai-command-files')).toHaveLength(1);
  expect(document.querySelector('.ai-command-detail-stage')?.textContent).toContain('Files listed with the commit below.');
  expect(document.querySelector('.ai-command-detail-stage [data-ai-review-changes]')?.getAttribute('data-ai-review-changes')).toBe('0');
  expect(document.querySelectorAll('.ai-command-detail-commit [data-ai-review-path]')).toHaveLength(2);
  details[1].files!.push('already-staged.txt');
  document.body.innerHTML=commandDetails(details,0);
  expect(document.querySelectorAll('.ai-command-files')).toHaveLength(2);
});

it('groups unavailable details once while keeping recognized operation cards and requested directory',()=>{
 const details:AiCommandDetail[]=[
  {commandIndex:0,kind:'context.directory',title:'Change working directory',workingDirectory:'/projects/branchline',warnings:[],evidence:'Requested directory',evidenceKind:'command'},
  {commandIndex:0,kind:'repository.init',title:'Initialize Git repository',targetBranch:'main',warnings:[],evidence:'Literal'},
  {commandIndex:0,kind:'commit.create',title:'Commit changes',message:'Publish the app',warnings:[],evidence:'Literal'},
  {commandIndex:0,kind:'repository.create',title:'Create GitHub repository',repository:'owner/branchline',visibility:'public',sourceDirectory:'.',warnings:[],evidence:'Literal'},
  ...Array.from({length:3},()=>({commandIndex:0,kind:'details_unavailable',title:'Unknown',warnings:['The same uncertainty'],evidence:'Unknown'})),
 ];
 document.body.innerHTML=commandDetails(details,0);
 expect(document.querySelectorAll('.ai-command-detail')).toHaveLength(4);
 expect(document.querySelectorAll('.ai-command-detail-unavailable')).toHaveLength(1);
 expect(document.querySelector('.ai-command-detail-unavailable summary')?.textContent).toContain('3 steps need command review');
 expect(document.body.textContent?.match(/The same uncertainty/g)).toHaveLength(1);
 expect(document.body.textContent).toContain('owner/branchline');expect(document.body.textContent).toContain('public');
});

it('labels a requested directory without retaining the starting repository branch',()=>{
 const detail:AiCommandDetail={commandIndex:0,kind:'context.directory',title:'Directory',workingDirectory:'/projects/branchline',warnings:[],evidence:''};
 expect(commandContext([detail],'/demo','feat/demo')).toEqual({directory:'/projects/branchline',branch:undefined,requested:true});
 expect(commandContext([], '/demo','feat/demo')).toEqual({directory:'/demo',branch:'feat/demo',requested:false});
});

it('shows release version, target and attachments without turning assets into diff actions',()=>{
 const detail:AiCommandDetail={commandIndex:0,kind:'release.create',title:'Create GitHub release',tag:'v0.4.0',releaseTitle:'Branchline 0.4.0',repository:'owner/branchline',targetBranch:'main',assets:['/release/Branchline.zip','/release/Branchline.zip.sha256'],notesFile:'/release/notes.md',warnings:[],evidence:'Literal'};
 document.body.innerHTML=commandDetails([detail],0);
 expect(document.body.textContent).toContain('v0.4.0');expect(document.body.textContent).toContain('owner/branchline');expect(document.body.textContent).toContain('main');
 expect(document.querySelectorAll('.ai-release-assets li')).toHaveLength(2);expect(document.querySelector('[data-ai-review-changes]')).toBeNull();
});
it('shows stash, rebase, and reset inputs as distinct cards with runtime references left unknown',()=>{
 const details:AiCommandDetail[]=[
  {commandIndex:0,kind:'stash.save',title:'Save work in a stash',message:'Preserve <work>',includeUntracked:true,warnings:[],evidence:'Literal arguments'},
  {commandIndex:0,kind:'history.rebase',title:'Rebase commits',baseRef:'32cd741b',upstreamRef:'d1018d52',warnings:[],evidence:'Literal arguments'},
  {commandIndex:0,kind:'stash.apply',title:'Restore stashed work',operation:'apply',warnings:['The stash reference is evaluated at runtime'],evidence:'Runtime context'},
  {commandIndex:0,kind:'history.reset',title:'Reset Git state',targetBranch:'HEAD',operation:'mixed',warnings:[],evidence:'Literal arguments'}
 ];
 document.body.innerHTML=commandDetails(details,0);
 expect(document.querySelectorAll('.ai-command-detail')).toHaveLength(4);
 expect(document.body.textContent).toContain('Tracked and untracked files');
 expect(document.body.textContent).toContain('Preserve <work>');
 expect(document.querySelector('work')).toBeNull();
 expect(document.body.textContent).toContain('Replay commits after');
 expect(document.body.textContent).toContain('d1018d52');
 expect(document.body.textContent).toContain('Needs further inspection');
 expect(document.body.textContent).toContain('Keep the stash');
 expect(document.body.textContent).toContain('Kept');
 expect(document.querySelector('[data-lucide="archive"]')).not.toBeNull();
 expect(document.querySelector('[data-lucide="archive-restore"]')).not.toBeNull();
});

it('explains missing file evidence and shows the observed source branch when available',()=>{
 document.body.innerHTML=commandDetails([{commandIndex:0,kind:'commit.create',title:'Commit changes',sourceBranch:'feature',message:'Save',evidence:'An earlier script may replace the index.',warnings:[]}],0);
 expect(document.body.textContent).toContain('Branchfeature');
 expect(document.body.textContent).toContain('File selection needs inspection');
 expect(document.body.textContent).toContain('An earlier script may replace the index.');
 expect(document.body.textContent).not.toContain('Not determined');
});
it('keeps the branch visible for an independently checked same-repository directory change',()=>{
 expect(commandContext([{commandIndex:0,kind:'context.directory',title:'Working directory',workingDirectory:'/repo',evidenceKind:'current_snapshot',evidence:'Observed',warnings:[]}],'/repo','main')).toEqual({directory:'/repo',branch:'main',requested:false});
});
