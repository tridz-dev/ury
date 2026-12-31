import { useState } from 'react';
import { MapPin } from 'lucide-react';
import { parseFrappeError } from '@ury/core';
import { Button, cn, selectedClass } from '@ury/ui';
import { t } from '../i18n';
import { useTill } from './till-context';

/** The user's branches, one button each. */
const BranchList = ({ current, disabled = false, onChosen }: {
  /** Marked as the one in use. */
  current: string | null;
  disabled?: boolean;
  onChosen?: () => void;
}) => {
  const { branches, changeBranch } = useTill();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (branch: string) => {
    setSaving(true);
    setError(null);
    try {
      await changeBranch(branch);
      onChosen?.();
    } catch (err) {
      setError(parseFrappeError(err, t('branch.change_failed')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      {branches.map((branch) => (
        <Button
          key={branch}
          variant="outline"
          size="lg"
          aria-pressed={branch === current}
          disabled={disabled || saving}
          onClick={() => void choose(branch)}
          className={cn('h-auto min-h-12 w-full justify-start gap-3 whitespace-normal py-2 text-start', branch === current && selectedClass)}
        >
          <MapPin className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span dir="auto" className="min-w-0 break-words">{branch}</span>
        </Button>
      ))}
      {error && <p role="alert" className="text-sm font-medium text-destructive">{error}</p>}
    </div>
  );
};

export default BranchList;
