import { Outlet, useMatch } from 'react-router-dom';
import Header from './Header';
import Footer from './Footer';
import UnconfirmedSend from './UnconfirmedSend';
import { PAYMENT_ROUTE } from '../lib/payment-route';

const AppLayout = () => {
  // The payment page has its own bar in that place.
  const paying = useMatch(PAYMENT_ROUTE) !== null;
  return (
    <div className="flex flex-col h-screen bg-gray-100">
      <Header />
      <UnconfirmedSend />
      <div className="flex-1 overflow-hidden flex flex-col min-h-0">
        <Outlet />
      </div>
      {!paying && <Footer />}
    </div>
  );
};

export default AppLayout;
