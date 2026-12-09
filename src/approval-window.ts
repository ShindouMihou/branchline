import {invoke,isTauri} from '@tauri-apps/api/core';
import {createAiWorkspace} from './ai';
import {captureAiViewport,restoreAiViewport} from './ai-viewport';
import {applyAppearance,appearanceKey,parseAppearance} from './appearance';
import {renderIcons} from './render-icons';
import './style.css';
import './approval-window.css';

const app=document.getElementById('app')!;
applyAppearance(parseAppearance(localStorage.getItem(appearanceKey)));
const review=createAiWorkspace({approvalWindow:true,render,root:()=>null});
function render(){
  const viewport=captureAiViewport(app);
  const active=document.activeElement;
  const selection=active instanceof HTMLTextAreaElement ? [active.selectionStart,active.selectionEnd] as const : null;
  app.innerHTML=review.render();
  review.bind();
  renderIcons();
  restoreAiViewport(app,viewport);
  if(selection&&document.activeElement instanceof HTMLTextAreaElement)document.activeElement.setSelectionRange(...selection);
}
render();
review.start();
if(isTauri())void invoke('frontend_ready').catch(error=>{
  const notice=document.createElement('p');
  notice.setAttribute('role','alert');notice.textContent=String(error);app.append(notice);
});
window.addEventListener('storage',event=>{
  if(event.key===appearanceKey)applyAppearance(parseAppearance(event.newValue));
});
