import { endPendingSendsOfThisLogin } from '../lib/pending-send-storage'
import React, { useState, FormEvent } from 'react';
import { AlertTriangle, Loader2, Eye, EyeOff } from 'lucide-react';
import { Button, Input } from '@ury/ui';
import { useRootStore } from '../store/root-store';
import { t } from '../i18n';

const LoginScreen: React.FC = () => {
  const { loginWithCredentials } = useRootStore();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmedUsername = username.trim();
    if (!trimmedUsername || !password) {
      setErrorMessage(t('login.error_empty'));
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      endPendingSendsOfThisLogin()
      await loginWithCredentials(trimmedUsername, password);
    } catch (err) {
      const message = (err as Error)?.message || t('login.error_empty');
      setErrorMessage(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex flex-col justify-center items-center px-4 py-8 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-[calc(2rem+env(safe-area-inset-top))]">
      <div className="w-full max-w-sm sm:max-w-md">
        <div className="bg-card rounded-lg border border-border p-6 sm:p-8 space-y-6">
          {/* Header */}
          <div className="text-center space-y-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {t('login.title')}
            </h1>
          </div>

          {/* Error Banner */}
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 bg-destructive-tint border border-destructive-tint-border rounded-lg text-sm text-destructive animate-in fade-in duration-200"
            >
              <AlertTriangle className="w-5 h-5 text-destructive shrink-0 mt-0.5" />
              <span className="leading-snug">{errorMessage}</span>
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5 text-start">
              <label
                htmlFor="login-username"
                className="block text-sm font-medium text-foreground"
              >
                {t('login.username')}
              </label>
              <Input
                id="login-username"
                name="username"
                type="text"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                autoComplete="username"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={isSubmitting}
                className="text-base h-11"
                required
              />
            </div>

            <div className="space-y-1.5 text-start">
              <label
                htmlFor="login-password"
                className="block text-sm font-medium text-foreground"
              >
                {t('login.password')}
              </label>
              <div className="relative">
                <Input
                  id="login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  autoComplete="current-password"
                  disabled={isSubmitting}
                  className="text-base h-11 pe-11"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  disabled={isSubmitting}
                  className="absolute inset-y-0 end-0 flex items-center justify-center w-11 h-11 text-muted-foreground hover:text-foreground focus:outline-none"
                  aria-label={showPassword ? t('login.hide_password') : t('login.show_password')}
                  tabIndex={-1}
                >
                  {showPassword ? (
                    <EyeOff className="w-5 h-5" />
                  ) : (
                    <Eye className="w-5 h-5" />
                  )}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              disabled={isSubmitting || !username.trim() || !password}
              className="w-full h-11 text-base font-semibold mt-2"
            >
              {isSubmitting ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  {t('login.logging_in')}
                </span>
              ) : (
                t('login.login')
              )}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
};

export default LoginScreen;
