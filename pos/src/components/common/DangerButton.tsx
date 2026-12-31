import type { LucideIcon } from 'lucide-react';
import { AlertTriangle } from 'lucide-react';
import { Button, type ButtonProps } from '@ury/ui';

/**
 * A step that deletes, cancels or cannot be undone. URY's own colour is a red, and a solid red button is the main
 * action. So a dangerous one is never solid: it is an outline on the error tint, always with an icon.
 */
const DangerButton = ({ icon: Icon = AlertTriangle, className, children, ...rest }: ButtonProps & { icon?: LucideIcon }) => (
  <Button
    {...rest}
    variant="outline"
    className={`gap-2 border-destructive bg-destructive-tint font-semibold text-destructive-700 hover:border-destructive hover:bg-destructive-100 hover:text-destructive-700 ${className ?? ''}`}
  >
    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
    {children}
  </Button>
);

export default DangerButton;
