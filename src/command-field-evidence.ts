export function unresolvedField(label:string):string {
 switch(label){
  case 'Commit message':return 'Message is generated or read at runtime';
  case 'Pull request title':return 'Title is selected by GitHub CLI';
  case 'Description':case 'New description':return 'Description input could not be inspected';
  case 'Remote':return 'Remote could not be resolved';
  case 'GitHub repository':return 'Repository is selected by GitHub CLI';
  case 'Initial branch':return 'Git chooses the initial branch';
  case 'Target branch':return 'Target ref needs inspection';
  default:return 'Needs further inspection';
 }
}
