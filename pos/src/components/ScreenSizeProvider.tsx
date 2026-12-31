import { useState, useEffect } from 'react';
import ScreenSizeDialog from './ScreenSizeDialog';

interface ScreenSizeProviderProps {
  children: React.ReactNode;
}

// The POS needs a tablet-wide screen: 768px and up. The width check renders
// above the router (App.tsx), so the Captain routes (`/pos/order`,
// `/pos/order/table/:table`), which are built for phones, are exempted here.
// Match the whole path segment: `/pos/orders` is a Cashier route.
const MIN_WIDTH = 768;
const isCaptainRoute = () => /\/order(\/|$)/.test(window.location.pathname);

const ScreenSizeProvider = ({ children }: ScreenSizeProviderProps) => {
  const [isScreenTooSmall, setIsScreenTooSmall] = useState(false);

  const checkScreenSize = () => {
    const isSmall = window.innerWidth < MIN_WIDTH && !isCaptainRoute();
    setIsScreenTooSmall(isSmall);
  };

  useEffect(() => {
    // Check on mount
    checkScreenSize();

    // Add resize listener
    const handleResize = () => {
      checkScreenSize();
    };

    window.addEventListener('resize', handleResize);

    // Cleanup
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Show dialog if screen is too small
  if (isScreenTooSmall) {
    return <ScreenSizeDialog />;
  }

  // Render children if screen size is acceptable
  return <>{children}</>;
};

export default ScreenSizeProvider; 