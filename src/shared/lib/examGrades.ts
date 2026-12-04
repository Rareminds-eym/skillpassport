/** Grade bands used by the exam performance chart and learner results. */
export function examGrade(percentage:number,passed:boolean):'A+'|'A'|'B+'|'B'|'C'|'D'|'F' {
  if(!passed||percentage<=0)return 'F';
  if(percentage>=90)return 'A+';
  if(percentage>=80)return 'A';
  if(percentage>=70)return 'B+';
  if(percentage>=60)return 'B';
  if(percentage>=50)return 'C';
  return 'D';
}
