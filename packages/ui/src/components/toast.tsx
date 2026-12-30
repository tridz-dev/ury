import { toast, ToastContainer } from 'react-toastify';
import { CheckCircle, XCircle, Info, AlertTriangle } from 'lucide-react';
import 'react-toastify/dist/ReactToastify.css';

// Custom CSS for toast styling
import './toast.css';
import { sanitizeMessageHtml } from '../lib/sanitize-message';

const toastIcons = {
  success: <CheckCircle className="w-5 h-5" />,
  error: <XCircle className="w-5 h-5" />,
  info: <Info className="w-5 h-5" />,
  warning: <AlertTriangle className="w-5 h-5" />,
};

// Derive a toastId from message content to prevent duplicate toasts
// Uses a simple hash to create a deterministic ID from the message string
const getToastId = (message: string): string => {
  let hash = 0;
  for (let i = 0; i < message.length; i++) {
    const char = message.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return `toast-${Math.abs(hash)}`;
};

const toastContent = (message: string) => (
  <span dangerouslySetInnerHTML={{ __html: sanitizeMessageHtml(message) }} />
);

const DURATION = 4000;

type ToastKind = keyof typeof toastIcons;

// Where and how a toast looks is set once on the container.
const show = (kind: ToastKind, message: string, autoClose: number | false = DURATION) => {
  toast[kind](toastContent(message), {
    autoClose,
    icon: toastIcons[kind],
    className: `toast-${kind}`,
    toastId: getToastId(message),
  });
};

export const showToast = {
  success: (message: string) => show('success', message),
  error: (message: string, options?: { autoClose?: number | false }) => show('error', message, options?.autoClose),
  warning: (message: string, options?: { autoClose?: number | false }) => show('warning', message, options?.autoClose),
  info: (message: string) => show('info', message),
};

// Bottom centre, clear of the action bars (see toast.css): search, the user menu, tabs and order types are at the top.
export const ToastProvider = () => {
  return (
    <ToastContainer
      position="bottom-center"
      autoClose={DURATION}
      hideProgressBar
      newestOnTop
      closeOnClick
      pauseOnFocusLoss
      draggable
      pauseOnHover
      theme="light"
      limit={3}
    />
  );
};
