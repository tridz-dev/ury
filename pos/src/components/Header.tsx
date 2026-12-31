import { useState, useEffect, useRef } from 'react';
import { t, tUser } from '../i18n';
import { matchPath, useLocation } from 'react-router-dom';
import { PAYMENT_ROUTE } from '../lib/payment-route';
import {
  Command,
  Search,
  User,
  ChevronDown,
  Monitor,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Lock,
  LayoutGrid,
  MapPin,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from '@ury/ui';
import { isCashierOnly, roleTitle } from '../lib/roles';
import TillAlerts from './TillAlerts';
import { useRootStore } from '../store/root-store';
import { usePOSStore } from '../store/pos-store';
import type { RootState } from '../store/root-store';
import { logout, withReturnContext, DESK_RETURN_STORAGE_KEY, isPrintStatusDisabled } from '@ury/core';
import { showToast } from '@ury/ui';
import RegisterDisplayPanel from './RegisterDisplayPanel';
import BranchList from './BranchList';
import SideSheet from './common/SideSheet';
import { useTill } from './till-context';
import { PrinterStatusButton } from './PrinterWatch';

const SEARCH_ICON = <Search className="me-2 h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden />;

const Header = () => {
  const [showUserMenu, setShowUserMenu] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const [showDisplay, setShowDisplay] = useState(false);
  const displayRef = useRef<HTMLDivElement>(null);
  const displayButtonRef = useRef<HTMLButtonElement>(null);
  const closeDisplay = () => {
    setShowDisplay(false);
    displayButtonRef.current?.focus();
  };
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const user = useRootStore((state: RootState) => state.user);
  const role = roleTitle(user?.roles);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const location = useLocation();
  const onRegister = location.pathname === '/register';
  const { searchQuery, setSearchQuery, setShowVoluntaryClosing, posProfile, pendingSend, setPendingSend, activeOrders } = usePOSStore();
  const { branches, branch } = useTill();
  const [showBranches, setShowBranches] = useState(false);
  // Changing the branch starts the POS again, and an order belongs to the branch it was taken in.
  const orderOpen = Boolean(pendingSend) || (activeOrders?.length ?? 0) > 0;
  const printStatusDisabled = isPrintStatusDisabled(posProfile);
  const { orderSearchQuery, setOrderSearchQuery } = useRootStore();
  const [orderSearchInput, setOrderSearchInput] = useState(orderSearchQuery);

  // Determine placeholder and handlers based on route
  let searchPlaceholder = t('header.search_placeholder_default');
  let searchValue: string | undefined = undefined;
  let searchOnChange: ((e: React.ChangeEvent<HTMLInputElement>) => void) | undefined = undefined;
  if (location.pathname === '/orders') {
    searchPlaceholder = t('header.search_placeholder_orders');
    searchValue = orderSearchInput;
    searchOnChange = (e) => setOrderSearchInput(e.target.value);
  } else if (location.pathname === '/reservations') {
    searchPlaceholder = t('header.search_placeholder_reservations');
    searchValue = searchQuery;
    searchOnChange = (e) => setSearchQuery(e.target.value);
  } else if (location.pathname === '/register') {
    searchPlaceholder = t('header.search_placeholder_menu');
    searchValue = searchQuery;
    searchOnChange = (e) => setSearchQuery(e.target.value);
  }

  // Debounce order search
  useEffect(() => {
    if (location.pathname !== '/orders') return;
    const handler = setTimeout(() => {
      setOrderSearchQuery(orderSearchInput);
    }, 300);
    return () => clearTimeout(handler);
  }, [orderSearchInput, setOrderSearchQuery, location.pathname]);

  // Keep input in sync with store (if cleared elsewhere)
  useEffect(() => {
    if (location.pathname === '/orders') {
      setOrderSearchInput(orderSearchQuery);
    }
  }, [location.pathname, orderSearchQuery]);

  // Handle clicks outside of menus
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setShowUserMenu(false);
      }
      if (displayRef.current && !displayRef.current.contains(event.target as Node)) {
        setShowDisplay(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleUserMenuToggle = () => {
    setShowUserMenu(!showUserMenu);
  };

  const handleLogout = async () => {
    setConfirmSignOut(false);
    try {
      await logout();
      // Nothing of this order is left for the next user of the till.
      if (pendingSend) setPendingSend(null);
      window.location.href = '/login?redirect-to=%2Fpos';
    } catch (error) {
      showToast.error(t('errors.failed_logout'));
    }
  };

  const handleClearCache = () => {
    // Clear all local storage
    localStorage.clear();
    // Clear all session storage
    sessionStorage.clear();
    // Reload the page
    window.location.reload();
  };

  const handleCloseShift = () => {
    setShowUserMenu(false);
    setShowVoluntaryClosing(true);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-hair2 bg-card shadow-sm">
      <div className="flex items-center justify-between h-14 px-4 md:px-6">
        {/* Logo */}
        <div className="flex items-center">
          <a
            href="/desk"
            onClick={() => {
              try {
                sessionStorage.setItem(
                  DESK_RETURN_STORAGE_KEY,
                  JSON.stringify({
                    path: window.location.pathname + window.location.search,
                    label: 'POS',
                  })
                );
              } catch (e) {
                /* ignore */
              }
            }}
            className="flex items-center gap-3"
          >
            {/* The wordmark as it is; the name of the app is text beside it, as tall as its letters. */}
            <span dir="ltr" className="flex items-center gap-2">
              <img src="/assets/ury/pos/ury-logo.svg" alt="URY POS" className="h-5 w-auto" />
              <span className="text-28 font-light leading-none tracking-tight text-muted-foreground" aria-hidden="true">POS</span>
            </span>
          </a>
        </div>

        {/* Search Bar */}
        {location.pathname !== '/dashboard' && !matchPath(PAYMENT_ROUTE, location.pathname) ? (
          <div className="px-3 h-11 flex-1 flex items-center max-w-2xl mx-8 bg-muted border border-input rounded-md text-sm">
            {SEARCH_ICON}
            <Input
              ref={searchInputRef}
              placeholder={searchPlaceholder}
              className="h-full p-0 w-full bg-transparent border-0 focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
              value={searchValue}
              onChange={searchOnChange}
            />
            {/* A keyboard shortcut: not offered to a finger. */}
            <div className="hidden items-center gap-2 text-muted-foreground [@media(pointer:fine)]:flex">
              <Command className="w-4 h-4" />
              <span>K</span>
            </div>
          </div>
        ) : (
          <div className="flex-1" />
        )}

        {/* Right side actions */}
        <div className="flex items-center gap-2 lg:gap-4">
          {onRegister && (
            <div
              className="relative -mx-2"
              ref={displayRef}
              onKeyDown={(e) => {
                if (showDisplay && e.key === 'Escape') closeDisplay();
              }}
            >
              <Button
                ref={displayButtonRef}
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-foreground"
                aria-label={t('display.title')}
                title={t('display.title')}
                aria-expanded={showDisplay}
                onClick={() => setShowDisplay(!showDisplay)}
              >
                <LayoutGrid className="h-5 w-5" />
              </Button>
              {showDisplay && <RegisterDisplayPanel onClose={closeDisplay} />}
            </div>
          )}
          <TillAlerts />
          {/* Printer status (fail-closed when the watch app is absent) */}
          {!printStatusDisabled && <PrinterStatusButton />}
          {/* User menu */}
          <div className="relative" ref={userMenuRef}>
            <Button
              onClick={handleUserMenuToggle}
              variant="ghost"
              size="touch"
              className="flex items-center gap-2 text-muted-foreground hover:text-foreground"
            >
              <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-primary-tint text-primary">
                <User className="h-4 w-4" />
              </span>
              <span className="min-w-0 text-start leading-tight">
                <span className="block max-w-40 truncate text-sm font-semibold text-foreground">
                  {tUser(user?.full_name) || t('header.user_fallback')}
                </span>
                {role && <span className="block text-xs font-normal text-text-tertiary">{t(`roles.${role}`)}</span>}
              </span>
              <ChevronDown className="w-4 h-4" />
            </Button>

            {/* User dropdown */}
            {showUserMenu && (
              <div className="absolute end-0 mt-2 w-56 bg-card rounded-lg shadow-lg border border-border z-50">
                <div className="p-4 border-b border-border">
                  <p className="text-sm font-medium text-foreground">{tUser(user?.full_name) || t('header.user_fallback')}</p>
                  <p className="text-sm text-muted-foreground">{user?.name || ''}</p>
                </div>
                <div className="py-2">
                  {branches.length > 1 && !matchPath(PAYMENT_ROUTE, location.pathname) && (
                    <Button
                      variant="ghost"
                      size="touch"
                      className="flex h-auto min-h-12 justify-start items-center w-full whitespace-normal px-4 text-start text-foreground hover:bg-muted transition-colors"
                      onClick={() => {
                        setShowUserMenu(false);
                        setShowBranches(true);
                      }}
                    >
                      <MapPin className="w-4 h-4 me-3 shrink-0" />
                      {t('branch.current', { branch: branch ?? '' })}
                    </Button>
                  )}
                  {onRegister && (
                    <Button
                      variant="ghost"
                      className="flex justify-start items-center w-full h-11 px-4 text-sm text-foreground hover:bg-muted transition-colors"
                      onClick={() => {
                        setShowUserMenu(false);
                        setShowDisplay(true);
                      }}
                    >
                      <LayoutGrid className="w-4 h-4 me-3" />
                      {t('display.title')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="touch"
                    className="flex justify-start items-center w-full px-4 text-foreground hover:bg-muted transition-colors"
                    onClick={handleCloseShift}
                  >
                    <Lock className="w-4 h-4 me-3" />
                    {t('header.close_shift')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="touch"
                    className="flex justify-start items-center w-full px-4 text-foreground hover:bg-muted transition-colors"
                    onClick={() => window.location.href = '/ury/dashboard'}
                  >
                    <LayoutDashboard className="w-4 h-4 me-3" />
                    {t('header.switch_to_dashboard')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="touch"
                    className="flex justify-start items-center w-full px-4 text-foreground hover:bg-muted transition-colors"
                    /* withReturnContext carries a return path so the desk shows
                       a floating "Back to POS" chip (return_to_app.js) --
                       otherwise a cashier who steps into the desk for a
                       not-yet-migrated feature has no obvious way back. */
                    onClick={() => {
                      try {
                        sessionStorage.setItem(DESK_RETURN_STORAGE_KEY, JSON.stringify({
                          path: window.location.pathname + window.location.search,
                          label: 'POS',
                        }));
                      } catch (e) {
                        /* ignore */
                      }
                      // Cashier-only users cannot open the URY workspace; send them to their dashboard.
                      window.location.href = withReturnContext(
                        isCashierOnly(user?.roles) ? '/desk/pos-operations' : '/desk/ury'
                      );
                    }}
                  >
                    <Monitor className="w-4 h-4 me-3" />
                    {t('header.switch_to_desk')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="touch"
                    className="flex justify-start items-center w-full px-4 text-destructive hover:bg-destructive/10 hover:text-destructive transition-colors"
                    onClick={() => {
                      if (!pendingSend) return void handleLogout();
                      setShowUserMenu(false);
                      setConfirmSignOut(true);
                    }}
                  >
                    <LogOut className="w-4 h-4 me-3" />
                    {t('header.logout')}
                  </Button>
                  <div className="my-2 border-t border-border" />
                  <Button
                    variant="ghost"
                    size="touch"
                    className="flex justify-start items-center w-full px-4 text-foreground hover:bg-muted transition-colors"
                    onClick={() => {
                      setShowUserMenu(false);
                      setConfirmClearCache(true);
                    }}
                  >
                    <RefreshCw className="w-4 h-4 me-3" />
                    {t('header.clear_cache')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <Dialog open={confirmSignOut} onOpenChange={setConfirmSignOut}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('unconfirmed_send.sign_out_title')}</DialogTitle>
            <DialogDescription>
              {t(pendingSend?.refused ? 'unconfirmed_send.sign_out_refused' : 'unconfirmed_send.sign_out_unclear')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="lg" onClick={handleLogout}>
              {t('unconfirmed_send.sign_out')}
            </Button>
            <Button size="lg" onClick={() => setConfirmSignOut(false)}>
              {t('unconfirmed_send.stay')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmClearCache} onOpenChange={setConfirmClearCache}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('header.clear_cache_title')}</DialogTitle>
            <DialogDescription>
              {pendingSend && <strong>{t('unconfirmed_send.clear_cache')} </strong>}
              {t('header.clear_cache_body')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant={pendingSend ? 'default' : 'outline'} size="lg" onClick={() => setConfirmClearCache(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant={pendingSend ? 'outline' : 'default'} size="lg" onClick={handleClearCache}>
              {t('header.clear_cache')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SideSheet open={showBranches} onClose={() => setShowBranches(false)} title={t('branch.choose_title')}>
        {orderOpen && <p role="status" className="mb-3 text-sm font-medium text-warning-700">{t('branch.order_open')}</p>}
        <BranchList current={branch} disabled={orderOpen} onChosen={() => setShowBranches(false)} />
      </SideSheet>
    </header>
  );
};

export default Header; 