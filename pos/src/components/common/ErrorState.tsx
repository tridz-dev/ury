import { AlertCircle } from 'lucide-react';
import { EmptyState } from '@ury/ui';
import { t } from '../../i18n';

export interface ErrorStateProps {
  /** What failed, already translated. Defaults to "Could not load this". */
  title?: string;
  /** Already translated, e.g. the server's message. Defaults to a connection hint. */
  description?: string;
  /** Runs the failed load again. Leave out only when retrying cannot help. */
  onRetry?: () => void;
  className?: string;
}

/** A load that failed: what happened and a Retry. Never show an empty list instead. */
export default function ErrorState({ title, description, onRetry, className }: ErrorStateProps) {
  return (
    <div role="alert" className={className}>
      <EmptyState
        icon={AlertCircle}
        title={title ?? t('common.load_failed')}
        description={description ?? t('common.load_failed_help')}
        action={onRetry && { label: t('common.retry'), onClick: onRetry }}
        className="[&_button]:h-11"
      />
    </div>
  );
}
