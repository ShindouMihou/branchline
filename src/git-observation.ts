import {escapeHtml as e} from './html';
import {fileLabel} from './file-label';
import type {GitObservation,GitObservationResult} from './types/git-observation';
import './git-observation.css';

const short=(value:string|null)=>value?value.slice(0,12):'Not observed';
const stagedFiles=(value:GitObservation)=>value.stagedFiles.filter(file=>!file.status.startsWith('U'));
const conflicts=(value:GitObservation)=>value.conflicts??[...new Set(value.stagedFiles.filter(file=>file.status.startsWith('U')).map(file=>file.path))];
const operation=(value:GitObservation)=>value.operation==='none'?'None detected':value.operation??'Not recorded';
const conflictCount=(value:GitObservation)=>value.stagedDigest?String(conflicts(value).length):'Not observed';
const conflictList=(value:GitObservation)=>conflicts(value).length?`<p>${conflicts(value).length} unresolved conflict${conflicts(value).length===1?'':'s'}. These files are not staged resolutions.</p><ul>${conflicts(value).slice(0,100).map(path=>`<li><span>U</span>${fileLabel(path)}</li>`).join('')}</ul>`:'';
const branch=(value:GitObservation)=>value.branch??(value.head?'Detached HEAD':'Not observed');
export function observedContext(snapshot?:GitObservation){
 if(!snapshot)return '';
 const files=stagedFiles(snapshot),count=files.length;
 return `<details class="ai-git-observation" data-ai-disclosure="observed-context"><summary><i data-lucide="eye" aria-hidden="true"></i><span>Observed Git state<small>${snapshot.stagedDigest?`${count} staged file${count===1?'':'s'}`:'Staged files unavailable'}${conflicts(snapshot).length?` · ${conflicts(snapshot).length} conflicts`:''}</small></span><i data-lucide="chevron-down" aria-hidden="true"></i></summary><div><dl><div><dt>Starting repository</dt><dd><code>${e(snapshot.repository)}</code></dd></div><div><dt>Branch at review</dt><dd>${e(branch(snapshot))}</dd></div><div><dt>Operation</dt><dd>${e(operation(snapshot))}</dd></div><div><dt>HEAD at review</dt><dd><code>${e(short(snapshot.head))}</code></dd></div></dl><p>Read from the starting repository. These staged files are a snapshot; earlier commands may select different files for a commit.</p>${snapshot.stagedDigest?`<ul>${files.slice(0,100).map(file=>`<li><span>${e(file.status)}</span>${fileLabel(file.path)}<code title="Index blob ID">${e(short(file.indexBlob))}</code></li>`).join('')}</ul>${count>100?`<p>Showing 100 of ${count} staged files. All file metadata is retained in the request.</p>`:''}`:''}${conflictList(snapshot)}${snapshot.warnings.map(w=>`<p>${e(w)}</p>`).join('')}</div></details>`;
}
export function observedResult(result:unknown,index:number){
 const value=result as GitObservationResult|null;
 if(!value?.localBefore||!value.localAfter)return '';
 const before=value.localBefore,after=value.localAfter;
 const staged=(s:GitObservation)=>s.stagedDigest?String(stagedFiles(s).length):'Not observed';
 return `<details class="ai-git-observation" data-ai-disclosure="observed-result-${index}"><summary><i data-lucide="scan-eye" aria-hidden="true"></i><span>Observed local changes<small>Before → after the whole command</small></span><i data-lucide="chevron-down" aria-hidden="true"></i></summary><div><dl><div><dt>Starting repository</dt><dd><code>${e(before.repository)}</code></dd></div><div><dt>Branch</dt><dd>${e(branch(before))} → ${e(branch(after))}</dd></div><div><dt>HEAD</dt><dd><code>${e(short(before.head))} → ${e(short(after.head))}</code></dd></div><div><dt>Operation</dt><dd>${e(operation(before))} → ${e(operation(after))}</dd></div><div><dt>Unresolved conflicts</dt><dd>${e(conflictCount(before))} → ${e(conflictCount(after))}</dd></div><div><dt>Staged files</dt><dd>${e(staged(before))} → ${e(staged(after))}</dd></div></dl><p>Local observations do not confirm remote publication or the outcome of each command inside the chain. Concurrent changes may also affect this state.</p>${conflictList(after)}${[...new Set([...before.warnings,...after.warnings])].map(w=>`<p>${e(w)}</p>`).join('')}</div></details>`;
}
