// @vitest-environment node
import {expect, it} from 'vitest';
import {loadSectionsWithQuestions} from '../api/assessment/utils/question-loader';
const client={from(table:string){
  const query:any={
    select:()=>query,eq:()=>query,in:()=>query,not:()=>query,
    // Supabase queries can be chained after order(), and run when awaited.
    order:()=>query,then:(resolve:any)=>resolve({data:table==='personal_assessment_sections'?[{id:'riasec',name:'riasec',title:'Interests',response_scale:[]}]:[],error:null}),
    maybeSingle:async()=>({data:{id:'adaptive',name:'adaptive',description:'Adaptive section'},error:null}),
  };
  return query;
}};
it.each([
  ['after10','science_pcm_after10',['aptitude']],
  ['after12','cs',['aptitude','knowledge']],
  ['higher_secondary','science_pcm',['aptitude','knowledge']],
])('loads only supported generated sections for %s',async(grade,stream,expected)=>{
  const sections=await loadSectionsWithQuestions(client,grade as string,stream as string,{});
  expect(sections.filter(s=>s.name==='aptitude'||s.name==='knowledge').map(s=>s.name)).toEqual(expected);
});

it('should keep the college sections in their saved order', async () => {
  const shuffled = [{ id: 'bigfive', order_number: 2 }, { id: 'employability', order_number: 4 }, { id: 'riasec', order_number: 1 }, { id: 'values', order_number: 3 }]
    .map((row) => ({ ...row, name: row.id, title: row.id, response_scale: [] }));
  const from = (table: string) => {
    let rows: any[] = [];
    const query: any = {
      select: () => query, eq: () => query, not: () => query,
      in: (_column: string, names: string[]) => { if (table === 'personal_assessment_sections' && names.includes('riasec')) rows = [...shuffled]; return query; },
      order: (column: string) => { rows.sort((a, b) => a[column] - b[column]); return query; },
      then: (resolve: any) => resolve({ data: rows, error: null }), maybeSingle: async () => ({ data: null, error: null }),
    };
    return query;
  };
  const sections = await loadSectionsWithQuestions({ from } as any, 'college', null);
  expect(sections.map(({ name }) => name).slice(0, 4)).toEqual(['riasec', 'bigfive', 'values', 'employability']);
});
