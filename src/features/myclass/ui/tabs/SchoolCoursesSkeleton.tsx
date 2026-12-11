export default function SchoolCoursesSkeleton() {
  const block = 'rounded bg-gray-100 motion-safe:animate-pulse';
  return <section role="status" aria-busy="true" aria-label="Loading your courses" className="space-y-6 p-4 sm:p-6">
    <span className="sr-only">Loading your courses...</span>
    <div aria-hidden="true" className="space-y-6">
      <div className="space-y-3"><div className={block+' h-7 w-40'} /><div className={block+' h-4 w-full max-w-lg'} /></div>
      <div className="flex flex-col gap-3 lg:flex-row"><div className={block+' h-11 flex-1'} /><div className="grid gap-3 sm:grid-cols-2 lg:flex"><div className={block+' h-11 w-full lg:w-48'} /><div className={block+' h-11 w-full lg:w-40'} /></div></div>
      <div className={block+' h-5 w-28'} />
      <div className="grid gap-5 md:grid-cols-2">{[0,1,2,3].map(item => <div key={item} className="min-w-0 rounded-xl border border-gray-200 p-5 sm:p-6">
        <div className="mb-5 flex justify-between gap-4"><div className={block+' h-4 w-16'} /><div className={block+' h-4 w-20'} /></div>
        <div className={block+' h-7 w-3/4'} /><div className={block+' mt-3 h-4 w-full'} /><div className={block+' mt-2 h-4 w-2/3'} />
        <div className="mt-6 flex gap-4"><div className={block+' h-4 w-24'} /><div className={block+' h-4 w-20'} /></div>
        <div className="mt-4 flex min-h-11 items-center justify-between gap-3 border-t border-gray-100 pt-4"><div className={block+' h-5 w-24'} /><div className={block+' h-4 w-4'} /></div>
      </div>)}</div>
    </div>
  </section>;
}
