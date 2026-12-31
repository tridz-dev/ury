import type { ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';

/** An error is a box with an icon, so that it cannot be taken for the brand colour, which is a red too. */
const ErrorBox = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
  <div
    role="alert"
    className="flex flex-wrap items-center gap-3 rounded-md border border-s-4 border-destructive-tint-border border-s-destructive bg-destructive-tint px-3 py-2 text-destructive-700"
  >
    <CircleAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
    <p className="min-w-0 flex-1 basis-60 text-sm font-medium">{children}</p>
    {actions}
  </div>
);

export default ErrorBox;
