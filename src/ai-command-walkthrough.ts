import {escapeHtml as e} from './html';
import {markdown} from './markdown';
import type {CommandSectionExplanation} from './types/ai-explanation';
import './ai-command-walkthrough.css';

export function commandWalkthrough(sections?:CommandSectionExplanation[]):string {
 if(!sections?.length)return '';
 return `<section class="ai-command-walkthrough" aria-label="AI command walkthrough"><h3>Command walkthrough</h3><p class="ai-step-copy">Provided by the AI. These groups explain intent; matching text does not verify what runs.</p><ol>${sections.map((section,index)=>`<li><strong>${e(section.title)}</strong>${markdown(section.explanation)}<details data-ai-disclosure="ai-command-section-${index}"><summary>Command text</summary><pre>${e(section.command)}</pre></details></li>`).join('')}</ol></section>`;
}
