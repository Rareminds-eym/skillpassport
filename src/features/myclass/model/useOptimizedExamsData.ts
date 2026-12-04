import {useCallback,useEffect} from 'react';
import {useQuery} from '@tanstack/react-query';
import {getGroupedlearnerExams,getlearnerResults} from '@/features/exams';
import type {SchoolLearnerResult} from './learnerResults';

export const useOptimizedExamsData=(learnerId:string|undefined)=>{
  const query=useQuery({queryKey:['learner-school-exams',learnerId],enabled:false,refetchOnWindowFocus:false,
    queryFn:async()=>{
      const [groupedExams,results]=await Promise.all([getGroupedlearnerExams(learnerId!),getlearnerResults(learnerId!)]);
      const valid=results.filter(result=>!result.is_absent&&!result.is_exempt&&result.percentage!==undefined);
      const resultStats={totalExams:results.length,passed:results.filter(result=>result.is_pass===true).length,
        failed:results.filter(result=>result.is_pass===false).length,absent:results.filter(result=>result.is_absent).length,
        averagePercentage:valid.length?Math.round(valid.reduce((sum,result)=>sum+(result.percentage||0),0)/valid.length*10)/10:0};
      return {groupedExams,results:results as SchoolLearnerResult[],resultStats};
    }});
  const {refetch}=query;
  const fetchData=useCallback(async()=>{if(learnerId)await refetch();},[learnerId,refetch]);
  useEffect(()=>{if(!query.data)return;const refresh=()=>{void fetchData();};window.addEventListener('focus',refresh);return()=>window.removeEventListener('focus',refresh);},[query.data,fetchData]);
  return {groupedExams:query.data?.groupedExams||[],results:query.data?.results||[],
    resultStats:query.data?.resultStats||{totalExams:0,passed:0,failed:0,absent:0,averagePercentage:0},
    loading:query.isFetching,error:query.error,fetchData};
};
