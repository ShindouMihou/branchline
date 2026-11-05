export interface CommandSectionExplanation {
 title:string;
 command:string;
 explanation:string;
}
export interface AiExplanation {
 summary:string;
 reason:string;
 impact:string;
 uncertainties:string[];
 sections?:CommandSectionExplanation[];
}
