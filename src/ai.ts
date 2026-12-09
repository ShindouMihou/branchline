import { invoke, isTauri } from '@tauri-apps/api/core';
import { open as openDialog, save } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { copyText } from './clipboard';
import type {SkillSetupState} from './types/skill-setup';
import { providers, providerInfo, connectionGuide, desktopSetupFields, type Provider } from './connection-guide';
import {instructionSetup} from './instruction-setup';
import {installableTargets,reminderTargets} from './skill-installation';
import {markdown} from './markdown';
import {escapeHtml} from './html';
import {commandDetails,commandOverview,commandContext} from './command-details';
import {observedContext,observedResult} from './git-observation';
import {commandWalkthrough} from './ai-command-walkthrough';
import type {AiExplanation} from './types/ai-explanation';
import type {GitObservation} from './types/git-observation';
import {canClearActivity,matchesInbox} from './ai-activity';
import {commandOutputPanel,updateCommandOutputs} from './command-output';
import {commandInput} from './command-input';
import {aiSettings} from './ai-settings';
import {createAutoApprovalSettings,autoApprovalBanner} from './auto-approval';
import type {AutoApprovalGrant} from './types/auto-approval';
import type {CommandOutput} from './types/command-output';
import {createAiDiffReview} from './ai-review-diff';
import type {AiCommandDetail} from './types/ai-command-details';
export {escapeHtml} from './html';
const e=escapeHtml;
interface Command {program?:string;argv:string[];startedAt:number;finishedAt:number|null;outcome:string|null;stdinDigest:string|null}
interface RequestStep {kind:string;message?:string;remote?:string;branch?:string;head?:string;base?:string;title?:string;body?:string;draft?:boolean;program?:'git'|'gh'|'shell';argv?:string[];stdin?:string|null;timeoutSeconds?:number}
interface CommandResult {exitCode?:number|null;verification?:string;timedOut?:boolean;stdout?:string;stderr?:string;outputTruncated?:boolean;stdoutTruncated?:boolean;stderrTruncated?:boolean;stdoutCapturedBytes?:number;stderrCapturedBytes?:number}
interface Plan {archived?:boolean;id:string;digest:string;clientName:string;clientProvider?:string;reportedAi:string|null;repository:string;status:string;createdAt:number;explanation:AiExplanation;issue:string|null;requestedSteps:RequestStep[];preview:{observedContext?:GitObservation;commandDetails?:AiCommandDetail[];branch:string;files:string[];patch:string;warnings:string[];risks?:{code:string;title:string;detail:string}[];pullRequest?:{repository:string}|null;push:{remote:string;branch:string;destination:string;expectedOid:string;commits:string[]}|null}|null;approval:{at:number;through:number;authority:string;policy?:AutoApprovalGrant}|null;execution:{kind:string;status:string;result:unknown;error:string|null;commands:Command[]}[];events:{sequence:number;at:number;kind:string;detail:string}[]}
interface RepositoryAccess {id:string;root:string;content:boolean}
interface Client {id:string;name:string;repositories:RepositoryAccess[];readSource?:boolean;provider?:string;active:boolean}
interface State {autoApproval?:AutoApprovalGrant[];commandOutputs?:CommandOutput[];autoOpen?:boolean;notifications?:boolean;focusPlanId?:string|null;enabled:boolean;pending:number;clients:Client[];plans:Plan[];selectedPlan:Plan|null}
const call=<T>(request:object)=>invoke<T>('ai_request',{request});
const time=(n:number)=>new Date(n*1000).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'medium'});
const name=(kind:string)=>({'command.execute':'Run command','commit.create':'Commit changes','remote.push':'Push changes','pr.create':'Open pull request','history.squash':'Squash commits','branch.create':'Create branch','branch.switch':'Switch branch','remote.fetch':'Fetch updates','remote.pull':'Update branch'}[kind]??'Git action');
const brand=(id?:string)=>`<span class="ai-provider-logo ${id?.startsWith('claude')?'claude':''}" aria-hidden="true">${providerInfo(id).logo}</span>`;
const icon=(name:string)=>`<i data-lucide="${name}" aria-hidden="true"></i>`;
const wasDenied=(p:Plan)=>p.events.some(event=>event.kind==='denied');
const commandWorkflow=(p:Plan)=>p.requestedSteps.some(s=>s.kind==='command.execute');
const stepName=(step:RequestStep)=>step.kind==='command.execute'?(step.program==='shell'?'Command chain':step.program==='gh'?'GitHub command':'Git command'):name(step.kind);
const exactCommand=(step:RequestStep)=>step.program==='shell'?step.argv?.[1]??'':commandText(step.argv??[],step.program);
function hiddenCommandCharacters(command:string,index:number){
  const visible=command.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,character=>`\\u${character.charCodeAt(0).toString(16).padStart(4,'0')}`);
  return visible===command?'':`<details class="ai-command-controls ai-pr-description" data-ai-disclosure="controls-${index}"><summary>Hidden or directional characters detected</summary><p class="ai-step-copy">These characters may change how the command looks. The original command runs unchanged. Inspect the escaped view before approving.</p><pre>${e(visible)}</pre></details>`;
}
function commandRiskNotes(plan:Plan){
  const risks=(plan.preview?.risks??[]).filter(risk=>risk.code!=='unverified_commands');
  if(!risks.length)return '';
  return `<div class="ai-command-risk-notes">${risks.map((risk,index)=>`<details class="ai-command-warning" data-ai-disclosure="command-warning-${index}"><summary>${icon('flag')}<span>${e(risk.title)}</span></summary><p>${e(risk.detail)}</p></details>`).join('')}</div>`;
}
const title=(p:Plan)=>commandWorkflow(p)?p.explanation.summary:p.requestedSteps.some(s=>s.kind==='pr.create')?(p.requestedSteps.some(s=>s.kind==='commit.create')?'Commit, push & pull request':'Push & pull request'):p.requestedSteps.length===2&&p.requestedSteps[0]?.kind==='commit.create'&&p.requestedSteps[1]?.kind==='remote.push'?'Commit & push':p.requestedSteps.length===1?name(p.requestedSteps[0].kind):'Review Git actions';
const relative=(n:number)=>{const minutes=Math.max(0,Math.floor(Date.now()/60000-n/60));return minutes<1?'Just now':minutes<60?`${minutes}m ago`:minutes<1440?`${Math.floor(minutes/60)}h ago`:new Date(n*1000).toLocaleDateString(undefined,{month:'short',day:'numeric'})};
function patchPreview(patch:string,files:string[]){
  let file=-1,binary=false;
  return patch.split('\n').map(line=>{
    if(line.startsWith('diff --git ')){file++;binary=false;return `<div class="ai-diff-file">${icon('file-code-2')}<span>${e(files[file]??'Changed file')}</span></div>`}
    if(line.startsWith('GIT binary patch')||line.startsWith('Binary files ')){binary=true;return '<div class="ai-diff-meta">Binary contents are not shown.</div>'}
    if(binary||/^index |^--- |^\+\+\+ |^@@ /.test(line))return '';
    if(line.startsWith('new file mode'))return '<div class="ai-diff-meta">New file</div>';
    if(line.startsWith('deleted file mode'))return '<div class="ai-diff-meta">Deleted file</div>';
    return `<div class="ai-diff-line ${line.startsWith('+')?'add':line.startsWith('-')?'remove':''}"><code>${e(line||' ')}</code></div>`;
  }).join('');
}
const status=(s:string)=>({pending_review:'Waiting for you',ready:'Prepared',blocked:'Cannot run',needs_review:'Needs another review',partially_completed:'Partially completed',outcome_unknown:'Result unconfirmed',not_approved:'Waiting',succeeded:'Completed',running:'In progress',approved:'Approved',cancelled:'Stopped',failed:'Failed'}[s]??s.replaceAll('_',' '));
export function commandText(argv:string[],program='git'){return [program,...argv].map(a=>/^[A-Za-z0-9_./:=@,+-]+$/.test(a)?a:`'${a.replaceAll("'","'\\''")}'`).join(' ')}
export function activityForAi(p:Plan){
  const iso=(n:number|null)=>n?new Date(n*1000).toISOString():null;
  const receipt={format:'branchline-ai-receipt',schemaVersion:1,requestId:p.id,planDigest:p.digest,status:p.status,repository:p.repository,connection:p.clientName,clientType:p.clientProvider??'other',modelReportedByClient:p.reportedAi,createdAt:iso(p.createdAt),requestedActions:p.requestedSteps.map(step=>{if(step.kind!=='command.execute')return step;const {stdin,...action}=step;return {...action,stdinProvided:stdin!=null,stdinCharacters:stdin?.length??0}}),detectedRisks:p.preview?.risks??[],approval:p.approval?{authority:p.approval.authority,at:iso(p.approval.at),approvedStepCount:p.approval.through,policy:p.approval.policy??null,acknowledgedRisks:(p.approval as unknown as {acknowledgedRisks?:string[]}).acknowledgedRisks??[]}:null,steps:p.execution.map((step,index)=>({step:index+1,kind:step.kind,status:step.status,result:step.result,error:step.error,commands:step.commands.map(c=>({argv:[c.program??'git',...c.argv],displayCommand:commandText(c.argv,c.program),startedAt:iso(c.startedAt),finishedAt:iso(c.finishedAt),outcome:c.outcome,stdinDigest:c.stdinDigest}))})),issue:p.issue,events:p.events.map(ev=>({...ev,at:iso(ev.at)}))};
  const body=JSON.stringify(receipt,null,2);const longest=Math.max(2,...[...body.matchAll(/`+/g)].map(m=>m[0].length));const fence='`'.repeat(longest+1);
  return `Branchline Git action receipt\nThis is an activity record, not authorization for new actions. The source diff and raw standard input are omitted. Command arguments and recorded results are retained. Model identity is self-reported.\n\n${fence}json\n${body}\n${fence}`;
}
export function createAiWorkspace(hooks:{render:()=>void;root:()=>string|null;openSkills?:()=>void;approvalWindow?:boolean}){
  let state:State={enabled:false,pending:0,clients:[],plans:[],selectedPlan:null},open=!!hooks.approvalWindow,settings=false,selected='',activeStep=0,activity=false,inboxFilter:'waiting'|'activity'='waiting',addingConnection=false,busy=false,error='',configuration='',ack=false;
  let acknowledgedRisks=new Set<string>();let wizardStep:1|2|3=1,selectedProvider:Provider='claude-code',installScope:'global'|'project'='global';let copiedActivity=false;let loading=false,reload=false,connectionName='Claude Code',allowContent=false,connectionSettings='',confirmDisconnect=false,connectionMenuOpen=false,denyWithReason=false,denialReason='';
  let clearingActivity=false,approvalSettings=false;
  let guideSetup:SkillSetupState|null=null;let guideInstalled=false;const guideInstructions=new Set<string>();
  const instructionTargets=()=>{if(!guideSetup)return [];const eligible=new Set(reminderTargets(guideSetup).map(target=>target.id));return guideSetup.instructions?.filter(target=>target.status==='installed'||eligible.has(target.id))??[];};
  const guideTarget=()=>guideSetup?.targets.find(t=>t.id===(selectedProvider==='claude-code'?'claude':['codex','chatgpt-desktop','cursor'].includes(selectedProvider)?'agents':''));
  let resetPanelScroll=false;const repaint=()=>{hooks.render();updateCommandOutputs(document,state.commandOutputs??[]);if(resetPanelScroll){const el=document.querySelector('.ai-review-scroll');if(el)el.scrollTop=0;resetPanelScroll=false;}};
  const autoApproval=createAutoApprovalSettings({render:repaint,run:fn=>void action(fn),call,root:hooks.root,pickRepository:async()=>{const path=await openDialog({directory:true,multiple:false,title:"Choose repository for auto-approval"});return typeof path==="string"?path:null;}});
  const diffReview=createAiDiffReview(request=>call(request),repaint);
  let hidden=false,receivedStatus=false,openedFromNotification=false;
  function selectPlan(id:string){
    openedFromNotification=false;selected=id;state.selectedPlan=null;diffReview.reset();activeStep=0;activity=false;ack=false;
    acknowledgedRisks.clear();denyWithReason=false;denialReason='';error='';
  }
  async function load(){
    if(!isTauri()||hidden)return;
    if(loading){reload=true;return}
    loading=true;
    const requested=open?selected||null:null;
    try{
      if(!open&&!hooks.approvalWindow){
        const badge=await call<Pick<State,'pending'|'autoApproval'>>({op:'toolbar_status'});
        if(open){reload=true;return;}
        if(state.pending!==badge.pending || state.autoApproval?.length!==badge.autoApproval?.length){
          state={...state,...badge};repaint();
        }
        return;
      }
      const next=await call<State>({op:hooks.approvalWindow?'review_status':'status',plan_id:requested});
      if(!Array.isArray(next.plans))return;
      if(requested!==(open?selected||null:null)){reload=true;return;}
      const previous=state;
      const firstLoad=!receivedStatus;
      receivedStatus=true;
      state=next;
      if(next.selectedPlan?.id!==selected)state.selectedPlan=null;
      if(hooks.approvalWindow){
        const waiting=next.plans.filter(p=>p.status==='pending_review');
        const current=waiting.find(p=>p.id===selected);
        if(current)openedFromNotification=false;
        if(!current&&!openedFromNotification&&!['blocked','needs_review','failed','outcome_unknown'].includes(next.selectedPlan?.status??'')){
          const routed=!selected&&next.plans.find(p=>p.id===next.focusPlanId&&p.status!=='ready');
          const target=routed||waiting.at(-1);
          if(target&&target.id!==selected){selectPlan(target.id);reload=true;}
        }

      }
      if(selected&&!next.plans.some(plan=>plan.id===selected)){selectPlan('');}
      if(open&&!selected&&!hooks.approvalWindow){const first=next.plans.find(plan=>matchesInbox(plan.status,inboxFilter));if(first){selectPlan(first.id);reload=true;}}
      if(hooks.approvalWindow&&!firstLoad&&!reload&&JSON.stringify(previous.selectedPlan)===JSON.stringify(state.selectedPlan)){
        updateQueue();
        updateCommandOutputs(document,next.commandOutputs??[]);
      }else if(firstLoad||reload||JSON.stringify({...previous,commandOutputs:undefined})!==JSON.stringify({...next,commandOutputs:undefined}))repaint();
      else updateCommandOutputs(document,next.commandOutputs??[]);
    }catch(ex){if(open){error=String(ex);repaint()}}
    finally{loading=false;if(reload){reload=false;void load()}}
  }
  async function action(run:()=>Promise<unknown>){if(busy)return;busy=true;error='';repaint();try{await run();await load()}catch(ex){error=String(ex)}finally{busy=false;repaint()}}
  function close(){if(busy)return;if(hooks.approvalWindow){void invoke('dismiss_approval_window').catch(ex=>{error=String(ex);repaint()});return;}diffReview.reset();open=false;error='';clearingActivity=false;denyWithReason=false;denialReason='';repaint();document.getElementById('ai-requests')?.focus()}
  function outputPanel(p:Plan,index:number){
    const step=p.requestedSteps[index],execution=p.execution[index];
    if(step?.kind!=='command.execute'||!execution?.commands.length)return '';
    return commandOutputPanel(index,execution.status==='running',state.commandOutputs?.find(output=>output.stepIndex===index));
  }
  function commandActivity(p:Plan){
    return `<div class="ai-review-scroll ai-audit-view"><button id="ai-back-request" class="ai-text-button">${icon('chevron-left')} Back to request</button><div class="ai-audit-heading"><div><h2>Activity</h2><p>${e(title(p))}</p></div><div class="ai-export-actions"><button id="ai-copy-activity" class="ai-text-button" title="Copy the receipt and commands for your AI; source diff omitted">${icon(copiedActivity?'check':'copy')} ${copiedActivity?'Copied for AI':'Copy for AI'}</button><button id="ai-export" class="ai-text-button" title="Save this request, preview, and commands as JSON">${icon('arrow-down')} Export</button></div></div><div class="ai-audit-meta"><span>${brand(p.clientProvider)} ${e(p.clientName)}</span><span>${icon('clock-3')} ${p.approval?`${p.approval.authority==='native_policy'?'Auto-approved':'Approved'} ${e(time(p.approval.at))}`:'No approval granted'}</span>${p.reportedAi?`<span title="This model name is supplied by the client and is not independently verified.">${icon('info')} ${e(p.reportedAi)} · self-reported</span>`:''}</div>${p.execution.map((_,index)=>outputPanel(p,index)).join('')}<div class="ai-command-timeline">${p.execution.map((x,i)=>x.commands.map((c,j)=>{const verb=p.requestedSteps[i]?.kind==='command.execute'?(p.requestedSteps[i]?.program==='shell'?'Run command chain':p.requestedSteps[i]?.program==='gh'?'Run GitHub command':'Run Git command'):c.program&&c.program!=='git'?(c.argv.includes('create')?'Open pull request':'Check GitHub'):c.argv.includes('commit')?'Create commit':c.argv.includes('push')?'Publish commits':j===x.commands.length-1?'Verify remote branch':'Check remote branch';const completed=c.outcome==='succeeded'||c.outcome==='process_succeeded_unverified';return `<details data-ai-disclosure="command-${i}-${j}" class="ai-command-entry"><summary><span class="ai-command-node">${icon(completed?'check':'terminal')}</span><span class="ai-command-title">${verb}<small>${e(time(c.startedAt))}</small></span><span class="ai-command-result">${completed?(p.requestedSteps[i]?.kind==='command.execute'?'Exited successfully':'Completed'):c.outcome?'Unconfirmed':'Started'}</span>${icon('chevron-right')}</summary><div><code>${e(commandText(c.argv,c.program))}</code><p>Started ${e(time(c.startedAt))}${c.finishedAt?` · Finished ${e(time(c.finishedAt))}`:' · No completion recorded'}</p>${c.stdinDigest?'<p>Input is bound to the approved message or description by its fingerprint.</p>':''}</div></details>`}).join('')).join('')||'<p class="subtle">No execution commands were started.</p>'}</div><details data-ai-disclosure="events" class="ai-all-events"><summary>All recorded events (${p.events.length})</summary><ol>${p.events.map(ev=>`<li><time>${e(time(ev.at))}</time><p>${e(ev.detail)}</p></li>`).join('')}</ol></details></div><footer class="ai-decision-footer ai-receipt-footer">${icon('shield-check')}<span>Older requests are archived automatically and remain available here.</span></footer>`;
  }
  function stepBody(p:Plan,index:number){
    const step=p.requestedSteps[index],preview=p.preview;
    if(!preview&&p.status==='pending_review')return '<p class="ai-step-copy" role="status">Checking Git details…</p>';
    if(!preview)return '<p class="ai-manual-copy">This action needs a manual step. No command can run from this request.</p>';
    if(step.kind==='command.execute'){
      const result=p.execution[index]?.result as CommandResult|null;
      return `${commandDetails(preview.commandDetails??[],index)}${commandInput(step.stdin,index,preview.commandDetails??[])}${result?`<div class="ai-command-outcome"><strong>${result.timedOut?'Time limit reached':result.exitCode===0?'Exited successfully':result.exitCode!==undefined&&result.exitCode!==null?`Exited with code ${e(result.exitCode)}`:'Exit status unconfirmed'}</strong><p class="ai-step-copy">${result.timedOut?'Completed changes remain, and detached or background work may continue. Inspect before retrying. ':''}Command effects are not independently verified.${result.outputTruncated||result.stdoutTruncated||result.stderrTruncated?' Output was truncated.':''}${!result.stdout&&!result.stderr?' Console output is available only in the current app session.':''}</p>${result.stdout?`<details data-ai-disclosure="stdout-${index}" class="ai-pr-description"><summary>Standard output</summary><pre>${e(result.stdout)}</pre></details>`:''}${result.stderr?`<details data-ai-disclosure="stderr-${index}" class="ai-pr-description"><summary>Diagnostic output</summary><pre>${e(result.stderr)}</pre></details>`:''}</div>`:''}`;
    }
    if(step.kind==='commit.create')return `<div class="ai-commit-message"><span>Commit message</span><p>${e(step.message)}</p></div><div class="ai-patch" tabindex="0" aria-label="Exact staged diff">${patchPreview(preview.patch,preview.files)}</div>`;
    if(step.kind==='remote.push'&&preview.push)return `<div class="ai-publish-route ${preview.risks?.length?'has-risk':''}"><span>${icon('git-branch')} ${e(preview.branch.replace('refs/heads/',''))}</span>${icon('arrow-right')}<span>${icon('arrow-up')} ${e(preview.push.remote)}/${e(preview.push.branch)}</span></div><p class="ai-step-copy">${!preview.push.expectedOid?`Creates ${e(preview.push.remote)}/${e(preview.push.branch)}. `:''}${preview.push.commits.length?`${preview.push.commits.length} existing outgoing commit${preview.push.commits.length===1?'':'s'}${p.requestedSteps.some(s=>s.kind==='commit.create')?', plus the new commit':''}.`:p.requestedSteps.some(s=>s.kind==='commit.create')?'The new commit will be published.':'There are no new commits to publish.'} No remote history will be replaced.</p>${preview.push.commits.length?`<ul class="ai-outgoing">${preview.push.commits.map(c=>`<li>${icon('git-commit-horizontal')}<span>${e(c.slice(41))}</span></li>`).join('')}</ul>`:''}<details data-ai-disclosure="destination" class="ai-destination-detail"><summary>Destination details</summary><p>${e(preview.push.destination)}</p><p>The remote branch is checked again before publishing. If an existing branch moved or a new destination already exists, the push stops for another review.</p></details>`;
    const prResult=p.execution[index]?.result as {pullRequestUrl?:string}|null;
    if(step.kind==='pr.create')return `<div class="ai-publish-route">${icon('git-pull-request')}<span>${e(preview.pullRequest?.repository)}</span><span>${e(step.head)}</span>${icon('arrow-right')}<span>${e(step.base)}</span></div><div class="ai-commit-message"><span>${step.draft?'Draft pull request':'Pull request'} title</span><p>${e(step.title)}</p></div><div class="ai-pr-description"><span>Description</span>${markdown(step.body||'No description')}</div><p class="ai-step-copy">Creates a pull request on GitHub after the push succeeds. Does not merge the pull request or add reviewers. GitHub may notify repository subscribers or people mentioned in the description.</p>${prResult?.pullRequestUrl?`<button class="ai-secondary-button" data-ai-open-pr="${e(prResult.pullRequestUrl)}">${icon('arrow-up-right')} Open pull request</button>`:''}`;
    return '';
  }
  function decision(p:Plan){
    const raw=commandWorkflow(p),preview=p.preview,canApprove=p.status==='pending_review'&&!!preview;
    const binary=!!preview?.warnings.some(w=>w.startsWith('Binary')),risksReady=(preview?.risks??[]).every(r=>acknowledgedRisks.has(r.code));
    if(p.status==='pending_review')return `<footer class="ai-decision-footer">${raw?'':preview?.warnings.length?`<label class="ai-consent"><input type="checkbox" id="ai-ack" ${ack?'checked':''}><span>${commandWorkflow(p)?'I reviewed the exact commands and their possible effects.':binary?'I’ve reviewed the binary files and this plan.':`Allow publishing to ${e(preview!.push?.remote)}/${e(preview!.push?.branch)}`}</span></label>`:`<p class="ai-decision-note">${icon('shield-check')} Only the changes shown in this plan can run.</p>`}${denyWithReason?`<form id="ai-denial-form" class="ai-denial-form"><label for="ai-denial-reason">Tell your AI what to change</label><textarea id="ai-denial-reason" maxlength="1000" rows="2" placeholder="Explain why you’re denying this request" ${busy?'disabled':''}>${e(denialReason)}</textarea><div class="ai-decision-actions"><button type="button" id="ai-denial-cancel" class="ai-secondary-button" ${busy?'disabled':''}>Cancel</button><button id="ai-denial-submit" type="submit" class="ai-secondary-button" ${busy||!denialReason.trim()?'disabled':''}>Deny with reason</button></div></form>`:`${raw?'<p class="ai-whole-command-note">Approval covers the entire command.</p>':''}<div class="ai-decision-actions"><div><button id="ai-decline" class="ai-secondary-button" ${busy?'disabled':''}>Deny</button><button id="ai-deny-with-reason" class="ai-secondary-button" ${busy?'disabled':''}>Deny with a reason</button></div><button id="ai-approve" class="primary" ${busy||!canApprove||!raw&&(preview!.warnings.length&&!ack||!risksReady)?'disabled':''}>${icon('check')} Approve</button></div>`}</footer>`;
    if(p.status==='running'||p.status==='approved')return `<footer class="ai-decision-footer ai-running-footer"><span>${icon('circle-dot')} Running approved actions</span><button id="ai-cancel" class="ai-secondary-button" title="Stops later commands after the current command exits. An active shell chain continues as one command." ${busy?'disabled':''}>Stop after command</button></footer>`;
    return `<footer class="ai-decision-footer ai-receipt-footer">${icon(p.status==='succeeded'?'check':'shield-check')}<span>${p.status==='succeeded'?(commandWorkflow(p)?'Approved commands exited successfully. Effects are not independently verified.':'All approved actions completed.'):p.status==='partially_completed'?'Approved actions finished. Remaining steps need a new request.':p.status==='blocked'?'This request cannot run. Ask your AI for a new request.':p.status==='ready'?'Prepared by your AI. Waiting for it to request review.':wasDenied(p)?'Request denied. No commands ran.':status(p.status)}</span></footer>`;
  }
  function detail(){
    if(!receivedStatus&&!hooks.approvalWindow)return '<div class="ai-review-scroll ai-empty-main" role="status">Loading requests…</div>';
    const p=state.selectedPlan,hasVisible=state.plans.some(plan=>matchesInbox(plan.status,inboxFilter));
    if(!p&&hooks.approvalWindow)return `<div class="ai-review-scroll ai-empty-main" role="status">${!receivedStatus||selected?'Loading request…':'No requests waiting for review.'}</div>`;
    if(!p)return `<div class="ai-review-scroll ai-empty-main"><div class="ai-empty-symbol">${icon('git-commit-horizontal')}<span></span>${icon('arrow-up')}<span></span>${icon('check')}</div><h2>${hasVisible?'Choose a request':inboxFilter==='waiting'?'Nothing waiting for you':'No activity yet'}</h2><p>${hasVisible?'Its changes and approval history will appear here.':inboxFilter==='waiting'?'Requests that need your approval will appear here.':'Finished requests and their command history will appear here.'}</p>${!state.clients.some(c=>c.active)?`<button id="ai-connect-empty" class="primary">${icon('plug')} Connect an AI</button>`:''}<span class="ai-empty-assurance">${icon('shield-check')} You decide what runs.</span></div>`;
    if(activity)return commandActivity(p);
    const preview=p.preview,context=commandContext(preview?.commandDetails??[],p.repository,preview?.branch.replace('refs/heads/','')),branch=context.branch,binary=!!preview?.warnings.some(w=>w.startsWith('Binary'));
    if(diffReview.isOpen())return diffReview.render()+decision(p);
    return `<div class="ai-review-scroll"><div class="ai-request-heading"><div class="ai-request-meta"><span>${brand(p.clientProvider)} ${e(p.clientName)}</span><span class="ai-state ${p.status==='succeeded'?'complete':''}">${icon(p.status==='succeeded'?'check':'circle-dot')} ${e(wasDenied(p)?'Denied':status(p.status))}</span></div><h2>${e(commandWorkflow(p)?p.explanation.summary:title(p))}</h2><div class="ai-repo-context" title="${e(context.requested?`Requested directory: ${context.directory}. Starting repository: ${p.repository}`:p.repository)}">${icon('folder-open')}<span>${e(context.directory.split('/').filter(Boolean).at(-1))}</span>${context.requested?'<small>Requested directory</small>':commandWorkflow(p)?'<small>Starting repository</small>':''}${branch?`${icon('chevron-right')}${icon('git-branch')}<span>${e(branch)}</span>`:''}</div></div>${p.approval?.authority==='native_policy'?`<p class="ai-auto-receipt">${icon('zap')} Auto-approved by your ${p.approval.policy?.sessionWide?'session':'operation'} rule <small>${e(p.approval.policy?.id.slice(0,12)??'')}</small></p>`:''}<details data-ai-disclosure="note" class="ai-explanation ai-note"><summary>${icon('sparkles')}<span><small>AI note</small>${e(p.explanation.reason)}</span>${icon('chevron-right')}</summary><div class="ai-note-content"><div class="ai-note-section"><span>What changes</span>${markdown(p.explanation.impact)}</div>${commandWalkthrough(p.explanation.sections)}${p.explanation.uncertainties.length?`<div class="ai-note-section ai-note-watch"><span>${icon('info')} What to watch for</span>${p.explanation.uncertainties.map(u=>markdown(u)).join('')}</div>`:''}<div class="ai-note-origin"><span>From ${e(p.clientName)}</span><span class="ai-note-info" tabindex="0" role="note" aria-label="About this AI explanation" title="${e(`Provided by the AI, not independently verified. ${commandWorkflow(p)?'Branchline records exact commands; their effects are not independently verified.':'Branchline checks the Git effects separately.'}${p.reportedAi?` Model reported by client: ${p.reportedAi}.`:''}`)}">${icon('info')}</span><span class="ai-note-disclosure">Provided by the AI, not independently verified.</span></div></div></details>${commandWorkflow(p)?observedContext(preview?.observedContext)+commandOverview(preview?.commandDetails??[]):''}${p.issue?`<div class="ai-checkpoint" role="status">${icon('info')}<div><strong>${wasDenied(p)?'Request denied':p.status==='blocked'?'This request cannot run':'Stopped for another review'}</strong><p>${e(p.issue)}</p></div></div>`:''}${!commandWorkflow(p)&&preview?.risks?.length?`<section class="ai-risk-panel" aria-label="Request risks"><div class="ai-risk-heading">${icon('flag')}<strong>${commandWorkflow(p)?'Review command access':'Review publishing targets'}</strong></div>${preview.risks.map(r=>`<div class="ai-risk"><strong>${e(r.title)}</strong><p>${e(r.detail)}</p>${p.status==='pending_review'?`<label><input type="checkbox" data-ai-risk="${e(r.code)}" ${acknowledgedRisks.has(r.code)?'checked':''}><span>${r.code==='primary_branch_target'?`I intend to update ${e(preview.push?.remote)}/${e(preview.push?.branch)}.`:r.code==='branch_mismatch'?'I intend to push between these different branches.':'I understand this risk and intend to run these commands.'}</span></label>`:''}</div>`).join('')}</section>`:''}<div class="ai-timeline ${commandWorkflow(p)&&p.requestedSteps.length===1?'ai-single-command':''}" aria-label="Requested steps">${p.requestedSteps.map((step,index)=>{
      const x=p.execution[index],expanded=activeStep===index,done=x?.status==='succeeded';
      const summary=step.kind==='command.execute'?step.program==='shell'?'Exact shell command':`${step.program==='gh'?'GitHub CLI':'Git'} · ${step.argv?.[0]??'command'}`:step.kind==='commit.create'&&preview?`${preview.files.length} staged file${preview.files.length===1?'':'s'} on ${branch}`:step.kind==='remote.push'&&preview?.push?`${preview.push.remote}/${preview.push.branch} · ${preview.push.commits.length+(p.requestedSteps.some(s=>s.kind==='commit.create')?1:0)} outgoing commit${preview.push.commits.length+(p.requestedSteps.some(s=>s.kind==='commit.create')?1:0)===1?'':'s'}`:step.kind==='pr.create'?`${step.head} → ${step.base}${step.draft?' · Draft':''}`:'Review this step before continuing';
      return `<article class="ai-timeline-item ${done?'complete':''} ${step.kind==='remote.push'&&preview?.risks?.length?'has-risk':''} ${expanded?'expanded':''}"><button class="ai-timeline-step" data-ai-step="${index}" aria-expanded="${expanded}" aria-controls="ai-step-${index}" aria-label="${e(stepName(step))}: ${e(summary)}"><span class="ai-timeline-node">${icon(done?'check':step.kind==='command.execute'?'terminal':step.kind==='commit.create'?'git-commit-horizontal':step.kind==='remote.push'?'arrow-up':step.kind==='pr.create'?'git-pull-request':'git-branch')}</span><span class="ai-step-title">${e(stepName(step))}<small>${e(summary)}</small></span><span class="ai-step-state">${done?(step.kind==='command.execute'?'Exited successfully':'Completed'):x?.status==='running'?'Running':x&&['failed','needs_review','outcome_unknown','cancelled'].includes(x.status)?e(status(x.status)):step.kind==='remote.push'&&preview?.risks?.length?'Review target':preview?'Review':p.status==='pending_review'?'Checking…':'Manual step'}</span>${icon('chevron-right')}</button>${step.kind==='command.execute'?`<details class="ai-command-source" data-ai-disclosure="exact-command-${index}"><summary>${icon('terminal')}<span>Exact command</span><small>Runs unchanged</small>${icon('chevron-down')}</summary><pre class="ai-exact-command" aria-label="Exact approved command">${e(exactCommand(step))}</pre><div class="ai-command-context"><span>${icon('folder-open')}<code>${e(p.repository)}</code></span>${step.timeoutSeconds?`<span>${icon('clock-3')} ${e(step.timeoutSeconds)} second limit</span>`:''}<small title="Commands may access files, configured helpers, GitHub resources, and other repositories using your account.">${icon('info')} Runs with your account permissions. Effects are not independently verified.</small>${preview?.risks?.find(risk=>risk.code==='unverified_commands')?.detail?`<small>${e(preview.risks.find(risk=>risk.code==='unverified_commands')!.detail)}</small>`:''}</div></details>${hiddenCommandCharacters(exactCommand(step),index)}${index===0?commandRiskNotes(p):''}${outputPanel(p,index)}`:''}${step.kind==='commit.create'&&step.message&&!expanded?`<p class="ai-message-preview">${e(step.message)}</p>`:''}${expanded?`<div id="ai-step-${index}" class="ai-step-body" aria-label="${step.kind==='command.execute'?'Command details':'Branchline verified effects'}">${stepBody(p,index)}</div>`:''}${step.kind==='command.execute'?observedResult(x?.result,index):''}${x?.error?`<p class="ai-step-error">${e(x.error)}</p>`:''}</article>`;
    }).join('')}</div>${binary?`<p class="ai-binary-note">${icon('info')} Binary contents aren’t shown. Review those files before approving.</p>`:''}<button id="ai-show-activity" class="ai-activity-link">${icon('clock-3')}<span>Activity & commands</span><small>${p.events.length} event${p.events.length===1?'':'s'}</small>${icon('chevron-right')}</button></div>${decision(p)}`;
  }
  function onboarding(){
    const provider=providerInfo(selectedProvider),hasConnections=state.clients.some(c=>c.active);
    const steps=`<div class="ai-onboarding-progress" aria-label="Connection setup">${['Your AI','Connect','AI guide'].map((label,index)=>`${index?'<i></i>':''}<span class="${wizardStep===index+1?'current':wizardStep>index+1?'done':''}"><b>${wizardStep>index+1?icon('check'):index+1}</b> ${label}</span>`).join('')}</div>`;
    if(wizardStep===3){const target=guideTarget(),available=target&&['available','update'].includes(target.status),installed=guideInstalled||target?.status==='installed';return `<div class="ai-settings ai-review-scroll ai-onboarding">${steps}<div class="ai-onboarding-title">${brand(selectedProvider)}<div><h2>${installed?'Your AI has the guide':'Help your AI use Branchline'}</h2><p>${e(provider.name)}</p></div></div><p class="ai-guide-description">Skills teach your AI to explain Git changes and wait for results. Installation covers all detected, supported AI clients.</p>${target?`<div class="ai-guide-card">${icon(installed?'check':target.status==='conflict'?'info':'book-open')}<div><strong>${installed?'Guide ready for this AI':target.status==='conflict'?'Your existing guide is kept':'Install across your AI clients'}</strong><p>${installed?'Start a new AI session to load it.':e(target.detail)}</p><code>${e(target.path)}</code></div></div>`:`<div class="ai-guide-card">${icon('info')}<div><strong>Copy the guide for this client</strong><p>Automatic local skill-folder installation isn’t available for this client. You can paste the guide into a chat.</p></div></div>`}${instructionSetup({targets:instructionTargets(),selected:guideInstructions,disabled:busy})}<details class="ai-guide-preview"><summary>Read the guide</summary><pre>${e(guideSetup?.content??'Loading guide…')}</pre></details><div class="ai-onboarding-actions"><button id="ai-guide-back" class="ai-text-button">${icon('chevron-left')} Connection steps</button><div><button id="ai-copy-guide" class="ai-secondary-button" ${!guideSetup?'disabled':''}>${icon('copy')} Copy guide</button>${(!guideInstalled&&guideSetup&&installableTargets(guideSetup.targets).length)||guideInstructions.size?`<button id="ai-install-guide" class="primary" ${busy?'disabled':''}>${icon('plus')} ${guideSetup&&installableTargets(guideSetup.targets).length?'Install skills for all':'Install reminders for all'}</button>`:`<button id="ai-onboarding-done" class="primary">Done ${icon('check')}</button>`}</div></div>${available&&!installed?'<button id="ai-onboarding-done" class="ai-text-button ai-guide-skip">Skip for now</button>':''}<div class="ai-guide-assurance">${icon('shield-check')}<span><strong>Branchline requests need your approval</strong><small>The guide helps your AI prepare requests. It never approves them.</small></span><span class="ai-guide-sharing" tabindex="0" role="note" aria-label="About shared skill folders" title="Other compatible AI clients can also read skills in this global folder.">${icon('info')}</span></div></div>`;}

    if(wizardStep===2&&configuration){const guide=connectionGuide(selectedProvider,configuration,installScope);return `<div class="ai-settings ai-review-scroll ai-onboarding">${hasConnections?`<button id="ai-onboarding-back" class="ai-text-button">${icon('chevron-left')} Connections</button>`:''}${steps}<div class="ai-onboarding-title">${brand(selectedProvider)}<div><h2>Connect ${e(provider.name)}</h2><p>${e(connectionName)}</p></div></div>${['claude-code','codex','cursor'].includes(selectedProvider)?`<div class="ai-install-scope" aria-label="Where to save the AI client configuration"><button data-ai-install-scope="global" aria-pressed="${installScope==='global'}">Across projects</button><button data-ai-install-scope="project" aria-pressed="${installScope==='project'}">This project</button></div>`:''}<div class="ai-install-instructions"><div class="ai-install-step"><span class="ai-instruction-node">1</span><div><h3>${e(guide.title)}</h3><p>${e(guide.location)}</p>${selectedProvider==='chatgpt-desktop'?`<div class="ai-setup-fields"><p class="ai-setup-hint">Choose <strong>STDIO</strong>. Paste each value into its matching input.</p>${desktopSetupFields(configuration).map((field,index)=>`<div class="ai-setup-field"><span>${e(field.label)}</span><div><code tabindex="0">${e(field.value)}</code><button class="ai-secondary-button" data-ai-copy-field="${index}" aria-label="Copy ${e(field.label)}">${icon('copy')} <span>Copy</span></button></div></div>`).join('')}<p class="ai-setup-hint">Use “Add argument” for each numbered argument. Environment variables, environment variable passthrough, and working directory: leave empty.</p></div>`:`<div class="ai-setup-code"><pre tabindex="0">${e(guide.code)}</pre><button id="ai-copy-setup" class="ai-text-button">${icon('copy')} Copy ${guide.language==='sh'?'command':'configuration'}</button></div>`}</div></div><div class="ai-install-step"><span class="ai-instruction-node">2</span><div><h3>Check the connection</h3><p>${e(guide.after)}</p>${guide.verify?`<code class="ai-verify-command">${e(guide.verify)}</code>`:''}</div></div><div class="ai-install-step"><span class="ai-instruction-node">3</span><div><h3>Try your first request</h3><p>Ask your AI to prepare the complete Git or GitHub command, including staging if needed. Review it here before it runs.</p></div></div></div><div class="ai-onboarding-actions"><a href="${guide.docs}" target="_blank" rel="noreferrer">Setup documentation ${icon('arrow-up-right')}</a><button id="ai-guide-next" class="primary">Continue ${icon('arrow-right')}</button></div><p class="ai-onboarding-footnote">This setup is saved in your AI client. Branchline can review actions in any local repository.</p></div>`;}
    return `<div class="ai-settings ai-review-scroll ai-onboarding">${hasConnections?`<button id="ai-onboarding-back" class="ai-text-button">${icon('chevron-left')} Connections</button>`:''}${steps}<div class="ai-connection-heading"><h2>Which AI do you use?</h2><p>One connection. Any local repository.</p></div><div class="ai-provider-picker" role="radiogroup" aria-label="Choose your AI client">${providers.map(provider=>`<button data-ai-provider-choice="${provider.id}" role="radio" aria-checked="${selectedProvider===provider.id}">${brand(provider.id)}<span><strong>${provider.name}</strong><small>${provider.description}</small></span>${selectedProvider===provider.id?icon('check'):''}</button>`).join('')}</div><form id="ai-pair" class="ai-pair-form"><label for="ai-client-name">Connection name</label><input id="ai-client-name" value="${e(connectionName)}" required maxlength="80" placeholder="Name this connection"><div class="ai-onboarding-actions"><span>${icon('shield-check')} Git actions still need your approval.</span><button type="submit" class="primary" ${busy?'disabled':''}>Create & continue ${icon('arrow-right')}</button></div></form></div>`;
  }
  function setup(){
    if(approvalSettings)return `<div class="ai-settings ai-review-scroll ai-auto-page">${autoApproval.render(state.autoApproval??[],state.clients,state.enabled,busy)}</div>`;
    if(state.enabled&&addingConnection)return onboarding();
    return aiSettings({enabled:state.enabled,autoOpen:state.autoOpen,notifications:state.notifications,autoApprovalCount:state.autoApproval?.length??0,clients:state.clients,busy,selectedClientId:connectionSettings,confirmDisconnect,connectionMenuOpen});
  }

  function updateQueue(){
    const slot=document.getElementById('ai-queue-slot');
    if(!slot)return;
    const choices=state.plans.filter(p=>p.status==='pending_review').reverse();
    const current=state.selectedPlan;
    if(current&&!choices.some(p=>p.id===current.id))choices.unshift(current);
    const pending=state.pending;
    if(choices.length<2){slot.replaceChildren();return;}
    let select=slot.querySelector<HTMLSelectElement>('select');
    if(!select){
      slot.innerHTML='<label class="approval-queue"><span></span><select id="ai-review-queue" aria-label="Choose a request to review"></select></label>';
      select=slot.querySelector('select')!;
      select.onchange=ev=>{selectPlan((ev.currentTarget as HTMLSelectElement).value);repaint();void load()};
    }
    const count=slot.querySelector('span')!;
    const label=`${pending} waiting`;
    if(count.textContent!==label)count.textContent=label;
    for(const [index,p] of choices.entries()){
      const text=`${p.repository.split('/').at(-1)} · ${p.explanation.summary}`;
      const existing=select.options[index];
      if(!existing){const option=document.createElement('option');option.value=p.id;option.text=text;select.append(option);}
      else if(existing.value!==p.id||existing.text!==text){existing.value=p.id;existing.text=text;}
    }
    while(select.options.length>choices.length)select.remove(select.options.length-1);
    select.value=selected;
  }
  function approvalSurface(){
    return `<main class="ai-modal approval-surface" data-ai-view="request:${e(selected)}:${activity}:${e(diffReview.key())}" aria-labelledby="ai-title">
      <header class="ai-header"><h2 id="ai-title">${icon('shield-check')} Review request</h2><div><span id="ai-queue-slot"></span>${state.selectedPlan?`<button id="ai-open-repository" class="icon-button" aria-label="Open repository" title="Open repository">${icon('folder-open')}</button>`:''}${state.selectedPlan?.status==='pending_review'?`<button id="ai-compact" class="icon-button" aria-label="Return to compact alert" title="Return to compact alert" ${busy?'disabled':''}>${icon('minimize-2')}</button>`:''}<button id="ai-close" class="icon-button" aria-label="Close review window">${icon('x')}</button></div></header>
      <div class="ai-review">${detail()}</div>${error?`<div class="ai-error" role="alert">${e(error)}</div>`:''}</main>`;
  }

  return {
    isOpen:()=>open,
    toolbar:()=>`<button id="ai-requests" title="AI requests and connection settings" ${busy?'disabled':''}>${icon(state.autoApproval?.length?'zap':'sparkles')}<span>AI requests</span>${state.autoApproval?.length?'<span class="action-count" title="Auto-approval is active for this session">Auto</span>':''}${state.pending?`<span class="action-count">${state.pending}</span>`:''}</button>${state.autoApproval?.length?`<button id="ai-auto-pause-toolbar" class="icon-button" title="Pause all AI auto-approval" aria-label="Pause all AI auto-approval">${icon('pause')}</button>`:''}`,
    render:()=>!open?'':hooks.approvalWindow?approvalSurface():`<div class="modal-backdrop ai-backdrop"><section class="ai-modal${settings?' ai-settings-modal':''}" data-ai-view="${e(settings?approvalSettings?'auto-approval':`connections:${connectionSettings}:${addingConnection}:${wizardStep}`:`request:${selected}:${activity}:${diffReview.key()}`)}" role="dialog" aria-modal="true" aria-labelledby="ai-title"><header class="ai-header">${settings?`<button id="ai-settings" class="icon-button ai-back-requests" aria-label="${addingConnection||approvalSettings||connectionSettings?'Back to settings':'Back to requests'}" title="${addingConnection||approvalSettings||connectionSettings?'Back to settings':'Back to requests'}">${icon('chevron-left')}</button>`:''}<h2 id="ai-title">${icon(settings&&!approvalSettings?'plug':'shield-check')} ${settings?(approvalSettings?'Auto-approval':connectionSettings?'Connection':'AI settings'):'AI requests'}</h2><div>${!settings?`<button id="ai-settings" class="ai-text-button">${icon('settings-2')} Settings</button>`:''}<button id="ai-close" class="icon-button" aria-label="Close AI requests" ${busy?'disabled':''}>${icon('x')}</button></div></header>${autoApprovalBanner(state.autoApproval)}<div class="ai-body">${settings?setup():`<nav class="ai-inbox" aria-label="AI request inbox"><div class="ai-inbox-tabs"><button id="ai-filter-waiting" aria-pressed="${inboxFilter==='waiting'}">Needs you${state.pending?`<span>${state.pending}</span>`:''}</button><button id="ai-filter-activity" aria-pressed="${inboxFilter==='activity'}">Activity</button></div><div class="ai-inbox-list">${state.plans.filter(p=>matchesInbox(p.status,inboxFilter)).map(p=>`<button data-ai-plan="${e(p.id)}" class="ai-inbox-item ${selected===p.id?'selected':''}" aria-pressed="${selected===p.id}"><span class="ai-inbox-glyph">${icon(p.status==='succeeded'?'check':p.status==='blocked'?'info':'git-commit-horizontal')}</span><span><strong title="${e(p.explanation.summary)}">${e(p.requestedSteps.find(s=>s.kind==='commit.create')?.message?.split('\n')[0]??title(p))}</strong><small>${e(p.repository.split('/').at(-1))} · ${e(p.clientName)}${p.approval?.authority==='native_policy'?' · Auto-approved':''}${p.archived?' · Archived':''}</small></span><time title="${e(time(p.createdAt))}">${e(relative(p.createdAt))}</time></button>`).join('')||`<div class="ai-inbox-empty">${icon('check')}<p>${inboxFilter==='waiting'?'You’re all caught up.':'No activity yet.'}</p></div>`}</div>${inboxFilter==='activity'&&state.plans.some(plan=>canClearActivity(plan.status))?`<div class="ai-clear-activity">${clearingActivity?`<div role="group" aria-labelledby="ai-clear-title"><strong id="ai-clear-title">Clear activity?</strong><p>Deletes finished and blocked requests, including archived history, from this Mac. Waiting and running requests stay. Export anything you want to keep.</p><small>Git changes and exported files stay.</small><div><button id="ai-clear-cancel" class="ai-secondary-button" ${busy?'disabled':''}>Cancel</button><button id="ai-clear-confirm" class="ai-secondary-button ai-danger-button" ${busy?'disabled':''}>Clear activity</button></div></div>`:`<button id="ai-clear-activity" class="ai-secondary-button" ${busy?'disabled':''}>${icon('trash-2')} Clear activity</button>`}</div>`:''}<div class="ai-inbox-assurance">${icon('shield-check')} ${state.autoApproval?.length?'Your auto-approval rules are active':'Only with your approval'}</div></nav><div class="ai-review">${detail()}</div>`}</div>${error?`<div class="ai-error" role="alert">${icon('info')}${e(error)}</div>`:''}</section></div>`,
    bind(){
      const on=(id:string,fn:()=>void)=>document.getElementById(id)?.addEventListener('click',fn);
      on('ai-skills',()=>{open=false;hooks.openSkills?.();repaint()});
      on('ai-requests',()=>{receivedStatus=false;open=true;settings=false;approvalSettings=false;connectionSettings='';confirmDisconnect=false;repaint();void load();document.getElementById('ai-close')?.focus()});
      on('ai-close',close);
      on('ai-compact',()=>{
        const plan=state.selectedPlan;
        if(plan?.status==='pending_review')void action(()=>invoke('return_to_compact_alert',{planId:plan.id,digest:plan.digest}));
      });
      on('ai-open-repository',()=>void action(()=>invoke('open_review_repository',{planId:selected})));
      if(hooks.approvalWindow)updateQueue();
      diffReview.bind();
      autoApproval.bind();
      const inspectChanges=(detailIndex:number,path?:string,origin='')=>{const plan=state.selectedPlan,detail=plan?.preview?.commandDetails?.[detailIndex];if(!plan||!detail||!detail.files?.length)return;diffReview.open({planId:plan.id,detailIndex,detail,path:path??detail.files[0],requestTitle:plan.explanation.summary},origin);};
      document.querySelectorAll<HTMLButtonElement>('[data-ai-review-changes]').forEach(button=>button.onclick=()=>inspectChanges(Number(button.dataset.aiReviewChanges),button.dataset.aiReviewPath,button.id));
      document.querySelectorAll<HTMLButtonElement>('[data-ai-detail-jump]').forEach(button=>button.onclick=()=>{const index=Number(button.dataset.aiDetailJump),target=document.getElementById(`ai-command-detail-${index}`);target?.scrollIntoView({block:'nearest',behavior:'auto'});target?.querySelector<HTMLButtonElement>('[data-ai-review-changes]')?.focus({preventScroll:true});});
      document.getElementById('ai-notifications')?.addEventListener('change',ev=>void action(()=>call({op:'notifications',enabled:(ev.target as HTMLInputElement).checked})));
      document.getElementById('ai-auto-open')?.addEventListener('change',ev=>void action(()=>call({op:'auto_open',enabled:(ev.target as HTMLInputElement).checked})));
      document.querySelectorAll<HTMLElement>('[data-ai-expand]').forEach(el=>el.onclick=()=>{connectionSettings=el.dataset.aiExpand!;confirmDisconnect=false;connectionMenuOpen=false;resetPanelScroll=true;repaint()});
      document.querySelectorAll<HTMLElement>('[data-ai-setup-client]').forEach(el=>el.onclick=()=>void action(async()=>{const client=state.clients.find(c=>c.id===el.dataset.aiSetupClient)!;const result=await call<{configuration:unknown}>({op:'configuration',client_id:client.id});configuration=JSON.stringify(result.configuration,null,2);selectedProvider=providerInfo(client.provider).id;connectionName=client.name;wizardStep=2;installScope='global';addingConnection=true;}));
      document.querySelectorAll<HTMLSelectElement>('[data-ai-client-type]').forEach(el=>el.onchange=()=>void action(()=>call({op:'client_type',client_id:el.dataset.aiClientType,provider:el.value})));
      document.querySelectorAll<HTMLInputElement>('[data-ai-read-source]').forEach(el=>el.onchange=()=>void action(()=>call({op:'read_source',client_id:el.dataset.aiReadSource,enabled:el.checked})));
      document.querySelectorAll<HTMLElement>('[data-ai-provider-choice]').forEach(el=>el.onclick=()=>{const previous=providerInfo(selectedProvider).name;selectedProvider=el.dataset.aiProviderChoice as Provider;if(!connectionName||connectionName===previous)connectionName=providerInfo(selectedProvider).name;repaint()});
      document.querySelectorAll<HTMLElement>('[data-ai-install-scope]').forEach(el=>el.onclick=()=>{installScope=el.dataset.aiInstallScope as 'global'|'project';repaint()});
      on('ai-guide-next',()=>void action(async()=>{guideSetup=await invoke('skill_setup',{request:{op:'status'}});guideInstalled=false;guideInstructions.clear();wizardStep=3;resetPanelScroll=true}));
      on('ai-guide-back',()=>{wizardStep=2;repaint()});
      document.querySelector<HTMLInputElement>('.ai-onboarding [data-instruction-all]')?.addEventListener('change',event=>{guideInstructions.clear();if((event.target as HTMLInputElement).checked&&guideSetup)reminderTargets(guideSetup).forEach(target=>guideInstructions.add(target.id));repaint()});
      on('ai-copy-guide',()=>void action(()=>copyText(guideSetup?.content??'')));
      on('ai-install-guide',()=>void action(async()=>{if(!guideSetup)return;const targets=installableTargets(guideSetup.targets).map(target=>target.id);if(!targets.length&&!guideInstructions.size)return;const result=await invoke<{results:{ok:boolean;error?:string}[]}>('skill_setup',{request:{op:'finish',targets,instructions:[...guideInstructions]}});const failure=result.results.find(r=>!r.ok);if(failure)throw new Error(failure.error??'Could not install the guide');guideInstalled=true;guideInstructions.clear();guideSetup=await invoke<SkillSetupState>('skill_setup',{request:{op:'status'}});}));
      on('ai-onboarding-back',()=>{connectionSettings='';addingConnection=false;wizardStep=1;configuration='';repaint()});on('ai-onboarding-done',()=>{addingConnection=false;wizardStep=1;configuration='';repaint()});
      document.querySelectorAll<HTMLAnchorElement>('.ai-onboarding-actions a').forEach(a=>a.onclick=event=>{event.preventDefault();void action(()=>invoke('open_setup_docs',{provider:selectedProvider}))});
      on('ai-copy-setup',()=>void action(()=>copyText(connectionGuide(selectedProvider,configuration,installScope).code)));
      document.querySelectorAll<HTMLButtonElement>('[data-ai-copy-field]').forEach(button=>button.onclick=()=>{
        const field=desktopSetupFields(configuration)[Number(button.dataset.aiCopyField)];
        void copyText(field.value).then(()=>{const label=button.querySelector('span');if(label)label.textContent='Copied';setTimeout(()=>{if(label)label.textContent='Copy'},1800)}).catch(reason=>{error=String(reason);repaint()});
      });
      document.querySelectorAll<HTMLAnchorElement>('[data-markdown-url]').forEach(link=>link.onclick=event=>{event.preventDefault();void action(()=>invoke('open_markdown_link',{url:link.dataset.markdownUrl}));});
      document.querySelectorAll<HTMLButtonElement>('[data-ai-open-pr]').forEach(button=>button.onclick=()=>void action(()=>invoke('open_github_pull_request',{url:button.dataset.aiOpenPr})));
      on('ai-settings',()=>{connectionMenuOpen=false;if(settings&&addingConnection){addingConnection=false;wizardStep=1;configuration='';}else if(settings&&approvalSettings)approvalSettings=false;else if(settings&&connectionSettings){connectionSettings='';confirmDisconnect=false;}else{settings=!settings;approvalSettings=false;connectionSettings='';}resetPanelScroll=true;repaint()});
      on('ai-auto-settings',()=>{approvalSettings=true;resetPanelScroll=true;repaint()});
      on('ai-connect-empty',()=>{settings=true;addingConnection=true;wizardStep=1;repaint()});on('ai-add-connection',()=>{connectionSettings='';addingConnection=true;wizardStep=1;configuration='';selectedProvider='claude-code';connectionName='Claude Code';resetPanelScroll=true;repaint()});
      const filter=(value:'waiting'|'activity')=>{inboxFilter=value;clearingActivity=false;selected='';state.selectedPlan=null;diffReview.reset();activity=false;repaint();void load()};
      on('ai-filter-waiting',()=>filter('waiting'));on('ai-filter-activity',()=>filter('activity'));
      on('ai-clear-activity',()=>{clearingActivity=true;repaint();document.getElementById('ai-clear-cancel')?.focus({preventScroll:true})});
      on('ai-clear-cancel',()=>{clearingActivity=false;repaint();document.getElementById('ai-clear-activity')?.focus({preventScroll:true})});
      on('ai-clear-confirm',()=>void action(async()=>{await call({op:'clear_activity',confirmed:true});clearingActivity=false;}));
      on('ai-show-activity',()=>{activity=true;resetPanelScroll=true;repaint()});on('ai-back-request',()=>{activity=false;resetPanelScroll=true;repaint()});
      document.getElementById('ai-enabled')?.addEventListener('change',ev=>void action(async()=>{await call({op:'enable',enabled:(ev.target as HTMLInputElement).checked})}));
      document.getElementById('ai-client-name')?.addEventListener('input',ev=>{connectionName=(ev.target as HTMLInputElement).value});
      document.getElementById('ai-content')?.addEventListener('change',ev=>{allowContent=(ev.target as HTMLInputElement).checked});
      document.getElementById('ai-pair')?.addEventListener('submit',ev=>{ev.preventDefault();const n=(document.getElementById('ai-client-name') as HTMLInputElement).value;void action(async()=>{const result=await call<{configuration:unknown}>({op:'register',name:n,root:hooks.root()??'',content:false,provider:selectedProvider});configuration=JSON.stringify(result.configuration,null,2);wizardStep=2;addingConnection=true;installScope='global';resetPanelScroll=true})});
      document.querySelectorAll<HTMLElement>('[data-ai-revoke]').forEach(el=>el.addEventListener('click',()=>void action(async()=>{await call({op:'revoke',client_id:el.dataset.aiRevoke});connectionSettings='';confirmDisconnect=false;})));
      on('ai-connection-menu',()=>{connectionMenuOpen=!connectionMenuOpen;repaint();if(connectionMenuOpen)document.getElementById('ai-disconnect-ask')?.focus({preventScroll:true})});
      on('ai-disconnect-ask',()=>{connectionMenuOpen=false;confirmDisconnect=true;repaint()});
      on('ai-disconnect-cancel',()=>{confirmDisconnect=false;repaint()});
      document.querySelectorAll<HTMLElement>('[data-ai-plan]').forEach(el=>el.addEventListener('click',()=>{selectPlan(el.dataset.aiPlan!);repaint();void load()}));
      document.querySelectorAll<HTMLElement>('[data-ai-step]').forEach(el=>el.addEventListener('click',()=>{activeStep=activeStep===Number(el.dataset.aiStep)?-1:Number(el.dataset.aiStep);repaint()}));
      document.querySelectorAll<HTMLInputElement>('[data-ai-risk]').forEach(el=>el.onchange=()=>{if(el.checked)acknowledgedRisks.add(el.dataset.aiRisk!);else acknowledgedRisks.delete(el.dataset.aiRisk!);const b=document.getElementById('ai-approve') as HTMLButtonElement|null;if(b)b.disabled=busy||!!state.selectedPlan?.preview?.warnings.length&&!ack||!(state.selectedPlan?.preview?.risks??[]).every(r=>acknowledgedRisks.has(r.code))});
      document.getElementById('ai-ack')?.addEventListener('change',ev=>{ack=(ev.target as HTMLInputElement).checked;const p=state.selectedPlan;for(const id of ['ai-approve']){const b=document.getElementById(id) as HTMLButtonElement|null;if(b)b.disabled=busy||!!p?.preview?.warnings.length&&!ack||id==='ai-approve'&&!(p?.preview?.risks??[]).every(r=>acknowledgedRisks.has(r.code))}});
      const approve=(through:number)=>{const plan=state.selectedPlan,raw=!!plan&&commandWorkflow(plan);void action(()=>call({op:'approve',plan_id:selected,digest:plan?.digest,through,acknowledge:raw||ack,...(plan?.preview?.risks?.length?{acknowledged_risks:raw?plan.preview.risks.map(risk=>risk.code):[...acknowledgedRisks]}:{})}))};
      on('ai-approve',()=>approve(state.selectedPlan!.requestedSteps.length));on('ai-decline',()=>void action(()=>call({op:'decline',plan_id:selected})));on('ai-cancel',()=>void action(()=>call({op:'cancel',plan_id:selected})));
      on('ai-deny-with-reason',()=>{denyWithReason=true;repaint();document.getElementById('ai-denial-reason')?.focus()});
      on('ai-denial-cancel',()=>{denyWithReason=false;denialReason='';repaint()});
      document.getElementById('ai-denial-reason')?.addEventListener('input',ev=>{denialReason=(ev.target as HTMLTextAreaElement).value;const button=document.getElementById('ai-denial-submit') as HTMLButtonElement|null;if(button)button.disabled=busy||!denialReason.trim()});
      document.getElementById('ai-denial-form')?.addEventListener('submit',ev=>{ev.preventDefault();if(!denialReason.trim())return;void action(async()=>{await call({op:'decline',plan_id:selected,reason:denialReason.trim()});denyWithReason=false;denialReason=''})});
      on('ai-copy-config',()=>void action(async()=>{await copyText(configuration)}));
      on('ai-copy-activity',()=>void action(async()=>{await copyText(activityForAi(state.selectedPlan!));copiedActivity=true;window.setTimeout(()=>{copiedActivity=false;repaint()},2500)}));
      on('ai-export',()=>void action(async()=>{const path=await save({defaultPath:'branchline-ai-activity.json',filters:[{name:'JSON',extensions:['json']}]});if(path)await call({op:'export',plan_id:selected,path})}));
    },
    start(){if(isTauri()){
      const subscriptions=[listen('ai-review-requested',()=>{
        if(hidden&&hooks.approvalWindow)selectPlan('');
        hidden=false;void load();
      })];
      if(hooks.approvalWindow){
        subscriptions.push(listen('ai-review-dismissed',()=>{hidden=true;}));
        subscriptions.push(listen<string>('ai-review-selected',({payload})=>{
          if(typeof payload!=='string'||!payload)return;
          hidden=false;selectPlan(payload);openedFromNotification=true;repaint();void load();
        }));
      }
      for(const subscription of subscriptions)void subscription.catch(()=>{});
      void load();
      let lastPoll=Date.now();
      const timer=window.setInterval(()=>{
        const checking=hooks.approvalWindow&&state.selectedPlan?.status==='pending_review'&&!state.selectedPlan.preview;
        const interval=checking?250:open&&state.selectedPlan?.status==='running'?1000:2500;
        if(!hidden&&Date.now()-lastPoll>=interval){lastPoll=Date.now();void load();}
      },hooks.approvalWindow?250:500);
      window.addEventListener('pagehide',()=>{
        clearInterval(timer);
        for(const subscription of subscriptions)void subscription.then(stop=>stop()).catch(()=>{});
      });
    }
      document.addEventListener('click',ev=>{if(connectionMenuOpen&&ev.target instanceof Element&&!ev.target.closest('.ai-connection-actions')){connectionMenuOpen=false;repaint()}});
      document.addEventListener('keydown',ev=>{if(!open)return;if(ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation();if(connectionMenuOpen){connectionMenuOpen=false;repaint();document.getElementById('ai-connection-menu')?.focus({preventScroll:true})}else if(confirmDisconnect){confirmDisconnect=false;repaint()}else if(clearingActivity){clearingActivity=false;repaint();document.getElementById('ai-clear-activity')?.focus({preventScroll:true})}else if(diffReview.isOpen())diffReview.close();else close()}
        if(ev.key==='Tab'){const items=Array.from(document.querySelectorAll<HTMLElement>('.ai-modal button:not(:disabled), .ai-modal input:not(:disabled), .ai-modal summary, .ai-modal select, .ai-modal a[href], .ai-modal [tabindex="0"]'));const first=items[0],last=items.at(-1);if(ev.shiftKey&&document.activeElement===first){ev.preventDefault();last?.focus()}else if(!ev.shiftKey&&document.activeElement===last){ev.preventDefault();first?.focus()}}
      },true)
    }
  }
}
