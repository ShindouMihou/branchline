// @vitest-environment happy-dom
import {expect,it,vi} from 'vitest';
import {createAiWorkspace} from './ai';
import {captureAiViewport,restoreAiViewport} from './ai-viewport';

const {invoke,listen}=vi.hoisted(()=>({invoke:vi.fn(),listen:vi.fn(async(_event:string,_callback:()=>void)=>()=>{})}));
vi.mock('@tauri-apps/api/core',()=>({invoke,isTauri:()=>true}));
vi.mock('@tauri-apps/api/event',()=>({listen}));

it('keeps the current review during a burst across repositories and advances after denial',async()=>{
  const makePlan=(i:number)=>({id:String(i),repository:'/repos/project-'+(i%4),digest:'digest-'+i,clientName:'Test AI',createdAt:i,status:'pending_review',requestedSteps:[{kind:'command.execute',program:'shell',argv:['-c','git fetch']}],explanation:{summary:'Fetch project '+i,reason:'Update refs',impact:'Fetch',uncertainties:[]},events:[],execution:[],preview:null});
  const plans=[makePlan(1)];
  invoke.mockImplementation(async (_cmd,{request})=>{
    if(request.op==='decline'){plans.find(p=>p.id===request.plan_id)!.status='cancelled';return {};}
    if(request.op!=='review_status')throw Error(request.op);
    return {enabled:true,pending:plans.filter(p=>p.status==='pending_review').length,clients:[],plans:[...plans].reverse(),focusPlanId:plans.at(-1)!.id,selectedPlan:plans.find(p=>p.id===request.plan_id)??null};
  });
  const ui=createAiWorkspace({render:paint,root:()=>null,approvalWindow:true});
  function paint(){
    const previous=captureAiViewport(document.body);
    document.body.innerHTML=ui.render();
    ui.bind();
    restoreAiViewport(document.body,previous);
  }
  paint();ui.start();
  await vi.waitFor(()=>expect(document.querySelector('.ai-request-heading h2')?.textContent).toBe('Fetch project 1'));
  expect(document.querySelector<HTMLButtonElement>('#ai-approve')?.disabled).toBe(true);
  const command=document.querySelector<HTMLDetailsElement>('.ai-command-source')!;
  command.open=true;
  const deny=document.getElementById('ai-decline')!;deny.focus();
  for(let i=2;i<=20;i++)plans.push(makePlan(i));
  const notify=vi.mocked(listen).mock.calls.find(([event])=>event==='ai-review-requested')!;
  notify[1]();
  await vi.waitFor(()=>expect(document.querySelectorAll('#ai-review-queue option')).toHaveLength(20));
  expect(document.querySelector('.ai-request-heading h2')?.textContent).toBe('Fetch project 1');
  expect(document.querySelector<HTMLDetailsElement>('.ai-command-source')).toBe(command);
  expect(command.open).toBe(true);
  expect(document.activeElement).toBe(deny);
  document.getElementById('ai-decline')!.click();
  await vi.waitFor(()=>expect(document.querySelector('.ai-request-heading h2')?.textContent).toBe('Fetch project 2'));
  expect(invoke).toHaveBeenCalledWith('ai_request',{request:{op:'decline',plan_id:'1'}});
  const queue=document.querySelector<HTMLSelectElement>('#ai-review-queue')!;
  queue.value='18';queue.dispatchEvent(new Event('change'));
  await vi.waitFor(()=>expect(document.querySelector('.ai-request-heading h2')?.textContent).toBe('Fetch project 18'));
  window.dispatchEvent(new Event('pagehide'));
});
