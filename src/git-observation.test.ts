// @vitest-environment happy-dom
import {expect,it} from 'vitest';
import {observedContext,observedResult} from './git-observation';
import type {GitObservation} from './types/git-observation';
const snapshot:GitObservation={repository:'/fixture',branch:'feature',head:'a'.repeat(40),stagedFiles:[{path:'<img>.txt',status:'A',beforeBlob:'0'.repeat(40),indexBlob:'b'.repeat(40),beforeMode:'000000',indexMode:'100644'}],stagedDigest:'digest',warnings:[]};
it('separates observed staged files from prospective commit membership and escapes filenames',()=>{
 document.body.innerHTML=observedContext(snapshot);expect(document.querySelector('img')).toBeNull();expect(document.body.textContent).toContain('<img>.txt');expect(document.body.textContent).toContain('1 staged file');expect(document.body.textContent).toContain('earlier commands may select different files');
});
it('does not turn missing metadata into a verified empty index',()=>{
 document.body.innerHTML=observedContext({...snapshot,stagedFiles:[],stagedDigest:null,warnings:['Unavailable']});expect(document.body.textContent).toContain('Staged files unavailable');expect(document.body.textContent).not.toContain('0 staged files');
});
it('reports local before and after values without claiming publication or per-operation success',()=>{
 document.body.innerHTML=observedResult({localBefore:snapshot,localAfter:{...snapshot,branch:null,head:'c'.repeat(40),stagedFiles:[]}},0);expect(document.body.textContent).toContain('feature → Detached HEAD');expect(document.body.textContent).toContain('aaaaaaaaaaaa → cccccccccccc');expect(document.body.textContent).toContain('do not confirm remote publication');expect(observedResult({},0)).toBe('');
});

it('separates unmerged paths from staged resolutions and labels rebase state',()=>{
 const state:GitObservation={...snapshot,branch:null,operation:'rebase',conflicts:['conflict.txt'],stagedFiles:[...snapshot.stagedFiles,{...snapshot.stagedFiles[0],path:'conflict.txt',status:'U',indexBlob:'0'.repeat(40)}]};
 document.body.innerHTML=observedContext(state);
 expect(document.body.textContent).toContain('1 staged file');
 expect(document.body.textContent).toContain('1 unresolved conflict');
 expect(document.body.textContent).toContain('not staged resolutions');
 expect(document.body.textContent).toContain('rebase');
 document.body.innerHTML=observedResult({localBefore:snapshot,localAfter:state},0);
 expect(document.body.textContent).toContain('0 → 1');
 expect(document.body.textContent).toContain('conflict.txt');
});
it('does not infer a clean conflict state when inspection was unavailable',()=>{
 document.body.innerHTML=observedResult({localBefore:snapshot,localAfter:{...snapshot,stagedDigest:null,stagedFiles:[],warnings:['Unavailable']}},0);
 expect(document.body.textContent).toContain('Not observed');
 expect(document.body.textContent).not.toContain('None detected');
});
