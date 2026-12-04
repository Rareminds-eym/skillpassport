import {ExclamationCircleIcon} from '@heroicons/react/24/outline';

export default function WorkflowNotice({message, id}: {message: string; id?: string}) {
  if (!message.trim()) return null;
  return <div id={id} role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-700">
    <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0"/>
    <span className="whitespace-pre-line break-words leading-5">{message}</span>
  </div>;
}
