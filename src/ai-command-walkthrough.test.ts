// @vitest-environment happy-dom
import {expect,it} from 'vitest';
import {commandWalkthrough} from './ai-command-walkthrough';

it('renders ordered AI explanations with exact text and explicit provenance',()=>{
 document.body.innerHTML=commandWalkthrough([
  {title:'Commit staged work',command:'git commit -m "Save"',explanation:'Save **staged files** locally. Later steps depend on success.'},
  {title:'Publish branch',command:'git push origin HEAD:feature',explanation:'Publish to origin/feature after the commit succeeds.'},
 ]);
 expect(document.querySelectorAll('ol>li')).toHaveLength(2);
 expect(document.querySelector('strong')?.textContent).toBe('Commit staged work');
 expect(document.querySelector('pre')?.textContent).toBe('git commit -m "Save"');
 expect(document.body.textContent).toContain('matching text does not verify what runs');
 expect(document.querySelectorAll('button')).toHaveLength(0);
});
it('keeps legacy requests quiet and safely renders untrusted explanation text',()=>{
 expect(commandWalkthrough()).toBe('');expect(commandWalkthrough([])).toBe('');
 document.body.innerHTML=commandWalkthrough([{title:'<script>title</script>',command:'echo "<img src=x>"',explanation:'<script>run()</script>'}]);
 expect(document.querySelector('script')).toBeNull();expect(document.querySelector('img')).toBeNull();
 expect(document.querySelector('pre')?.textContent).toBe('echo "<img src=x>"');
});
